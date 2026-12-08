/**
 * Order service under concurrency, over the real Data API with real sessions
 * (pgTAP runs in one transaction, so it cannot show this).
 * Requires: Docker + `npm run setup` (seeded database).
 */
import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import type { Database } from "@/lib/database.types";
import { SEED, SEED_PASSWORD, loadLocalEnv } from "../helpers/env";

const env = loadLocalEnv();
const T = SEED.acmeTenantId;
const nullArg = null as unknown as string;

async function signedIn(email: string): Promise<SupabaseClient<Database>> {
  const client = createClient<Database>(env.url, env.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await client.auth.signInWithPassword({ email, password: SEED_PASSWORD });
  if (error) throw new Error(`Sign-in failed for ${email}: ${error.message}`);
  return client;
}

describe("orders under concurrency", () => {
  let owner: SupabaseClient<Database>;
  let agent: SupabaseClient<Database>;
  let beta: SupabaseClient<Database>;
  let productId: string;
  let inventoryId: string;

  const order = (client: SupabaseClient<Database>, key: string, quantity = 1) =>
    client.rpc("create_manual_order", {
      p_tenant: T,
      p_customer: { name: "Concurrency Test", phone: "" },
      p_items: [{ product_id: productId, variant_id: null, quantity }],
      p_zone: nullArg,
      p_address: { line1: "1 Test Road", city: "Colombo" },
      p_payment_method: "cod",
      p_note: "",
      p_discount: 0,
      p_idempotency_key: key,
    });
  const stock = async () => {
    const { data } = await owner
      .from("inventory")
      .select("on_hand, reserved")
      .eq("id", inventoryId)
      .single();
    return data!;
  };

  beforeAll(async () => {
    [owner, agent, beta] = await Promise.all([
      signedIn("owner@acme.test"),
      signedIn("agent@acme.test"),
      signedIn("owner@beta.test"),
    ]);
    const created = await owner.rpc("save_product", {
      p_tenant: T,
      p_product: nullArg,
      p_data: { name: `Race ${randomUUID().slice(0, 8)}`, price: 100, status: "active" },
    });
    expect(created.error).toBeNull();
    productId = created.data as string;
    const inv = await owner.from("inventory").select("id").eq("product_id", productId).single();
    inventoryId = inv.data!.id;
    const stocked = await owner.rpc("adjust_stock", {
      p_tenant: T,
      p_inventory: inventoryId,
      p_kind: "stock_in",
      p_quantity: 5,
      p_reason: "test",
    });
    expect(stocked.error).toBeNull();
  });

  it("12 simultaneous orders for 5 items: exactly 5 succeed, nothing is oversold", async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => order(i % 2 ? owner : agent, randomUUID())),
    );
    const ok = results.filter((r) => !r.error);
    const refused = results.filter((r) => r.error);
    expect(ok).toHaveLength(5);
    expect(refused).toHaveLength(7);
    for (const r of refused) expect(r.error!.code).toBe("HX050");
    expect(await stock()).toEqual({ on_hand: 5, reserved: 5 });

    const { data: orders } = await owner
      .from("orders")
      .select("order_number")
      .in(
        "id",
        ok.map((r) => r.data as string),
      );
    expect(new Set(orders!.map((o) => o.order_number)).size).toBe(5);
  });

  it("the same request sent 6 times at once creates one order", async () => {
    await owner.rpc("adjust_stock", {
      p_tenant: T,
      p_inventory: inventoryId,
      p_kind: "stock_in",
      p_quantity: 3,
      p_reason: "test",
    });
    const key = randomUUID();
    const results = await Promise.all(Array.from({ length: 6 }, () => order(agent, key)));
    for (const r of results) expect(r.error).toBeNull();
    expect(new Set(results.map((r) => r.data)).size).toBe(1);
    expect(await stock()).toEqual({ on_hand: 8, reserved: 6 });
  });

  it("cancelling and shipping at the same moment: stock moves once", async () => {
    const key = randomUUID();
    const { data: id } = await order(owner, key);
    const before = await stock();
    await owner.rpc("set_order_status", {
      p_tenant: T,
      p_order: id as string,
      p_status: "confirmed",
    });
    await owner.rpc("set_order_status", {
      p_tenant: T,
      p_order: id as string,
      p_status: "ready_to_ship",
    });
    const [ship, cancel] = await Promise.all([
      owner.rpc("set_order_status", { p_tenant: T, p_order: id as string, p_status: "shipped" }),
      agent.rpc("set_order_status", {
        p_tenant: T,
        p_order: id as string,
        p_status: "cancelled",
        p_reason: "race",
      }),
    ]);
    // Exactly one wins; the other is refused as an invalid step.
    expect([ship.error, cancel.error].filter(Boolean)).toHaveLength(1);
    const after = await stock();
    if (!ship.error) {
      expect(cancel.error!.code).toBe("HX052");
      expect(after).toEqual({ on_hand: before.on_hand - 1, reserved: before.reserved - 1 });
    } else {
      expect(ship.error.code).toBe("HX052");
      expect(after).toEqual({ on_hand: before.on_hand, reserved: before.reserved - 1 });
    }
  });

  it("another workspace cannot read or order any of it", async () => {
    const products = await beta.from("products").select("id").eq("id", productId);
    expect(products.data).toEqual([]);
    const orders = await beta.from("orders").select("id").eq("tenant_id", T);
    expect(orders.data).toEqual([]);
    const refused = await order(beta, randomUUID());
    expect(refused.error?.code).toBe("HX003");
    const direct = await owner.from("inventory").update({ on_hand: 999 }).eq("id", inventoryId);
    expect(direct.error?.code).toBe("42501");
  });
});
