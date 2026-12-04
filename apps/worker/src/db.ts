import postgres from "postgres";

export type Sql = postgres.Sql;
export type Tx = postgres.TransactionSql;

/**
 * The worker connects as a login role that is a member of `helixa_worker`.
 * Every tenant-scoped statement runs inside withTenant(), which sets
 * app.tenant_id for that transaction only, so RLS confines it to one tenant.
 */
export function createSql(url: string, max = 10): Sql {
  return postgres(url, {
    max,
    idle_timeout: 30,
    connect_timeout: 10,
    prepare: false,
    onnotice: () => {},
    connection: { application_name: "helixa-worker" },
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function withTenant<T>(
  sql: Sql,
  tenantId: string,
  fn: (tx: Tx) => Promise<T>,
  opts: { lock?: boolean } = {},
): Promise<T> {
  if (!UUID.test(tenantId)) throw new Error("Invalid tenant id.");
  return sql.begin(async (tx) => {
    await tx`select set_config('app.tenant_id', ${tenantId}, true)`;
    // Serialize webhook processing per tenant so concurrent jobs cannot race on
    // contact/conversation upserts.
    if (opts.lock) await tx`select pg_advisory_xact_lock(hashtext(${tenantId}))`;
    return fn(tx);
  }) as Promise<T>;
}

export async function auditWorker(
  tx: Tx,
  tenantId: string,
  action: string,
  target: { type: string; id: string },
  metadata: Record<string, unknown> = {},
): Promise<void> {
  await tx`
    insert into public.audit_logs (tenant_id, actor_type, action, target_type, target_id, metadata)
    values (${tenantId}, 'worker', ${action}, ${target.type}, ${target.id}, ${tx.json(metadata as postgres.JSONValue)})
  `;
}
