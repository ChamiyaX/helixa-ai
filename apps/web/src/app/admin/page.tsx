import type { Metadata } from "next";
import { queueCounts, type QueueCounts } from "@helixa/jobs";
import { getPlatformContext } from "@/lib/platform";
import { metaEnv } from "@/lib/meta-env";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, Badge } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatDateTime } from "@/lib/utils";

export const metadata: Metadata = { title: "Overview" };
export const dynamic = "force-dynamic";

type Overview = {
  tenants: Record<string, number> | null;
  subscriptions: Record<string, number> | null;
  connections: Record<string, number> | null;
  webhooks_24h: Record<string, number> | null;
  open_invoices: number;
  overdue_invoices: number;
  messages_pending: number;
};

async function workerHealth(): Promise<"ok" | "down" | "not_configured"> {
  const url = process.env.WORKER_HEALTH_URL;
  if (!url || !/^https?:\/\//.test(url)) return "not_configured";
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2000), cache: "no-store" });
    return res.ok ? "ok" : "down";
  } catch {
    return "down";
  }
}

async function queues(): Promise<Record<string, QueueCounts> | null> {
  try {
    return await queueCounts(metaEnv().REDIS_URL);
  } catch {
    return null;
  }
}

/** Run a query and measure how long it took (database latency on the health card). */
async function timed<T extends object>(run: () => PromiseLike<T>): Promise<T & { ms: number }> {
  const started = performance.now();
  const result = await run();
  return { ...result, ms: Math.round(performance.now() - started) };
}

function Counts({ data, testId }: { data: Record<string, number> | null; testId?: string }) {
  const entries = Object.entries(data ?? {});
  if (entries.length === 0) return <p className="text-sm text-muted-foreground">None</p>;
  return (
    <dl className="flex flex-wrap gap-2" data-testid={testId}>
      {entries.map(([k, v]) => (
        <div key={k} className="rounded-md border border-border px-2 py-1 text-sm">
          <dt className="inline text-muted-foreground">{k.replace(/_/g, " ")}: </dt>
          <dd className="inline font-medium tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export default async function AdminOverviewPage() {
  await getPlatformContext("/admin");
  const supabase = await createClient();
  const [{ data, error, ms: dbMs }, q, worker, alerts] = await Promise.all([
    timed(() => supabase.rpc("admin_overview")),
    queues(),
    workerHealth(),
    supabase
      .from("system_alerts")
      .select("key, severity, message, opened_at, last_seen_at")
      .is("resolved_at", null)
      .order("severity", { ascending: true })
      .order("opened_at", { ascending: false })
      .limit(50),
  ]);
  const openAlerts = alerts.data ?? [];
  const o = (data ?? null) as Overview | null;

  return (
    <>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Platform overview</h1>
        <p className="text-sm text-muted-foreground">
          Workspaces, billing and system health. No customer content.
        </p>
      </div>

      <Card data-testid="alerts">
        <CardHeader>
          <CardTitle>Open alerts</CardTitle>
          <CardDescription>
            Checked by the worker every 5 minutes. Alerts close by themselves once the cause is
            gone.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {alerts.error ? (
            <Alert variant="error">Alerts could not be loaded.</Alert>
          ) : openAlerts.length === 0 ? (
            <p className="text-sm text-muted-foreground">No open alerts.</p>
          ) : (
            <ul className="space-y-2">
              {openAlerts.map((a) => (
                <li key={a.key} className="flex flex-wrap items-start gap-2 text-sm">
                  <Badge variant={a.severity === "critical" ? "danger" : "warning"}>
                    {a.severity}
                  </Badge>
                  <span className="min-w-0 flex-1">{a.message}</span>
                  <span className="text-xs text-muted-foreground">
                    since {formatDateTime(a.opened_at)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>System health</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-3 text-sm" data-testid="health">
            <span>
              Database{" "}
              {error ? (
                <Badge variant="danger">error</Badge>
              ) : (
                <Badge variant="success">ok · {dbMs} ms</Badge>
              )}
            </span>
            <span>
              Redis{" "}
              {q ? (
                <Badge variant="success">ok</Badge>
              ) : (
                <Badge variant="danger">unreachable</Badge>
              )}
            </span>
            <span>
              Worker{" "}
              {worker === "ok" ? (
                <Badge variant="success">ok</Badge>
              ) : worker === "down" ? (
                <Badge variant="danger">not responding</Badge>
              ) : (
                <Badge variant="neutral">set WORKER_HEALTH_URL to check</Badge>
              )}
            </span>
          </div>
          {o && o.messages_pending > 0 ? (
            <Alert variant="warning">
              {o.messages_pending} outgoing messages have waited more than 5 minutes. Check the
              worker and the outbound queue.
            </Alert>
          ) : null}
          {q ? (
            <Table data-testid="queues">
              <THead>
                <TR>
                  <TH>Queue</TH>
                  <TH>Waiting</TH>
                  <TH>Active</TH>
                  <TH>Delayed</TH>
                  <TH>Failed</TH>
                  <TH>Completed (kept)</TH>
                </TR>
              </THead>
              <TBody>
                {Object.entries(q).map(([name, c]) => (
                  <TR key={name}>
                    <TD className="font-mono text-xs">{name}</TD>
                    <TD className="tabular-nums">{c.waiting}</TD>
                    <TD className="tabular-nums">{c.active}</TD>
                    <TD className="tabular-nums">{c.delayed}</TD>
                    <TD
                      className={
                        c.failed > 0 ? "font-medium text-destructive tabular-nums" : "tabular-nums"
                      }
                    >
                      {c.failed}
                    </TD>
                    <TD className="tabular-nums text-muted-foreground">{c.completed}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          ) : null}
        </CardContent>
      </Card>

      {o ? (
        <div className="grid gap-4 md:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Workspaces</CardTitle>
            </CardHeader>
            <CardContent>
              <Counts data={o.tenants} testId="tenant-counts" />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Subscriptions</CardTitle>
            </CardHeader>
            <CardContent>
              <Counts data={o.subscriptions} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>WhatsApp connections</CardTitle>
            </CardHeader>
            <CardContent>
              <Counts data={o.connections} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Webhook events (24 h)</CardTitle>
              <CardDescription>By processing status.</CardDescription>
            </CardHeader>
            <CardContent>
              <Counts data={o.webhooks_24h} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Invoices</CardTitle>
            </CardHeader>
            <CardContent className="text-sm">
              {o.open_invoices} open, of which{" "}
              <span className={o.overdue_invoices > 0 ? "font-medium text-destructive" : ""}>
                {o.overdue_invoices} overdue
              </span>
              .
            </CardContent>
          </Card>
        </div>
      ) : (
        <Alert variant="error">Could not load the overview.</Alert>
      )}
    </>
  );
}
