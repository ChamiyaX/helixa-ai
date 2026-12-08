import { describe, expect, it } from "vitest";
import {
  formatMoney,
  manualOrderSchema,
  NEXT_ORDER_STATUSES,
  ORDER_STATUSES,
  phoneToE164,
  productSchema,
} from "./commerce";

describe("commerce", () => {
  it("formats money with two decimals and the currency", () => {
    expect(formatMoney(4500, "LKR")).toBe("LKR 4,500.00");
    expect(formatMoney("1650.5", "LKR")).toBe("LKR 1,650.50");
    expect(formatMoney(null, "USD")).toBe("USD 0.00");
  });

  it("reads phone numbers as typed", () => {
    expect(phoneToE164("077 123 4567")).toBe("+94771234567");
    expect(phoneToE164("+94 (77) 123-4567")).toBe("+94771234567");
    expect(phoneToE164("0094771234567")).toBe("+94771234567");
    expect(phoneToE164("94771234567")).toBe("+94771234567");
    expect(phoneToE164("")).toBeNull();
    expect(phoneToE164("12345")).toBeNull();
    expect(phoneToE164("call me")).toBeNull();
  });

  it("status steps mirror the database policy", () => {
    // Same pairs as app.order_transition_allowed (supabase/tests/database/14_commerce.test.sql
    // exercises the SQL side).
    expect(NEXT_ORDER_STATUSES.pending).toEqual(["confirmed", "cancelled"]);
    expect(NEXT_ORDER_STATUSES.shipped).toEqual(["delivered"]);
    expect(NEXT_ORDER_STATUSES.delivered).toEqual([]);
    expect(NEXT_ORDER_STATUSES.cancelled).toEqual([]);
    for (const s of ORDER_STATUSES) expect(NEXT_ORDER_STATUSES[s]).not.toContain("pending");
  });

  it("validates product input", () => {
    const base = {
      name: "Shirt",
      description: "",
      sku: "",
      price: "1500.50",
      costPrice: "",
      compareAtPrice: "",
      categoryId: "",
      status: "active",
      featured: false,
      trackInventory: true,
      lowStockThreshold: "2",
    };
    const ok = productSchema.parse(base);
    expect(ok.price).toBe(1500.5);
    expect(ok.costPrice).toBeNull();
    expect(productSchema.safeParse({ ...base, price: "-1" }).success).toBe(false);
    expect(productSchema.safeParse({ ...base, price: "1.999" }).success).toBe(false);
    expect(productSchema.safeParse({ ...base, name: " " }).success).toBe(false);
  });

  it("an order needs items and never accepts a price", () => {
    const base = {
      customerName: "Nimal",
      phone: "",
      line1: "",
      line2: "",
      city: "",
      instructions: "",
      zoneId: "",
      note: "",
      discount: "0",
      idempotencyKey: "3f0e6a52-51a8-4f5e-9d59-6a0c6d1f2b11",
    };
    expect(manualOrderSchema.safeParse({ ...base, items: [] }).success).toBe(false);
    const parsed = manualOrderSchema.parse({
      ...base,
      items: [
        {
          product_id: "3f0e6a52-51a8-4f5e-9d59-6a0c6d1f2b12",
          variant_id: null,
          quantity: 2,
          unit_price: 1,
        },
      ],
    });
    expect(parsed.items[0]).not.toHaveProperty("unit_price");
  });
});
