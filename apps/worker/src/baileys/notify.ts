/**
 * Deliver one owner notification (human handover, verification code, test)
 * to the owner's verified personal number, over the workspace's own linked
 * WhatsApp Web session. No second session is ever opened.
 *
 * Rules:
 *   - one message per notification row (the row is claimed under a lock and
 *     its message ID is stored before sending);
 *   - only to the number the owner entered: a code goes to the pending number,
 *     everything else only to the verified one;
 *   - never to the business number itself;
 *   - the link's own sending caps apply (shared with customer messages);
 *   - if the link is not open yet the job is retried with backoff; once a send
 *     was attempted and not confirmed it is never resent automatically (the
 *     owner can retry from the notification log);
 *   - numbers, codes and message text are never logged.
 */
import {
  formatHandoverNotification,
  formatOrderNotification,
  formatTestNotification,
  formatVerificationNotification,
  jidForE164,
} from "@helixa/core/notifications";
import type { RateLimiter } from "@helixa/jobs/rate-limit";
import { withTenant, type Sql, type Tx } from "../db";
import { safeError } from "../deps";
import type { Logger } from "../logger";
import type { BaileysManager } from "./manager";
import { RetryLater } from "./send";

export type BaileysNotifyDeps = {
  sql: Sql;
  log: Logger;
  limiter: RateLimiter;
  manager: Pick<BaileysManager, "session">;
  perMinute: number;
  perDay: number;
  /** Public address of the dashboard, for the "open the conversation" link. */
  appUrl: string | null;
};

type Row = {
  id: string;
  status: string;
  event_type: string;
  conversation_id: string | null;
  recipient: string;
  payload: Record<string, unknown>;
  created_at: Date;
  // settings
  phone_e164: string | null;
  verified_at: Date | null;
  code_waiting: boolean;
  enabled: boolean;
  notify_customer_details: boolean;
  notify_conversation_summary: boolean;
  notify_last_customer_message: boolean;
  // workspace
  business_name: string;
  slug: string;
  timezone: string | null;
  service_state: string;
};

type Link = { id: string; status: string };
type Customer = { name: string | null; wa_id: string | null; last_text: string | null };
type OrderRow = {
  id: string;
  order_number: string;
  order_status: string;
  payment_status: string;
  payment_method: string;
  currency: string;
  subtotal: string;
  discount_total: string;
  delivery_fee: string;
  tax_total: string;
  grand_total: string;
  customer_snapshot: Record<string, unknown>;
  delivery_address_snapshot: Record<string, unknown>;
};
type OrderItemRow = {
  product_name_snapshot: string;
  variant_snapshot: string | null;
  quantity: number;
  unit_price: string;
};

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);

export async function sendOwnerNotification(
  deps: BaileysNotifyDeps,
  job: { tenantId: string; notificationId: string },
): Promise<string> {
  const { sql, log } = deps;
  const fail = async (code: string) => {
    await withTenant(
      sql,
      job.tenantId,
      (tx) => tx`update public.owner_notifications
                    set status = 'failed', last_error = ${code}, payload = payload - 'code'
                  where id = ${job.notificationId} and status in ('queued', 'sending')`,
    );
    return `failed:${code}`;
  };

  const loaded = await withTenant(sql, job.tenantId, async (tx) => {
    const [r] = await tx<Row[]>`
      select n.id, n.status, n.event_type, n.conversation_id, n.recipient, n.payload, n.created_at,
             s.phone_e164, s.verified_at, (s.verify_expires_at > now()) is true as code_waiting,
             coalesce(s.enabled, false) as enabled,
             coalesce(s.notify_customer_details, false) as notify_customer_details,
             coalesce(s.notify_conversation_summary, false) as notify_conversation_summary,
             coalesce(s.notify_last_customer_message, false) as notify_last_customer_message,
             t.name as business_name, t.slug, ts.timezone,
             app.service_state(n.tenant_id) as service_state
        from public.owner_notifications n
        join public.tenants t on t.id = n.tenant_id
        left join public.owner_notification_settings s on s.tenant_id = n.tenant_id
        left join public.tenant_settings ts on ts.tenant_id = n.tenant_id
       where n.id = ${job.notificationId}`;
    if (!r || r.status !== "queued") return null;
    const [link] = await tx<Link[]>`
      select id, status from public.whatsapp_connections
       where provider = 'baileys' and status <> 'disconnected'
       order by (status = 'connected') desc, updated_at desc limit 1`;
    let customer: Customer | null = null;
    if (r.conversation_id) {
      const [c] = await tx<Customer[]>`
        select coalesce(ct.app_contact_name, ct.profile_name) as name, ct.wa_id,
               (select m.body from public.messages m
                 where m.conversation_id = c.id and m.direction = 'inbound' and m.body is not null
                 order by m.created_at desc limit 1) as last_text
          from public.conversations c join public.contacts ct on ct.id = c.contact_id
         where c.id = ${r.conversation_id}`;
      customer = c ?? null;
    }
    const orderId = text(r.payload.order_id);
    let order: OrderRow | null = null;
    let items: OrderItemRow[] = [];
    if (orderId && /^[0-9a-f-]{36}$/i.test(orderId)) {
      const [o] = await tx<OrderRow[]>`
        select id, order_number, order_status, payment_status, payment_method, currency,
               subtotal::text, discount_total::text, delivery_fee::text, tax_total::text,
               grand_total::text, customer_snapshot, delivery_address_snapshot
          from public.orders where id = ${orderId}`;
      order = o ?? null;
      if (order) {
        items = await tx<OrderItemRow[]>`
          select product_name_snapshot, variant_snapshot, quantity, unit_price::text
            from public.order_items where order_id = ${order.id} order by position limit 31`;
      }
    }
    return { r, link: link ?? null, customer, order, items };
  });
  if (!loaded) return "skipped";
  const { r, link, customer, order, items } = loaded;
  const verification = r.event_type === "verification";

  if (r.service_state === "suspended") return fail("SUSPENDED");
  if (!r.phone_e164) return fail("NUMBER_REMOVED");
  if (r.phone_e164 !== r.recipient) return fail("NUMBER_CHANGED");
  if (verification) {
    if (!r.code_waiting || !text(r.payload.code)) return fail("EXPIRED");
  } else {
    if (!r.verified_at) return fail("NUMBER_CHANGED");
    if (!r.enabled && r.event_type !== "test") return fail("DISABLED");
  }
  const jid = jidForE164(r.recipient);
  if (!jid) return fail("INVALID_NUMBER");
  if (!link) return fail("NO_LINK");

  const session = deps.manager.session(link.id);
  if (!session?.open) throw new RetryLater("link not open");
  if (session.ownNumber && session.ownNumber === r.recipient.slice(1)) {
    return fail("SAME_AS_BUSINESS");
  }
  // First contact with a number: make sure it exists before sending a code to it.
  if (verification && (await session.isOnWhatsApp(r.recipient.slice(1))) === false) {
    return fail("NOT_ON_WHATSAPP");
  }

  const at = new Date(r.created_at);
  const zone = r.timezone ?? "UTC";
  let body: string;
  if (verification) {
    body = formatVerificationNotification(r.business_name, text(r.payload.code)!);
  } else if (r.event_type === "test") {
    body = formatTestNotification(r.business_name, at, zone);
  } else if (r.event_type === "human_handover" || r.event_type === "urgent") {
    const base = deps.appUrl?.replace(/\/+$/, "");
    body = formatHandoverNotification({
      urgent: r.event_type === "urgent",
      businessName: r.business_name,
      reason: text(r.payload.reason),
      at,
      timeZone: zone,
      conversationId: r.conversation_id,
      link: base && r.conversation_id ? `${base}/t/${r.slug}/inbox/${r.conversation_id}` : null,
      customer:
        r.notify_customer_details && customer
          ? { name: customer.name, number: customer.wa_id ? `+${customer.wa_id}` : null }
          : null,
      lastMessage: r.notify_last_customer_message ? (customer?.last_text ?? null) : null,
      summary: r.notify_conversation_summary ? text(r.payload.summary) : null,
    });
  } else if ((r.event_type === "order_created" || r.event_type === "order_status") && order) {
    // Every figure is read from the order row; nothing is recomputed here.
    const base = deps.appUrl?.replace(/\/+$/, "");
    const money = (v: string) => `${order.currency} ${v}`;
    const nonZero = (v: string) => (Number(v) > 0 ? money(v) : null);
    const address = [order.delivery_address_snapshot.line1, order.delivery_address_snapshot.line2]
      .concat(order.delivery_address_snapshot.city)
      .filter((p): p is string => typeof p === "string" && p.trim() !== "")
      .join(", ");
    body = formatOrderNotification({
      kind: r.event_type === "order_created" ? "created" : "status",
      businessName: r.business_name,
      orderId: order.order_number,
      at,
      timeZone: zone,
      link: base ? `${base}/t/${r.slug}/orders/${order.id}` : null,
      customer: r.notify_customer_details
        ? {
            name: text(order.customer_snapshot.name),
            number: text(order.customer_snapshot.phone),
          }
        : null,
      items: items.map((i) => ({
        name: i.variant_snapshot
          ? `${i.product_name_snapshot} (${i.variant_snapshot})`
          : i.product_name_snapshot,
        quantity: i.quantity,
        unitPrice: money(i.unit_price),
      })),
      subtotal: money(order.subtotal),
      discount: nonZero(order.discount_total),
      deliveryFee: money(order.delivery_fee),
      tax: nonZero(order.tax_total),
      total: money(order.grand_total),
      paymentMethod: order.payment_method === "cod" ? "Cash on delivery" : "Online payment",
      paymentStatus: order.payment_status.replace(/_/g, " "),
      deliveryAddress: r.notify_customer_details ? address || null : null,
      deliveryInstructions: r.notify_customer_details
        ? text(order.delivery_address_snapshot.instructions)
        : null,
      status: order.order_status.replace(/_/g, " "),
    });
  } else {
    return fail("NO_CONTENT");
  }

  const limit = await deps.limiter.hit([
    {
      rule: { bucket: "baileys:send:min", limit: deps.perMinute, windowSeconds: 60 },
      id: link.id,
    },
    {
      rule: { bucket: "baileys:send:day", limit: deps.perDay, windowSeconds: 86_400 },
      id: link.id,
    },
  ]);
  if (limit.degraded) throw new RetryLater("rate limiter unavailable");
  if (!limit.allowed) return fail("RATE_LIMITED");

  // Store the message ID first: a crash after this never sends twice, and the
  // echo of this message is recognised (it must not open a customer conversation).
  const messageId = session.newMessageId();
  const marked = await withTenant(sql, job.tenantId, async (tx) => {
    const rows = await tx`
      update public.owner_notifications
         set status = 'sending', provider_message_id = ${messageId}, connection_id = ${link.id},
             attempt_count = attempt_count + 1
       where id = ${r.id} and status = 'queued'
      returning id`;
    return rows.length === 1;
  });
  if (!marked) return "skipped";

  try {
    await session.send(jid, body, messageId);
  } catch (e) {
    log.warn({ notificationId: r.id, err: safeError(e) }, "owner notification send failed");
    return fail("DELIVERY_UNKNOWN");
  }
  await withTenant(
    sql,
    job.tenantId,
    (tx) => tx`update public.owner_notifications
                  set status = 'sent', sent_at = now(), last_error = null, payload = payload - 'code'
                where id = ${r.id} and status = 'sending'`,
  );
  return "sent";
}

/**
 * Messages that belong to the owner-notification channel, not to a customer:
 * the echo of a notification we sent, and anything the owner writes back from
 * the personal number. They must not create a customer conversation, an AI
 * reply or another handover. Returns the IDs to drop.
 */
export async function ownerChannelMessages(
  tx: Tx,
  events: {
    kind: string;
    waMessageId: string;
    peer: { waId: string | null; waLid: string | null };
  }[],
): Promise<Set<string>> {
  const drop = new Set<string>();
  if (events.length === 0) return drop;
  const [s] = await tx<
    { phone_e164: string | null; recipient_lid: string | null; verified: boolean }[]
  >`
    select phone_e164, recipient_lid, verified_at is not null as verified
      from public.owner_notification_settings limit 1`;
  const ids = events.filter((e) => e.kind === "echo").map((e) => e.waMessageId);
  const ours = ids.length
    ? await tx<{ provider_message_id: string }[]>`
        select provider_message_id from public.owner_notifications
         where provider_message_id = any(${ids})`
    : [];
  const sent = new Set(ours.map((o) => o.provider_message_id));
  const pn = s?.phone_e164 ? s.phone_e164.slice(1) : null;
  let lid = s?.recipient_lid ?? null;
  for (const e of events) {
    if (e.kind === "echo" && sent.has(e.waMessageId)) {
      drop.add(e.waMessageId);
      // WhatsApp may address the owner by LID from now on: remember it.
      if (pn && e.peer.waLid && e.peer.waLid !== lid && (!e.peer.waId || e.peer.waId === pn)) {
        lid = e.peer.waLid;
        await tx`update public.owner_notification_settings set recipient_lid = ${lid}`;
      }
      continue;
    }
    if (e.kind !== "inbound_message" && e.kind !== "echo") continue;
    // Only a VERIFIED number is treated as the owner: an unverified entry can
    // never hide a real customer's messages.
    if (!s?.verified) continue;
    if ((pn && e.peer.waId === pn) || (lid && e.peer.waLid === lid)) drop.add(e.waMessageId);
  }
  return drop;
}
