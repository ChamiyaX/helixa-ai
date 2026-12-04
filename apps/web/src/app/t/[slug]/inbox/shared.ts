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
