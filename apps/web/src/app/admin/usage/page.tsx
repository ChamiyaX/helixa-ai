import type { Metadata } from "next";
import Link from "next/link";
import { formatMoney } from "@helixa/billing";
import { getPlatformContext } from "@/lib/platform";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatBytes, type Usage } from "@/components/usage";

export const metadata: Metadata = { title: "Usage & cost" };

function recentMonths(): string[] {
  const now = new Date();
  return Array.from({ length: 12 }, (_, i) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7),
  );
}

const num = new Intl.NumberFormat("en-GB");
const usd = (v: number) => formatMoney(Math.round(v * 100), "USD", "en-US");

export default async function AdminUsagePage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string }>;
}) {
  await getPlatformContext("/admin/usage");
  const { month: raw } = await searchParams;
  const months = recentMonths();
  const month = raw && months.includes(raw) ? raw : months[0]!;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_usage_report", { p_month: `${month}-01` });
  if (error) throw new Error("Failed to load usage.");
  const rows = (data ?? []).map((r) => ({ ...r, u: r.usage as unknown as Usage }));
  const total = rows.reduce(
    (t, r) => ({
      replies: t.replies + r.u.ai.replies,
      tokens: t.tokens + r.u.ai.input_tokens + r.u.ai.output_tokens,
      cost: t.cost + Number(r.u.ai.cost_usd),
      inbound: t.inbound + r.u.whatsapp.inbound,
      outbound: t.outbound + r.u.whatsapp.outbound_api,
      templates: t.templates + r.u.whatsapp.outbound_templates,
      storage: t.storage + r.u.storage_bytes,
      seats: t.seats + r.u.seats,
    }),
    { replies: 0, tokens: 0, cost: 0, inbound: 0, outbound: 0, templates: 0, storage: 0, seats: 0 },
  );

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Usage &amp; cost</h1>
          <p className="text-sm text-muted-foreground">
            Per workspace, in each workspace&apos;s own time zone. AI cost is an estimate from
            published model prices. WhatsApp (Meta) charges are billed to each business directly and
            are not shown as money here.
          </p>
        </div>
        <nav aria-label="Month" className="flex flex-wrap gap-1 text-xs">
          {months.slice(0, 6).map((m) => (
            <Link
              key={m}
              href={`/admin/usage?month=${m}`}
              aria-current={m === month ? "page" : undefined}
              className={
                m === month
                  ? "rounded bg-primary/10 px-2 py-1 font-medium text-primary"
                  : "rounded px-2 py-1 hover:bg-muted"
              }
            >
              {m}
            </Link>
          ))}
        </nav>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Totals for {month}</CardTitle>
          <CardDescription>{rows.length} workspaces</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-3 text-sm sm:grid-cols-4" data-testid="usage-totals">
            <div>
              <dt className="text-muted-foreground">AI replies</dt>
              <dd className="text-lg font-semibold tabular-nums">{num.format(total.replies)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">AI tokens</dt>
              <dd className="text-lg font-semibold tabular-nums">{num.format(total.tokens)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Estimated AI cost</dt>
              <dd className="text-lg font-semibold tabular-nums">{usd(total.cost)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">WhatsApp in / out (templates)</dt>
              <dd className="text-lg font-semibold tabular-nums">
                {num.format(total.inbound)} / {num.format(total.outbound)} (
                {num.format(total.templates)})
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <Table data-testid="usage-report">
        <THead>
          <TR>
            <TH>Workspace</TH>
            <TH>Plan</TH>
            <TH>Seats</TH>
            <TH>AI replies</TH>
            <TH>AI tokens</TH>
            <TH>AI cost</TH>
            <TH>WA in</TH>
            <TH>WA out</TH>
            <TH>Templates</TH>
            <TH>Storage</TH>
          </TR>
        </THead>
        <TBody>
          {rows.map((r) => (
            <TR key={r.tenant_id}>
              <TD>
                <Link
                  href={`/admin/tenants/${r.tenant_id}`}
                  className="text-primary hover:underline"
                >
                  {r.name}
                </Link>
              </TD>
              <TD className="text-xs">{r.plan_id ?? "—"}</TD>
              <TD className="tabular-nums">{r.u.seats}</TD>
              <TD className="tabular-nums">{num.format(r.u.ai.replies)}</TD>
              <TD className="tabular-nums">
                {num.format(r.u.ai.input_tokens + r.u.ai.output_tokens)}
              </TD>
              <TD className="tabular-nums">{usd(Number(r.u.ai.cost_usd))}</TD>
              <TD className="tabular-nums">{num.format(r.u.whatsapp.inbound)}</TD>
              <TD className="tabular-nums">{num.format(r.u.whatsapp.outbound_api)}</TD>
              <TD className="tabular-nums">{num.format(r.u.whatsapp.outbound_templates)}</TD>
              <TD className="tabular-nums">{formatBytes(r.u.storage_bytes)}</TD>
            </TR>
          ))}
        </TBody>
      </Table>
    </>
  );
}
