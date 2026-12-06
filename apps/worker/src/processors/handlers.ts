/**
 * Apply normalized webhook events inside a tenant-bound transaction.
 * Every write is idempotent (unique wamid, status ranks), so reprocessing an
 * item — or receiving items out of order — never duplicates or regresses data.
 */
import type { NormalizedEvent, UserRef } from "@helixa/meta/webhook";
import { statusAdvances } from "@helixa/meta/webhook";
import { transition, type ConnectionEvent, type ConnectionState } from "@helixa/meta/state";
import { auditWorker, type Tx } from "../db";

export type Route = { tenantId: string; connectionId: string };

const preview = (text: string | null, type: string) =>
  (text ?? `[${type}]`).replace(/\s+/g, " ").slice(0, 200);

export async function upsertContact(
  tx: Tx,
  tenantId: string,
  // waLid: WhatsApp LID, reported only by the optional Baileys provider (null for Cloud API).
  ref: UserRef & { waLid?: string | null },
  source: "inbound" | "echo" | "history" | "app_sync",
  seenAt: Date | null,
): Promise<string> {
  const waId = ref.waId && /^[0-9]{5,20}$/.test(ref.waId) ? ref.waId : null;
  const bsuid = ref.bsuid?.slice(0, 64) ?? null;
  const waLid = ref.waLid && /^[0-9]{5,24}$/.test(ref.waLid) ? ref.waLid : null;
  const seen = seenAt ?? new Date();
  const [existing] = await tx<{ id: string }[]>`
    select id from public.contacts
    where tenant_id = ${tenantId}
      and ((${bsuid}::text is not null and bsuid = ${bsuid}) or (${waId}::text is not null and wa_id = ${waId})
        or (${waLid}::text is not null and wa_lid = ${waLid}))
    order by (bsuid is not distinct from ${bsuid}) desc
    limit 1
  `;
  if (existing) {
    await tx`
      update public.contacts c set
        bsuid = coalesce(c.bsuid, ${bsuid}),
        -- Fill the phone only if no other contact already owns it.
        wa_id = case
          when c.wa_id is null and ${waId}::text is not null and not exists (
            select 1 from public.contacts o where o.tenant_id = c.tenant_id and o.wa_id = ${waId})
          then ${waId} else c.wa_id end,
        wa_lid = case
          when c.wa_lid is null and ${waLid}::text is not null and not exists (
            select 1 from public.contacts o where o.tenant_id = c.tenant_id and o.wa_lid = ${waLid})
          then ${waLid} else c.wa_lid end,
        profile_name = coalesce(${ref.name?.slice(0, 200) ?? null}, c.profile_name),
        username = coalesce(${ref.username?.slice(0, 100) ?? null}, c.username),
        last_seen_at = greatest(c.last_seen_at, ${seen})
      where c.id = ${existing.id}
    `;
    return existing.id;
  }
  const [row] = await tx<{ id: string }[]>`
    insert into public.contacts (tenant_id, bsuid, wa_id, wa_lid, profile_name, username, source, first_seen_at, last_seen_at)
    values (${tenantId}, ${bsuid}, ${waId}, ${waLid}, ${ref.name?.slice(0, 200) ?? null},
            ${ref.username?.slice(0, 100) ?? null}, ${source}, ${seen}, ${seen})
    returning id
  `;
  return row!.id;
}

async function conversationFor(tx: Tx, route: Route, contactId: string): Promise<string> {
  const [row] = await tx<{ id: string }[]>`
    insert into public.conversations (tenant_id, connection_id, contact_id)
    values (${route.tenantId}, ${route.connectionId}, ${contactId})
    on conflict (tenant_id, connection_id, contact_id) do update set updated_at = now()
    returning id
  `;
  return row!.id;
}

async function insertMessage(
  tx: Tx,
  tenantId: string,
  m: {
    conversationId: string;
    direction: "inbound" | "outbound";
    source: "customer" | "business_app" | "history";
    waMessageId: string;
    type: string;
    body: string | null;
    status: string;
    occurredAt: Date;
  },
): Promise<string | null> {
  const rows = await tx<{ id: string }[]>`
    insert into public.messages
      (tenant_id, conversation_id, direction, source, wa_message_id, type, body, status, occurred_at)
    values (${tenantId}, ${m.conversationId}, ${m.direction}, ${m.source}, ${m.waMessageId.slice(0, 128)},
            ${m.type.slice(0, 32)}, ${m.body}, ${m.status}, ${m.occurredAt})
    on conflict (tenant_id, wa_message_id) where wa_message_id is not null do nothing
    returning id
  `;
  return rows[0]?.id ?? null;
}

/** Apply a status to our message if it moves forward (stored either way for late sends). */
export async function applyStatus(
  tx: Tx,
  tenantId: string,
  s: {
    waMessageId: string;
    status: string;
    occurredAt: Date;
    error: { code: string; title: string } | null;
  },
): Promise<void> {
  await tx`
    insert into public.message_status_events (tenant_id, wa_message_id, status, occurred_at, error_code, error_title)
    values (${tenantId}, ${s.waMessageId}, ${s.status}, ${s.occurredAt},
            ${s.error?.code.slice(0, 32) ?? null}, ${s.error?.title.slice(0, 200) ?? null})
    on conflict (tenant_id, wa_message_id, status) do nothing
  `;
  const [msg] = await tx<{ id: string; status: string }[]>`
    select id, status from public.messages
    where tenant_id = ${tenantId} and wa_message_id = ${s.waMessageId}
    for update
  `;
  if (msg && statusAdvances(msg.status, s.status)) {
    await tx`
      update public.messages
      set status = ${s.status},
          error_code = ${s.status === "failed" ? (s.error?.code.slice(0, 32) ?? null) : null},
          error_title = ${s.status === "failed" ? (s.error?.title.slice(0, 200) ?? null) : null}
      where id = ${msg.id}
    `;
  }
}

const HISTORY_STATUS: Record<string, string> = {
  SENT: "sent",
  PENDING: "sent",
  DELIVERED: "delivered",
  READ: "read",
  PLAYED: "read",
  ERROR: "failed",
};

export async function changeConnectionState(
  tx: Tx,
  route: Route,
  event: ConnectionEvent,
  metadata: Record<string, unknown> = {},
): Promise<ConnectionState | null> {
  const [conn] = await tx<{ status: ConnectionState }[]>`
    select status from public.whatsapp_connections where id = ${route.connectionId} for update
  `;
  if (!conn) return null;
  const next = transition(conn.status, event);
  if (!next) return null;
  await tx`
    update public.whatsapp_connections set
      status = ${next.state},
      status_reason = ${next.reason},
      disconnected_at = case when ${next.state} = 'disconnected' then now() else disconnected_at end,
      connected_at = case when ${next.state} = 'connected' then coalesce(connected_at, now()) else connected_at end
    where id = ${route.connectionId}
  `;
  if (next.state === "disconnected" || next.state === "permission_issue") {
    await tx`
      update public.encrypted_credentials set revoked_at = now()
      where connection_id = ${route.connectionId} and revoked_at is null
    `;
  }
  if (next.state === "connected") {
    await tx`
      update public.onboarding_progress set completed_at = now()
      where tenant_id = ${route.tenantId} and step = 'whatsapp_connected' and completed_at is null
    `;
  }
  await auditWorker(
    tx,
    route.tenantId,
    "whatsapp.status_changed",
    { type: "whatsapp_connection", id: route.connectionId },
    {
      from: conn.status,
      to: next.state,
      reason: next.reason,
      ...metadata,
    },
  );
  return next.state;
}

/** A fresh customer message for automation (and then maybe the AI); enqueued after commit. */
export type InboundTrigger = { conversationId: string; messageId: string };

export async function applyEvent(
  tx: Tx,
  route: Route,
  event: NormalizedEvent,
  inboundTriggers: InboundTrigger[] = [],
): Promise<void> {
  const { tenantId } = route;
  switch (event.kind) {
    case "inbound_message": {
      const contactId = await upsertContact(tx, tenantId, event.from, "inbound", event.timestamp);
      const conversationId = await conversationFor(tx, route, contactId);
      const fresh = await insertMessage(tx, tenantId, {
        conversationId,
        direction: "inbound",
        source: "customer",
        waMessageId: event.waMessageId,
        type: event.content.type,
        body: event.content.text,
        status: "received",
        occurredAt: event.timestamp,
      });
      if (fresh) {
        await tx`
          update public.conversations set
            last_inbound_at = greatest(coalesce(last_inbound_at, '-infinity'), ${event.timestamp}),
            last_message_at = greatest(coalesce(last_message_at, '-infinity'), ${event.timestamp}),
            last_message_preview = case when coalesce(last_message_at, '-infinity') <= ${event.timestamp}
              then ${preview(event.content.text, event.content.type)} else last_message_preview end,
            status = case when status = 'resolved' then 'open' else status end,
            resolved_at = case when status = 'resolved' then null else resolved_at end,
            unread_count = unread_count + 1
          where id = ${conversationId}
        `;
        inboundTriggers.push({ conversationId, messageId: fresh });
      }
      return;
    }
    case "status":
      await applyStatus(tx, tenantId, {
        waMessageId: event.waMessageId,
        status: event.status,
        occurredAt: event.timestamp,
        error: event.error,
      });
      return;
    case "echo": {
      const contactId = await upsertContact(tx, tenantId, event.to, "echo", event.timestamp);
      const conversationId = await conversationFor(tx, route, contactId);
      const fresh = await insertMessage(tx, tenantId, {
        conversationId,
        direction: "outbound",
        source: "business_app",
        waMessageId: event.waMessageId,
        type: event.content.type,
        body: event.content.text,
        status: "sent",
        occurredAt: event.timestamp,
      });
      if (!fresh) return;
      const [settings] = await tx<{ echo_handover_enabled: boolean }[]>`
        select echo_handover_enabled from public.tenant_settings where tenant_id = ${tenantId}
      `;
      const handover = settings?.echo_handover_enabled ?? true;
      // The business replied from the WhatsApp Business App: hand over to a human.
      const [before] = await tx<{ control_mode: string }[]>`
        select control_mode from public.conversations where id = ${conversationId} for update
      `;
      await tx`
        update public.conversations set
          last_message_at = greatest(coalesce(last_message_at, '-infinity'), ${event.timestamp}),
          last_message_preview = case when coalesce(last_message_at, '-infinity') <= ${event.timestamp}
            then ${preview(event.content.text, event.content.type)} else last_message_preview end,
          control_mode = case when ${handover} then 'human' else control_mode end,
          version = version + case when ${handover} and control_mode <> 'human' then 1 else 0 end
        where id = ${conversationId}
      `;
      if (handover && before?.control_mode === "ai") {
        await tx`
          insert into public.conversation_events (tenant_id, conversation_id, kind)
          values (${tenantId}, ${conversationId}, 'handover_business_app')
        `;
      }
      return;
    }
    case "history_chunk": {
      for (const m of event.messages) {
        const contactId = await upsertContact(tx, tenantId, m.contact, "history", m.timestamp);
        const conversationId = await conversationFor(tx, route, contactId);
        const fresh = await insertMessage(tx, tenantId, {
          conversationId,
          direction: m.fromBusiness ? "outbound" : "inbound",
          source: "history",
          waMessageId: m.waMessageId,
          type: m.content.type,
          body: m.content.text,
          status: m.fromBusiness ? (HISTORY_STATUS[m.historyStatus ?? ""] ?? "sent") : "received",
          occurredAt: m.timestamp,
        });
        if (fresh) {
          // History never opens the 24h window: only live API messages do.
          await tx`
            update public.conversations set
              last_message_at = greatest(coalesce(last_message_at, '-infinity'), ${m.timestamp}),
              last_message_preview = case when coalesce(last_message_at, '-infinity') <= ${m.timestamp}
                then ${preview(m.content.text, m.content.type)} else last_message_preview end
            where id = ${conversationId}
          `;
        }
      }
      const progress = event.progress === null ? null : Math.max(0, Math.min(100, event.progress));
      await tx`
        update public.whatsapp_connections set
          history_progress = greatest(coalesce(history_progress, 0), ${progress ?? 0}),
          history_sync_status = case
            when history_sync_status in ('declined', 'complete') then history_sync_status
            when ${progress ?? 0} >= 100 then 'complete'
            else 'in_progress' end
        where id = ${route.connectionId}
      `;
      return;
    }
    case "history_declined":
      await tx`
        update public.whatsapp_connections set history_sync_status = 'declined'
        where id = ${route.connectionId}
      `;
      return;
    case "contact_sync": {
      const contactId = await upsertContact(
        tx,
        tenantId,
        event.contact,
        "app_sync",
        event.timestamp,
      );
      await tx`
        update public.contacts set
          app_contact_name = case when ${event.action} = 'add' then coalesce(${event.contact.name?.slice(0, 200) ?? null}, app_contact_name) else app_contact_name end,
          in_app_contacts = ${event.action === "add"}
        where id = ${contactId}
      `;
      return;
    }
    case "account_update": {
      const map: Record<string, ConnectionEvent | undefined> = {
        PARTNER_REMOVED: { type: "partner_removed", reason: event.reason },
        ACCOUNT_OFFBOARDED: { type: "offboarded" },
        ACCOUNT_RECONNECTED: { type: "reconnected" },
      };
      const ev = map[event.event];
      if (ev) {
        await changeConnectionState(tx, route, ev, {
          meta_event: event.event,
          initiated_by: event.initiatedBy,
        });
      }
      return;
    }
    case "marketing_preference": {
      // Only for a customer we already know: never create a contact from a preference.
      const waId =
        event.user.waId && /^[0-9]{5,20}$/.test(event.user.waId) ? event.user.waId : null;
      const bsuid = event.user.bsuid?.slice(0, 64) ?? null;
      const [contact] = await tx<{ id: string }[]>`
        select id from public.contacts
         where tenant_id = ${tenantId}
           and ((${bsuid}::text is not null and bsuid = ${bsuid}) or (${waId}::text is not null and wa_id = ${waId}))
         limit 1
      `;
      if (contact) {
        await tx`select app.worker_set_marketing_preference(${contact.id}, ${event.stopped}, ${event.timestamp})`;
      }
      return;
    }
    case "template_status": {
      await tx`
        update public.whatsapp_templates set status = ${event.status}, synced_at = now()
         where connection_id = ${route.connectionId}
           and ((${event.templateId}::text is not null and meta_template_id = ${event.templateId})
             or (${event.templateId}::text is null and name = ${event.name} and language = ${event.language}))
      `;
      return;
    }
    case "unsupported":
      return;
  }
}
