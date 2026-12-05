import type { Metadata } from "next";
import Link from "next/link";
import {
  formatMoney,
  isSubscriptionState,
  SERVICE_STATE_TEXT,
  SUBSCRIPTION_STATE_LABELS,
  SUBSCRIPTION_STATE_TONE,
} from "@helixa/billing";
import { brand } from "@helixa/config/brand";
import { can } from "@helixa/core/rbac";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/utils";
import { NoAccess } from "@/components/no-access";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, Badge, EmptyState } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import {
  AiCost,
  META_BILLING_TEXT,
  PlanUsage,
  WhatsAppUsage,
  type PlanLimits,
  type Usage,
} from "@/components/usage";
import { CancellationForm } from "./forms";

export const metadata: Metadata = { title: "Usage & billing" };

type Overview = {
  plan: PlanLimits & {
    id: string;
    name: string;
    description: string;
    price_minor: number;
    currency: string;
    billing_interval: "month" | "year";
  };
  subscription: {
    status: string;
    state: string;
    trial_ends_at: string | null;
    current_period_start: string | null;
    current_period_end: string | null;
    cancel_at_period_end: boolean;
    canceled_at: string | null;
  };
  service: "active" | "paused" | "suspended";
  meta_billing_mode: string | null;
  usage: Usage;
};

/** The last 6 months as YYYY-MM (newest first). */
function recentMonths(): string[] {
  const now = new Date();
  return Array.from({ length: 6 }, (_, i) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    return d.toISOString().slice(0, 7);
  });
}

const monthLabel = (m: string) =>
  new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${m}-01T00:00:00Z`),
  );

const price = (minor: number, currency: string, interval: string) =>
  minor === 0 ? "Free" : `${formatMoney(minor, currency)} / ${interval}`;

export default async function BillingPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ month?: string }>;
}) {
  const { slug } = await params;
  const { month: rawMonth } = await searchParams;
  const { tenant, role } = await getTenantContext(slug);
  if (!can(role, "settings.manage")) return <NoAccess />;
  const isOwner = can(role, "tenant.billing");

  const months = recentMonths();
  const month = rawMonth && months.includes(rawMonth) ? rawMonth : months[0]!;
  const supabase = await createClient();
  const [{ data, error }, { data: plans }, { data: invoices }] = await Promise.all([
    supabase.rpc("billing_overview", { p_tenant: tenant.id, p_month: `${month}-01` }),
    supabase
      .from("plans")
      .select(
        "id, name, description, price_minor, currency, billing_interval, max_seats, max_ai_replies_month",
      )
      .eq("is_public", true)
      .eq("is_active", true)
      .order("position"),
    isOwner
      ? supabase
          .from("billing_invoices")
          .select(
            "id, number, status, amount_minor, currency, description, issued_at, due_at, paid_at",
          )
          .eq("tenant_id", tenant.id)
          .order("issued_at", { ascending: false })
          .limit(24)
      : Promise.resolve({ data: [] as never[] }),
  ]);
  if (error || !data) throw new Error("Failed to load billing.");
  const o = data as unknown as Overview;
  const state = isSubscriptionState(o.subscription.state) ? o.subscription.state : "none";
  const isTrial = o.subscription.status === "trialing";
  const canChange = isOwner && tenant.status === "active";

  return (
    <>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Usage &amp; billing</h1>
        <p className="text-sm text-muted-foreground">
          Your Helixa AI plan and usage. WhatsApp (Meta) charges and AI usage are shown separately.
        </p>
      </div>

      {o.service !== "active" ? (
        <Alert
          variant={o.service === "suspended" ? "error" : "warning"}
          data-testid="service-alert"
        >
          {SERVICE_STATE_TEXT[o.service]}
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle data-testid="plan-name">{o.plan.name}</CardTitle>
            <Badge variant={SUBSCRIPTION_STATE_TONE[state]} data-testid="subscription-state">
              {SUBSCRIPTION_STATE_LABELS[state]}
            </Badge>
          </div>
          <CardDescription>{o.plan.description}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-muted-foreground">Price</dt>
              <dd>{price(o.plan.price_minor, o.plan.currency, o.plan.billing_interval)}</dd>
            </div>
            {isTrial && o.subscription.trial_ends_at ? (
              <div>
                <dt className="text-muted-foreground">Trial ends</dt>
                <dd>{formatDateTime(o.subscription.trial_ends_at)}</dd>
              </div>
            ) : null}
            {!isTrial && o.subscription.current_period_end ? (
              <div>
                <dt className="text-muted-foreground">
                  {o.subscription.cancel_at_period_end || o.subscription.status === "canceled"
                    ? "Ends on"
                    : "Paid until"}
                </dt>
                <dd>{formatDateTime(o.subscription.current_period_end)}</dd>
              </div>
            ) : null}
          </dl>
          <p className="text-sm text-muted-foreground">
            To change plan or pay, contact Helixa
            {brand.supportEmail ? (
              <>
                {" "}
                at{" "}
                <a className="text-primary hover:underline" href={`mailto:${brand.supportEmail}`}>
                  {brand.supportEmail}
                </a>
              </>
            ) : (
              " support"
            )}
            . Online card payments are not available yet.
          </p>
          {canChange && state !== "expired" && state !== "canceled" && state !== "trial_ended" ? (
            o.subscription.cancel_at_period_end || state === "canceling" ? (
              <CancellationForm slug={tenant.slug} cancel={false} isTrial={false} />
            ) : (
              <details className="rounded-md border border-border">
                <summary className="cursor-pointer px-3 py-2 text-sm">
                  {isTrial ? "End the trial" : "Cancel the subscription"}
                </summary>
                <div className="border-t border-border p-3">
                  <CancellationForm slug={tenant.slug} cancel isTrial={isTrial} />
                </div>
              </details>
            )
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>Usage</CardTitle>
            <nav aria-label="Month" className="flex flex-wrap gap-1 text-xs">
              {months.map((m) => (
                <Link
                  key={m}
                  href={`/t/${tenant.slug}/billing?month=${m}`}
                  aria-current={m === month ? "page" : undefined}
                  className={
                    m === month
                      ? "rounded bg-primary/10 px-2 py-1 font-medium text-primary"
                      : "rounded px-2 py-1 text-muted-foreground hover:bg-muted"
                  }
                >
                  {monthLabel(m)}
                </Link>
              ))}
            </nav>
          </div>
          <CardDescription>
            Plan limits apply to the current month. AI replies stop (and conversations go to your
            team) when the monthly limit is reached.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <PlanUsage usage={o.usage} limits={o.plan} />
          <AiCost usage={o.usage} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>WhatsApp messages</CardTitle>
          <CardDescription>
            {META_BILLING_TEXT[o.meta_billing_mode ?? "tenant_direct"]}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <WhatsAppUsage usage={o.usage} />
        </CardContent>
      </Card>

      {isOwner ? (
        <Card>
          <CardHeader>
            <CardTitle>Invoices</CardTitle>
            <CardDescription>Invoices and receipts from Helixa AI.</CardDescription>
          </CardHeader>
          <CardContent>
            {(invoices ?? []).length === 0 ? (
              <EmptyState title="No invoices yet" description="Invoices from Helixa appear here." />
            ) : (
              <Table data-testid="invoices">
                <THead>
                  <TR>
                    <TH>Number</TH>
                    <TH>For</TH>
                    <TH>Amount</TH>
                    <TH>Status</TH>
                    <TH />
                  </TR>
                </THead>
                <TBody>
                  {(invoices ?? []).map((i) => (
                    <TR key={i.id}>
                      <TD className="font-mono text-xs">{i.number}</TD>
                      <TD>{i.description}</TD>
                      <TD className="tabular-nums">{formatMoney(i.amount_minor, i.currency)}</TD>
                      <TD>
                        {i.status === "paid" ? (
                          <Badge variant="success">Paid</Badge>
                        ) : i.status === "void" ? (
                          <Badge variant="neutral">Void</Badge>
                        ) : new Date(i.due_at) < new Date() ? (
                          <Badge variant="danger">Overdue</Badge>
                        ) : (
                          <Badge variant="warning">Due {formatDateTime(i.due_at)}</Badge>
                        )}
                      </TD>
                      <TD>
                        <Link
                          href={`/t/${tenant.slug}/billing/invoices/${i.id}`}
                          className="text-sm text-primary hover:underline"
                        >
                          {i.status === "paid" ? "Receipt" : "View"}
                        </Link>
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Plans</CardTitle>
          <CardDescription>Ask Helixa to move you to another plan.</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {(plans ?? []).map((p) => (
              <li
                key={p.id}
                className={`rounded-lg border p-3 text-sm ${p.id === o.plan.id ? "border-primary" : "border-border"}`}
              >
                <p className="font-medium">
                  {p.name} {p.id === o.plan.id ? <Badge>Current</Badge> : null}
                </p>
                <p className="text-muted-foreground">
                  {price(p.price_minor, p.currency, p.billing_interval)}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {p.max_seats ?? "Unlimited"} seats ·{" "}
                  {p.max_ai_replies_month?.toLocaleString("en-LK") ?? "Unlimited"} AI replies a
                  month
                </p>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </>
  );
}
