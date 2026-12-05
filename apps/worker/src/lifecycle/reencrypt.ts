/**
 * Key rotation: re-encrypt stored WhatsApp tokens with the active KEK version.
 * Run after deploying a new ENCRYPTION_KEK_VERSION with the old key still in
 * ENCRYPTION_KEK_PREVIOUS; remove the old key only once this reports 0 left.
 */
import { reencrypt, type Keyring } from "@helixa/crypto";
import { withTenant, type Sql } from "../db";
import { safeError, tokenContext } from "../deps";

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

  const [left] = await sql<{ n: number }[]>`
    select count(*)::int as n from app.credentials_to_reencrypt(${active}, 1000)`;
  return { reencrypted, failed: failedIds.size, remaining: left?.n ?? 0 };
}
