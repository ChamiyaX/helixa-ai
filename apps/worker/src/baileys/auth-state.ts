/**
 * Baileys authentication state kept in Postgres, encrypted with the same KEK
 * keyring as Cloud API tokens (AES-256-GCM, context-bound). Baileys' README
 * asks for a database-backed store in production; the file-based helper is
 * for development only and is not used here.
 *
 * - creds  → encrypted_credentials (kind 'baileys_session')
 * - keys   → baileys_auth_keys (one encrypted row per category/id)
 * Nothing is written once the connection is disconnected: every write takes a
 * share lock on the live connection row, so it cannot race the disconnect
 * trigger that deletes these secrets.
 */
import { BufferJSON, initAuthCreds, proto } from "baileys";
import type {
  AuthenticationCreds,
  AuthenticationState,
  SignalDataSet,
  SignalDataTypeMap,
} from "baileys";
import { decrypt, encrypt, type Keyring } from "@helixa/crypto";
import { withTenant, type Sql } from "../db";

import { keyContext, sessionContext } from "./contexts";

export { keyContext, sessionContext };

export type KeyRow = { category: string; id: string; ciphertext: string | null };

/** Storage seam (Postgres in production, in-memory in unit tests). Holds ciphertext only. */
export interface SessionRepo {
  loadCreds(): Promise<string | null>;
  /** Returns false when the connection is no longer live (nothing written). */
  saveCreds(ciphertext: string, keyVersion: number): Promise<boolean>;
  getKeys(category: string, ids: string[]): Promise<Map<string, string>>;
  /** ciphertext null = delete. Returns false when the connection is no longer live. */
  setKeys(rows: KeyRow[], keyVersion: number): Promise<boolean>;
}

const serialize = (value: unknown) => JSON.stringify(value, BufferJSON.replacer);
const deserialize = <T>(text: string): T => JSON.parse(text, BufferJSON.reviver) as T;

export async function useEncryptedAuthState(
  repo: SessionRepo,
  keyring: Keyring,
  tenantId: string,
  connectionId: string,
): Promise<{ state: AuthenticationState; saveCreds: () => Promise<void>; isNew: boolean }> {
  const stored = await repo.loadCreds();
  const creds: AuthenticationCreds = stored
    ? deserialize<AuthenticationCreds>(
        decrypt(keyring, stored, sessionContext(tenantId, connectionId)),
      )
    : initAuthCreds();

  const state: AuthenticationState = {
    creds,
    keys: {
      async get<T extends keyof SignalDataTypeMap>(type: T, ids: string[]) {
        const found = await repo.getKeys(type, ids);
        const out: { [id: string]: SignalDataTypeMap[T] } = {};
        for (const [id, ciphertext] of found) {
          let value: unknown = deserialize(
            decrypt(keyring, ciphertext, keyContext(tenantId, connectionId, type, id)),
          );
          if (type === "app-state-sync-key" && value) {
            value = proto.Message.AppStateSyncKeyData.fromObject(value as Record<string, unknown>);
          }
          if (value !== null && value !== undefined) out[id] = value as SignalDataTypeMap[T];
        }
        return out;
      },
      async set(data: SignalDataSet) {
        const rows: KeyRow[] = [];
        for (const [category, entries] of Object.entries(data)) {
          for (const [id, value] of Object.entries(entries ?? {})) {
            rows.push({
              category,
              id,
              ciphertext:
                value === null || value === undefined
                  ? null
                  : encrypt(
                      keyring,
                      serialize(value),
                      keyContext(tenantId, connectionId, category, id),
                    ),
            });
          }
        }
        if (rows.length) await repo.setKeys(rows, keyring.activeVersion);
      },
    },
  };

  return {
    state,
    isNew: !stored,
    saveCreds: async () => {
      await repo.saveCreds(
        encrypt(keyring, serialize(state.creds), sessionContext(tenantId, connectionId)),
        keyring.activeVersion,
      );
    },
  };
}

/** Postgres repository, RLS-bound to one tenant through withTenant(). */
export function pgSessionRepo(sql: Sql, tenantId: string, connectionId: string): SessionRepo {
  const liveLock = async (tx: Parameters<Parameters<typeof withTenant>[2]>[0]) => {
    const [row] = await tx<{ id: string }[]>`
      select id from public.whatsapp_connections
       where id = ${connectionId} and provider = 'baileys' and status <> 'disconnected'
       for share`;
    return Boolean(row);
  };
  return {
    loadCreds: () =>
      withTenant(sql, tenantId, async (tx) => {
        const [row] = await tx<{ ciphertext: string | null }[]>`
          select ciphertext from public.encrypted_credentials
           where connection_id = ${connectionId} and kind = 'baileys_session' and revoked_at is null`;
        return row?.ciphertext ?? null;
      }),
    saveCreds: (ciphertext, keyVersion) =>
      withTenant(sql, tenantId, async (tx) => {
        if (!(await liveLock(tx))) return false;
        await tx`
          insert into public.encrypted_credentials (tenant_id, connection_id, kind, ciphertext, key_version)
          values (${tenantId}, ${connectionId}, 'baileys_session', ${ciphertext}, ${keyVersion})
          on conflict (connection_id, kind) where revoked_at is null
          do update set ciphertext = excluded.ciphertext, key_version = excluded.key_version`;
        return true;
      }),
    getKeys: (category, ids) =>
      withTenant(sql, tenantId, async (tx) => {
        if (ids.length === 0) return new Map();
        const rows = await tx<{ key_id: string; ciphertext: string }[]>`
          select key_id, ciphertext from public.baileys_auth_keys
           where connection_id = ${connectionId} and category = ${category}
             and key_id = any(${ids}::text[])`;
        return new Map(rows.map((r) => [r.key_id, r.ciphertext]));
      }),
    setKeys: (rows, keyVersion) =>
      withTenant(sql, tenantId, async (tx) => {
        if (!(await liveLock(tx))) return false;
        const upserts = rows
          .filter((r): r is KeyRow & { ciphertext: string } => r.ciphertext !== null)
          .map((r) => ({
            tenant_id: tenantId,
            connection_id: connectionId,
            category: r.category,
            key_id: r.id,
            ciphertext: r.ciphertext,
            key_version: keyVersion,
          }));
        const deletes = rows.filter((r) => r.ciphertext === null);
        if (upserts.length) {
          await tx`
            insert into public.baileys_auth_keys
              ${tx(upserts, "tenant_id", "connection_id", "category", "key_id", "ciphertext", "key_version")}
            on conflict (connection_id, category, key_id)
            do update set ciphertext = excluded.ciphertext, key_version = excluded.key_version,
                          updated_at = now()`;
        }
        for (const r of deletes) {
          await tx`
            delete from public.baileys_auth_keys
             where connection_id = ${connectionId} and category = ${r.category} and key_id = ${r.id}`;
        }
        return true;
      }),
  };
}

/** In-memory repository for unit tests (still ciphertext only). */
export function memorySessionRepo(): SessionRepo & {
  creds: string | null;
  keys: Map<string, string>;
  live: boolean;
} {
  const repo = {
    creds: null as string | null,
    keys: new Map<string, string>(),
    live: true,
    async loadCreds() {
      return repo.creds;
    },
    async saveCreds(ciphertext: string) {
      if (!repo.live) return false;
      repo.creds = ciphertext;
      return true;
    },
    async getKeys(category: string, ids: string[]) {
      const out = new Map<string, string>();
      for (const id of ids) {
        const v = repo.keys.get(`${category}/${id}`);
        if (v) out.set(id, v);
      }
      return out;
    },
    async setKeys(rows: KeyRow[]) {
      if (!repo.live) return false;
      for (const r of rows) {
        if (r.ciphertext === null) repo.keys.delete(`${r.category}/${r.id}`);
        else repo.keys.set(`${r.category}/${r.id}`, r.ciphertext);
      }
      return true;
    },
  };
  return repo;
}
