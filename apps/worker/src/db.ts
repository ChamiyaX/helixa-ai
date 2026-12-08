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
    prepare: usePreparedStatements(url, process.env.WORKER_DB_PREPARED_STATEMENTS),
    onnotice: () => {},
    connection: { application_name: "helixa-worker" },
  });
}

/**
 * Prepared statements halve the database round trips of every query with
 * parameters (without them the driver asks the server to describe each query
 * before running it) and let the statements of one transaction travel together.
 * Measured with 31 ms per round trip: a 5-query transaction took 438 ms without
 * and 125 ms with them.
 *
 * They need a connection that stays ours between transactions: a direct
 * connection or a session-mode pooler. Supabase's transaction-mode pooler
 * (port 6543) is not, so they stay off there. WORKER_DB_PREPARED_STATEMENTS
 * ("true" / "false") overrides the automatic choice.
 */
export function usePreparedStatements(url: string, setting: string | undefined): boolean {
  if (setting === "true") return true;
  if (setting === "false") return false;
  try {
    return new URL(url.replace(/^postgres(ql)?:/, "http:")).port !== "6543";
  } catch {
    return false;
  }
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
    const scoped = tx`select set_config('app.tenant_id', ${tenantId}, true)`;
    if (opts.lock) {
      await scoped;
      // Serialize webhook processing per tenant so concurrent jobs cannot race on
      // contact/conversation upserts.
      await tx`select pg_advisory_xact_lock(hashtext(${tenantId}))`;
      return fn(tx);
    }
    // Sent now, ahead of anything fn sends on this connection, but not waited
    // for on its own: it travels with fn's first statement (one round trip
    // fewer per transaction). A connection runs statements strictly in the
    // order they were sent, so fn's statements always see the tenant; if this
    // one failed, the transaction would be aborted and fn's statements with it.
    const sent = scoped.execute();
    sent.catch(() => {});
    const result = await fn(tx);
    await sent;
    return result;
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
