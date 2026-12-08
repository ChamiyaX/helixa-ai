/**
 * `order.customer_message`: tell a customer, in the WhatsApp conversation
 * their order was placed in, that staff confirmed, shipped, delivered or
 * cancelled it.
 *
 * The worker only chooses the language and builds the fixed wording.
 * app.claim_order_message() decides whether it may be sent (switch on, service
 * active, connected, not opted out, automation allowed on a Baileys
 * connection, inside the 24-hour window, order still at that step) and, if so,
 * creates an ordinary pending message that the normal sender delivers. A
 * message that may not be sent is skipped for good.
 */
import {
  formatOrderUpdate,
  ORDER_UPDATE_STATUSES,
  type OrderUpdateStatus,
} from "@helixa/ai/orders";
import type { Language } from "@helixa/ai/language";
import type { JobMap } from "@helixa/jobs";
import { withTenant } from "../db";
import type { Deps } from "../deps";

const LANGUAGES: readonly Language[] = ["en", "si", "singlish"];

type Row = {
  status: string;
  order_number: string;
  language: string | null;
  default_language: string | null;
};

export async function sendOrderCustomerMessage(
  deps: Deps,
  job: JobMap["order.customer_message"],
): Promise<string> {
  const result = await withTenant(deps.sql, job.tenantId, async (tx) => {
    // The language the assistant last used with this customer, else the
    // workspace default, else English.
    const [row] = await tx<Row[]>`
      select m.status, o.order_number,
             (select u.language from public.ai_usage_records u
               where u.conversation_id = o.conversation_id and u.language is not null
               order by u.created_at desc limit 1) as language,
             (select s.default_language from public.tenant_settings s
               where s.tenant_id = m.tenant_id) as default_language
        from public.order_customer_messages m
        join public.orders o on o.id = m.order_id and o.tenant_id = m.tenant_id
       where m.id = ${job.id} and m.state = 'queued'
    `;
    if (!row) return { outcome: "noop", message_id: null };
    const status = (ORDER_UPDATE_STATUSES as readonly string[]).includes(row.status)
      ? (row.status as OrderUpdateStatus)
      : null;
    const language =
      LANGUAGES.find((l) => l === row.language) ??
      LANGUAGES.find((l) => l === row.default_language) ??
      "en";
    // An unknown step sends an empty text, which the database skips.
    const body = status ? formatOrderUpdate(language, status, row.order_number) : "";
    const [r] = await tx<{ outcome: string; message_id: string | null }[]>`
      select outcome, message_id from app.claim_order_message(${job.id}, ${body})
    `;
    return r ?? { outcome: "noop", message_id: null };
  });
  if (result.message_id) {
    await deps.enqueue.add("message.send", {
      tenantId: job.tenantId,
      messageId: result.message_id,
    });
  }
  return result.outcome;
}
