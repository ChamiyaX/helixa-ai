/**
 * Order management: shared vocabulary and input validation.
 *
 * The database is the authority (supabase/migrations/…_commerce_foundation.sql):
 * prices, stock, delivery fees, totals and status transitions are decided
 * there. What is here only validates input shape and decides which buttons
 * and labels to show; NEXT_ORDER_STATUSES mirrors app.order_transition_allowed.
 */
import { z } from "zod";

export const ORDER_STATUSES = [
  "pending",
  "confirmed",
  "processing",
  "ready_to_ship",
  "shipped",
  "delivered",
  "cancelled",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  pending: "Pending",
  confirmed: "Confirmed",
  processing: "Processing",
  ready_to_ship: "Ready to ship",
  shipped: "Shipped",
  delivered: "Delivered",
  cancelled: "Cancelled",
};

/** Mirrors app.order_transition_allowed in SQL. */
export const NEXT_ORDER_STATUSES: Record<OrderStatus, readonly OrderStatus[]> = {
  pending: ["confirmed", "cancelled"],
  confirmed: ["processing", "ready_to_ship", "cancelled"],
  processing: ["ready_to_ship", "cancelled"],
  ready_to_ship: ["shipped", "delivered", "cancelled"],
  shipped: ["delivered"],
  delivered: [],
  cancelled: [],
};

/** Statuses in which the items of an order can still be changed. */
export const EDITABLE_ORDER_STATUSES = ["pending", "confirmed", "processing"] as const;

export const REFUND_METHODS = ["cash", "bank_transfer", "other"] as const;
export const REFUND_METHOD_LABELS: Record<string, string> = {
  cash: "Cash",
  bank_transfer: "Bank transfer",
  other: "Other",
};

export const PAYMENT_STATUS_LABELS: Record<string, string> = {
  pending: "Unpaid",
  paid: "Paid",
  failed: "Failed",
  partially_refunded: "Partly refunded",
  refunded: "Refunded",
};

export const ORDER_SOURCE_LABELS: Record<string, string> = {
  whatsapp: "WhatsApp",
  website: "Website",
  manual: "Entered by staff",
};

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cod: "Cash on delivery",
  online: "Online payment",
  bank_transfer: "Bank transfer",
  other: "Other",
};

export const PRODUCT_STATUSES = ["draft", "active", "archived"] as const;
export const PRODUCT_STATUS_LABELS: Record<(typeof PRODUCT_STATUSES)[number], string> = {
  draft: "Draft",
  active: "Active",
  archived: "Archived",
};

export const STOCK_ADJUSTMENTS = [
  "stock_in",
  "stock_out",
  "correction",
  "damaged",
  "lost",
  "returned",
] as const;
export const STOCK_MOVEMENT_LABELS: Record<string, string> = {
  stock_in: "Stock in",
  stock_out: "Stock out",
  correction: "Count corrected",
  damaged: "Damaged",
  lost: "Lost",
  returned: "Returned",
  reserve: "Reserved for an order",
  release: "Released (order cancelled)",
  fulfil: "Sent out with an order",
};

/** "LKR 4,500.00". Amounts are shown exactly as stored; nothing is rounded up or down. */
export function formatMoney(amount: number | string | null | undefined, currency: string): string {
  const n = typeof amount === "string" ? Number(amount) : (amount ?? 0);
  const value = Number.isFinite(n) ? n : 0;
  return `${currency} ${value.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * A phone number as typed, to E.164. A leading 0 is read as a local number in
 * the given country ("077 123 4567" with "94" gives "+94771234567").
 */
export function phoneToE164(input: string, defaultCallingCode = "94"): string | null {
  const raw = input.replace(/[\s().-]/g, "");
  if (!raw) return null;
  let digits: string;
  if (raw.startsWith("+")) digits = raw.slice(1);
  else if (raw.startsWith("00")) digits = raw.slice(2);
  else if (raw.startsWith("0")) digits = defaultCallingCode + raw.slice(1);
  else digits = raw;
  return /^[1-9][0-9]{7,14}$/.test(digits) ? `+${digits}` : null;
}

const money = (max = 9_999_999_999) =>
  z.coerce
    .number("Enter an amount.")
    .min(0, "Cannot be negative.")
    .max(max, "Too large.")
    .refine((n) => Math.round(n * 100) === Number((n * 100).toFixed(4)), "At most 2 decimals.");
const optionalMoney = z
  .union([z.literal(""), money()])
  .transform((v) => (v === "" ? null : v))
  .nullable();

export const productSchema = z.object({
  name: z.string().trim().min(1, "Enter a name.").max(120, "At most 120 characters."),
  description: z.string().trim().max(4000, "At most 4000 characters."),
  sku: z.string().trim().max(64, "At most 64 characters."),
  price: money(),
  costPrice: optionalMoney,
  compareAtPrice: optionalMoney,
  categoryId: z.union([z.literal(""), z.uuid()]),
  status: z.enum(PRODUCT_STATUSES),
  featured: z.boolean(),
  trackInventory: z.boolean(),
  lowStockThreshold: z.coerce.number().int("Whole numbers only.").min(0).max(100_000),
});

export const variantSchema = z.object({
  name: z.string().trim().min(1, "Enter a name, e.g. M / Blue.").max(80),
  sku: z.string().trim().max(64),
  priceOverride: optionalMoney,
  active: z.boolean(),
});

export const stockAdjustmentSchema = z.object({
  kind: z.enum(STOCK_ADJUSTMENTS),
  quantity: z.coerce.number().int("Whole numbers only.").min(0).max(1_000_000),
  reason: z.string().trim().max(300),
});

export const deliveryZoneSchema = z.object({
  name: z.string().trim().min(1, "Enter a name.").max(80),
  method: z.enum(["home_delivery", "pickup"]),
  fee: money(),
  freeOver: optionalMoney,
  etaText: z.string().trim().max(80),
  active: z.boolean(),
  isDefault: z.boolean(),
});

export const orderItemInputSchema = z.object({
  product_id: z.uuid(),
  variant_id: z.uuid().nullable(),
  quantity: z.number().int().min(1).max(999),
});

export const manualOrderSchema = z.object({
  customerName: z.string().trim().min(1, "Enter the customer's name.").max(120),
  phone: z.string().trim().max(32),
  line1: z.string().trim().max(200),
  line2: z.string().trim().max(200),
  city: z.string().trim().max(100),
  instructions: z.string().trim().max(300),
  zoneId: z.union([z.literal(""), z.uuid()]),
  note: z.string().trim().max(500),
  discount: money(),
  items: z.array(orderItemInputSchema).min(1, "Add at least one item.").max(50),
  idempotencyKey: z.uuid(),
});

/** Corrections to an order that has not been sent. */
export const orderDetailsSchema = z.object({
  customerName: z.string().trim().min(1, "Enter the customer's name.").max(120),
  phone: z.string().trim().max(32),
  line1: z.string().trim().max(200),
  line2: z.string().trim().max(200),
  city: z.string().trim().max(100),
  instructions: z.string().trim().max(300),
  zoneId: z.union([z.literal(""), z.uuid()]),
  note: z.string().trim().max(500),
  discount: money(),
});

/** Currencies a workspace can choose. The value is a label; nothing is converted. */
export const STORE_CURRENCIES = ["LKR", "USD", "EUR", "GBP", "INR", "AUD", "SGD", "AED"] as const;

/** Social networks a business can link (mirrors public.save_business_profile). */
export const SOCIAL_NETWORKS = [
  "facebook",
  "instagram",
  "tiktok",
  "youtube",
  "x",
  "linkedin",
] as const;
export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number];
export const SOCIAL_LABELS: Record<SocialNetwork, string> = {
  facebook: "Facebook",
  instagram: "Instagram",
  tiktok: "TikTok",
  youtube: "YouTube",
  x: "X (Twitter)",
  linkedin: "LinkedIn",
};

const webLink = z
  .string()
  .trim()
  .max(300, "At most 300 characters.")
  .refine((v) => v === "" || /^https?:\/\/\S+$/i.test(v), "Start the link with https://");

/** Business profile fields beyond the store details (spec: category, address, website, social). */
export const businessProfileSchema = z.object({
  businessCategory: z.string().trim().max(60, "At most 60 characters."),
  address: z.string().trim().max(300, "At most 300 characters."),
  website: webLink,
  social: z.record(z.enum(SOCIAL_NETWORKS), webLink),
});

export const storeSettingsSchema = z.object({
  name: z.string().trim().min(2, "At least 2 characters.").max(80, "At most 80 characters."),
  description: z.string().trim().max(1000, "At most 1000 characters."),
  contactPhone: z
    .string()
    .trim()
    .max(32, "At most 32 characters.")
    .refine((v) => v === "" || phoneToE164(v) !== null, "Enter a full phone number."),
  contactEmail: z.union([z.literal(""), z.email("Enter an email address.").max(254)]),
  currency: z.enum(STORE_CURRENCIES),
  orderPrefix: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{2,6}$/, "2 to 6 letters or digits."),
  codEnabled: z.boolean(),
  /** Public address of the store: /store/<slug>. */
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(
      /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/,
      "3 to 40 lowercase letters, digits or hyphens.",
    ),
  published: z.boolean(),
});

/** What a browser may put in a public store cart: at most 20 lines of at most 20 each. */
export const storeCartSchema = z
  .array(
    z.object({
      product_id: z.uuid(),
      variant_id: z.uuid().nullable(),
      quantity: z.number().int().min(1).max(20),
    }),
  )
  .min(1)
  .max(20);
export type StoreCartLine = z.infer<typeof storeCartSchema>[number];

export const storeCheckoutSchema = z.object({
  name: z.string().trim().min(2, "Enter your name.").max(120, "At most 120 characters."),
  phone: z
    .string()
    .trim()
    .max(32)
    .refine((v) => phoneToE164(v) !== null, "Enter a full phone number."),
  email: z.union([z.literal(""), z.email("Enter an email address.").max(254)]),
  zoneId: z.union([z.literal(""), z.uuid()]),
  line1: z.string().trim().max(200, "At most 200 characters."),
  city: z.string().trim().max(100, "At most 100 characters."),
  note: z.string().trim().max(500, "At most 500 characters."),
  key: z.string().regex(/^[A-Za-z0-9-]{16,80}$/),
});

export const customerSchema = z.object({
  name: z.string().trim().min(1, "Enter a name.").max(120, "At most 120 characters."),
  email: z.union([z.literal(""), z.email("Enter an email address.").max(254)]),
  notes: z.string().trim().max(2000, "At most 2000 characters."),
});
