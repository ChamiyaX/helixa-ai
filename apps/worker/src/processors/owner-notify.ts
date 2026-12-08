/**
 * After a handover has been committed: queue delivery of the owner's personal
 * WhatsApp notification (the row was created by the database in the handover's
 * own transaction). Best-effort by design: this never throws, so a problem
 * here can never undo, fail or delay a handover. A lost job is re-queued by
 * the sweeper.
 */
import { withTenant } from "../db";
import { safeError, type Deps } from "../deps";

export async function queueOwnerNotifications(
  deps: Pick<Deps, "sql" | "enqueue" | "log">,
  tenantId: string,
  conversationId: string,
): Promise<number> {
  try {
    const rows = await withTenant(
      deps.sql,
      tenantId,
      (tx) => tx<{ id: string; attempt_count: number }[]>`
        select id, attempt_count from public.owner_notifications
         where conversation_id = ${conversationId} and status = 'queued'`,
    );
    for (const r of rows) {
      await deps.enqueue.add("baileys.notify", {
        tenantId,
        notificationId: r.id,
        attempt: r.attempt_count,
      });
    }
    return rows.length;
  } catch (e) {
    deps.log.warn({ tenantId, err: safeError(e) }, "owner notification enqueue failed");
    return 0;
  }
}
