import type { Metadata } from "next";
import Link from "next/link";
import {
  formatMoney,
  ORDER_SOURCE_LABELS,
  ORDER_STATUS_LABELS,
  type OrderStatus,
} from "@helixa/core/commerce";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";

export const metadata: Metadata = { title: "Sales report" };

const RANGES = [7, 30, 90] as const;

type Report = {
  currency: string;
  timezone: string;
  from: string;
  to: string;
  orders: number;
  cancelled: number;
  sales: number;
  delivery_fees: number;
  discounts: number;
  collected: number;
  refunded: number;
  outstanding: number;
  average: number;
  other_currency_orders: number;
  by_day: { day: string; orders: number; sales: number }[];
  by_source: { source: string; orders: number; sales: number }[];
  by_status: { status: string; orders: number }[];
  top_products: { name: string; quantity: number; sales: number }[];
};

/** Today's date (YYYY-MM-DD) in the given time zone, moved back by `daysAgo`. */
function dayInZone(timeZone: string, daysAgo: number): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - daysAgo);
  return d.toISOString().slice(0, 10);
}

const shortDay = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

export default async function SalesReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ days?: string }>;
}) {
  const { slug } = await params;
  const rawDays = Number((await searchParams).days);
  const days = (RANGES as readonly number[]).includes(rawDays) ? rawDays : 30;
  const { tenant } = await getTenantContext(slug);
  const supabase = await createClient();
  const { data: settings } = await supabase
    .from("tenant_settings")
    .select("timezone")
    .eq("tenant_id", tenant.id)
    .maybeSingle();
  const timeZone = settings?.timezone ?? "UTC";
  const { data, error } = await supabase.rpc("sales_report", {
    p_tenant: tenant.id,
    p_from: dayInZone(timeZone, days - 1),
    p_to: dayInZone(timeZone, 0),
  });
  if (error || !data) throw new Error("Failed to load the sales report.");
  const r = data as unknown as Report;
  const money = (n: number) => formatMoney(n, r.currency);
  const peak = Math.max(1, ...r.by_day.map((d) => Number(d.sales)));
  const base = `/t/${tenant.slug}/orders`;
  const figures: { label: string; value: string; hint?: string; testId: string }[] = [
    { label: "Orders", value: String(r.orders), testId: "report-orders" },
    { label: "Sales", value: money(r.sales), hint: "Paid or not", testId: "report-sales" },
    {
      label: "Collected",
      value: money(r.collected),
      hint: Number(r.refunded) > 0 ? `After ${money(r.refunded)} refunded` : undefined,
      testId: "report-collected",
    },
    { label: "Still to collect", value: money(r.outstanding), testId: "report-outstanding" },
    { label: "Average order", value: money(r.average), testId: "report-average" },
    { label: "Cancelled orders", value: String(r.cancelled), testId: "report-cancelled" },
  ];

  return (
    <>
      <Link href={base} className="text-sm text-accent hover:underline">
        ← Orders
      </Link>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight">Sales report</h1>
      <p className="text-sm text-muted-foreground">
        {shortDay(r.from)} to {shortDay(r.to)} ({r.timezone}). Orders are counted on the day they
        were placed; cancelled orders are left out of the money figures.
      </p>
      <nav aria-label="Period" className="mt-4 flex flex-wrap gap-1.5 text-sm">
        {RANGES.map((n) => (
          <Link
            key={n}
            href={`${base}/reports?days=${n}`}
            aria-current={days === n ? "page" : undefined}
            className={cn(
              "rounded-full border px-3 py-1",
              days === n
                ? "border-accent/50 bg-primary/20 text-accent"
                : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            Last {n} days
          </Link>
        ))}
      </nav>

      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="report-figures">
        {figures.map((f) => (
          <Card key={f.label}>
            <CardContent className="pt-5">
              <p className="text-xs uppercase tracking-wide text-muted-foreground">{f.label}</p>
              <p className="mt-1 text-xl font-semibold tabular-nums" data-testid={f.testId}>
                {f.value}
              </p>
              {f.hint ? <p className="text-xs text-muted-foreground">{f.hint}</p> : null}
            </CardContent>
          </Card>
        ))}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        Sales include delivery fees ({money(r.delivery_fees)}) and are after discounts (
        {money(r.discounts)}). Profit is not shown: the cost of an item is not saved with the order.
        {r.other_currency_orders > 0
          ? ` ${r.other_currency_orders} order(s) in another currency are not included.`
          : ""}
      </p>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>By day</CardTitle>
          <CardDescription>Days with no orders are left out of the list.</CardDescription>
        </CardHeader>
        <CardContent>
          {r.orders === 0 ? (
            <p className="text-sm text-muted-foreground">No orders in this period.</p>
          ) : (
            <Table data-testid="report-days">
              <THead>
                <TR>
                  <TH>Day</TH>
                  <TH>Orders</TH>
                  <TH>Sales</TH>
                  <TH className="w-1/2">
                    <span className="sr-only">Share of the best day</span>
                  </TH>
                </TR>
              </THead>
              <TBody>
                {r.by_day
                  .filter((d) => d.orders > 0)
                  .map((d) => (
                    <TR key={d.day}>
                      <TD>{shortDay(d.day)}</TD>
                      <TD className="tabular-nums">{d.orders}</TD>
                      <TD className="tabular-nums">{money(d.sales)}</TD>
                      <TD>
                        <div
                          aria-hidden
                          className="h-2 rounded bg-primary/60"
                          style={{ width: `${Math.max(2, (Number(d.sales) / peak) * 100)}%` }}
                        />
                      </TD>
                    </TR>
                  ))}
              </TBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Best-selling products</CardTitle>
            <CardDescription>Top 10 by sales, before delivery fees.</CardDescription>
          </CardHeader>
          <CardContent>
            {r.top_products.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing sold in this period.</p>
            ) : (
              <Table data-testid="report-products">
                <THead>
                  <TR>
                    <TH>Product</TH>
                    <TH>Sold</TH>
                    <TH>Sales</TH>
                  </TR>
                </THead>
                <TBody>
                  {r.top_products.map((p) => (
                    <TR key={p.name}>
                      <TD>{p.name}</TD>
                      <TD className="tabular-nums">{p.quantity}</TD>
                      <TD className="tabular-nums">{money(p.sales)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Where orders came from</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {r.by_source.length === 0 ? (
              <p className="text-sm text-muted-foreground">No orders in this period.</p>
            ) : (
              <Table data-testid="report-sources">
                <THead>
                  <TR>
                    <TH>From</TH>
                    <TH>Orders</TH>
                    <TH>Sales</TH>
                  </TR>
                </THead>
                <TBody>
                  {r.by_source.map((s) => (
                    <TR key={s.source}>
                      <TD>{ORDER_SOURCE_LABELS[s.source] ?? s.source}</TD>
                      <TD className="tabular-nums">{s.orders}</TD>
                      <TD className="tabular-nums">{money(s.sales)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
            {r.by_status.length > 0 ? (
              <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
                {r.by_status.map((s) => (
                  <li key={s.status}>
                    {ORDER_STATUS_LABELS[s.status as OrderStatus] ?? s.status}: {s.orders}
                  </li>
                ))}
              </ul>
            ) : null}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
