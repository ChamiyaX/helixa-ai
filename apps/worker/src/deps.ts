import type { Keyring } from "@helixa/crypto";
import type { Enqueuer } from "@helixa/jobs";
import type { GraphClient } from "@helixa/meta/graph";
import type { Sql } from "./db";
import type { AiDeps } from "./processors/ai-reply";
import type { KnowledgeDeps } from "./processors/knowledge";
import type { Logger } from "./logger";

export type Deps = {
  sql: Sql;
  graph: GraphClient;
  keyring: Keyring;
  enqueue: Enqueuer;
  log: Logger;
  /** True when the worker runs against the local mock Graph API. */
  mock: boolean;
  /** Supabase API address; product pictures are sent by their public storage link. */
  storageUrl?: string;
  knowledge: KnowledgeDeps;
  ai: AiDeps;
};

export class PermanentJobError extends Error {
  override name = "PermanentJobError";
}

export const tokenContext = (tenantId: string, connectionId: string) =>
  `tenant:${tenantId}|connection:${connectionId}|meta_business_token`;

/** Short, safe error text for storage (never includes payloads or tokens). */
export function safeError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return msg
    .replace(/Bearer\s+\S+/g, "Bearer [redacted]")
    .replace(/(access_token|code|client_secret)=[^&\s]+/g, "$1=[redacted]")
    .slice(0, 300);
}
