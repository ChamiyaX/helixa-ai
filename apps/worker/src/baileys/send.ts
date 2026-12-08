/**
 * Send one queued outbound message over a Baileys link.
 *
 * Rules (stricter than the Cloud API path):
 *   - text only, plus the assistant's product photos (a picture of the
 *     workspace's own catalog with a caption written by the system); templates
 *     and follow-ups never go out over WhatsApp Web;
 *   - replies only: the customer must have written in the last 24 hours;
 *   - AI and automated messages only while the owner has automation on
 *     (STOP/START confirmations excepted), never to opted-out contacts;
 *   - per-link caps per minute and per day; over a cap the message fails with
 *     RATE_LIMITED (it is never delayed or spread out to look human);
 *   - a burst of send failures pauses automation on the link.
 * The message ID is stored before sending, so the echo of our own message is
 * recognised as a duplicate and never hands the conversation over.
 */
import { aiReplySuperseded } from "../processors/supersede";
import type { Redis } from "ioredis";
import type { RateLimiter } from "@helixa/jobs/rate-limit";
import { withTenant, type Sql } from "../db";
import { safeError } from "../deps";
import type { Logger } from "../logger";
import { downloadImage, productImageUrl, type DownloadedImage, type MessageMedia } from "../media";
import { recipientJid } from "./mapping";
import type { BaileysManager } from "./manager";

export type BaileysSendDeps = {
  sql: Sql;
  redis: Redis;
  log: Logger;
  limiter: RateLimiter;
  manager: Pick<BaileysManager, "session">;
  perMinute: number;
  perDay: number;
  errorSpike: number;
  /** Supabase API address (product pictures are read from its public bucket). */
  storageUrl?: string;
  /** Injected for tests. */
  fetchImage?: (url: string) => Promise<DownloadedImage>;
};

type Row = {
  id: string;
  status: string;
  body: string | null;
  source: string;
  type: string;
  purpose: string | null;
  template: unknown;
  media: MessageMedia;
  wa_message_id: string | null;
  conversation_version: number | null;
  control_mode: string;
  ai_assist: boolean;
  agent_after: boolean | null;
  current_version: number;
  last_inbound_at: Date | null;
  connection_id: string;
  provider: string;
  connection_status: string;
  automation_enabled: boolean;
  wa_id: string | null;
  wa_lid: string | null;
  opted_out_at: Date | null;
  service_state: string;
};

/** Thrown to let the queue retry later (the link is reconnecting, Redis is degraded). */
export class RetryLater extends Error {
  override name = "RetryLater";
}

const CONFIRMATIONS = new Set(["opt_out_confirmation", "opt_in_confirmation"]);
const DAY_MS = 24 * 60 * 60 * 1000;

export async function sendBaileysMessage(
  deps: BaileysSendDeps,
  job: { tenantId: string; messageId: string },
): Promise<string> {
  const { sql, log } = deps;
  const fail = async (code: string, title: string) => {
    await withTenant(
      sql,
      job.tenantId,
      (tx) => tx`update public.messages set status = 'failed', error_code = ${code},
                   error_title = ${title.slice(0, 200)}
                 where id = ${job.messageId} and status in ('pending', 'sending')`,
    );
    return `failed:${code}`;
  };

  const claimed = await withTenant(sql, job.tenantId, async (tx) => {
    const [r] = await tx<Row[]>`
      select m.id, m.status, m.body, m.source, m.type, m.purpose, m.template, m.media, m.wa_message_id,
             m.conversation_version, c.control_mode, c.version as current_version, c.last_inbound_at,
             m.ai_assist, (m.ai_assist and app.last_agent_activity(c.id) > m.created_at) as agent_after,
             w.id as connection_id, w.provider, w.status as connection_status, w.automation_enabled,
             ct.wa_id, ct.wa_lid, ct.opted_out_at, app.service_state(m.tenant_id) as service_state
        from public.messages m
        join public.conversations c on c.id = m.conversation_id
        join public.whatsapp_connections w on w.id = c.connection_id
        join public.contacts ct on ct.id = c.contact_id
       where m.id = ${job.messageId} and m.direction = 'outbound'
       for update of m for share of c`;
    if (!r || r.status !== "pending" || r.provider !== "baileys") return null;
    return r;
  });
  if (!claimed) return "skipped";
  const r = claimed;

  if (r.service_state === "suspended")
    return fail("SUSPENDED", "Not sent: this workspace is suspended.");
  if (r.service_state !== "active" && r.source !== "agent" && !CONFIRMATIONS.has(r.purpose ?? "")) {
    return fail("SERVICE_PAUSED", "Not sent: the subscription is not active.");
  }
  if (r.connection_status !== "connected")
    return fail("NOT_CONNECTED", "WhatsApp is not connected.");
  // The one non-text message allowed here: a product photo the assistant attached to its reply.
  const photo = r.type === "image" && r.source === "ai" && !r.purpose;
  if ((r.type !== "text" && !photo) || r.template || !r.body || r.purpose === "follow_up") {
    return fail(
      "UNSUPPORTED_ON_WHATSAPP_WEB",
      "Not sent: only text replies and product photos are sent over the unofficial WhatsApp Web connection.",
    );
  }
  const imageUrl = photo ? productImageUrl(deps.storageUrl, job.tenantId, r.media) : null;
  if (photo && !imageUrl) {
    return fail("BAD_MEDIA", "Not sent: the picture for this message is not available.");
  }
  if (r.source !== "agent" && !CONFIRMATIONS.has(r.purpose ?? "") && !r.automation_enabled) {
    return fail("AUTOMATION_OFF", "Not sent: automation is off for the unofficial connection.");
  }
  if (r.source === "ai" && aiReplySuperseded(r)) {
    return fail("SUPERSEDED", "Not sent: a team member took over this conversation.");
  }
  if (r.opted_out_at && r.purpose !== "opt_out_confirmation") {
    return fail("OPTED_OUT", "This contact has opted out.");
  }
  if (!r.last_inbound_at || Date.now() - new Date(r.last_inbound_at).getTime() > DAY_MS) {
    return fail(
      "WINDOW_CLOSED",
      "Not sent: over WhatsApp Web, Helixa only replies within 24 hours of the customer's last message.",
    );
  }
  const jid = recipientJid(r);
  if (!jid) return fail("NO_RECIPIENT", "Not sent: the customer's WhatsApp address is unknown.");

  const session = deps.manager.session(r.connection_id);
  if (!session?.open) throw new RetryLater("link not open");

  // Fetch the picture before anything is counted or marked: a missing picture
  // fails this message only, and never counts against the link.
  let image: DownloadedImage | null = null;
  if (imageUrl) {
    try {
      image = await (deps.fetchImage ?? downloadImage)(imageUrl);
    } catch (e) {
      log.warn({ messageId: job.messageId, err: safeError(e) }, "product picture unavailable");
      return fail("BAD_MEDIA", "Not sent: the picture for this message could not be read.");
    }
  }

  const limit = await deps.limiter.hit([
    {
      rule: { bucket: "baileys:send:min", limit: deps.perMinute, windowSeconds: 60 },
      id: r.connection_id,
    },
    {
      rule: { bucket: "baileys:send:day", limit: deps.perDay, windowSeconds: 86_400 },
      id: r.connection_id,
    },
  ]);
  if (limit.degraded) throw new RetryLater("rate limiter unavailable");
  if (!limit.allowed) {
    return fail(
      "RATE_LIMITED",
      "Not sent: the unofficial connection's sending limit was reached. Try again later.",
    );
  }

  // Record the ID before sending: a crash after this point never double-sends
  // under a new ID, and the echo of this message is a known duplicate.
  const messageId = session.newMessageId();
  const marked = await withTenant(sql, job.tenantId, async (tx) => {
    const rows = await tx`
      update public.messages set status = 'sending', wa_message_id = ${messageId}, attempts = attempts + 1
       where id = ${r.id} and status = 'pending'
      returning id`;
    return rows.length === 1;
  });
  if (!marked) return "skipped";

  const sendStarted = Date.now();
  try {
    if (image) await session.sendImage(jid, image, r.body, messageId);
    else await session.send(jid, r.body, messageId);
  } catch (e) {
    log.warn({ connectionId: r.connection_id, err: safeError(e) }, "baileys send failed");
    await countFailure(deps, job.tenantId, r.connection_id);
    // Ambiguous: the message may or may not have reached WhatsApp. Never resent.
    return fail(
      "DELIVERY_UNKNOWN",
      "WhatsApp Web did not confirm this message. Check before resending.",
    );
  }
  const sendMs = Date.now() - sendStarted;
  await withTenant(sql, job.tenantId, async (tx) => {
    await tx`update public.messages set status = 'sent' where id = ${r.id} and status = 'sending'`;
    // The assistant's reply (or its hand-over notice): keep how long the send
    // took and the end-to-end time.
    if (r.source === "ai" || r.source === "system")
      await tx`select app.ai_reply_sent(${r.id}, ${sendMs})`;
  });
  log.info(
    { messageId: job.messageId, channel: "baileys", source: r.source, whatsapp_send_ms: sendMs },
    "message sent",
  );
  return "sent";
}

/** Count a failure; at the threshold within 10 minutes, pause automation on the link. */
async function countFailure(deps: BaileysSendDeps, tenantId: string, connectionId: string) {
  try {
    const key = `baileys:errors:${connectionId}`;
    const n = await deps.redis.incr(key);
    if (n === 1) await deps.redis.expire(key, 600);
    if (n < deps.errorSpike) return;
    const paused = await withTenant(deps.sql, tenantId, async (tx) => {
      const [p] = await tx<{ paused: boolean }[]>`
        select app.baileys_pause_automation(${connectionId}, 'ERROR_SPIKE') as paused`;
      return p?.paused ?? false;
    });
    if (paused) deps.log.warn({ connectionId, failures: n }, "baileys automation auto-paused");
  } catch (e) {
    deps.log.warn({ connectionId, err: safeError(e) }, "baileys failure count unavailable");
  }
}
