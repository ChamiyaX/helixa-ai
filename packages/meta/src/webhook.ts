/**
 * WhatsApp webhook parsing and normalization.
 *
 * Shapes follow Meta's webhook reference pages for `messages`,
 * `smb_message_echoes`, `history`, `smb_app_state_sync` and `account_update`
 * (checked 2026-12-04, see docs/meta-coexistence-research.md). Parsing is
 * deliberately lenient: unknown fields are ignored, unknown event types are
 * reported as `unsupported` rather than failing the whole delivery.
 *
 * Identity: users are keyed by business-scoped user ID (BSUID, `user_id` /
 * `from_user_id`). Phone numbers (`wa_id` / `from`) may be absent.
 */
import { z } from "zod";

export const SUBSCRIBED_FIELDS = [
  "messages",
  "smb_message_echoes",
  "history",
  "smb_app_state_sync",
  "account_update",
  // Phase 7: marketing stop/resume from the customer, and template review results.
  "user_preferences",
  "message_template_status_update",
] as const;
export type SubscribedField = (typeof SUBSCRIBED_FIELDS)[number];

/** One `entry[].changes[]` item, the unit we store and process. */
export type WebhookItem = {
  field: string;
  /** entry[].id — the business's Messaging account (WABA) ID. */
  accountId: string | null;
  phoneNumberId: string | null;
  value: Record<string, unknown>;
};

export class WebhookParseError extends Error {
  override name = "WebhookParseError";
}

const looseObject = z.record(z.string(), z.unknown());

const envelopeSchema = z.object({
  object: z.string().optional(),
  entry: z
    .array(
      z.object({
        id: z.union([z.string(), z.number()]).optional(),
        changes: z.array(z.object({ field: z.string(), value: looseObject })).default([]),
      }),
    )
    .optional(),
  // The history "declined" error arrives without the entry/changes wrapper.
  messaging_product: z.string().optional(),
  metadata: looseObject.optional(),
  history: z.array(z.unknown()).optional(),
});

function str(v: unknown): string | null {
  if (typeof v === "string" && v.length > 0) return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

function phoneNumberIdOf(value: Record<string, unknown>): string | null {
  const metadata = value.metadata as Record<string, unknown> | undefined;
  return str(metadata?.phone_number_id);
}

/** Split a raw webhook body into per-change items. Throws WebhookParseError on non-JSON. */
export function splitWebhook(rawBody: string): WebhookItem[] {
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    throw new WebhookParseError("Body is not valid JSON.");
  }
  const parsed = envelopeSchema.safeParse(json);
  if (!parsed.success) throw new WebhookParseError("Unrecognised webhook envelope.");
  const body = parsed.data;

  if (body.entry) {
    return body.entry.flatMap((entry) =>
      entry.changes.map((change) => ({
        field: change.field,
        accountId: str(entry.id),
        phoneNumberId: phoneNumberIdOf(change.value),
        value: change.value,
      })),
    );
  }
  if (body.history && body.metadata) {
    const value = { metadata: body.metadata, history: body.history };
    return [{ field: "history", accountId: null, phoneNumberId: phoneNumberIdOf(value), value }];
  }
  return [];
}

// ---------------------------------------------------------------------------
// Normalized events
// ---------------------------------------------------------------------------

export type UserRef = {
  bsuid: string | null;
  waId: string | null;
  name: string | null;
  username: string | null;
};

export type MessageContent = { type: string; text: string | null };

export type NormalizedEvent =
  | {
      kind: "inbound_message";
      waMessageId: string;
      from: UserRef;
      timestamp: Date;
      content: MessageContent;
    }
  | {
      kind: "status";
      waMessageId: string;
      status: "sent" | "delivered" | "read" | "failed";
      recipient: UserRef;
      timestamp: Date;
      error: { code: string; title: string } | null;
    }
  | {
      kind: "echo";
      waMessageId: string;
      to: UserRef;
      timestamp: Date;
      content: MessageContent;
    }
  | {
      kind: "history_chunk";
      phase: number | null;
      chunkOrder: number | null;
      progress: number | null;
      messages: {
        waMessageId: string;
        fromBusiness: boolean;
        contact: UserRef;
        timestamp: Date;
        content: MessageContent;
        historyStatus: string | null;
      }[];
    }
  | { kind: "history_declined"; code: string }
  | {
      kind: "contact_sync";
      action: "add" | "remove";
      contact: UserRef;
      timestamp: Date | null;
    }
  | {
      kind: "account_update";
      event: string;
      reason: string | null;
      initiatedBy: string | null;
    }
  | {
      kind: "marketing_preference";
      user: UserRef;
      stopped: boolean;
      timestamp: Date | null;
    }
  | {
      kind: "template_status";
      templateId: string | null;
      name: string | null;
      language: string | null;
      status: string;
      reason: string | null;
    }
  | { kind: "unsupported"; field: string; detail: string };

const MAX_TEXT = 4096;

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function toDate(v: unknown): Date | null {
  const n = Number(str(v));
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(n * 1000);
}

/** Text for text messages; a short placeholder (plus caption) for everything else. */
export function contentOf(message: Record<string, unknown>): MessageContent {
  const type = str(message.type) ?? "unknown";
  const typed = obj(message[type]);
  let text: string | null = null;
  if (type === "text") text = str(typed.body);
  else if (type === "button") text = str(typed.text);
  else if (type === "interactive") {
    text = str(obj(typed.button_reply).title) ?? str(obj(typed.list_reply).title);
  } else if (type === "reaction") text = str(typed.emoji);
  else text = str(typed.caption);
  return { type, text: text ? text.slice(0, MAX_TEXT) : null };
}

function contactsByKey(value: Record<string, unknown>) {
  const map = new Map<string, UserRef>();
  for (const c of arr(value.contacts).map(obj)) {
    const ref: UserRef = {
      bsuid: str(c.user_id),
      waId: str(c.wa_id),
      name: str(obj(c.profile).name),
      username: str(obj(c.profile).username),
    };
    if (ref.bsuid) map.set(`b:${ref.bsuid}`, ref);
    if (ref.waId) map.set(`w:${ref.waId}`, ref);
  }
  return map;
}

function lookup(map: Map<string, UserRef>, bsuid: string | null, waId: string | null): UserRef {
  const found = (bsuid && map.get(`b:${bsuid}`)) || (waId && map.get(`w:${waId}`)) || undefined;
  return {
    bsuid: bsuid ?? found?.bsuid ?? null,
    waId: waId ?? found?.waId ?? null,
    name: found?.name ?? null,
    username: found?.username ?? null,
  };
}

function hasIdentity(u: UserRef): boolean {
  return Boolean(u.bsuid || u.waId);
}

const STATUSES = new Set(["sent", "delivered", "read", "failed"]);

function normalizeMessages(value: Record<string, unknown>): NormalizedEvent[] {
  const contacts = contactsByKey(value);
  const events: NormalizedEvent[] = [];
  for (const m of arr(value.messages).map(obj)) {
    const id = str(m.id);
    const timestamp = toDate(m.timestamp);
    const from = lookup(contacts, str(m.from_user_id), str(m.from));
    if (!id || !timestamp || !hasIdentity(from)) {
      events.push({ kind: "unsupported", field: "messages", detail: "message missing id/from" });
      continue;
    }
    events.push({
      kind: "inbound_message",
      waMessageId: id,
      from,
      timestamp,
      content: contentOf(m),
    });
  }
  for (const s of arr(value.statuses).map(obj)) {
    const id = str(s.id);
    const status = str(s.status);
    const timestamp = toDate(s.timestamp);
    if (!id || !status || !STATUSES.has(status) || !timestamp) {
      events.push({ kind: "unsupported", field: "messages", detail: `status ${status ?? "?"}` });
      continue;
    }
    const err = obj(arr(s.errors)[0]);
    events.push({
      kind: "status",
      waMessageId: id,
      status: status as "sent" | "delivered" | "read" | "failed",
      recipient: lookup(contacts, str(s.recipient_user_id), str(s.recipient_id)),
      timestamp,
      error:
        status === "failed" || Object.keys(err).length > 0
          ? {
              code: str(err.code) ?? "unknown",
              title: (str(err.title) ?? str(err.message) ?? "Message failed").slice(0, 200),
            }
          : null,
    });
  }
  return events;
}

function normalizeEchoes(value: Record<string, unknown>): NormalizedEvent[] {
  const contacts = contactsByKey(value);
  return arr(value.message_echoes)
    .map(obj)
    .map((m): NormalizedEvent => {
      const id = str(m.id);
      const timestamp = toDate(m.timestamp);
      const to = lookup(contacts, str(m.to_user_id), str(m.to));
      if (!id || !timestamp || !hasIdentity(to)) {
        return { kind: "unsupported", field: "smb_message_echoes", detail: "echo missing id/to" };
      }
      return { kind: "echo", waMessageId: id, to, timestamp, content: contentOf(m) };
    });
}

function normalizeHistory(value: Record<string, unknown>): NormalizedEvent[] {
  const events: NormalizedEvent[] = [];
  for (const chunk of arr(value.history).map(obj)) {
    const errors = arr(chunk.errors).map(obj);
    if (errors.length > 0) {
      events.push({ kind: "history_declined", code: str(errors[0]!.code) ?? "unknown" });
      continue;
    }
    const meta = obj(chunk.metadata);
    const messages: Extract<NormalizedEvent, { kind: "history_chunk" }>["messages"] = [];
    for (const thread of arr(chunk.threads).map(obj)) {
      const ctx = obj(thread.context);
      const contact: UserRef = {
        bsuid: str(ctx.user_id),
        waId: str(ctx.wa_id) ?? str(thread.id),
        name: null,
        username: str(ctx.username),
      };
      if (!hasIdentity(contact)) continue;
      for (const m of arr(thread.messages).map(obj)) {
        const id = str(m.id);
        const timestamp = toDate(m.timestamp);
        if (!id || !timestamp) continue;
        messages.push({
          waMessageId: id,
          // from_user_id is present only on messages sent by the user.
          fromBusiness: !str(m.from_user_id) && str(m.from) !== contact.waId,
          contact,
          timestamp,
          content: contentOf(m),
          historyStatus: str(obj(m.history_context).status),
        });
      }
    }
    const num = (v: unknown) => (Number.isFinite(Number(v)) && v !== null ? Number(v) : null);
    events.push({
      kind: "history_chunk",
      phase: num(meta.phase),
      chunkOrder: num(meta.chunk_order),
      progress: num(meta.progress),
      messages,
    });
  }
  return events;
}

function normalizeStateSync(value: Record<string, unknown>): NormalizedEvent[] {
  return arr(value.state_sync)
    .map(obj)
    .map((item): NormalizedEvent => {
      const action = str(item.action);
      const c = obj(item.contact);
      const contact: UserRef = {
        bsuid: str(c.user_id),
        waId: str(c.phone_number)?.replace(/^\+/, "") ?? null,
        name: str(c.full_name) ?? str(c.first_name),
        username: str(c.username),
      };
      if (str(item.type) !== "contact" || (action !== "add" && action !== "remove")) {
        return {
          kind: "unsupported",
          field: "smb_app_state_sync",
          detail: `type ${str(item.type)}`,
        };
      }
      if (!hasIdentity(contact)) {
        return { kind: "unsupported", field: "smb_app_state_sync", detail: "contact without id" };
      }
      return {
        kind: "contact_sync",
        action,
        contact,
        timestamp: toDate(obj(item.metadata).timestamp),
      };
    });
}

function normalizeAccountUpdate(value: Record<string, unknown>): NormalizedEvent[] {
  const event = str(value.event);
  if (!event) return [{ kind: "unsupported", field: "account_update", detail: "no event" }];
  const info = obj(value.disconnection_info);
  return [
    {
      kind: "account_update",
      event,
      reason: str(info.reason),
      initiatedBy: str(info.initiated_by),
    },
  ];
}

// user_preferences: { user_preferences: [{ wa_id, user_id?, category: "marketing_messages",
// value: "stop" | "resume", timestamp }] }. Being rolled out by Meta; parsed leniently.
function normalizeUserPreferences(value: Record<string, unknown>): NormalizedEvent[] {
  return arr(value.user_preferences)
    .map(obj)
    .map((p): NormalizedEvent => {
      const user: UserRef = {
        bsuid: str(p.user_id),
        waId: str(p.wa_id),
        name: null,
        username: null,
      };
      const v = str(p.value)?.toLowerCase();
      if (str(p.category) !== "marketing_messages" || (v !== "stop" && v !== "resume")) {
        return {
          kind: "unsupported",
          field: "user_preferences",
          detail: `${str(p.category)}:${v}`,
        };
      }
      if (!hasIdentity(user)) {
        return { kind: "unsupported", field: "user_preferences", detail: "no user id" };
      }
      return {
        kind: "marketing_preference",
        user,
        stopped: v === "stop",
        timestamp: toDate(p.timestamp),
      };
    });
}

// message_template_status_update: { event, message_template_id, message_template_name,
// message_template_language, reason }.
function normalizeTemplateStatus(value: Record<string, unknown>): NormalizedEvent[] {
  const event = str(value.event);
  if (!event)
    return [{ kind: "unsupported", field: "message_template_status_update", detail: "no event" }];
  return [
    {
      kind: "template_status",
      templateId: str(value.message_template_id),
      name: str(value.message_template_name),
      language: str(value.message_template_language),
      status: event
        .toUpperCase()
        .replace(/[^A-Z_]/g, "_")
        .slice(0, 32),
      reason: str(value.reason)?.slice(0, 100) ?? null,
    },
  ];
}

export function normalizeItem(item: Pick<WebhookItem, "field" | "value">): NormalizedEvent[] {
  switch (item.field) {
    case "messages":
      return normalizeMessages(item.value);
    case "smb_message_echoes":
      return normalizeEchoes(item.value);
    case "history":
      return normalizeHistory(item.value);
    case "smb_app_state_sync":
      return normalizeStateSync(item.value);
    case "account_update":
      return normalizeAccountUpdate(item.value);
    case "user_preferences":
      return normalizeUserPreferences(item.value);
    case "message_template_status_update":
      return normalizeTemplateStatus(item.value);
    default:
      return [{ kind: "unsupported", field: item.field, detail: "field not handled" }];
  }
}

/** Ranking used to apply out-of-order status updates without regressing. */
export const STATUS_RANK: Record<string, number> = {
  pending: 0,
  sending: 0,
  sent: 1,
  delivered: 2,
  read: 3,
  failed: 4,
};

/** Should `next` replace `current`? (read never regresses to delivered; failed is terminal.) */
export function statusAdvances(current: string, next: string): boolean {
  if (current === "failed" || current === "received") return false;
  if (next === "failed") return current !== "delivered" && current !== "read";
  return (STATUS_RANK[next] ?? -1) > (STATUS_RANK[current] ?? -1);
}
