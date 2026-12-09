/**
 * Ordering on WhatsApp: what the model is told, what it may ask for, and the
 * messages the customer receives.
 *
 * Division of work:
 *   - The model reads the live catalog (as passages P1, P2… and delivery areas
 *     D1, D2…) and says what the customer wants: an ORDER REQUEST made only of
 *     those ids, quantities, a name and an address.
 *   - The database works out prices, the delivery fee, the total and stock, and
 *     creates the order (apps/worker → app.assistant_* in SQL).
 *   - Every message that contains an order's figures or says an order was
 *     placed, found or cancelled is written HERE from the database's answer.
 *     The model's own text is not sent for those steps, so it cannot state a
 *     wrong total or confirm an order that was not created.
 */
import { z } from "zod";
import type { Language } from "./language";
import type { Passage } from "./prompt";

export type CatalogItem = {
  /** Id shown to the model, e.g. "P3". */
  ref: string;
  productId: string;
  variantId: string | null;
  name: string;
  description: string;
  price: number;
  /** null when stock is not tracked. */
  available: number | null;
  /** The product has a picture that can be sent on WhatsApp. */
  photo?: boolean;
  /** The product's own name and this entry's option, when it is one of several. */
  productName?: string;
  variantName?: string | null;
};

export type DeliveryOption = {
  ref: string;
  id: string;
  name: string;
  method: "home_delivery" | "pickup";
  fee: number;
  freeOver: number | null;
  eta: string | null;
};

export type OrderingContext = {
  currency: string;
  items: CatalogItem[];
  zones: DeliveryOption[];
  /** A summary was sent and is waiting for the customer's answer. */
  awaitingConfirmation: boolean;
  /** Global AI Behavior: give exact low-stock counts, or only in/out of stock. */
  stockDisplay?: "exact" | "availability";
  /** Global AI Behavior: the photo rule for the prompt (see behavior.ts photoRule). */
  photoRule?: string;
};

export const ORDER_INTENTS = ["none", "details", "quote", "place", "status", "cancel"] as const;
export type OrderIntent = (typeof ORDER_INTENTS)[number];

/** What the customer may still have to tell us before a summary can be made. */
export const ORDER_DETAILS = ["items", "quantity", "name", "address", "city", "delivery"] as const;
export type OrderDetail = (typeof ORDER_DETAILS)[number];

/** Added to the reply schema only for workspaces that take orders on WhatsApp. */
export const ORDER_SCHEMA_PROPERTY = {
  type: "object",
  additionalProperties: false,
  required: [
    "intent",
    "items",
    "missing",
    "delivery",
    "name",
    "address",
    "city",
    "order_number",
    "reason",
  ],
  properties: {
    intent: { type: "string", enum: [...ORDER_INTENTS] },
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "quantity"],
        properties: { id: { type: "string" }, quantity: { type: "integer" } },
      },
    },
    missing: { type: "array", items: { type: "string", enum: [...ORDER_DETAILS] } },
    delivery: { type: "string" },
    name: { type: "string" },
    address: { type: "string" },
    city: { type: "string" },
    order_number: { type: "string" },
    reason: { type: "string" },
  },
} as const;

export const orderRequestSchema = z.object({
  intent: z.enum(ORDER_INTENTS),
  items: z.array(z.object({ id: z.string().max(16), quantity: z.number().int() })).max(50),
  missing: z.array(z.string().max(16)).max(12).optional().default([]),
  delivery: z.string().max(16),
  name: z.string().max(400),
  address: z.string().max(1000),
  city: z.string().max(400),
  order_number: z.string().max(64),
  reason: z.string().max(1000),
});

export type OrderRequest =
  | {
      intent: "quote";
      items: { item: CatalogItem; quantity: number }[];
      zone: DeliveryOption | null;
      name: string;
      address: string;
      city: string;
    }
  /** Something is missing or unclear: the system asks for it in a numbered list. */
  | { intent: "details"; missing: OrderDetail[] }
  | { intent: "place" }
  | { intent: "status"; orderNumber: string | null }
  | { intent: "cancel"; orderNumber: string | null; reason: string | null };

/** Customer-supplied text made safe to repeat in a WhatsApp message: one line, no formatting. */
export function plainLine(text: string | null | undefined, max: number): string {
  return (
    (text ?? "")
      .normalize("NFC")
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, " ")
      .replace(/[*_~`]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max)
  );
}

const ORDER_NUMBER = /^[A-Z0-9]{2,6}-\d{1,8}$/;

/**
 * Check the model's order request against what it was shown. Returns null for
 * "no order step" and "invalid" for anything that does not hold up (unknown
 * ids, impossible quantities): the caller then hands over to a person.
 */
export function readOrderRequest(
  raw: unknown,
  ctx: OrderingContext,
): OrderRequest | null | "invalid" {
  if (raw === undefined || raw === null) return null;
  const parsed = orderRequestSchema.safeParse(raw);
  if (!parsed.success) return "invalid";
  const o = parsed.data;
  if (o.intent === "none") return null;
  if (o.intent === "place") return { intent: "place" };
  if (o.intent === "details") {
    return {
      intent: "details",
      missing: ORDER_DETAILS.filter((d) => o.missing.includes(d)),
    };
  }
  const number = o.order_number.trim().toUpperCase();
  const orderNumber = ORDER_NUMBER.test(number) ? number : null;
  if (o.intent === "status") return { intent: "status", orderNumber };
  if (o.intent === "cancel") {
    return { intent: "cancel", orderNumber, reason: plainLine(o.reason, 200) || null };
  }
  const byRef = new Map(ctx.items.map((i) => [i.ref, i]));
  const items: { item: CatalogItem; quantity: number }[] = [];
  for (const line of o.items) {
    const item = byRef.get(line.id.trim().toUpperCase());
    if (!item) return "invalid";
    // An impossible quantity ("10k" read as 10000) is asked about, never guessed or capped.
    if (line.quantity < 1 || line.quantity > 999)
      return { intent: "details", missing: ["quantity"] };
    items.push({ item, quantity: line.quantity });
  }
  if (items.length === 0) return { intent: "details", missing: ["items", "quantity"] };
  const zoneRef = o.delivery.trim().toUpperCase();
  const zone = zoneRef ? ctx.zones.find((z) => z.ref === zoneRef) : null;
  if (zoneRef && !zone) return "invalid";
  return {
    intent: "quote",
    items,
    zone: zone ?? null,
    name: plainLine(o.name, 120),
    address: plainLine(o.address, 200),
    city: plainLine(o.city, 100),
  };
}

/**
 * The products whose photos the model asked to send: only catalog entries it
 * was shown that have a picture, one per product, at most MAX_PHOTOS. Anything
 * else is dropped (a missing photo is harmless; a wrong one is not possible).
 */
export function readPhotoRequest(raw: unknown, ctx: OrderingContext): CatalogItem[] {
  if (!Array.isArray(raw)) return [];
  const byRef = new Map(ctx.items.map((i) => [i.ref, i]));
  const out: CatalogItem[] = [];
  for (const ref of raw.slice(0, 20)) {
    if (typeof ref !== "string") continue;
    const item = byRef.get(ref.trim().toUpperCase());
    if (!item?.photo || out.some((o) => o.productId === item.productId)) continue;
    out.push(item);
    if (out.length >= MAX_PHOTOS) break;
  }
  return out;
}

export function money(amount: number | string, currency: string): string {
  const n = Number(amount);
  return `${currency} ${(Number.isFinite(n) ? n : 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/** A whole amount is also written without decimals, so "1,500" in a reply is supported by the guard. */
function priceText(amount: number, currency: string): string {
  const full = money(amount, currency);
  return Number.isInteger(amount)
    ? `${full} (${currency} ${amount.toLocaleString("en-US")})`
    : full;
}

function stockText(available: number | null, display: OrderingContext["stockDisplay"]): string {
  if (available === null) return "Available.";
  if (available <= 0) return "Out of stock: cannot be ordered now.";
  if (available <= 5 && display !== "availability") return `In stock: only ${available} left.`;
  return "In stock.";
}

/** The live catalog and delivery areas as passages the model can cite (and the guard can check). */
export function orderingPassages(ctx: OrderingContext): Passage[] {
  const passage = (ref: string, title: string, content: string): Passage => ({
    ref,
    chunkId: "",
    sourceId: "",
    title,
    location: null,
    content,
    similarity: 1,
  });
  return [
    ...ctx.items.map((i) =>
      passage(
        i.ref,
        "Product catalog (live)",
        [
          `Product: ${i.name}.`,
          `Price: ${priceText(i.price, ctx.currency)} each.`,
          stockText(i.available, ctx.stockDisplay),
          i.photo ? "Photo: available." : "",
          i.description ? `About it: ${i.description.replace(/\s+/g, " ").slice(0, 400)}` : "",
        ]
          .filter(Boolean)
          .join(" "),
      ),
    ),
    ...ctx.zones.map((z) =>
      passage(
        z.ref,
        "Delivery areas (live)",
        [
          z.method === "pickup"
            ? `Pickup: ${z.name}.`
            : `Delivery area: ${z.name}. Delivery fee: ${priceText(z.fee, ctx.currency)}.`,
          z.method !== "pickup" && z.freeOver !== null
            ? `Free delivery for orders of ${priceText(z.freeOver, ctx.currency)} or more.`
            : "",
          z.eta ? `Usually takes ${z.eta}.` : "",
        ]
          .filter(Boolean)
          .join(" "),
      ),
    ),
  ];
}

/** Most product photos sent after one reply. */
export const MAX_PHOTOS = 3;

const PHOTO_RULE = [
  '   h. Photos. You can send a product photo ONLY when its P passage says "Photo: available".',
  "When the customer asks to see a product, or asks for a photo, picture or image of it,",
  `put that passage id in "photos" (at most ${MAX_PHOTOS} ids) and write one short line in "reply"`,
  "(for example that the photo is below), citing the passage.",
  "The system sends each photo with the product name, price and stock under it, so do not repeat those details.",
  'If the passage of the product they ask about does not say "Photo: available", say you do not have a photo of it to send.',
  'Never say you sent a photo unless you put its id in "photos", never describe what a photo shows, and never write a link.',
  'In every other case "photos" is an empty list.',
].join(" ");

/** Replaces the "you cannot place orders" rule for workspaces that take orders on WhatsApp. */
export function orderingRules(ctx: OrderingContext): string {
  return [
    "13. Orders. You help customers order the products in the passages whose ids start with P (the live product catalog); delivery areas have ids starting with D. Payment is cash on delivery only.",
    "   a. Product questions (price, options, whether it is in stock): answer from the P passages and cite them, like any other fact. Never state a total, a sum or a discount yourself, and never offer anything that is not in a P passage or is out of stock.",
    '   b. To order you need: which catalog items and how many of each; the customer\'s name; and, unless the chosen D passage is a pickup, the delivery address and city. If there are D passages you also need which one applies (ask if the customer\'s city does not clearly match one). If anything is missing or not clear, do NOT guess and do not write the question yourself: set order.intent to "details" and put what you still need in order.missing ("items", "quantity", "name", "address", "city", "delivery"), filling the other order fields with what you already have. A quantity must be a plain count the customer clearly meant: "10k", "a few" or "some" is not clear, so ask for "quantity". An item that could be more than one P passage is not clear either ("items"). The system then sends the customer a clear numbered list asking for exactly those details; your "reply" is not sent, so leave it empty. When the customer only asks how to order, use "details" with everything you need in order.missing. Never ask again for something already given.',
    '   c. When you have all of it, set order.intent to "quote" and fill order.items (catalog ids and quantities), order.delivery (a D id, or empty if there are none), order.name, order.address and order.city, exactly as the customer gave them. The system then sends the customer the exact summary with the total and asks them to confirm; your "reply" is not sent, so leave it empty. Do the same again whenever the customer changes the order.',
    '   d. Set order.intent to "place" ONLY when the order state below says a summary is waiting AND the customer\'s newest message clearly agrees to it (yes, ok, confirm, hari, ow, එහෙමයි…). The system creates the order and sends the confirmation. If they want a change instead, use "quote" with the changed details. If their message is unclear, ask.',
    '   e. Order questions: when the customer asks where their order is or what its status is, set order.intent to "status" (order.order_number if they gave one, else empty). When they want to cancel an order, set order.intent to "cancel" with order.reason if they gave one. The system answers from the real order.',
    '   f. In every other case order.intent is "none" and the other order fields are empty.',
    "   g. Honesty: never say an order was placed, confirmed, changed, cancelled, shipped or paid, and never give an order number: only the system does. You cannot take or confirm payments, give refunds, change an order that was already placed, or promise a delivery or reply time. Give a figure only as it is written in a passage.",
    ctx.photoRule ?? PHOTO_RULE,
    `   Order state: ${
      ctx.awaitingConfirmation
        ? "a summary WAS sent to the customer and is waiting for their answer."
        : "no summary is waiting for confirmation."
    }`,
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Messages to the customer (figures always come from the database)
// ---------------------------------------------------------------------------
export type QuoteLine = {
  name: string;
  variant: string | null;
  quantity: number;
  unit_price: number;
  line_total: number;
};
export type Quote = {
  currency: string;
  lines: QuoteLine[];
  subtotal: number;
  delivery: { name: string; method: string; fee: number; eta: string | null } | null;
  total: number;
  name?: string | null;
  address?: string | null;
};

type Words = {
  summary: string;
  delivery: string;
  pickup: string;
  free: string;
  total: string;
  payment: string;
  cod: string;
  name: string;
  address: string;
  confirm: string;
  placed: (n: string) => string;
  placedNext: string;
  stock: (product: string, n: number) => string;
  stockNone: (product: string) => string;
  unavailable: string;
  chooseOption: (product: string, options: string) => string;
  needName: string;
  needAddress: string;
  needZone: (zones: string) => string;
  /** The numbered request for order details (see formatOrderDetailsRequest). */
  detailsAll: string;
  detailsUnclear: string;
  detail: Record<Exclude<OrderDetail, "delivery">, string> & {
    delivery: (zones: string) => string;
  };
  changed: string;
  noDraft: string;
  noOrders: string;
  order: string;
  status: Record<string, string>;
  paid: string;
  unpaid: string;
  cancelled: (n: string) => string;
  whichOrder: string;
  /** Lines under a product photo (see formatProductCaption). */
  price: string;
  inStock: string;
  outOfStock: string;
  onlyLeft: (n: number) => string;
  photoIntro: string;
  /** Updates sent when staff move the order on (see formatOrderUpdate). */
  update: Record<OrderUpdateStatus, (n: string) => string>;
};

const WORDS: Record<Language, Words> = {
  en: {
    summary: "Order summary",
    delivery: "Delivery",
    pickup: "Pickup",
    free: "free",
    total: "Total",
    payment: "Payment",
    cod: "Cash on delivery",
    name: "Name",
    address: "Address",
    confirm: "Reply *YES* to confirm this order, or tell me what to change.",
    placed: (n) => `Your order *${n}* has been placed. Thank you!`,
    placedNext: "We will message you here when there is an update.",
    stock: (p, n) => `Sorry, only ${n} of ${p} available right now. How many would you like?`,
    stockNone: (p) => `Sorry, ${p} is out of stock right now.`,
    unavailable: "Sorry, one of those items is not available right now.",
    chooseOption: (p, o) => `Which ${p} would you like? Options: ${o}.`,
    needName: "What name should we put on the order?",
    needAddress: "What is the delivery address and city?",
    needZone: (z) => `Which delivery area are you in? We deliver to: ${z}.`,
    detailsAll: "To place your order, please send these details:",
    detailsUnclear: "Sorry, some of the order details are not clear. Please send these again:",
    detail: {
      items: "Which item you want (its name)",
      quantity: "How many you need (as a number, for example 2)",
      name: "Your name",
      address: "Delivery address",
      city: "City",
      delivery: (z) => `Delivery area (we deliver to: ${z})`,
    },
    changed: "The price or stock changed since the summary. Here is the updated one:",
    noDraft:
      "I don't have an order waiting for confirmation. Tell me what you would like to order.",
    noOrders: "I could not find an order from this WhatsApp number.",
    order: "Order",
    status: {
      pending: "received, waiting for confirmation",
      confirmed: "confirmed",
      processing: "being prepared",
      ready_to_ship: "ready to ship",
      shipped: "shipped",
      delivered: "delivered",
      cancelled: "cancelled",
    },
    paid: "paid",
    unpaid: "not paid yet",
    cancelled: (n) => `Your order *${n}* has been cancelled.`,
    whichOrder: "You have more than one open order. Which order number should be cancelled?",
    price: "Price",
    inStock: "In stock",
    outOfStock: "Out of stock right now",
    onlyLeft: (n) => `Only ${n} left`,
    photoIntro: "Here you go:",
    update: {
      confirmed: (n) => `Your order *${n}* has been confirmed. Thank you!`,
      shipped: (n) => `Your order *${n}* is on its way.`,
      delivered: (n) => `Your order *${n}* has been delivered. Thank you!`,
      cancelled: (n) => `Your order *${n}* has been cancelled. Reply here if you have a question.`,
    },
  },
  si: {
    summary: "ඇණවුමේ සාරාංශය",
    delivery: "ඩිලිවරි",
    pickup: "ඇවිත් ගන්න",
    free: "නොමිලේ",
    total: "මුළු මුදල",
    payment: "ගෙවීම",
    cod: "භාණ්ඩ ලැබුණු විට මුදල් ගෙවීම (Cash on delivery)",
    name: "නම",
    address: "ලිපිනය",
    confirm: "මේ ඇණවුම තහවුරු කරන්න *YES* කියලා එවන්න. වෙනසක් ඕන නම් කියන්න.",
    placed: (n) => `ඔබගේ ඇණවුම *${n}* ලැබුණා. ස්තූතියි!`,
    placedNext: "යාවත්කාලීන වීමක් ඇති විට අපි මෙතනින්ම දන්වන්නම්.",
    stock: (p, n) => `සමාවෙන්න, ${p} දැනට තියෙන්නේ ${n}ක් විතරයි. කීයක් ඕනද?`,
    stockNone: (p) => `සමාවෙන්න, ${p} දැනට ඉවරයි.`,
    unavailable: "සමාවෙන්න, ඒ භාණ්ඩවලින් එකක් දැනට නැහැ.",
    chooseOption: (p, o) => `${p} එකෙන් මොන එකද ඕන? තියෙන ඒවා: ${o}.`,
    needName: "ඇණවුමට දාන්න ඕන නම මොකක්ද?",
    needAddress: "ඩිලිවරි කරන්න ඕන ලිපිනය සහ නගරය කියන්න.",
    needZone: (z) => `ඔබ ඉන්නේ මොන ප්‍රදේශයේද? අපි ඩිලිවරි කරන තැන්: ${z}.`,
    detailsAll: "ඇණවුම දාන්න මේ විස්තර එවන්න:",
    detailsUnclear: "සමාවෙන්න, ඇණවුමේ විස්තර ටිකක් පැහැදිලි නැහැ. මේ ටික ආයෙත් එවන්න:",
    detail: {
      items: "ඕන භාණ්ඩය (නම)",
      quantity: "කීයක් ඕනද (ඉලක්කමකින්, උදා: 2)",
      name: "ඔබගේ නම",
      address: "ඩිලිවරි ලිපිනය",
      city: "නගරය",
      delivery: (z) => `ඩිලිවරි ප්‍රදේශය (අපි ඩිලිවරි කරන තැන්: ${z})`,
    },
    changed: "සාරාංශය එවපු පස්සේ මිල හෝ තොගය වෙනස් වෙලා. අලුත් සාරාංශය මෙන්න:",
    noDraft: "තහවුරු කරන්න ඇණවුමක් නැහැ. ඔබට ඕන දේ කියන්න.",
    noOrders: "මේ WhatsApp අංකයෙන් ඇණවුමක් හොයාගන්න බැරි වුණා.",
    order: "ඇණවුම",
    status: {
      pending: "ලැබුණා, තහවුරු කිරීමට තියෙනවා",
      confirmed: "තහවුරු කළා",
      processing: "සූදානම් කරමින්",
      ready_to_ship: "යවන්න සූදානම්",
      shipped: "යැව්වා",
      delivered: "ලැබුණා",
      cancelled: "අවලංගු කළා",
    },
    paid: "ගෙවලා",
    unpaid: "තවම ගෙවලා නැහැ",
    cancelled: (n) => `ඔබගේ ඇණවුම *${n}* අවලංගු කළා.`,
    whichOrder: "ඔබට විවෘත ඇණවුම් එකකට වඩා තියෙනවා. අවලංගු කරන්න ඕන ඇණවුම් අංකය කියන්න.",
    price: "මිල",
    inStock: "තොගයේ තියෙනවා",
    outOfStock: "දැනට ඉවරයි",
    onlyLeft: (n) => `තියෙන්නේ ${n}ක් විතරයි`,
    photoIntro: "මෙන්න ෆොටෝ එක:",
    update: {
      confirmed: (n) => `ඔබගේ ඇණවුම *${n}* තහවුරු කළා. ස්තූතියි!`,
      shipped: (n) => `ඔබගේ ඇණවුම *${n}* දැන් එවලා තියෙන්නේ.`,
      delivered: (n) => `ඔබගේ ඇණවුම *${n}* ලැබුණා. ස්තූතියි!`,
      cancelled: (n) => `ඔබගේ ඇණවුම *${n}* අවලංගු කළා. ප්‍රශ්නයක් තියෙනවා නම් මෙතනම කියන්න.`,
    },
  },
  singlish: {
    summary: "Order summary",
    delivery: "Delivery",
    pickup: "Pickup",
    free: "free",
    total: "Total",
    payment: "Payment",
    cod: "Cash on delivery",
    name: "Name",
    address: "Address",
    confirm:
      "Me order eka confirm karanna *YES* kiyala reply karanna. Wenas karanna one nam kiyanna.",
    placed: (n) => `Oyage order eka *${n}* place wuna. Thank you!`,
    placedNext: "Update ekak thiyenakota api methaninma kiyannam.",
    stock: (p, n) => `Sorry, ${p} danata thiyenne ${n}i. Kiyak onada?`,
    stockNone: (p) => `Sorry, ${p} danata stock na.`,
    unavailable: "Sorry, e items walin ekak danata na.",
    chooseOption: (p, o) => `${p} eken mona ekada one? Thiyena ewa: ${o}.`,
    needName: "Order ekata danna one nama mokakda?",
    needAddress: "Delivery karanna one address eka saha city eka kiyanna.",
    needZone: (z) => `Oya inne mona area ekeda? Api deliver karana than: ${z}.`,
    detailsAll: "Order eka danna me details ewanna:",
    detailsUnclear: "Sorry, order eke details tikak pahadili madi. Me tika aye ewanna:",
    detail: {
      items: "One item eka (nama)",
      quantity: "Kiyak onada (number ekakin, udaharana: 2)",
      name: "Oyage nama",
      address: "Delivery address eka",
      city: "City eka",
      delivery: (z) => `Delivery area eka (api deliver karana than: ${z})`,
    },
    changed: "Summary eka ewwata passe price eka ho stock eka wenas wela. Aluth summary eka menna:",
    noDraft: "Confirm karanna order ekak na. Oyata one de kiyanna.",
    noOrders: "Me WhatsApp number eken order ekak hoyaganna bari wuna.",
    order: "Order",
    status: {
      pending: "labuna, confirm wenna thiyenawa",
      confirmed: "confirm kala",
      processing: "ready karanawa",
      ready_to_ship: "yawanna ready",
      shipped: "yawwa",
      delivered: "labuna",
      cancelled: "cancel kala",
    },
    paid: "paid",
    unpaid: "thama gewala na",
    cancelled: (n) => `Oyage order eka *${n}* cancel kala.`,
    whichOrder:
      "Oyata open orders ekakata wada thiyenawa. Cancel karanna one order number eka kiyanna.",
    price: "Price",
    inStock: "Stock thiyenawa",
    outOfStock: "Danata stock na",
    onlyLeft: (n) => `Thiyenne ${n}i`,
    photoIntro: "Menna photo eka:",
    update: {
      confirmed: (n) => `Oyage order eka *${n}* confirm kala. Thank you!`,
      shipped: (n) => `Oyage order eka *${n}* dan yawala thiyenne.`,
      delivered: (n) => `Oyage order eka *${n}* deliver kala. Thank you!`,
      cancelled: (n) =>
        `Oyage order eka *${n}* cancel kala. Prashnayak thiyenawa nam methanama kiyanna.`,
    },
  },
};

/**
 * Ask the customer for order details as a numbered list, one detail per line.
 * With nothing named (or everything), it is the full list; otherwise it says
 * the details were not clear and asks only for those. The delivery area is
 * asked only when the business has delivery areas.
 */
export function formatOrderDetailsRequest(
  language: Language,
  missing: readonly OrderDetail[],
  zones: readonly { name: string }[],
): string {
  const w = WORDS[language];
  const everything = ORDER_DETAILS.filter((d) => d !== "delivery" || zones.length > 0);
  const asked = everything.filter((d) => missing.includes(d));
  const full = asked.length === 0 || asked.length === everything.length;
  const zoneNames = zones
    .slice(0, 20)
    .map((z) => plainLine(z.name, 40))
    .join(", ");
  const lines = (full ? everything : asked).map(
    (d, i) => `${i + 1}. ${d === "delivery" ? w.detail.delivery(zoneNames) : w.detail[d]}`,
  );
  return [full ? w.detailsAll : w.detailsUnclear, "", ...lines].join("\n");
}

/** True for a message made by formatOrderDetailsRequest (any language). */
export function isOrderDetailsRequest(text: string): boolean {
  return Object.values(WORDS).some(
    (w) => text.startsWith(w.detailsAll) || text.startsWith(w.detailsUnclear),
  );
}

/** The line sent before the photos when the model wrote none. */
export function photoIntro(language: Language): string {
  return WORDS[language].photoIntro;
}

/** WhatsApp allows 1024 characters under a picture. */
const MAX_CAPTION_CHARS = 900;

/**
 * The text under a product photo: the product's name, price, stock and a short
 * description, all from the live catalog (the model writes none of it). A
 * product with several options lists each option that is in the catalog.
 */
export function formatProductCaption(
  language: Language,
  item: CatalogItem,
  ctx: OrderingContext,
): string {
  const w = WORDS[language];
  const stock = (available: number | null) =>
    available === null
      ? null
      : available <= 0
        ? w.outOfStock
        : available <= 5 && ctx.stockDisplay !== "availability"
          ? w.onlyLeft(available)
          : w.inStock;
  const options = ctx.items.filter((i) => i.productId === item.productId && i.variantName);
  const lines: string[] = [];
  if (options.length > 1) {
    lines.push(`*${plainLine(item.productName ?? item.name, 100)}*`);
    for (const o of options.slice(0, 12)) {
      const s = stock(o.available);
      lines.push(
        `- ${plainLine(o.variantName, 60)} — ${money(o.price, ctx.currency)}${s ? ` (${s})` : ""}`,
      );
    }
  } else {
    lines.push(`*${plainLine(item.name, 100)}*`, `${w.price}: ${money(item.price, ctx.currency)}`);
    const s = stock(item.available);
    if (s) lines.push(s);
  }
  const about = plainLine(item.description, 300);
  if (about) lines.push("", about);
  return lines.join("\n").slice(0, MAX_CAPTION_CHARS).trim();
}

function linesOf(q: Quote, w: Words): string[] {
  const out = q.lines.slice(0, 30).map((l) => {
    const name = plainLine(l.variant ? `${l.name} (${l.variant})` : l.name, 100);
    return `- ${l.quantity} × ${name} — ${money(l.line_total, q.currency)}`;
  });
  if (q.delivery) {
    const label = q.delivery.method === "pickup" ? w.pickup : w.delivery;
    const fee = Number(q.delivery.fee) > 0 ? money(q.delivery.fee, q.currency) : w.free;
    out.push(`${label} (${plainLine(q.delivery.name, 80)}): ${fee}`);
  }
  out.push(`*${w.total}: ${money(q.total, q.currency)}*`);
  return out;
}

export function formatQuote(
  language: Language,
  q: Quote,
  opts: { changed?: boolean } = {},
): string {
  const w = WORDS[language];
  return [
    ...(opts.changed ? [w.changed, ""] : []),
    `*${w.summary}*`,
    ...linesOf(q, w),
    `${w.payment}: ${w.cod}`,
    "",
    q.name ? `${w.name}: ${plainLine(q.name, 120)}` : null,
    q.address ? `${w.address}: ${plainLine(q.address, 300)}` : null,
    "",
    w.confirm,
  ]
    .filter((l) => l !== null)
    .join("\n");
}

export function formatOrderPlaced(language: Language, orderNumber: string, q: Quote): string {
  const w = WORDS[language];
  return [
    w.placed(orderNumber),
    "",
    ...linesOf(q, w),
    `${w.payment}: ${w.cod}`,
    "",
    w.placedNext,
  ].join("\n");
}

export type OrderProblem = {
  code: string;
  product?: string | null;
  available?: number | null;
  options?: string[] | null;
  zones?: { name: string }[] | null;
};

/** What to tell the customer about a problem they can fix; null when a person should take over. */
export function formatOrderProblem(language: Language, p: OrderProblem): string | null {
  const w = WORDS[language];
  const product = plainLine(p.product, 100);
  switch (p.code) {
    case "stock":
      if (!product) return w.unavailable;
      return (p.available ?? 0) > 0 ? w.stock(product, p.available!) : w.stockNone(product);
    case "unavailable":
      return w.unavailable;
    case "choose_option":
      return product && p.options?.length
        ? w.chooseOption(product, p.options.map((o) => plainLine(o, 40)).join(", "))
        : null;
    case "name_required":
      return w.needName;
    case "address_required":
      return w.needAddress;
    case "zone_required":
    case "zone_unknown":
      return p.zones?.length
        ? w.needZone(
            p.zones
              .slice(0, 20)
              .map((z) => plainLine(z.name, 40))
              .join(", "),
          )
        : null;
    case "no_draft":
    case "not_confirmed":
      return w.noDraft;
    case "which_order":
      return w.whichOrder;
    case "not_found":
      return w.noOrders;
    default:
      return null;
  }
}

export type OrderStatusRow = {
  order_number: string;
  status: string;
  payment_status: string;
  currency: string;
  total: number;
};

export function formatOrderStatus(language: Language, orders: OrderStatusRow[]): string {
  const w = WORDS[language];
  if (orders.length === 0) return w.noOrders;
  return orders
    .slice(0, 3)
    .map(
      (o) =>
        `${w.order} *${o.order_number}*: ${w.status[o.status] ?? o.status}. ${w.total}: ${money(o.total, o.currency)} (${o.payment_status === "paid" ? w.paid : w.unpaid}).`,
    )
    .join("\n");
}

export const ORDER_UPDATE_STATUSES = ["confirmed", "shipped", "delivered", "cancelled"] as const;
export type OrderUpdateStatus = (typeof ORDER_UPDATE_STATUSES)[number];

/**
 * The message a customer gets when staff move their order on. Fixed wording:
 * it carries the order number and nothing else, so it cannot state a price,
 * a delivery time or a reason that the system did not check.
 */
export function formatOrderUpdate(
  language: Language,
  status: OrderUpdateStatus,
  orderNumber: string,
): string {
  return WORDS[language].update[status](plainLine(orderNumber, 24));
}

export function formatOrderCancelled(language: Language, orderNumber: string): string {
  return WORDS[language].cancelled(orderNumber);
}
