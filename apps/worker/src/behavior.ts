/**
 * The active Global AI Behavior for the worker, cached by version.
 *
 * Every reply already reads the active version number with its configuration
 * query (one integer). Only when it differs from the cached one is the full
 * configuration and instruction list read and compiled again, so a platform
 * admin's change applies to the next reply in every business, with no restart
 * and no stale cache. An invalid stored configuration falls back to the
 * defaults (and is logged); a read failure keeps the last good version, or the
 * defaults when there is none.
 */
import {
  compileBehavior,
  DEFAULT_COMPILED,
  type CompiledBehavior,
  type GlobalInstruction,
} from "@helixa/ai/behavior";
import type { Sql, Tx } from "./db";

let cached: CompiledBehavior | null = null;

type Row = {
  version: number;
  config: unknown;
  instructions: GlobalInstruction[] | null;
};

/** Read and compile the active version. */
export async function readBehavior(q: Sql | Tx): Promise<CompiledBehavior> {
  const [row] = await q<Row[]>`
    select s.version, s.config,
           (select jsonb_agg(jsonb_build_object(
                     'id', i.id, 'title', i.title, 'description', i.description,
                     'category', i.category, 'priority', i.priority, 'enabled', i.enabled,
                     'updatedAt', i.updated_at))
              from public.ai_global_instructions i where i.enabled) as instructions
      from public.platform_ai_settings s where s.id`;
  if (!row) return DEFAULT_COMPILED;
  return compileBehavior(row.version, row.config, row.instructions ?? []);
}

/**
 * The compiled behaviour for `version` (the active version the caller just
 * read). Reuses the cached one when the version matches.
 */
export async function activeBehavior(
  sql: Sql,
  version: number | null,
  log?: { warn: (o: object, m: string) => void },
): Promise<CompiledBehavior> {
  if (version === null) return DEFAULT_COMPILED;
  if (cached && cached.version === version) return cached;
  try {
    const fresh = await readBehavior(sql);
    if (!fresh.valid)
      log?.warn({ version: fresh.version }, "global AI behavior invalid; using defaults");
    cached = fresh;
    return fresh;
  } catch (e) {
    log?.warn({ err: String(e) }, "global AI behavior unreadable; using the last good version");
    return cached ?? DEFAULT_COMPILED;
  }
}

/** For tests: forget the cached version. */
export function resetBehaviorCache(): void {
  cached = null;
}
