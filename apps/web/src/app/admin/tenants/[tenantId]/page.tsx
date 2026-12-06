import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  formatMoney,
  isSubscriptionState,
  minorDigits,
  periodEnd,
  SUBSCRIPTION_STATE_LABELS,
  SUBSCRIPTION_STATE_TONE,
} from "@helixa/billing";
import { uuidSchema } from "@helixa/core/schemas";
import { getPlatformContext } from "@/lib/platform";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/utils";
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
import {
  CancelTenantDeletionForm,
  DeleteTenantForm,
  InvoiceForm,
  PaymentForm,
  RevokeSupportForm,
  SubscriptionForm,
  SupportGrantForm,
  TenantStatusForm,
  VoidInvoiceForm,
} from "../../forms";

export const metadata: Metadata = { title: "Workspace" };

type Detail = {
  tenant: { id: string; slug: string; name: string; status: string; created_at: string };
  subscription: {
    plan_id: string;
    status: string;
    trial_ends_at: string | null;
    current_period_start: string | null;
    current_period_end: string | null;
    cancel_at_period_end: boolean;
  } | null;
  subscription_state: string;
  service_state: string;
  meta_billing_mode: string | null;
  usage: Usage;
  connections: {
    id: string;
    status: string;
    status_reason: string | null;
    is_mock: boolean;
    display_phone_number: string | null;
    verified_name: string | null;
    is_on_biz_app: boolean | null;
    connected_at: string | null;
    last_webhook_at: string | null;
    last_error_code: string | null;
    last_error_message: string | null;
    history_sync_status: string;
  }[];
  owners: string[];
};

/** YYYY-MM-DD in Sri Lanka time (the operator's time zone). */
const day = (d: Date | string | null) =>
  d
    ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Colombo" }).format(
        typeof d === "string" ? new Date(d) : d,
      )
    : "";

const amountText = (minor: number, currency: string) => {
  const digits = minorDigits(currency);
  return (minor / 10 ** digits).toFixed(digits);
};

export default async function AdminTenantPage({
  params,
}: {
  params: Promise<{ tenantId: string }>;
}) {
  const { tenantId } = await params;
  const id = uuidSchema.safeParse(tenantId);
  if (!id.success) notFound();
  const { user, isAdmin } = await getPlatformContext(`/admin/tenants/${id.data}`);
  const supabase = await createClient();

  const [
    { data, error },
    { data: plans },
    { data: invoices },
    { data: grants },
    { data: staff },
    { data: events },
    { data: deletion },
  ] = await Promise.all([
    supabase.rpc("admin_tenant_detail", { p_tenant: id.data }),
    supabase
      .from("plans")
      .select(
        "id, name, price_minor, currency, billing_interval, max_seats, max_ai_replies_month, max_ai_tokens_month, max_knowledge_sources, max_storage_mb",
      )
      .order("position"),
    supabase
      .from("billing_invoices")
      .select(
        "id, number, status, amount_minor, currency, description, issued_at, due_at, paid_at, paid_verification",
      )
      .eq("tenant_id", id.data)
      .order("issued_at", { ascending: false }),
    supabase
      .from("support_access_grants")
      .select("id, admin_user_id, reason, expires_at, revoked_at, created_at")
      .eq("tenant_id", id.data)
      .order("created_at", { ascending: false })
      .limit(20),
    supabase.from("platform_admins").select("user_id, role, profiles (email, display_name)"),
    supabase.rpc("admin_webhook_events", {
      p_tenant: id.data,
      p_status: null as unknown as string,
      p_limit: 20,
    }),
    supabase
      .from("tenants")
      .select("deletion_requested_at, deletion_scheduled_for")
      .eq("id", id.data)
      .maybeSingle(),
  ]);
  if (error) throw new Error("Failed to load workspace.");
  if (!data) notFound();
  const d = data as unknown as Detail;
  const plan = (plans ?? []).find((p) => p.id === d.subscription?.plan_id);
  const limits: PlanLimits = plan ?? {
    max_seats: null,
    max_ai_replies_month: null,
    max_ai_tokens_month: null,
    max_knowledge_sources: null,
    max_storage_mb: null,
  };
  const state = isSubscriptionState(d.subscription_state) ? d.subscription_state : "none";
  const staffList = (staff ?? []).map((s) => ({
    id: s.user_id,
    label: `${s.profiles?.display_name || s.profiles?.email || s.user_id} (${s.role === "platform_admin" ? "admin" : "support"})`,
  }));
  const staffName = (uid: string) => staffList.find((s) => s.id === uid)?.label ?? uid;
  const now = new Date();
  const periodStartDefault =
    d.subscription?.current_period_end && new Date(d.subscription.current_period_end) > now
      ? new Date(d.subscription.current_period_end)
      : now;
  const interval = (plan?.billing_interval as "month" | "year" | undefined) ?? "month";

  return (
    <>
      <Link href="/admin/tenants" className="text-sm text-accent hover:underline">
        ← Workspaces
      </Link>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight" data-testid="admin-tenant-name">
            {d.tenant.name}
          </h1>
          <p className="text-sm text-muted-foreground">
            {d.tenant.slug} · created {formatDateTime(d.tenant.created_at)} · owners:{" "}
            {d.owners.join(", ") || "—"}
          </p>
        </div>
        <div className="flex flex-wrap gap-2" data-testid="admin-tenant-status">
          <Badge variant={d.tenant.status === "active" ? "success" : "danger"}>
            {d.tenant.status}
          </Badge>
          <Badge variant={SUBSCRIPTION_STATE_TONE[state]}>{SUBSCRIPTION_STATE_LABELS[state]}</Badge>
          {d.service_state !== "active" ? (
            <Badge variant="warning">service {d.service_state}</Badge>
          ) : null}
        </div>
      </div>
      {!isAdmin ? <Alert>You have support (read-only) access.</Alert> : null}
      {deletion?.deletion_scheduled_for ? (
        <Card className="border-destructive/40" data-testid="admin-deletion">
          <CardHeader>
            <CardTitle>Deletion scheduled</CardTitle>
            <CardDescription>
              Deletion of this workspace was requested
              {deletion.deletion_requested_at
                ? ` on ${formatDateTime(deletion.deletion_requested_at)}`
                : ""}
              . It is suspended now, and everything except invoices is deleted permanently after{" "}
              {formatDateTime(deletion.deletion_scheduled_for)}.
            </CardDescription>
          </CardHeader>
          {isAdmin ? (
            <CardContent className="space-y-4">
              <CancelTenantDeletionForm tenantId={d.tenant.id} />
              <details className="rounded-md border border-border p-3">
                <summary className="cursor-pointer text-sm font-medium">
                  Delete it now instead
                </summary>
                <div className="mt-3">
                  <DeleteTenantForm tenantId={d.tenant.id} slug={d.tenant.slug} scheduled />
                </div>
              </details>
            </CardContent>
          ) : null}
        </Card>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Subscription</CardTitle>
            <CardDescription>
              Plan {plan?.name ?? d.subscription?.plan_id ?? "—"}
              {d.subscription?.trial_ends_at
                ? ` · trial ends ${formatDateTime(d.subscription.trial_ends_at)}`
                : ""}
              {d.subscription?.current_period_end
                ? ` · paid until ${formatDateTime(d.subscription.current_period_end)}`
                : ""}
              {d.subscription?.cancel_at_period_end ? " · cancels at period end" : ""}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {isAdmin && d.subscription ? (
              <SubscriptionForm
                tenantId={d.tenant.id}
                plans={(plans ?? []).map((p) => ({ id: p.id, name: p.name }))}
                values={{
                  plan: d.subscription.plan_id,
                  status: d.subscription.status,
                  trialEnds: day(d.subscription.trial_ends_at),
                  periodEnd: day(d.subscription.current_period_end),
                  cancelAtPeriodEnd: d.subscription.cancel_at_period_end,
                }}
              />
            ) : null}
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Usage this month</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <PlanUsage usage={d.usage} limits={limits} />
            <AiCost usage={d.usage} />
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>WhatsApp</CardTitle>
          <CardDescription>
            {META_BILLING_TEXT[d.meta_billing_mode ?? "tenant_direct"]}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {d.connections.length === 0 ? (
            <p className="text-sm text-muted-foreground">No WhatsApp connection.</p>
          ) : (
            <Table data-testid="admin-connections">
              <THead>
                <TR>
                  <TH>Number</TH>
                  <TH>Status</TH>
                  <TH>Last event</TH>
                  <TH>Last error</TH>
                </TR>
              </THead>
              <TBody>
                {d.connections.map((c) => (
                  <TR key={c.id}>
                    <TD>
                      {c.display_phone_number ?? "—"}{" "}
                      {c.verified_name ? `(${c.verified_name})` : ""}
                      {c.is_mock ? (
                        <Badge variant="warning" className="ml-1">
                          MOCK
                        </Badge>
                      ) : null}
                    </TD>
                    <TD className="text-xs">
                      {c.status}
                      {c.status_reason ? ` · ${c.status_reason}` : ""}
                      {c.is_on_biz_app === false ? " · not on the Business App" : ""}
                      <div className="text-muted-foreground">history: {c.history_sync_status}</div>
                    </TD>
                    <TD className="text-xs">
                      {c.last_webhook_at ? formatDateTime(c.last_webhook_at) : "—"}
                    </TD>
                    <TD className="text-xs text-destructive">
                      {c.last_error_code
                        ? `${c.last_error_code}: ${c.last_error_message ?? ""}`
                        : ""}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
          <WhatsAppUsage usage={d.usage} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Invoices</CardTitle>
          <CardDescription>
            An invoice is paid only by a verified payment: a gateway confirmation, or a payment you
            record here after checking it has arrived.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {(invoices ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">No invoices.</p>
          ) : (
            <ul className="space-y-3" data-testid="admin-invoices">
              {(invoices ?? []).map((i) => (
                <li key={i.id} className="rounded-md border border-border p-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      <span className="font-mono text-xs">{i.number}</span> · {i.description} ·{" "}
                      <span className="tabular-nums">
                        {formatMoney(i.amount_minor, i.currency)}
                      </span>
                    </span>
                    <span className="flex flex-wrap items-center gap-3">
                      {isAdmin ? (
                        <a
                          href={`/admin/invoices/${i.id}/pdf`}
                          download
                          className="text-accent hover:underline"
                          data-testid="invoice-pdf"
                        >
                          Download PDF
                        </a>
                      ) : null}
                      {i.status === "paid" ? (
                        <Badge variant="success">
                          paid{" "}
                          {i.paid_verification === "staff_attestation"
                            ? "(recorded by staff)"
                            : "(gateway)"}
                        </Badge>
                      ) : i.status === "void" ? (
                        <Badge variant="neutral">void</Badge>
                      ) : (
                        <Badge variant={new Date(i.due_at) < now ? "danger" : "warning"}>
                          open · due {formatDateTime(i.due_at)}
                        </Badge>
                      )}
                    </span>
                  </div>
                  {isAdmin && i.status === "open" ? (
                    <details className="mt-2">
                      <summary className="cursor-pointer text-accent">
                        Record payment or void
                      </summary>
                      <div className="mt-2 space-y-3">
                        <PaymentForm
                          tenantId={d.tenant.id}
                          invoiceId={i.id}
                          currency={i.currency}
                          amount={amountText(i.amount_minor, i.currency)}
                        />
                        <VoidInvoiceForm tenantId={d.tenant.id} invoiceId={i.id} />
                      </div>
                    </details>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {isAdmin ? (
            <details className="rounded-md border border-dashed border-border">
              <summary className="cursor-pointer px-3 py-2 text-sm font-medium">
                Issue an invoice
              </summary>
              <div className="border-t border-border p-3">
                <InvoiceForm
                  tenantId={d.tenant.id}
                  plans={(plans ?? []).map((p) => ({ id: p.id, name: p.name }))}
                  defaults={{
                    plan: plan?.id ?? "",
                    currency: plan?.currency ?? "LKR",
                    amount:
                      plan && plan.price_minor > 0
                        ? amountText(plan.price_minor, plan.currency)
                        : "",
                    periodStart: day(periodStartDefault),
                    periodEnd: day(periodEnd(periodStartDefault, interval)),
                    dueDate: day(new Date(now.getTime() + 7 * 86_400_000)),
                  }}
                />
              </div>
            </details>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Support access</CardTitle>
          <CardDescription>
            Customer content (messages, webhook payloads) is visible only with a time-boxed grant.
            Every grant and every view is audited.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {(grants ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">No grants.</p>
          ) : (
            <ul className="space-y-2" data-testid="support-grants">
              {(grants ?? []).map((g) => {
                const live = !g.revoked_at && new Date(g.expires_at) > now;
                return (
                  <li
                    key={g.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm"
                  >
                    <span>
                      {staffName(g.admin_user_id)} · {g.reason} ·{" "}
                      {live ? (
                        <Badge variant="warning">until {formatDateTime(g.expires_at)}</Badge>
                      ) : (
                        <Badge variant="neutral">{g.revoked_at ? "revoked" : "expired"}</Badge>
                      )}
                    </span>
                    {isAdmin && live ? (
                      <RevokeSupportForm tenantId={d.tenant.id} grantId={g.id} />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
          {isAdmin ? (
            <SupportGrantForm tenantId={d.tenant.id} staff={staffList} selfId={user.id} />
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Recent webhook events</CardTitle>
          <CardDescription>
            Metadata only.{" "}
            <Link
              href={`/admin/webhooks?tenant=${d.tenant.id}`}
              className="text-accent hover:underline"
            >
              All events
            </Link>
          </CardDescription>
        </CardHeader>
        <CardContent>
          {(events ?? []).length === 0 ? (
            <EmptyState
              title="No events"
              description="Webhook events for this workspace appear here."
            />
          ) : (
            <Table>
              <THead>
                <TR>
                  <TH>Received</TH>
                  <TH>Field</TH>
                  <TH>Status</TH>
                  <TH>Error</TH>
                </TR>
              </THead>
              <TBody>
                {(events ?? []).map((e) => (
                  <TR key={e.id}>
                    <TD className="whitespace-nowrap">
                      <Link
                        href={`/admin/webhooks/${e.id}`}
                        className="text-accent hover:underline"
                      >
                        {formatDateTime(e.received_at)}
                      </Link>
                    </TD>
                    <TD className="font-mono text-xs">{e.field}</TD>
                    <TD>{e.status}</TD>
                    <TD className="text-xs text-destructive">{e.last_error ?? ""}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {isAdmin && !deletion?.deletion_scheduled_for ? (
        <Card className="border-destructive/40">
          <CardHeader>
            <CardTitle>
              {d.tenant.status === "active" ? "Suspend workspace" : "Reactivate workspace"}
            </CardTitle>
            <CardDescription>
              {d.tenant.status === "active"
                ? "A suspended workspace sends nothing to customers (not even AI or automation) and its team cannot change settings. Incoming messages are still stored."
                : "Reactivating restores sending and settings."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <TenantStatusForm tenantId={d.tenant.id} status={d.tenant.status} />
          </CardContent>
        </Card>
      ) : null}

      {isAdmin && !deletion?.deletion_scheduled_for ? (
        <Card className="border-destructive/40" data-testid="admin-delete">
          <CardHeader>
            <CardTitle>Delete workspace</CardTitle>
            <CardDescription>
              The workspace is suspended at once. Then its conversations, contacts, knowledge,
              settings and WhatsApp link are deleted permanently. Invoices and payment records are
              kept for accounting.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <DeleteTenantForm tenantId={d.tenant.id} slug={d.tenant.slug} scheduled={false} />
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
