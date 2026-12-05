/**
 * Supabase Storage access for knowledge files, using the service role key.
 * Deliberately narrow: one bucket, and only object paths of the exact shape
 * tenant/<uuid>/uploads/<uuid>.<ext> — never arbitrary paths.
 */
export const KNOWLEDGE_BUCKET = "knowledge";
const OBJECT_PATH = /^tenant\/[0-9a-f-]{36}\/uploads\/[0-9a-f-]{36}\.(pdf|docx|txt|md|csv)$/;

export interface KnowledgeStorage {
  download(path: string): Promise<Uint8Array>;
  remove(path: string): Promise<void>;
}

export class StorageError extends Error {
  override name = "StorageError";
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
  /** 404 is permanent; other failures are worth a retry. */
  get retryable(): boolean {
    return this.status !== 404 && this.status !== 400;
  }
}

/** The object path must belong to the tenant the job runs for. */
export function assertKnowledgePath(path: string, tenantId: string): void {
  if (!OBJECT_PATH.test(path) || !path.startsWith(`tenant/${tenantId}/`)) {
    throw new StorageError("Invalid knowledge object path.", 400);
  }
}

export function createKnowledgeStorage(opts: {
  url: string;
  serviceRoleKey: string;
  fetch?: typeof fetch;
  maxBytes?: number;
}): KnowledgeStorage {
  const doFetch = opts.fetch ?? fetch;
  const base = `${opts.url.replace(/\/$/, "")}/storage/v1/object`;
  const headers = { Authorization: `Bearer ${opts.serviceRoleKey}`, apikey: opts.serviceRoleKey };
  const maxBytes = opts.maxBytes ?? 20 * 1024 * 1024;
  const encode = (path: string) => path.split("/").map(encodeURIComponent).join("/");

  return {
    async download(path) {
      if (!OBJECT_PATH.test(path)) throw new StorageError("Invalid knowledge object path.", 400);
      const res = await doFetch(`${base}/${KNOWLEDGE_BUCKET}/${encode(path)}`, {
        headers,
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) {
        // Storage reports a missing object as 400 or 404 depending on version.
        const status = res.status === 400 ? 404 : res.status;
        throw new StorageError(
          status === 404 ? "The uploaded file is missing." : "File storage is unavailable.",
          status,
        );
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length > maxBytes) throw new StorageError("The file is too large.", 413);
      return bytes;
    },
    async remove(path) {
      if (!OBJECT_PATH.test(path)) throw new StorageError("Invalid knowledge object path.", 400);
      const res = await doFetch(`${base}/${KNOWLEDGE_BUCKET}`, {
        method: "DELETE",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ prefixes: [path] }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok && res.status !== 404) {
        throw new StorageError("File storage is unavailable.", res.status);
      }
    },
  };
}
