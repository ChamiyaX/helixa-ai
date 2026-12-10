/**
 * Personal WhatsApp notifications for the business owner: phone handling and
 * message text. Pure functions, no I/O (used by the web app and the worker).
 *
 * Only fields that are present are written; nothing is invented. Text that
 * comes from customers or the business is made inert (no WhatsApp formatting)
 * and cut to a safe length.
 */

export const NOTIFICATION_EVENTS = [
  "human_handover",
  "urgent",
  "verification",
  "test",
  "order_created",
  "order_status",
] as const;
export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];

export const NOTIFICATION_EVENT_LABELS: Record<NotificationEvent, string> = {
  human_handover: "Human handover",
  urgent: "Urgent conversation",
  verification: "Verification code",
  test: "Test message",
  order_created: "New order",
  order_status: "Order update",
};

/** Calling codes offered in the picker (any other code can be typed with "+"). */
export const CALLING_CODES: { code: string; label: string }[] = [
  { code: "94", label: "Sri Lanka (+94)" },
  { code: "91", label: "India (+91)" },
  { code: "971", label: "United Arab Emirates (+971)" },
  { code: "966", label: "Saudi Arabia (+966)" },
  { code: "974", label: "Qatar (+974)" },
  { code: "965", label: "Kuwait (+965)" },
  { code: "960", label: "Maldives (+960)" },
  { code: "65", label: "Singapore (+65)" },
  { code: "60", label: "Malaysia (+60)" },
  { code: "61", label: "Australia (+61)" },
  { code: "44", label: "United Kingdom (+44)" },
  { code: "1", label: "United States / Canada (+1)" },
  { code: "39", label: "Italy (+39)" },
  { code: "49", label: "Germany (+49)" },
  { code: "33", label: "France (+33)" },
  { code: "81", label: "Japan (+81)" },
  { code: "82", label: "South Korea (+82)" },
];

const E164 = /^\+[1-9][0-9]{7,14}$/;

/**
 * Calling code + the number as people type it → E.164, or null if it cannot be
 * a phone number. A number typed with its own "+" or "00" prefix wins over the
 * picker; one leading trunk "0" is dropped (077… → +9477…).
 */
export function toE164(callingCode: string, input: string): string | null {
  const raw = input.trim();
  if (!raw) return null;
  if (/[^0-9+\s().-]/.test(raw)) return null;
  const digits = raw.replace(/[^0-9]/g, "");
  let full: string;
  if (raw.startsWith("+")) full = digits;
  else if (raw.startsWith("00")) full = digits.slice(2);
  else {
    const cc = callingCode.replace(/[^0-9]/g, "");
    if (!/^[1-9][0-9]{0,3}$/.test(cc)) return null;
    full = cc + digits.replace(/^0/, "");
  }
  const out = `+${full}`;
  return E164.test(out) ? out : null;
}

/** "+94771234567" → "+94 •••• •567": enough to recognise, not to reuse. */
export function maskPhone(e164: string | null | undefined): string {
  if (!e164 || !E164.test(e164)) return "—";
  const d = e164.slice(1);
  return `+${d.slice(0, 2)} •••• •${d.slice(-3)}`;
}

/** The WhatsApp phone-number JID for an E.164 number. */
export function jidForE164(e164: string): string | null {
  return E164.test(e164) ? `${e164.slice(1)}@s.whatsapp.net` : null;
}

const ZWSP = "\u200B";

/**
 * Make user-provided text inert inside a WhatsApp message: control characters
 * go, and formatting markers (* _ ~ `) are split with a zero-width space so
 * they cannot open or close bold/italic/code around our own labels.
 */
export function waPlain(text: string, max: number): string {
  const clean = text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "")
    .replace(/\s*\n\s*/g, " ")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  const cut = clean.length > max ? `${clean.slice(0, Math.max(0, max - 1)).trimEnd()}…` : clean;
  return cut.replace(/([*_~`])/g, `$1${ZWSP}`);
}

const REASON_TEXT: Record<string, string> = {
  no_information: "The assistant did not have the answer",
  customer_request: "The customer asked for a person",
  complaint: "The customer has a complaint",
  sensitive: "Sensitive topic (payment, refund, account or personal data)",
  guard_blocked: "The assistant's answer was not safe to send",
  limit_reached: "The monthly AI limit was reached",
  ai_unavailable: "The AI service was unavailable",
  keyword_rule: "A keyword rule sent it to the team",
  customer_waiting: "The customer wrote again and nobody on the team has replied yet",
  other: "The assistant could not handle this",
};
export const handoverReasonText = (reason: string | null | undefined): string =>
  REASON_TEXT[reason ?? ""] ?? REASON_TEXT.other!;

export function formatWhen(at: Date, timeZone: string): string {
  let zone = timeZone;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: zone });
  } catch {
    zone = "UTC";
  }
  const text = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(at);
  return `${text} (${zone})`;
}

const line = (label: string, value: string | null | undefined, max: number): string | null =>
  value && value.trim() ? `*${label}:* ${waPlain(value, max)}` : null;

export type HandoverNotification = {
  urgent: boolean;
  businessName: string;
  reason: string | null;
  at: Date;
  timeZone: string;
  conversationId: string | null;
  /** Full link to the conversation in the dashboard, when known. */
  link: string | null;
  /** Omitted unless the owner allowed customer details. */
  customer: { name: string | null; number: string | null } | null;
  lastMessage: string | null;
  summary: string | null;
};

export function formatHandoverNotification(n: HandoverNotification): string {
  // A customer of a chat that is already with the team wrote again.
  const waiting = n.reason === "customer_waiting";
  const lines: (string | null)[] = [
    n.urgent
      ? "🚨 *Helixa AI — Urgent handover*"
      : waiting
        ? "⏳ *Helixa AI — Customer still waiting*"
        : "🔔 *Helixa AI — Human Handover*",
    "",
    waiting
      ? "A customer is still waiting for a reply from your team."
      : "A customer needs human assistance.",
    "",
    line("Business", n.businessName, 80),
    n.customer ? `*Customer:* ${waPlain(n.customer.name?.trim() || "Not provided", 80)}` : null,
    n.customer ? line("Customer WhatsApp", n.customer.number, 24) : null,
    `*Reason:* ${handoverReasonText(n.reason)}`,
    line("Last message", n.lastMessage, 300),
    line("AI summary", n.summary, 300),
    n.conversationId ? `*Conversation ID:* ${n.conversationId.slice(0, 8)}` : null,
    `*Received:* ${formatWhen(n.at, n.timeZone)}`,
    "",
    n.link
      ? `Open the conversation: ${n.link}`
      : "Open the Helixa AI dashboard to continue the conversation.",
  ];
  return lines.filter((l) => l !== null).join("\n");
}

export type OrderItem = { name: string; quantity: number; unitPrice?: string | null };
export type OrderNotification = {
  kind: "created" | "status";
  businessName: string;
  orderId: string;
  at: Date;
  timeZone: string;
  link: string | null;
  customer: { name: string | null; number: string | null } | null;
  items: OrderItem[];
  /** Amounts arrive already formatted by the order system (e.g. "LKR 4,500.00"). */
  subtotal?: string | null;
  discount?: string | null;
  deliveryFee?: string | null;
  tax?: string | null;
  total?: string | null;
  paymentMethod?: string | null;
  paymentStatus?: string | null;
  deliveryAddress?: string | null;
  deliveryInstructions?: string | null;
  status?: string | null;
};

/** Order details exactly as given: absent fields are left out, never guessed. */
export function formatOrderNotification(o: OrderNotification): string {
  const items = o.items.slice(0, 30).map((i) => {
    const qty = Number.isFinite(i.quantity) && i.quantity > 0 ? `${i.quantity} × ` : "";
    const price = i.unitPrice?.trim() ? ` @ ${waPlain(i.unitPrice, 30)}` : "";
    return `• ${qty}${waPlain(i.name, 80)}${price}`;
  });
  if (o.items.length > 30) items.push(`• …and ${o.items.length - 30} more`);
  const lines: (string | null)[] = [
    o.kind === "created" ? "🛒 *Helixa AI — New order*" : "📦 *Helixa AI — Order update*",
    "",
    line("Business", o.businessName, 80),
    line("Order", o.orderId, 40),
    `*Date:* ${formatWhen(o.at, o.timeZone)}`,
    line("Status", o.status, 40),
    o.customer ? `*Customer:* ${waPlain(o.customer.name?.trim() || "Not provided", 80)}` : null,
    o.customer ? line("Customer WhatsApp", o.customer.number, 24) : null,
    items.length ? "" : null,
    items.length ? "*Items:*" : null,
    ...items,
    items.length ? "" : null,
    line("Subtotal", o.subtotal, 30),
    line("Discount", o.discount, 30),
    line("Delivery fee", o.deliveryFee, 30),
    line("Tax", o.tax, 30),
    line("Total", o.total, 30),
    line("Payment method", o.paymentMethod, 40),
    line("Payment status", o.paymentStatus, 40),
    line("Delivery address", o.deliveryAddress, 240),
    line("Delivery instructions", o.deliveryInstructions, 240),
    "",
    o.link ? `Open the order: ${o.link}` : "Open the Helixa AI dashboard for the full order.",
  ];
  return lines.filter((l) => l !== null).join("\n");
}

export const formatVerificationNotification = (businessName: string, code: string): string =>
  [
    "*Helixa AI — Verification code*",
    "",
    `Your code is *${code.replace(/[^0-9]/g, "").slice(0, 6)}*`,
    "",
    `Enter it in Helixa AI to receive notifications for ${waPlain(businessName, 80)} on this number. It expires in 15 minutes.`,
    "If you did not ask for this, ignore this message.",
  ].join("\n");

export const formatTestNotification = (businessName: string, at: Date, timeZone: string): string =>
  [
    "✅ *Helixa AI — Test notification*",
    "",
    `Notifications for ${waPlain(businessName, 80)} will arrive on this number.`,
    `*Sent:* ${formatWhen(at, timeZone)}`,
  ].join("\n");

/** Owner-facing text for a delivery error code in the notification log. */
export const NOTIFICATION_ERRORS: Record<string, string> = {
  NO_LINK: "No WhatsApp number is linked with a QR code.",
  NOT_CONNECTED: "WhatsApp was not connected.",
  SAME_AS_BUSINESS: "The personal number is the business number.",
  INVALID_NUMBER: "The personal number is not valid.",
  NOT_ON_WHATSAPP: "That number is not on WhatsApp.",
  RATE_LIMITED: "The sending limit was reached.",
  THROTTLED: "Too many notifications in one hour.",
  EXPIRED: "Not delivered in time (WhatsApp was not connected).",
  DELIVERY_UNKNOWN: "WhatsApp did not confirm delivery.",
  NUMBER_REMOVED: "The personal number was removed.",
  NUMBER_CHANGED: "The personal number was changed.",
  DISABLED: "Notifications were turned off.",
  SUSPENDED: "The workspace is suspended.",
  NO_CONTENT: "Nothing to send for this event.",
};
export const notificationErrorText = (code: string | null | undefined): string =>
  code ? (NOTIFICATION_ERRORS[code] ?? "Could not be sent.") : "";
