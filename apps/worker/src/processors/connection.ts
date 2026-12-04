/**
 * Coexistence onboarding after Embedded Signup (order per Meta docs, see
 * docs/meta-coexistence-research.md §2.4):
 *   exchange code → cross-check IDs with the token → store token (encrypted)
 *   → subscribe app → verify is_on_biz_app → request contacts + history sync
 *   (each ONCE, within 24 hours) → connected.
 * Phone registration (/register) is deliberately skipped for coexistence.
 *
 * Network calls happen outside database transactions.
 */
import { decrypt, encrypt } from "@helixa/crypto";
import { GraphApiError } from "@helixa/meta/graph";
import { auditWorker, withTenant, type Tx } from "../db";
import { safeError, tokenContext, type Deps } from "../deps";
import { changeConnectionState, type Route } from "./handlers";

type ConnectionRow = {
  id: string;
  tenant_id: string;
  status: string;
  is_mock: boolean;
  messaging_account_id: string;
  phone_number_id: string;
  contacts_sync_status: string;
  history_sync_status: string;
  sync_deadline_at: Date | null;
};

async function loadConnection(tx: Tx, connectionId: string): Promise<ConnectionRow | undefined> {
  const [row] = await tx<ConnectionRow[]>`
    select id, tenant_id, status, is_mock, messaging_account_id, phone_number_id,
           contacts_sync_status, history_sync_status, sync_deadline_at
    from public.whatsapp_connections where id = ${connectionId}
  `;
  return row;
}

async function recordError(tx: Tx, connectionId: string, e: unknown) {
  const code = e instanceof GraphApiError ? e.code : null;
  const message = e instanceof GraphApiError ? e.title : "Unexpected error";
  await tx`
    update public.whatsapp_connections
    set last_error_code = ${code?.slice(0, 32) ?? null}, last_error_message = ${message.slice(0, 300)}
    where id = ${connectionId}
  `;
}

/** Decrypt the active token for a connection (null if none). */
export async function loadToken(
  tx: Tx,
  tenantId: string,
  connectionId: string,
  includeRevoked = false,
) {
  const [cred] = await tx<{ ciphertext: string | null }[]>`
    select ciphertext from public.encrypted_credentials
    where connection_id = ${connectionId} and kind = 'meta_business_token'
      and (${includeRevoked} or revoked_at is null)
    order by created_at desc limit 1
  `;
  return { ciphertext: cred?.ciphertext ?? null, context: tokenContext(tenantId, connectionId) };
}

export async function finalizeConnection(
  deps: Deps,
  job: { tenantId: string; connectionId: string; code: string },
  attempt: { final: boolean },
): Promise<string> {
  const { sql, graph, keyring, log } = deps;
  const route: Route = { tenantId: job.tenantId, connectionId: job.connectionId };
  const conn = await withTenant(sql, job.tenantId, (tx) => loadConnection(tx, job.connectionId));
  if (!conn || conn.status !== "onboarding") return "skipped";

  const fail = (reason: string, e?: unknown) =>
    withTenant(sql, job.tenantId, async (tx) => {
      if (e) await recordError(tx, job.connectionId, e);
      if (reason === "PERMISSION_DENIED") {
        await changeConnectionState(tx, route, { type: "permission_denied" });
      } else if (reason === "PHONE_IN_USE") {
        await changeConnectionState(tx, route, { type: "phone_in_use" });
      } else {
        await changeConnectionState(tx, route, { type: "signup_failed", reason });
      }
      return reason;
    });

  if (conn.is_mock !== deps.mock) return fail("MOCK_NOT_ALLOWED");

  // 1. Exchange the code (5-minute TTL, single use).
  let token: string;
  let expiresIn: number | null;
  try {
    ({ accessToken: token, expiresIn } = await graph.exchangeCode(job.code));
  } catch (e) {
    if (e instanceof GraphApiError && e.retryable && !attempt.final) throw e;
    log.warn({ connectionId: job.connectionId, err: safeError(e) }, "code exchange failed");
    return fail("SIGNUP_FAILED", e);
  }

  // 2. Cross-check the browser-reported IDs with what the token can actually access.
  let info: Awaited<ReturnType<typeof graph.getPhoneNumber>>;
  try {
    const phones = await graph.listPhoneNumberIds(token, conn.messaging_account_id);
    if (!phones.includes(conn.phone_number_id)) return fail("ACCOUNT_MISMATCH");
    info = await graph.getPhoneNumber(token, conn.phone_number_id);
  } catch (e) {
    if (e instanceof GraphApiError && (e.kind === "permission" || e.kind === "auth")) {
      return fail("PERMISSION_DENIED", e);
    }
    // The code is spent; a retry would need a new signup anyway.
    return fail("SIGNUP_FAILED", e);
  }

  // 3. Is this number already connected to a different tenant?
  const [other] = await sql<{ tenant_id: string; status: string }[]>`
    select tenant_id, status from app.route_whatsapp(${conn.phone_number_id}, null)
  `;
  if (other && other.status === "connected" && other.tenant_id !== job.tenantId) {
    return fail("PHONE_IN_USE");
  }

  // 4. Store the token (envelope-encrypted, bound to tenant + connection).
  const ciphertext = encrypt(keyring, token, tokenContext(job.tenantId, job.connectionId));
  await withTenant(sql, job.tenantId, async (tx) => {
    await tx`
      update public.encrypted_credentials set revoked_at = now()
      where connection_id = ${job.connectionId} and revoked_at is null
    `;
    await tx`
      insert into public.encrypted_credentials (tenant_id, connection_id, kind, ciphertext, key_version, expires_at)
      values (${job.tenantId}, ${job.connectionId}, 'meta_business_token', ${ciphertext}, ${keyring.activeVersion},
              ${expiresIn ? new Date(Date.now() + expiresIn * 1000) : null})
    `;
    await tx`
      update public.whatsapp_connections set
        display_phone_number = ${info.displayPhoneNumber?.slice(0, 32) ?? null},
        verified_name = ${info.verifiedName?.slice(0, 200) ?? null},
        is_on_biz_app = ${info.isOnBizApp},
        platform_type = ${info.platformType?.slice(0, 32) ?? null},
        sync_deadline_at = coalesce(sync_deadline_at, now() + interval '24 hours'),
        last_error_code = null, last_error_message = null
      where id = ${job.connectionId}
    `;
  });

  // 5. Coexistence only: numbers not on the WhatsApp Business App are out of scope.
  if (!info.isOnBizApp) {
    return withTenant(sql, job.tenantId, async (tx) => {
      await changeConnectionState(tx, route, {
        type: "verified",
        isOnBizApp: false,
        syncsRequested: false,
      });
      return "unsupported";
    });
  }

  // 6. Subscribe our app to the account's webhooks (idempotent).
  try {
    await graph.subscribeApp(token, conn.messaging_account_id);
    await withTenant(
      sql,
      job.tenantId,
      (tx) =>
        tx`update public.whatsapp_connections set subscribed_at = now() where id = ${job.connectionId}`,
    );
  } catch (e) {
    if (e instanceof GraphApiError && (e.kind === "permission" || e.kind === "auth")) {
      return fail("PERMISSION_DENIED", e);
    }
    return fail("SIGNUP_FAILED", e);
  }

  // 7. Request the one-time syncs, then mark the connection state.
  const syncsRequested = await requestPendingSyncs(deps, job.tenantId, job.connectionId, token);
  return withTenant(sql, job.tenantId, async (tx) => {
    try {
      const next = await changeConnectionState(
        tx,
        route,
        { type: "verified", isOnBizApp: true, syncsRequested },
        { phone_number_id: conn.phone_number_id, mock: conn.is_mock },
      );
      if (next === "connected" || next === "action_required") {
        await auditWorker(
          tx,
          job.tenantId,
          "whatsapp.connected",
          { type: "whatsapp_connection", id: job.connectionId },
          {
            display_phone_number: info.displayPhoneNumber,
            syncs_requested: syncsRequested,
          },
        );
      }
      return next ?? "skipped";
    } catch (e) {
      // Unique index: the number got connected to another tenant in the meantime.
      if ((e as { code?: string }).code === "23505") throw new PhoneInUseError();
      throw e;
    }
  }).catch(async (e) => {
    if (e instanceof PhoneInUseError) return fail("PHONE_IN_USE");
    throw e;
  });
}

class PhoneInUseError extends Error {}

/**
 * Request contacts and history sync, each at most once. The status column is
 * updated right after each successful call so a retry never repeats it.
 * Returns true when both have been requested.
 */
export async function requestPendingSyncs(
  deps: Deps,
  tenantId: string,
  connectionId: string,
  token: string,
): Promise<boolean> {
  const { sql, graph, log } = deps;
  const conn = await withTenant(sql, tenantId, (tx) => loadConnection(tx, connectionId));
  if (!conn) return false;
  if (conn.sync_deadline_at && conn.sync_deadline_at.getTime() < Date.now()) return false;

  const steps = [
    {
      column: "contacts_sync_status",
      current: conn.contacts_sync_status,
      type: "smb_app_state_sync",
    },
    { column: "history_sync_status", current: conn.history_sync_status, type: "history" },
  ] as const;
  let all = true;
  for (const step of steps) {
    if (step.current !== "pending") continue;
    try {
      await graph.requestSmbSync(token, conn.phone_number_id, step.type);
      await withTenant(sql, tenantId, (tx) =>
        step.column === "contacts_sync_status"
          ? tx`update public.whatsapp_connections set contacts_sync_status = 'requested' where id = ${connectionId}`
          : tx`update public.whatsapp_connections set history_sync_status = 'requested' where id = ${connectionId}`,
      );
    } catch (e) {
      all = false;
      log.warn({ connectionId, sync: step.type, err: safeError(e) }, "sync request failed");
      await withTenant(sql, tenantId, async (tx) => {
        await recordError(tx, connectionId, e);
        // Permanent errors will not succeed on retry; ambiguous ones might have succeeded.
        if (e instanceof GraphApiError && e.kind === "permanent") {
          if (step.column === "contacts_sync_status") {
            await tx`update public.whatsapp_connections set contacts_sync_status = 'failed' where id = ${connectionId}`;
          } else {
            await tx`update public.whatsapp_connections set history_sync_status = 'failed' where id = ${connectionId}`;
          }
        }
      });
    }
  }
  return all;
}

/** Sweeper-driven retry while the 24h window is open. */
export async function retrySyncs(deps: Deps, job: { tenantId: string; connectionId: string }) {
  const route: Route = { tenantId: job.tenantId, connectionId: job.connectionId };
  const { ciphertext, context } = await withTenant(deps.sql, job.tenantId, (tx) =>
    loadToken(tx, job.tenantId, job.connectionId),
  );
  if (!ciphertext) return "no-token";
  const done = await requestPendingSyncs(
    deps,
    job.tenantId,
    job.connectionId,
    decrypt(deps.keyring, ciphertext, context),
  );
  if (!done) return "pending";
  return withTenant(deps.sql, job.tenantId, async (tx) => {
    await changeConnectionState(tx, route, { type: "syncs_completed" });
    return "connected";
  });
}

/** After a user disconnects: unsubscribe from Meta (best effort) and destroy the token. */
export async function disconnectConnection(
  deps: Deps,
  job: { tenantId: string; connectionId: string },
) {
  const { sql, graph, keyring, log } = deps;
  const { ciphertext, context } = await withTenant(sql, job.tenantId, (tx) =>
    loadToken(tx, job.tenantId, job.connectionId, true),
  );
  const conn = await withTenant(sql, job.tenantId, (tx) => loadConnection(tx, job.connectionId));
  if (ciphertext && conn && conn.is_mock === deps.mock) {
    try {
      await graph.unsubscribeApp(decrypt(keyring, ciphertext, context), conn.messaging_account_id);
    } catch (e) {
      log.warn(
        { connectionId: job.connectionId, err: safeError(e) },
        "unsubscribe failed (ignored)",
      );
    }
  }
  await purgeCredentials(deps, job.tenantId, job.connectionId);
  return "disconnected";
}

export async function purgeCredentials(deps: Deps, tenantId: string, connectionId: string) {
  await withTenant(
    deps.sql,
    tenantId,
    (tx) =>
      tx`
      update public.encrypted_credentials
      set ciphertext = null, revoked_at = coalesce(revoked_at, now())
      where connection_id = ${connectionId} and revoked_at is not null
    `,
  );
}
