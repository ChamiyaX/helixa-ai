import type { Metadata } from "next";
import Link from "next/link";
import {
  formatMoney,
  isSubscriptionState,
  SUBSCRIPTION_STATE_LABELS,
  SUBSCRIPTION_STATE_TONE,
} from "@helixa/billing";
import { getPlatformContext } from "@/lib/platform";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/utils";
import { Badge, EmptyState } from "@/components/ui/feedback";
import { Input } from "@/components/ui/form-controls";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";

export const metadata: Metadata = { title: "Workspaces" };

export default async function AdminTenantsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  await getPlatformContext("/admin/tenants");
  const { q } = await searchParams;
  const supabase = await createClient();
  const [{ data, error }, { data: deletions }] = await Promise.all([
    supabase.rpc("admin_tenants"),
    supabase
      .from("tenants")
      .select("id, deletion_scheduled_for")
      .not("deletion_scheduled_for", "is", null),
  ]);
  if (error) throw new Error("Failed to load workspaces.");
  const deletingOn = new Map(
    (deletions ?? []).map((t) => [t.id, t.deletion_scheduled_for as string]),
  );
  const needle = (q ?? "").trim().toLowerCase().slice(0, 80);
  const rows = (data ?? []).filter(
    (t) => !needle || t.name.toLowerCase().includes(needle) || t.slug.includes(needle),
  );

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Workspaces</h1>
          <p className="text-sm text-muted-foreground">
            {data?.length ?? 0} {data?.length === 1 ? "workspace" : "workspaces"}. Usage figures are
            for this calendar month (UTC).
          </p>
        </div>
        <form className="flex gap-2" role="search">
          <Input
            name="q"
            defaultValue={q ?? ""}
            placeholder="Search name or address"
            aria-label="Search workspaces"
          />
        </form>
      </div>
      {rows.length === 0 ? (
        <EmptyState title="No workspaces" description="Nothing matches." />
      ) : (
        <Table data-testid="admin-tenants">
          <THead>
            <TR>
              <TH>Workspace</TH>
              <TH>Status</TH>
              <TH>Plan</TH>
              <TH>WhatsApp</TH>
              <TH>Members</TH>
              <TH>AI replies</TH>
              <TH>AI cost</TH>
              <TH>Sent (API)</TH>
              <TH>Open invoices</TH>
            </TR>
          </THead>
          <TBody>
            {rows.map((t) => {
              const state = isSubscriptionState(t.subscription_state)
                ? t.subscription_state
                : "none";
              return (
                <TR key={t.id} data-testid="admin-tenant-row">
                  <TD>
                    <Link
                      href={`/admin/tenants/${t.id}`}
                      className="font-medium text-primary hover:underline"
                    >
                      {t.name}
                    </Link>
                    <div className="text-xs text-muted-foreground">
                      {t.slug} · since {formatDateTime(t.created_at)}
                    </div>
                  </TD>
                  <TD>
                    {t.status === "active" ? (
                      <Badge variant="success">active</Badge>
                    ) : (
                      <Badge variant="danger">{t.status}</Badge>
                    )}
                    {deletingOn.has(t.id) ? (
                      <div className="mt-1 text-xs text-destructive" data-testid="deletion-state">
                        deleted after {formatDateTime(deletingOn.get(t.id)!)}
                      </div>
                    ) : null}
                    {t.service_state === "paused" ? (
                      <Badge variant="warning" className="ml-1">
                        paused
                      </Badge>
                    ) : null}
                  </TD>
                  <TD>
                    <div>{t.plan_name ?? "—"}</div>
                    <Badge variant={SUBSCRIPTION_STATE_TONE[state]}>
                      {SUBSCRIPTION_STATE_LABELS[state]}
                    </Badge>
                  </TD>
                  <TD className="text-xs">
                    {t.connection_status ?? "not connected"}
                    {t.connection_is_mock ? " (mock)" : ""}
                    {t.connection_error ? (
                      <div className="text-destructive">{t.connection_error}</div>
                    ) : null}
                    {t.last_webhook_at ? (
                      <div className="text-muted-foreground">
                        last event {formatDateTime(t.last_webhook_at)}
                      </div>
                    ) : null}
                  </TD>
                  <TD className="tabular-nums">{t.members}</TD>
                  <TD className="tabular-nums">{t.ai_replies_month}</TD>
                  <TD className="tabular-nums">
                    {formatMoney(Math.round(Number(t.ai_cost_usd_month) * 100), "USD", "en-US")}
                  </TD>
                  <TD className="tabular-nums">{t.wa_outbound_month}</TD>
                  <TD className="tabular-nums">{t.open_invoices}</TD>
                </TR>
              );
            })}
          </TBody>
        </Table>
      )}
    </>
  );
}
