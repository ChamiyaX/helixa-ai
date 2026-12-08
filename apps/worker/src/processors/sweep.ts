/**
 * Periodic maintenance: re-queue work whose job was lost (e.g. Redis was
 * unavailable when it was enqueued), enforce the 24h sync deadline, expire
 * abandoned signups, destroy revoked tokens, and apply webhook retention.
 */
import { withTenant } from "../db";
import type { Deps } from "../deps";
import { changeConnectionState } from "./handlers";

export const WEBHOOK_RETENTION_DAYS = 30;

type DueRow = { kind: string; tenant_id: string | null; ref_id: string };

export async function sweep(deps: Deps): Promise<Record<string, number>> {
  const { sql, enqueue } = deps;
  const due = await sql<DueRow[]>`select kind, tenant_id, ref_id from app.worker_due_work()`;
  const counts: Record<string, number> = {};

  for (const item of due) {
    counts[item.kind] = (counts[item.kind] ?? 0) + 1;
    const tenantId = item.tenant_id;
    switch (item.kind) {
      case "webhook_event":
        await enqueue.add("webhook.process", { eventId: item.ref_id });
        break;
      case "outbound_message":
        if (tenantId) await enqueue.add("message.send", { tenantId, messageId: item.ref_id });
        break;
      case "sync_retry":
        if (tenantId) await enqueue.add("connection.sync", { tenantId, connectionId: item.ref_id });
        break;
      case "stale_signup":
        if (tenantId) {
          await withTenant(sql, tenantId, (tx) =>
            changeConnectionState(
              tx,
              { tenantId, connectionId: item.ref_id },
              { type: "signup_failed", reason: "SIGNUP_INCOMPLETE" },
            ),
          );
        }
        break;
      case "sync_deadline_missed":
        if (tenantId) {
          await withTenant(sql, tenantId, (tx) =>
            changeConnectionState(
              tx,
              { tenantId, connectionId: item.ref_id },
              { type: "sync_deadline_missed" },
            ),
          );
        }
        break;
      case "purge_credential":
        if (tenantId) {
          await withTenant(
            sql,
            tenantId,
            (tx) =>
              tx`update public.encrypted_credentials set ciphertext = null where id = ${item.ref_id} and revoked_at is not null`,
          );
        }
        break;
    }
  }

  // AI replies whose job was lost (deterministic job ids make re-adding safe).
  const ai = await sql<{ tenant_id: string; conversation_id: string; message_id: string }[]>`
    select tenant_id, conversation_id, message_id from app.ai_due_work()
  `;
  for (const item of ai) {
    counts.ai_reply = (counts.ai_reply ?? 0) + 1;
    await enqueue.add("ai.reply", {
      tenantId: item.tenant_id,
      conversationId: item.conversation_id,
      messageId: item.message_id,
    });
  }

  // Automation: customer messages whose automation job was lost, and due follow-ups.
  const automation = await sql<DueRow[]>`
    select kind, tenant_id, ref_id from app.automation_due_work()
  `;
  for (const item of automation) {
    if (!item.tenant_id) continue;
    counts[`automation_${item.kind}`] = (counts[`automation_${item.kind}`] ?? 0) + 1;
    if (item.kind === "inbound") {
      await enqueue.add("automation.inbound", { tenantId: item.tenant_id, messageId: item.ref_id });
    } else if (item.kind === "followup") {
      await enqueue.add("automation.followup", {
        tenantId: item.tenant_id,
        followUpId: item.ref_id,
      });
    }
  }

  // Order updates for customers waiting to be sent (stale ones are dropped there).
  const orderMessages = await sql<{ tenant_id: string; message_ref: string }[]>`
    select tenant_id, message_ref from app.order_messages_due()
  `;
  for (const m of orderMessages) {
    counts.order_customer_message = (counts.order_customer_message ?? 0) + 1;
    await enqueue.add("order.customer_message", { tenantId: m.tenant_id, id: m.message_ref });
  }

  // Knowledge base: lost or stuck indexing jobs, and Storage files left after deletes.
  const knowledge = await sql<(DueRow & { revision: number; attempts: number })[]>`
    select kind, tenant_id, ref_id, revision, attempts from app.knowledge_due_work()
  `;
  for (const item of knowledge) {
    counts[item.kind] = (counts[item.kind] ?? 0) + 1;
    if (!item.tenant_id) continue;
    if (item.kind === "knowledge_source") {
      await enqueue.add("knowledge.index", {
        tenantId: item.tenant_id,
        sourceId: item.ref_id,
        revision: item.revision,
        attempt: item.attempts,
      });
    } else if (item.kind === "knowledge_cleanup") {
      await enqueue.add("knowledge.cleanup", {
        tenantId: item.tenant_id,
        cleanupId: item.ref_id,
        attempt: item.attempts,
      });
    }
  }

  // Data exports whose build job was lost or needs another attempt.
  const exports = await sql<{ export_id: string; tenant_id: string; attempts: number }[]>`
    select export_id, tenant_id, attempts from app.exports_due() where kind = 'build'
  `;
  for (const e of exports) {
    counts.export_build = (counts.export_build ?? 0) + 1;
    await enqueue.add("export.build", {
      tenantId: e.tenant_id,
      exportId: e.export_id,
      attempt: e.attempts,
    });
  }

  // Owner notifications: expire stale ones, re-queue those whose job was lost.
  await sql`select app.owner_notifications_maintain()`;
  const notifications = await sql<
    { tenant_id: string; notification_id: string; attempt_count: number }[]
  >`select tenant_id, notification_id, attempt_count from app.owner_notifications_due()`;
  for (const n of notifications) {
    counts.owner_notification = (counts.owner_notification ?? 0) + 1;
    await enqueue.add("baileys.notify", {
      tenantId: n.tenant_id,
      notificationId: n.notification_id,
      attempt: n.attempt_count,
    });
  }

  const purged = await sql`
    delete from public.webhook_events
    where status in ('processed', 'ignored')
      and received_at < now() - make_interval(days => ${WEBHOOK_RETENTION_DAYS})
  `;
  counts.webhook_events_purged = purged.count;
  return counts;
}
