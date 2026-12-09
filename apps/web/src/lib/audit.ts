import { LANGUAGE_LABELS, type AuditFilter } from "@helixa/core/schemas";

export const AUDIT_PAGE_SIZE = 50;

/** Dates in filters are interpreted in Sri Lanka time, matching how timestamps are displayed. */
const DISPLAY_OFFSET = "+05:30";

export const ACTION_LABELS: Record<string, string> = {
  "tenant.created": "Workspace created",
  "tenant.seeded": "Workspace seeded (development)",
  "settings.updated": "Settings changed",
  "ownership.transferred": "Ownership transferred",
  "invitation.created": "Invitation created",
  "invitation.revoked": "Invitation revoked",
  "invitation.accepted": "Invitation accepted",
  "member.role_changed": "Member role changed",
  "member.removed": "Member removed",
  "member.left": "Member left",
  "whatsapp.signup_started": "WhatsApp connection started",
  "whatsapp.connection_started": "WhatsApp signup completed in Meta",
  "whatsapp.connected": "WhatsApp connected",
  "whatsapp.status_changed": "WhatsApp status changed",
  "whatsapp.disconnected": "WhatsApp disconnected",
  "conversation.assigned": "Conversation assigned",
  "conversation.status_changed": "Conversation status changed",
  "conversation.taken_over": "Conversation taken over from the AI",
  "conversation.ai_resumed": "Conversation handed back to the AI",
  "conversation.note_added": "Internal note added",
  "knowledge.source_created": "Knowledge source added",
  "knowledge.source_updated": "FAQ edited",
  "knowledge.source_reindexed": "Knowledge source re-indexed",
  "knowledge.source_deleted": "Knowledge source deleted",
  "knowledge.source_indexed": "Knowledge source indexed",
  "knowledge.index_failed": "Knowledge indexing failed",
  "assistant.updated": "Assistant settings changed",
  "assistant.enabled": "Assistant turned on",
  "assistant.disabled": "Assistant turned off",
  "ai.behavior_updated": "Global AI Behavior settings changed",
  "ai.behavior_reset": "Global AI Behavior reset to defaults",
  "ai.behavior_restored": "Global AI Behavior version restored",
  "ai.instruction_created": "Global custom instruction added",
  "ai.instruction_updated": "Global custom instruction edited",
  "ai.instruction_enabled": "Global custom instruction enabled",
  "ai.instruction_disabled": "Global custom instruction disabled",
  "ai.instruction_deleted": "Global custom instruction deleted",
  "automation.updated": "Automation settings changed",
  "automation.enabled": "Automation turned on",
  "automation.disabled": "Automation turned off",
  "automation.lead_capture_updated": "Lead questions changed",
  "automation.rule_created": "Keyword rule added",
  "automation.rule_updated": "Keyword rule changed",
  "automation.rule_deleted": "Keyword rule deleted",
  "followup.scheduled": "Follow-up scheduled",
  "followup.cancelled": "Follow-up cancelled",
  "contact.opted_out": "Contact opted out (recorded by the team)",
  "contact.consent_recorded": "Follow-up consent recorded",
  "contact.consent_withdrawn": "Follow-up consent withdrawn",
  "lead.status_changed": "Lead status changed",
  "store.updated": "Store details changed",
  "store.profile_updated": "Business profile changed",
  "product.created": "Product created",
  "product.updated": "Product updated",
  "product.deleted": "Product deleted",
  "product.variant_saved": "Product option saved",
  "inventory.adjusted": "Stock adjusted",
  "customer.updated": "Customer updated",
  "order.status_changed": "Order status changed",
  "order.cancelled": "Order cancelled",
  "order.items_changed": "Order items changed",
  "order.details_changed": "Order details changed",
  "order.payment_recorded": "Order payment recorded",
  "support.manage_started": "Platform admin started managing this business",
  "support.manage_ended": "Platform admin stopped managing this business",
  "support.access_granted": "Support access granted",
  "support.access_revoked": "Support access revoked",
  "tenant.suspended": "Business suspended",
  "tenant.reactivated": "Business reactivated",
};

export const CATEGORY_LABELS: Record<NonNullable<AuditFilter["category"]>, string> = {
  tenant: "Workspace",
  settings: "Settings",
  invitation: "Invitations",
  member: "Members",
  ownership: "Ownership",
  whatsapp: "WhatsApp",
  conversation: "Conversations",
  knowledge: "Knowledge",
  assistant: "Assistant",
  automation: "Automation",
  followup: "Follow-ups",
  contact: "Contacts & consent",
  lead: "Leads",
  store: "Business profile & store",
  product: "Products",
  inventory: "Inventory",
  customer: "Customers",
  order: "Orders",
  support: "Platform admin access",
};

const FIELD_LABELS: Record<string, string> = {
  name: "Name",
  price: "Price",
  status: "Status",
  on_hand: "In stock",
  sku: "SKU",
  description: "Description",
  compare_at_price: "Compare-at price",
  cost_price: "Cost price",
  low_stock_threshold: "Low-stock level",
  track_inventory: "Track stock",
  featured: "Featured",
  category_id: "Category",
  business_category: "Category",
  address: "Address",
  website: "Website",
  social_links: "Social pages",
  title: "Title",
  instructions: "Instructions",
  timezone: "Time zone",
  default_language: "Language",
  echo_handover_enabled: "Pause AI on app replies",
};

const ASSISTANT_FIELD_LABELS: Record<string, string> = {
  display_name: "Name",
  tone: "Tone",
  language: "Reply language",
  business_description: "About the business",
  instructions: "Instructions",
  weak_context_action: "When unsure",
  handover_message: "Handover message",
  welcome: "Welcome message",
  out_of_hours: "Out-of-hours message",
  business_hours: "Business hours",
  ai_active_when: "When the AI answers",
  follow_ups: "Follow-ups",
};

function formatValue(field: string, value: unknown): string {
  if (typeof value === "boolean") return value ? "on" : "off";
  if (field === "default_language" && typeof value === "string") {
    return LANGUAGE_LABELS[value as keyof typeof LANGUAGE_LABELS] ?? value;
  }
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (value && typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>);
    return keys.length ? keys.join(", ") : "none";
  }
  return "—";
}

/** User ids referenced in an entry's metadata, so their names can be looked up. */
export function referencedUserIds(metadata: unknown): string[] {
  if (!metadata || typeof metadata !== "object") return [];
  const m = metadata as Record<string, unknown>;
  return [
    ...[m.from_user, m.to_user].filter((v): v is string => typeof v === "string"),
    ...[m.from, m.to].filter(isUuid),
  ];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isUuid(v: unknown): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

/** A short, human-readable summary of an audit entry's metadata. Never prints raw JSON. */
export function describeAuditEntry(
  metadata: unknown,
  nameOf: (userId: string) => string = () => "a member",
): string {
  if (!metadata || typeof metadata !== "object") return "";
  const m = metadata as Record<string, unknown>;

  if (m.changes && typeof m.changes === "object") {
    const changes = Object.entries(m.changes as Record<string, unknown>).map(([field, diff]) => {
      const d = (diff ?? {}) as { from?: unknown; to?: unknown };
      const label = FIELD_LABELS[field] ?? field;
      // Long texts (global AI instructions) are summarised, not printed.
      if (field === "instructions") return `${label} changed`;
      return `${label}: ${formatValue(field, d.from)} → ${formatValue(field, d.to)}`;
    });
    if (typeof m.name === "string") changes.unshift(m.name);
    if (typeof m.reason === "string" && m.reason) changes.push(`Reason: ${m.reason}`);
    return changes.join(" · ");
  }
  // Platform admin management sessions.
  if (typeof m.reason === "string" && typeof m.hours === "number") {
    return `${m.reason} · ${m.hours} h`;
  }
  // Assistant settings: the names of the changed fields (never their text).
  if (Array.isArray(m.fields)) {
    const names = m.fields.filter((f): f is string => typeof f === "string");
    if (names.includes("created")) return "First set up";
    return names.map((f) => ASSISTANT_FIELD_LABELS[f] ?? f).join(", ");
  }
  if (typeof m.from_user === "string" && typeof m.to_user === "string") {
    return `${nameOf(m.from_user)} → ${nameOf(m.to_user)}`;
  }

  // Assignment: from/to are member ids (or null for "unassigned").
  if ((isUuid(m.from) || m.from === null) && (isUuid(m.to) || m.to === null) && "to" in m) {
    const who = (v: unknown) => (isUuid(v) ? nameOf(v) : "unassigned");
    return `${who(m.from)} → ${who(m.to)}`;
  }

  const parts: string[] = [];
  if (typeof m.email === "string") parts.push(m.email);
  if (typeof m.from === "string" && typeof m.to === "string") parts.push(`${m.from} → ${m.to}`);
  else if (typeof m.role === "string") parts.push(m.role);
  if (typeof m.slug === "string") parts.push(`/t/${m.slug}`);
  if (typeof m.to === "string" && typeof m.from === "string" && typeof m.reason === "string") {
    parts.push(m.reason);
  }
  if (typeof m.display_phone_number === "string") parts.push(m.display_phone_number);
  if (parts.length === 0 && typeof m.name === "string") parts.push(m.name);
  if (parts.length === 0 && typeof m.title === "string") parts.push(m.title);
  if (m.mock === true) parts.push("MOCK");
  return parts.join(" · ");
}

function nextDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** Inclusive date range → half-open timestamp bounds (gte, lt). */
export function dateBounds(filter: Pick<AuditFilter, "from" | "to">): {
  gte?: string;
  lt?: string;
} {
  return {
    gte: filter.from ? `${filter.from}T00:00:00${DISPLAY_OFFSET}` : undefined,
    lt: filter.to ? `${nextDay(filter.to)}T00:00:00${DISPLAY_OFFSET}` : undefined,
  };
}

/** Link to the audit page with the given filters (empty values are dropped). */
export function auditHref(slug: string, filter: AuditFilter): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filter)) {
    if (typeof value === "string" && value) params.set(key, value);
  }
  const qs = params.toString();
  return `/t/${slug}/audit${qs ? `?${qs}` : ""}`;
}
