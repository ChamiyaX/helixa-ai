/**
 * Key rotation: re-encrypt stored WhatsApp tokens with the active KEK version.
 * Run after deploying a new ENCRYPTION_KEK_VERSION with the old key still in
 * ENCRYPTION_KEK_PREVIOUS; remove the old key only once this reports 0 left.
 */
import { reencrypt, type Keyring } from "@helixa/crypto";
import { withTenant, type Sql } from "../db";
import { safeError, tokenContext } from "../deps";
import { keyContext, sessionContext } from "../baileys/contexts";

export type ReencryptResult = { reencrypted: number; failed: number; remaining: number };

export async function reencryptCredentials(
  sql: Sql,
  keyring: Keyring,
  log: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void },
): Promise<ReencryptResult> {
  const active = keyring.activeVersion;
  const failedIds = new Set<string>();
  let reencrypted = 0;

  for (;;) {
    const batch = await sql<
      { tenant_id: string; credential_id: string; connection_id: string; key_version: number }[]
    >`select * from app.credentials_to_reencrypt(${active}, 100)`;
    const todo = batch.filter((c) => !failedIds.has(c.credential_id));
    if (todo.length === 0) break;

    for (const c of todo) {
      try {
        await withTenant(sql, c.tenant_id, async (tx) => {
          const [row] = await tx<{ ciphertext: string }[]>`
            select ciphertext from public.encrypted_credentials
             where id = ${c.credential_id} and revoked_at is null for update`;
          if (!row?.ciphertext) return;
          const next = reencrypt(
            keyring,
            row.ciphertext,
            tokenContext(c.tenant_id, c.connection_id),
          );
          await tx`
            update public.encrypted_credentials set ciphertext = ${next}, key_version = ${active}
             where id = ${c.credential_id}`;
        });
        reencrypted++;
      } catch (e) {
        // Usually the old key is missing from ENCRYPTION_KEK_PREVIOUS. Never log values.
        failedIds.add(c.credential_id);
        log.warn(
          { credentialId: c.credential_id, fromVersion: c.key_version, err: safeError(e) },
          "re-encryption failed",
        );
      }
    }
  }

  // Optional Baileys links: their session and signal keys, one connection at a time.
  const baileys = await reencryptBaileysSecrets(sql, keyring, log);
  reencrypted += baileys.reencrypted;

  const [left] = await sql<{ n: number }[]>`
    select count(*)::int as n from app.credentials_to_reencrypt(${active}, 1000)`;
  return {
    reencrypted,
    failed: failedIds.size + baileys.failed,
    remaining: (left?.n ?? 0) + baileys.remaining,
  };
}

async function reencryptBaileysSecrets(
  sql: Sql,
  keyring: Keyring,
  log: { warn: (o: object, m: string) => void },
): Promise<ReencryptResult> {
  const active = keyring.activeVersion;
  const todo = await sql<{ tenant_id: string; connection_id: string }[]>`
    select * from app.baileys_secrets_to_reencrypt(${active})`;
  let reencrypted = 0;
  let failed = 0;
  for (const c of todo) {
    try {
      reencrypted += await withTenant(sql, c.tenant_id, async (tx) => {
        // Same lock as the session store: never races a disconnect.
        const [live] = await tx`
          select id from public.whatsapp_connections
           where id = ${c.connection_id} and status <> 'disconnected' for share`;
        if (!live) return 0;
        let n = 0;
        const creds = await tx<{ id: string; ciphertext: string }[]>`
          select id, ciphertext from public.encrypted_credentials
           where connection_id = ${c.connection_id} and kind = 'baileys_session'
             and revoked_at is null and ciphertext is not null and key_version <> ${active}`;
        for (const k of creds) {
          const next = reencrypt(
            keyring,
            k.ciphertext,
            sessionContext(c.tenant_id, c.connection_id),
          );
          await tx`update public.encrypted_credentials set ciphertext = ${next}, key_version = ${active}
                    where id = ${k.id}`;
          n++;
        }
        const keys = await tx<{ category: string; key_id: string; ciphertext: string }[]>`
          select category, key_id, ciphertext from public.baileys_auth_keys
           where connection_id = ${c.connection_id} and key_version <> ${active}`;
        for (const k of keys) {
          const next = reencrypt(
            keyring,
            k.ciphertext,
            keyContext(c.tenant_id, c.connection_id, k.category, k.key_id),
          );
          await tx`update public.baileys_auth_keys set ciphertext = ${next}, key_version = ${active}
                    where connection_id = ${c.connection_id} and category = ${k.category}
                      and key_id = ${k.key_id}`;
          n++;
        }
        return n;
      });
    } catch (e) {
      failed++;
      log.warn(
        { connectionId: c.connection_id, err: safeError(e) },
        "baileys re-encryption failed",
      );
    }
  }
  const [left] = await sql<{ n: number }[]>`
    select count(*)::int as n from app.baileys_secrets_to_reencrypt(${active})`;
  return { reencrypted, failed, remaining: left?.n ?? 0 };
}
