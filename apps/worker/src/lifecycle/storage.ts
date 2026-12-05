/**
 * Supabase Storage access for workspace exports and purges (service role key).
 * Narrow on purpose: two buckets, and only paths inside the workspace's own
 * folder (tenant/<uuid>/...). Nothing here can touch another workspace.
 */
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { StorageError } from "../knowledge/storage";

export const EXPORTS_BUCKET = "exports";
const BUCKETS = new Set(["knowledge", EXPORTS_BUCKET]);
const TENANT_PATH = /^tenant\/([0-9a-f-]{36})\/[A-Za-z0-9._/-]{1,300}$/;

export function exportPath(tenantId: string, exportId: string): string {
  return `tenant/${tenantId}/exports/${exportId}.json.gz`;
}

/** Throws unless every path is inside this workspace's folder. */
export function assertTenantPaths(tenantId: string, paths: string[]): void {
  for (const p of paths) {
    const m = TENANT_PATH.exec(p);
    if (!m || m[1] !== tenantId || p.includes("..")) {
      throw new StorageError("Invalid storage path.", 400);
    }
  }
}

export interface LifecycleStorage {
  uploadExport(tenantId: string, path: string, file: string): Promise<number>;
  remove(tenantId: string, bucket: string, paths: string[]): Promise<void>;
}

export function createLifecycleStorage(opts: {
  url: string;
  serviceRoleKey: string;
  fetch?: typeof fetch;
}): LifecycleStorage {
  const doFetch = opts.fetch ?? fetch;
  const base = `${opts.url.replace(/\/$/, "")}/storage/v1/object`;
  const auth = { Authorization: `Bearer ${opts.serviceRoleKey}`, apikey: opts.serviceRoleKey };
  const encode = (path: string) => path.split("/").map(encodeURIComponent).join("/");

  return {
    async uploadExport(tenantId, path, file) {
      assertTenantPaths(tenantId, [path]);
      if (!path.startsWith(`tenant/${tenantId}/exports/`)) {
        throw new StorageError("Invalid export path.", 400);
      }
      const { size } = await stat(file);
      const res = await doFetch(`${base}/${EXPORTS_BUCKET}/${encode(path)}`, {
        method: "POST",
        headers: {
          ...auth,
          "Content-Type": "application/gzip",
          "Content-Length": String(size),
          "x-upsert": "true",
        },
        body: Readable.toWeb(createReadStream(file)) as ReadableStream,
        duplex: "half",
        signal: AbortSignal.timeout(10 * 60_000),
      } as RequestInit);
      if (!res.ok) {
        throw new StorageError(
          res.status === 413
            ? "The export is larger than storage allows."
            : "File storage is unavailable.",
          res.status,
        );
      }
      return size;
    },

    async remove(tenantId, bucket, paths) {
      if (!BUCKETS.has(bucket)) throw new StorageError("Invalid bucket.", 400);
      assertTenantPaths(tenantId, paths);
      for (let i = 0; i < paths.length; i += 100) {
        const res = await doFetch(`${base}/${bucket}`, {
          method: "DELETE",
          headers: { ...auth, "Content-Type": "application/json" },
          body: JSON.stringify({ prefixes: paths.slice(i, i + 100) }),
          signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok && res.status !== 404) {
          throw new StorageError("File storage is unavailable.", res.status);
        }
      }
    },
  };
}
