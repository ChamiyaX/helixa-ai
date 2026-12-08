import { normalizeItem } from "@helixa/meta/webhook";
import { withTenant } from "../db";
import { safeError, type Deps } from "../deps";
import { applyEvent, type InboundTrigger } from "./handlers";

type EventRow = {
  id: string;
  field: string;
  account_id: string | null;
  phone_number_id: string | null;
  payload: Record<string, unknown>;
  status: string;
};

type RouteRow = { tenant_id: string; connection_id: string; status: string; is_mock: boolean };

/**
 * Route one stored webhook item to its tenant and apply it.
 * Unknown numbers are recorded as `ignored` (never guessed); failures are
 * recorded and rethrown so the queue retries with backoff.
 */
export async function processEvent(
  deps: Deps,
  eventId: string,
): Promise<"processed" | "ignored" | "skipped"> {
  const { sql } = deps;
  const [ev] = await sql<EventRow[]>`
    select id, field, account_id, phone_number_id, payload, status
    from public.webhook_events where id = ${eventId}
  `;
  if (!ev || ev.status === "processed" || ev.status === "ignored") return "skipped";

  const ignore = async (reason: string, route?: RouteRow) => {
    await sql`
      update public.webhook_events
      set status = 'ignored', last_error = ${reason}, processed_at = now(), attempts = attempts + 1,
          tenant_id = ${route?.tenant_id ?? null}, connection_id = ${route?.connection_id ?? null}
      where id = ${ev.id}
    `;
    return "ignored" as const;
  };

  const [route] = await sql<RouteRow[]>`
    select tenant_id, connection_id, status, is_mock
    from app.route_whatsapp(${ev.phone_number_id}, ${ev.account_id})
  `;
  if (!route) return ignore("NO_CONNECTION");
  if (route.is_mock !== deps.mock) return ignore("MOCK_MISMATCH", route);
  if (route.status === "disconnected" && ev.field !== "account_update") {
    return ignore("CONNECTION_DISCONNECTED", route);
  }

  const inbound: InboundTrigger[] = [];
  try {
    await withTenant(
      sql,
      route.tenant_id,
      async (tx) => {
        const r = { tenantId: route.tenant_id, connectionId: route.connection_id };
        for (const event of normalizeItem({ field: ev.field, value: ev.payload })) {
          if (event.kind === "unsupported") {
            deps.log.info(
              { field: event.field, detail: event.detail, eventId },
              "unsupported webhook item",
            );
          }
          await applyEvent(tx, r, event, inbound);
        }
        // Two independent rows: sent together (one round trip while the tenant lock is held).
        await Promise.all([
          tx`
          update public.whatsapp_connections set last_webhook_at = now() where id = ${route.connection_id}
        `,
          // Same transaction as the effects: processed means applied.
          tx`
          update public.webhook_events
          set status = 'processed', processed_at = now(), attempts = attempts + 1, last_error = null,
              tenant_id = ${route.tenant_id}, connection_id = ${route.connection_id}
          where id = ${ev.id}
        `,
        ]);
      },
      { lock: true },
    );
  } catch (e) {
    await sql`
      update public.webhook_events
      set status = 'failed', attempts = attempts + 1, last_error = ${safeError(e)},
          tenant_id = ${route.tenant_id}, connection_id = ${route.connection_id}
      where id = ${ev.id}
    `;
    throw e;
  }

  // After commit: automation runs first (opt-out, leads, keywords, hours) and
  // decides whether the AI may answer. A lost enqueue is picked up by the sweeper
  // (app.automation_due_work).
  for (const t of inbound) {
    await deps.enqueue
      .add("automation.inbound", { tenantId: route.tenant_id, messageId: t.messageId })
      .catch((e: unknown) =>
        deps.log.warn({ err: safeError(e) }, "automation.inbound enqueue failed"),
      );
  }
  return "processed";
}
