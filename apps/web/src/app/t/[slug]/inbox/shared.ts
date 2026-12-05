type ContactBits = {
  profile_name: string | null;
  app_contact_name: string | null;
  wa_id: string | null;
  username: string | null;
} | null;

/** Prefer the name the business saved in its app, then the WhatsApp profile name. */
export function contactLabel(c: ContactBits): string {
  if (!c) return "Unknown contact";
  return (
    c.app_contact_name ||
    c.profile_name ||
    (c.username ? `@${c.username}` : null) ||
    (c.wa_id ? `+${c.wa_id}` : "Unknown contact")
  );
}

export const SOURCE_LABELS: Record<string, string> = {
  customer: "Customer",
  agent: "Agent",
  ai: "AI assistant",
  business_app: "WhatsApp Business App",
  history: "Synced history",
  system: "System",
};

export const STATUS_LABELS: Record<string, string> = {
  pending: "Queued",
  sending: "Sending",
  sent: "Sent",
  delivered: "Delivered",
  read: "Read",
  failed: "Failed",
};

export const CONVERSATION_STATUS_LABELS: Record<string, string> = {
  open: "Open",
  pending: "Pending",
  resolved: "Resolved",
};

export const STATUS_BADGE: Record<string, "neutral" | "success" | "warning"> = {
  open: "neutral",
  pending: "warning",
  resolved: "success",
};

export const EVENT_LABELS: Record<string, string> = {
  taken_over: "Taken over from the AI",
  ai_resumed: "Handed back to the AI",
  handover_agent_reply: "AI paused: a team member replied",
  handover_business_app: "AI paused: you replied from the WhatsApp Business App",
  ai_handover: "The AI handed this to your team",
  keyword_handover: "A keyword rule handed this to your team",
  opted_out: "The customer opted out of messages",
  opted_in: "The customer opted back in",
};

/** Why an automated message was sent (messages.purpose). */
export const PURPOSE_LABELS: Record<string, string> = {
  opt_out_confirmation: "Opt-out confirmation",
  opt_in_confirmation: "Opt-in confirmation",
  welcome: "Welcome message",
  out_of_hours: "Out-of-hours reply",
  keyword: "Keyword rule",
  lead: "Lead questions",
  follow_up: "Follow-up",
};

/** Why the AI handed over (conversation_events.metadata.reason). */
export const AI_HANDOVER_REASONS: Record<string, string> = {
  no_information: "the knowledge does not answer the question",
  customer_request: "the customer asked for a person",
  complaint: "it looks like a complaint",
  sensitive: "a sensitive request",
  other: "it needs a person",
  guard_blocked: "its answer did not pass the grounding check",
  limit_reached: "the monthly AI limit is reached",
  ai_unavailable: "the AI service is unavailable",
};
