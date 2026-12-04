import { createHash } from "node:crypto";
import type postgres from "postgres";
import { splitWebhook, WebhookParseError } from "@helixa/meta/webhook";
import type { Deps } from "../deps";

export function sha256Hex(body: string): string {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

/**
 * Store a signature-verified webhook body as one row per change item, then
 * queue each new item for processing. Redelivered bodies hit the
 * (body_sha256, item_index) unique key and are skipped, which makes ingestion
 * idempotent across Meta's retries.
 */
export async function ingestWebhook(deps: Deps, body: string): Promise<string[]> {
  let items;
  try {
    items = splitWebhook(body);
  } catch (e) {
    if (e instanceof WebhookParseError) {
      deps.log.warn({ reason: e.message }, "webhook body could not be parsed; dropped");
      return [];
    }
    throw e;
  }
  if (items.length === 0) return [];

  const hash = sha256Hex(body);
  const inserted: string[] = [];
  for (const [index, item] of items.entries()) {
    const rows = await deps.sql<{ id: string }[]>`
      insert into public.webhook_events
        (body_sha256, item_index, field, account_id, phone_number_id, payload)
      values (
        ${hash}, ${index}, ${item.field.slice(0, 64)},
        ${item.accountId?.slice(0, 32) ?? null}, ${item.phoneNumberId?.slice(0, 32) ?? null},
        ${deps.sql.json(item.value as postgres.JSONValue)}
      )
      on conflict (body_sha256, item_index) do nothing
      returning id
    `;
    if (rows[0]) inserted.push(rows[0].id);
  }
  for (const eventId of inserted) await deps.enqueue.add("webhook.process", { eventId });
  deps.log.info({ items: items.length, inserted: inserted.length }, "webhook ingested");
  return inserted;
}
