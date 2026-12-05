/**
 * Phase 9 data lifecycle and operations:
 *   retention (hourly), workspace exports, workspace purges after the grace
 *   period, and alert evaluation (every 5 minutes).
 */
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import { createGzip } from "node:zlib";
import type postgres from "postgres";
import type { QueueCounts } from "@helixa/jobs";
import { withTenant } from "../db";
import { PermanentJobError, safeError, type Deps } from "../deps";
import { disconnectConnection } from "../processors/connection";
import { exportPath, type LifecycleStorage } from "./storage";

export type LifecycleDeps = {
  storage: LifecycleStorage;
  /** Job counts per queue; null when Redis cannot be reached. */
  queueCounts: () => Promise<Record<string, QueueCounts> | null>;
  /** Optional JSON webhook for alert notifications (Slack-compatible { text }). */
  alertWebhookUrl?: string;
  fetch?: typeof fetch;
};

/** Export sections, in file order (the workspace summary comes first). */
export const EXPORT_SECTIONS = [
  "members",
  "invitations",
  "contacts",
  "contact_consents",
  "conversations",
  "messages",
  "conversation_events",
  "internal_notes",
  "leads",
  "scheduled_messages",
  "keyword_rules",
  "whatsapp_templates",
  "whatsapp_connections",
  "knowledge_sources",
  "ai_usage_records",
  "invoices",
  "audit_logs",
] as const;

const PAGE = 1000;

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

export async function buildExport(
  deps: Deps,
  life: LifecycleDeps,
  job: { tenantId: string; exportId: string },
): Promise<string> {
  const { sql } = deps;
  const [claim] = await sql<{ tenant_id: string | null }[]>`
    select app.start_export(${job.exportId}) as tenant_id
  `;
  if (!claim?.tenant_id) return "skipped";
  if (claim.tenant_id !== job.tenantId) {
    throw new PermanentJobError("Export does not belong to this workspace.");
  }

  const dir = await mkdtemp(join(tmpdir(), "helixa-export-"));
  const file = join(dir, "export.json.gz");
  const counts: Record<string, number> = {};
  try {
    const gzip = createGzip();
    const out = createWriteStream(file, { mode: 0o600 });
    gzip.pipe(out);
    const write = async (chunk: string) => {
      if (!gzip.write(chunk)) await once(gzip, "drain");
    };

    await write(
      `{"format":"helixa-ai-export","version":1,"exported_at":${JSON.stringify(new Date().toISOString())},"workspace":`,
    );
    const [summary] = await sql<{ data: unknown }[]>`
      select data from app.export_page(${job.exportId}, 'workspace', null, 1)
    `;
    await write(JSON.stringify(summary?.data ?? null));

    for (const section of EXPORT_SECTIONS) {
      await write(`,${JSON.stringify(section)}:[`);
      let after: string | null = null;
      let n = 0;
      for (;;) {
        const rows: { key: string; data: unknown }[] = await sql`
          select key, data from app.export_page(${job.exportId}, ${section}, ${after}, ${PAGE})
        `;
        for (const r of rows) await write((n++ ? "," : "") + JSON.stringify(r.data));
        if (rows.length < PAGE) break;
        after = rows[rows.length - 1]!.key;
      }
      await write("]");
      counts[section] = n;
    }
    await write("}");
    gzip.end();
    await finished(out);

    const path = exportPath(job.tenantId, job.exportId);
    const size = await life.storage.uploadExport(job.tenantId, path, file);
    await sql`
      select app.finish_export(${job.exportId}, ${path}, ${size}, ${sql.json(counts)}, null)
    `;
    deps.log.info({ exportId: job.exportId, size, counts }, "export ready");
    return "ready";
  } catch (e) {
    // Recorded on the export; the sweeper queues it again (at most 3 attempts).
    await sql`select app.finish_export(${job.exportId}, null, null, null, ${safeError(e)})`;
    deps.log.warn({ exportId: job.exportId, err: safeError(e) }, "export failed");
    return "failed";
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Workspace purge (after the 14-day grace period)
// ---------------------------------------------------------------------------

export async function purgeTenant(
  deps: Deps,
  life: LifecycleDeps,
  job: { tenantId: string },
): Promise<string> {
  const { sql, log } = deps;
  const [due] =
    await sql`select 1 from app.tenant_deletions_due() d where d.tenant_id = ${job.tenantId}`;
  if (!due) return "not_due";

  // 1. Meta: unsubscribe the app (best effort) and destroy tokens.
  const connections = await withTenant(
    sql,
    job.tenantId,
    (tx) => tx<{ id: string }[]>`select id from public.whatsapp_connections`,
  );
  for (const c of connections) {
    try {
      await disconnectConnection(deps, { tenantId: job.tenantId, connectionId: c.id });
    } catch (e) {
      log.warn(
        { connectionId: c.id, err: safeError(e) },
        "disconnect before purge failed (ignored)",
      );
    }
  }

  // 2. Files: knowledge uploads and exports.
  const objects = await sql<{ bucket: string; name: string }[]>`
    select bucket, name from app.tenant_storage_objects(${job.tenantId})
  `;
  const byBucket = new Map<string, string[]>();
  for (const o of objects) byBucket.set(o.bucket, [...(byBucket.get(o.bucket) ?? []), o.name]);
  for (const [bucket, names] of byBucket) await life.storage.remove(job.tenantId, bucket, names);

  // 3. Database (cascade). Invoices and payment records stay for accounting.
  const [r] = await sql<{ purged: boolean }[]>`select app.purge_tenant(${job.tenantId}) as purged`;
  log.info({ tenantId: job.tenantId, files: objects.length }, "workspace purged");
  return r?.purged ? "purged" : "not_due";
}

// ---------------------------------------------------------------------------
// Retention (hourly)
// ---------------------------------------------------------------------------

export async function retention(deps: Deps, life: LifecycleDeps): Promise<Record<string, number>> {
  const { sql, enqueue, log } = deps;
  const [row] = await sql<{ r: Record<string, number> }[]>`select app.apply_retention() as r`;
  const counts: Record<string, number> = { ...(row?.r ?? {}) };

  const expired = await sql<{ export_id: string; tenant_id: string; file_path: string | null }[]>`
    select export_id, tenant_id, file_path from app.exports_due() where kind = 'expire'
  `;
  for (const e of expired) {
    try {
      if (e.file_path) await life.storage.remove(e.tenant_id, "exports", [e.file_path]);
      await sql`select app.expire_export(${e.export_id})`;
      counts.exports_expired = (counts.exports_expired ?? 0) + 1;
    } catch (err) {
      log.warn({ exportId: e.export_id, err: safeError(err) }, "export expiry failed (will retry)");
    }
  }

  const due = await sql<{ tenant_id: string }[]>`select tenant_id from app.tenant_deletions_due()`;
  for (const d of due) await enqueue.add("tenant.purge", { tenantId: d.tenant_id });
  counts.purges_queued = due.length;
  return counts;
}

// ---------------------------------------------------------------------------
// Alerts (every 5 minutes)
// ---------------------------------------------------------------------------

export type Alert = {
  key: string;
  severity: "warning" | "critical";
  message: string;
  details?: Record<string, unknown>;
};

type Signals = Record<string, number | string>;

/** Pure: turn database signals and queue counts into the set of open alerts. */
export function alertsFrom(signals: Signals, queues: Record<string, QueueCounts> | null): Alert[] {
  const n = (k: string) => Number(signals[k] ?? 0);
  const out: Alert[] = [];
  if (n("outbound_stuck") > 0) {
    out.push({
      key: "outbound.stuck",
      severity: n("outbound_stuck") >= 50 ? "critical" : "warning",
      message: `${n("outbound_stuck")} outgoing messages have waited more than 5 minutes.`,
    });
  }
  if (n("webhooks_backlog") > 0) {
    out.push({
      key: "webhooks.backlog",
      severity: "critical",
      message: `${n("webhooks_backlog")} webhook events have waited more than 10 minutes to be processed.`,
    });
  }
  if (n("webhooks_failed_1h") > 0) {
    out.push({
      key: "webhooks.failed",
      severity: "warning",
      message: `${n("webhooks_failed_1h")} webhook events failed in the last hour.`,
    });
  }
  if (n("connections_permission_issue") > 0) {
    out.push({
      key: "connections.permission_issue",
      severity: "warning",
      message: `${n("connections_permission_issue")} WhatsApp connections have a permission problem.`,
    });
  }
  if (n("sync_deadline_at_risk") > 0) {
    out.push({
      key: "connections.sync_deadline",
      severity: "critical",
      message: `${n("sync_deadline_at_risk")} connections reach Meta's 24-hour sync deadline within 2 hours.`,
    });
  }
  const aiErrors = n("ai_errors_1h");
  const aiTotal = aiErrors + n("ai_replies_1h");
  if (aiErrors >= 5 && aiErrors / aiTotal >= 0.2) {
    out.push({
      key: "ai.errors",
      severity: "warning",
      message: `${aiErrors} of ${aiTotal} AI calls failed in the last hour.`,
    });
  }
  if (n("exports_stuck") > 0) {
    out.push({
      key: "exports.stuck",
      severity: "warning",
      message: `${n("exports_stuck")} data exports have not finished after an hour.`,
    });
  }
  if (n("deletions_overdue") > 0) {
    out.push({
      key: "deletions.overdue",
      severity: "critical",
      message: `${n("deletions_overdue")} workspace deletions are more than a day overdue.`,
    });
  }
  if (!queues) {
    out.push({
      key: "redis.unreachable",
      severity: "critical",
      message: "Redis cannot be reached.",
    });
  } else {
    for (const [name, c] of Object.entries(queues)) {
      if (c.failed >= 25) {
        out.push({
          key: `queue.${name}.failed`,
          severity: "warning",
          message: `The ${name} queue holds ${c.failed} failed jobs (kept for up to 7 days).`,
        });
      }
      if (c.waiting >= 1000) {
        out.push({
          key: `queue.${name}.backlog`,
          severity: "critical",
          message: `${c.waiting} jobs are waiting in the ${name} queue.`,
        });
      }
    }
  }
  return out;
}

export async function evaluateAlerts(deps: Deps, life: LifecycleDeps): Promise<string> {
  const { sql, log } = deps;
  const [row] = await sql<{ s: Signals }[]>`select app.ops_signals() as s`;
  const queues = await life.queueCounts().catch(() => null);
  const alerts = alertsFrom(row?.s ?? {}, queues);
  const changes = await sql<
    { change: "opened" | "resolved"; key: string; severity: string; message: string }[]
  >`select * from app.sync_alerts(${sql.json(alerts as unknown as postgres.JSONValue)})`;

  for (const c of changes) {
    log.warn({ alert: c.key, change: c.change, severity: c.severity }, "alert changed");
    if (!life.alertWebhookUrl) continue;
    const text =
      c.change === "opened"
        ? `[Helixa AI] ${c.severity.toUpperCase()}: ${c.message}`
        : `[Helixa AI] resolved: ${c.message}`;
    try {
      await (life.fetch ?? fetch)(life.alertWebhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
        signal: AbortSignal.timeout(5000),
      });
    } catch (e) {
      log.warn({ err: safeError(e) }, "alert notification failed");
    }
  }
  return `${alerts.length} open`;
}
