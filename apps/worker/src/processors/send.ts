/**
 * Send one queued outbound message (text, an approved template, or a product
 * photo with its caption) through the Cloud API.
 *
 * Delivery safety: the message is marked `sending` (committed) before the API
 * call. Only failures where Meta definitely did not accept the request
 * (rate limits, 5xx, connection refused) put it back to `pending` for a retry.
 * An ambiguous failure (timeout) is marked failed with DELIVERY_UNKNOWN rather
 * than risking a duplicate message to the customer.
 */
import { aiReplySuperseded } from "./supersede";
import { decrypt } from "@helixa/crypto";
import { GraphApiError } from "@helixa/meta/graph";
import { STATUS_RANK } from "@helixa/meta/webhook";
import { withTenant } from "../db";
import { safeError, tokenContext, type Deps } from "../deps";
import { productImageUrl, type MessageMedia } from "../media";
import { applyStatus, changeConnectionState } from "./handlers";

type SendRow = {
  id: string;
  status: string;
  body: string | null;
  source: string;
  type: string;
  purpose: string | null;
  template: { name?: unknown; language?: unknown; params?: unknown } | null;
  media: MessageMedia;
  conversation_version: number | null;
  control_mode: string;
  ai_assist: boolean;
  agent_after: boolean | null;
  current_version: number;
  conversation_id: string;
  connection_id: string;
  connection_status: string;
  is_mock: boolean;
  provider: string;
  phone_number_id: string;
  wa_id: string | null;
  opted_out_at: Date | null;
  service_state: string;
  ciphertext: string | null;
};

export async function sendMessage(
  deps: Deps,
  job: { tenantId: string; messageId: string },
  attempt: { final: boolean },
): Promise<string> {
  const { sql, graph, keyring, log } = deps;

  const fail = (code: string, title: string) =>
    withTenant(
      sql,
      job.tenantId,
      (tx) =>
        tx`update public.messages set status = 'failed', error_code = ${code}, error_title = ${title.slice(0, 200)}
         where id = ${job.messageId}`,
    ).then(() => `failed:${code}`);

  // Claim the message (one transaction; the provider is read with it).
  const row = await withTenant(sql, job.tenantId, async (tx) => {
    const [r] = await tx<SendRow[]>`
      select m.id, m.status, m.body, m.source, m.type, m.purpose, m.template, m.media, m.conversation_version, m.conversation_id, c.connection_id,
             c.control_mode, c.version as current_version,
             m.ai_assist, (m.ai_assist and app.last_agent_activity(c.id) > m.created_at) as agent_after,
             w.status as connection_status, w.is_mock, w.phone_number_id, w.provider,
             ct.wa_id, ct.opted_out_at, app.service_state(m.tenant_id) as service_state,
             (select k.ciphertext from public.encrypted_credentials k
               where k.connection_id = w.id and k.kind = 'meta_business_token' and k.revoked_at is null
               order by k.created_at desc limit 1) as ciphertext
      from public.messages m
      join public.conversations c on c.id = m.conversation_id
      join public.whatsapp_connections w on w.id = c.connection_id
      join public.contacts ct on ct.id = c.contact_id
      where m.id = ${job.messageId} and m.direction = 'outbound'
      for update of m for share of c
    `;
    // The optional WhatsApp Web (Baileys) provider sends from its own service.
    // Its messages never reach the Cloud API path below and are not claimed here.
    if (r?.provider === "baileys") return "baileys" as const;
    if (!r || r.status !== "pending") return null;
    // An AI reply goes out only if no human took over since it was generated.
    // The share lock serialises this check with take-over/resume (which lock the
    // conversation for update), so a take-over that commits first always wins.
    if (r.source === "ai" && aiReplySuperseded(r)) {
      await tx`update public.messages set status = 'failed', error_code = 'SUPERSEDED',
               error_title = 'Not sent: a team member took over this conversation.' where id = ${r.id}`;
      return "superseded" as const;
    }
    await tx`update public.messages set status = 'sending', attempts = attempts + 1 where id = ${r.id}`;
    return r;
  });
  if (row === "baileys") {
    await deps.enqueue.add("baileys.send", job);
    return "routed:baileys";
  }
  if (!row) return "skipped";
  if (row === "superseded") return "failed:SUPERSEDED";

  if (row.service_state === "suspended")
    return fail("SUSPENDED", "Not sent: this workspace is suspended.");
  if (
    row.service_state !== "active" &&
    row.source !== "agent" &&
    row.purpose !== "opt_out_confirmation" &&
    row.purpose !== "opt_in_confirmation"
  ) {
    return fail("SERVICE_PAUSED", "Not sent: the subscription is not active.");
  }
  if (row.connection_status !== "connected")
    return fail("NOT_CONNECTED", "WhatsApp is not connected.");
  if (row.is_mock !== deps.mock)
    return fail("MOCK_MISMATCH", "Mock connection in a non-mock worker.");
  // Never message an opted-out contact — except the one confirmation of their STOP.
  if (row.opted_out_at && row.purpose !== "opt_out_confirmation") {
    return fail("OPTED_OUT", "This contact has opted out.");
  }
  if (!row.wa_id) {
    return fail(
      "NO_PHONE",
      "This contact has no phone number. Replying by business-scoped user ID is not supported yet.",
    );
  }
  if (!row.ciphertext || !row.body)
    return fail("NO_TOKEN", "WhatsApp access is missing. Reconnect WhatsApp.");

  let token: string;
  try {
    token = decrypt(keyring, row.ciphertext, tokenContext(job.tenantId, row.connection_id));
  } catch {
    return fail("NO_TOKEN", "WhatsApp access could not be read. Reconnect WhatsApp.");
  }

  // A product photo: only a picture of this workspace's own product folder.
  const imageLink =
    row.type === "image" ? productImageUrl(deps.storageUrl, job.tenantId, row.media) : null;
  if (row.type === "image" && !imageLink) {
    return fail("BAD_MEDIA", "Not sent: the picture for this message is not available.");
  }

  try {
    const sendStarted = Date.now();
    const tpl = row.type === "template" ? row.template : null;
    if (row.type === "template" && !isTemplate(tpl)) {
      return fail("BAD_TEMPLATE", "Template details are missing.");
    }
    const { waMessageId } = isTemplate(tpl)
      ? await graph.sendTemplate(token, row.phone_number_id, {
          to: row.wa_id,
          name: tpl.name,
          language: tpl.language,
          params: tpl.params,
        })
      : imageLink
        ? await graph.sendImage(token, row.phone_number_id, {
            to: row.wa_id,
            link: imageLink,
            caption: row.body,
          })
        : await graph.sendText(token, row.phone_number_id, { to: row.wa_id, body: row.body });
    const sendMs = Date.now() - sendStarted;
    await withTenant(
      sql,
      job.tenantId,
      async (tx) => {
        await tx`
          update public.messages set wa_message_id = ${waMessageId}, status = 'sent', error_code = null, error_title = null
          where id = ${row.id}
        `;
        // The assistant's reply (or its hand-over notice): keep how long the send
        // took and the end-to-end time.
        if (row.source === "ai" || row.source === "system")
          await tx`select app.ai_reply_sent(${row.id}, ${sendMs})`;
        // Status webhooks may have arrived before we knew the wamid: apply the best one.
        const events = await tx<
          {
            status: string;
            occurred_at: Date;
            error_code: string | null;
            error_title: string | null;
          }[]
        >`
          select status, occurred_at, error_code, error_title from public.message_status_events
          where tenant_id = ${job.tenantId} and wa_message_id = ${waMessageId}
        `;
        events.sort((a, b) => (STATUS_RANK[b.status] ?? 0) - (STATUS_RANK[a.status] ?? 0));
        for (const e of events) {
          await applyStatus(tx, job.tenantId, {
            waMessageId,
            status: e.status,
            occurredAt: e.occurred_at,
            error: e.error_code ? { code: e.error_code, title: e.error_title ?? "" } : null,
          });
        }
      },
      { lock: true },
    );
    log.info(
      { messageId: job.messageId, channel: "meta", source: row.source, whatsapp_send_ms: sendMs },
      "message sent",
    );
    return "sent";
  } catch (e) {
    if (!(e instanceof GraphApiError)) {
      log.error({ messageId: job.messageId, err: safeError(e) }, "send failed unexpectedly");
      return fail(
        "DELIVERY_UNKNOWN",
        "We could not confirm this message was sent. Check WhatsApp before resending.",
      );
    }
    log.warn({ messageId: job.messageId, kind: e.kind, code: e.code }, "send failed");
    if (e.kind === "auth") {
      await withTenant(sql, job.tenantId, (tx) =>
        changeConnectionState(
          tx,
          { tenantId: job.tenantId, connectionId: row.connection_id },
          { type: "token_invalid" },
        ),
      );
      return fail(
        e.code ?? "TOKEN_INVALID",
        "WhatsApp access was revoked or expired. Reconnect WhatsApp.",
      );
    }
    if (e.retryable && !attempt.final) {
      // Meta did not accept the request: safe to try again later.
      await withTenant(
        sql,
        job.tenantId,
        (tx) => tx`update public.messages set status = 'pending' where id = ${row.id}`,
      );
      throw e;
    }
    if (e.kind === "ambiguous") {
      return fail(
        "DELIVERY_UNKNOWN",
        "We could not confirm this message was sent. Check WhatsApp before resending.",
      );
    }
    return fail(e.code ?? e.kind.toUpperCase(), e.title);
  }
}

function isTemplate(
  t: SendRow["template"],
): t is { name: string; language: string; params: string[] } {
  return (
    !!t &&
    typeof t.name === "string" &&
    typeof t.language === "string" &&
    Array.isArray(t.params) &&
    t.params.every((p) => typeof p === "string")
  );
}
