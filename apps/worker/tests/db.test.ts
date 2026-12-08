/**
 * The worker's tenant scope (RLS depends on it) against the local database:
 * every statement of a transaction must see its own tenant, also when many
 * transactions run at once, with and without prepared statements.
 * Requires: Docker + `npm run setup`.
 */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { withTenant } from "../src/db";
import { localEnv } from "./env";

const env = localEnv();
const pools = [false, true].map((prepare) => ({
  prepare,
  sql: postgres(env.workerDatabaseUrl, { max: 4, prepare, onnotice: () => {} }),
}));

afterAll(async () => {
  await Promise.all(pools.map((p) => p.sql.end({ timeout: 5 })));
});

describe.each(pools)("withTenant (prepared statements: $prepare)", ({ sql }) => {
  it("scopes the first and every later statement to its own tenant", async () => {
    const tenants = Array.from({ length: 6 }, () => randomUUID());
    const runs = Array.from({ length: 300 }, (_, i) => tenants[i % tenants.length]!);
    const seen = await Promise.all(
      runs.map((tenant, i) =>
        withTenant(sql, tenant, async (tx) => {
          // Statements sent together and one after another.
          const [a, b] = await Promise.all([
            tx<{ t: string }[]>`select app.worker_tenant()::text as t, ${i}::int as i`,
            tx<{ t: string }[]>`select current_setting('app.tenant_id', true) as t`,
          ]);
          const c = await tx<{ t: string }[]>`select app.worker_tenant()::text as t`;
          return [a[0]!.t, b[0]!.t, c[0]!.t];
        }),
      ),
    );
    seen.forEach((got, i) => expect(got).toEqual([runs[i], runs[i], runs[i]]));
  });

  it("leaves no tenant behind on the connection", async () => {
    await withTenant(sql, randomUUID(), (tx) => tx`select 1`);
    const rows = await Promise.all(
      Array.from(
        { length: 8 },
        () => sql<{ t: string | null }[]>`
        select nullif(current_setting('app.tenant_id', true), '') as t`,
      ),
    );
    expect(rows.every((r) => r[0]!.t === null)).toBe(true);
  });

  it("rolls back and reports the error when the work fails", async () => {
    const tenant = randomUUID();
    await expect(
      withTenant(sql, tenant, async (tx) => {
        await tx`select 1 / 0`;
      }),
    ).rejects.toThrow(/division by zero/);
    await expect(withTenant(sql, "not-a-uuid", (tx) => tx`select 1`)).rejects.toThrow(
      "Invalid tenant id.",
    );
    const [ok] = await withTenant(
      sql,
      tenant,
      (tx) => tx<{ t: string }[]>`select app.worker_tenant()::text as t`,
    );
    expect(ok!.t).toBe(tenant);
  });

  it("takes the per-tenant lock inside the tenant's scope", async () => {
    const tenant = randomUUID();
    const [row] = await withTenant(
      sql,
      tenant,
      (tx) => tx<{ t: string }[]>`select app.worker_tenant()::text as t`,
      { lock: true },
    );
    expect(row!.t).toBe(tenant);
  });
});
