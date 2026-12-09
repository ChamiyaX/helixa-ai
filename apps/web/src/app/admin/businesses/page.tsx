import type { Metadata } from "next";
import Link from "next/link";
import { getPlatformContext } from "@/lib/platform";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";
import { Badge, EmptyState } from "@/components/ui/feedback";
import { Input, Select } from "@/components/ui/form-controls";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";

export const metadata: Metadata = { title: "Business Management" };

const PAGE_SIZE = 25;
const STATUSES = ["active", "suspended", "deleting"] as const;
const WHATSAPP = ["connected", "not_connected", "problem"] as const;

type Filters = { q: string; status: string; wa: string; page: number };

function href(f: Filters, patch: Partial<Filters>): string {
  const next = { ...f, ...patch };
  const params = new URLSearchParams();
  if (next.q) params.set("q", next.q);
  if (next.status) params.set("status", next.status);
  if (next.wa) params.set("wa", next.wa);
  if (next.page > 1) params.set("page", String(next.page));
  const qs = params.toString();
  return `/admin/businesses${qs ? `?${qs}` : ""}`;
}

const WA_TONE: Record<string, "success" | "warning" | "danger" | "neutral"> = {
  connected: "success",
  onboarding: "warning",
  action_required: "warning",
  permission_issue: "danger",
  unsupported: "danger",
  disconnected: "neutral",
};

/**
 * Every registered business, searched, filtered and paged on the server
 * (public.admin_businesses: platform staff with two-step verification).
 */
export default async function BusinessesPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string; wa?: string; page?: string }>;
}) {
  const { isAdmin } = await getPlatformContext("/admin/businesses");
  const sp = await searchParams;
  const filters: Filters = {
    q: (sp.q ?? "").trim().slice(0, 100),
    status: STATUSES.includes(sp.status as (typeof STATUSES)[number]) ? sp.status! : "",
    wa: WHATSAPP.includes(sp.wa as (typeof WHATSAPP)[number]) ? sp.wa! : "",
    page: Math.max(1, Math.min(10_000, Number.parseInt(sp.page ?? "1", 10) || 1)),
  };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_businesses", {
    p_search: filters.q || undefined,
    p_status: filters.status || undefined,
    p_whatsapp: filters.wa || undefined,
    p_limit: PAGE_SIZE,
    p_offset: (filters.page - 1) * PAGE_SIZE,
  });
  if (error) throw new Error("Failed to load businesses.");
  const rows = data ?? [];
  const total = Number(rows[0]?.total_count ?? 0);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const filtered = Boolean(filters.q || filters.status || filters.wa);

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Business Management</h1>
          <p className="text-sm text-muted-foreground">
            {total} {total === 1 ? "business" : "businesses"}
            {filtered
              ? total === 1
                ? " matches the filters"
                : " match the filters"
              : " registered"}
            .{" "}
            {isAdmin
              ? "Open a business to view it, or start a management session to change its data."
              : "Support staff can view businesses; only platform admins can manage them."}
          </p>
        </div>
      </div>

      <form
        role="search"
        className="grid gap-2 rounded-lg border border-border bg-card/60 p-3 sm:grid-cols-[1fr_auto_auto_auto]"
        data-testid="business-filters"
      >
        <Input
          name="q"
          defaultValue={filters.q}
          placeholder="Name, address, ID, owner, phone"
          aria-label="Search businesses"
        />
        <Select name="status" defaultValue={filters.status} aria-label="Account status">
          <option value="">Any status</option>
          <option value="active">Active</option>
          <option value="suspended">Suspended</option>
          <option value="deleting">Deletion scheduled</option>
        </Select>
        <Select name="wa" defaultValue={filters.wa} aria-label="WhatsApp connection">
          <option value="">Any WhatsApp</option>
          <option value="connected">Connected</option>
          <option value="not_connected">Not connected</option>
          <option value="problem">Needs attention</option>
        </Select>
        <div className="flex gap-2">
          <button type="submit" className={buttonVariants({ size: "sm" })}>
            Search
          </button>
          {filtered ? (
            <Link
              href="/admin/businesses"
              className={buttonVariants({ size: "sm", variant: "ghost" })}
            >
              Clear
            </Link>
          ) : null}
        </div>
      </form>

      {rows.length === 0 ? (
        <EmptyState
          title={filtered ? "No businesses match" : "No businesses yet"}
          description={
            filtered
              ? "Try another search or clear the filters."
              : "Registered businesses appear here."
          }
        />
      ) : (
        <Table data-testid="business-table">
          <THead>
            <TR>
              <TH>Business</TH>
              <TH>Owner</TH>
              <TH>Contact</TH>
              <TH>Status</TH>
              <TH>WhatsApp</TH>
              <TH>Registered</TH>
              <TH className="text-right">Products</TH>
              <TH className="text-right">Customers</TH>
              <TH className="text-right">Orders</TH>
              <TH>Actions</TH>
            </TR>
          </THead>
          <TBody>
            {rows.map((b) => {
              const detail = `/admin/businesses/${b.id}`;
              return (
                <TR key={b.id} data-testid="business-row">
                  <TD>
                    <Link href={detail} className="font-medium text-accent hover:underline">
                      {b.name}
                    </Link>
                    <div
                      className="hidden font-mono text-[11px] text-muted-foreground sm:block"
                      title="Business ID"
                    >
                      {b.id}
                    </div>
                    {b.business_category ? (
                      <div className="text-xs text-muted-foreground">{b.business_category}</div>
                    ) : null}
                  </TD>
                  <TD className="text-xs">
                    <div>{b.owner_name || "—"}</div>
                    <div className="text-muted-foreground">{b.owner_email ?? "no owner"}</div>
                    {Number(b.owner_count) > 1 ? (
                      <div className="text-muted-foreground">+{Number(b.owner_count) - 1} more</div>
                    ) : null}
                  </TD>
                  <TD className="whitespace-nowrap text-xs">
                    {b.contact_phone ?? b.whatsapp_number ?? "—"}
                    {b.contact_email ? (
                      <div className="text-muted-foreground">{b.contact_email}</div>
                    ) : null}
                  </TD>
                  <TD>
                    {b.deletion_scheduled_for ? (
                      <Badge variant="danger">deletion scheduled</Badge>
                    ) : (
                      <Badge variant={b.status === "active" ? "success" : "danger"}>
                        {b.status}
                      </Badge>
                    )}
                  </TD>
                  <TD className="text-xs">
                    <Badge variant={WA_TONE[b.whatsapp_status ?? ""] ?? "neutral"}>
                      {(b.whatsapp_status ?? "not connected").replace("_", " ")}
                    </Badge>
                    {b.whatsapp_number ? <div className="mt-1">{b.whatsapp_number}</div> : null}
                    {b.whatsapp_provider === "baileys" ? (
                      <div className="text-muted-foreground">WhatsApp Web link</div>
                    ) : null}
                    {b.whatsapp_error ? (
                      <div className="text-destructive">{b.whatsapp_error}</div>
                    ) : null}
                  </TD>
                  <TD className="whitespace-nowrap text-xs">{formatDateTime(b.created_at)}</TD>
                  <TD className="text-right tabular-nums">{b.products}</TD>
                  <TD className="text-right tabular-nums">{b.customers}</TD>
                  <TD className="text-right tabular-nums">
                    {b.orders}
                    {Number(b.open_orders) > 0 ? (
                      <div className="text-xs text-muted-foreground">{b.open_orders} open</div>
                    ) : null}
                  </TD>
                  <TD>
                    <div className="flex min-w-36 flex-wrap gap-x-3 gap-y-1 text-xs">
                      <Link href={detail} className="text-accent hover:underline">
                        View
                      </Link>
                      {isAdmin ? (
                        <>
                          <Link href={`${detail}#manage`} className="text-accent hover:underline">
                            Manage
                          </Link>
                          <Link
                            href={`${detail}?section=store#manage`}
                            className="text-accent hover:underline"
                          >
                            Edit
                          </Link>
                          {!b.deletion_scheduled_for ? (
                            <>
                              <Link
                                href={`${detail}#status`}
                                className="text-accent hover:underline"
                              >
                                {b.status === "active" ? "Suspend" : "Activate"}
                              </Link>
                              <Link
                                href={`${detail}#delete`}
                                className="text-destructive hover:underline"
                              >
                                Delete
                              </Link>
                            </>
                          ) : null}
                        </>
                      ) : null}
                    </div>
                  </TD>
                </TR>
              );
            })}
          </TBody>
        </Table>
      )}

      {pages > 1 ? (
        <nav
          aria-label="Pages"
          className="flex items-center justify-between gap-3 text-sm"
          data-testid="business-pagination"
        >
          <span className="text-muted-foreground">
            Page {filters.page} of {pages}
          </span>
          <div className="flex gap-2">
            {filters.page > 1 ? (
              <Link
                href={href(filters, { page: filters.page - 1 })}
                className={buttonVariants({ size: "sm", variant: "outline" })}
              >
                Previous
              </Link>
            ) : null}
            {filters.page < pages ? (
              <Link
                href={href(filters, { page: filters.page + 1 })}
                className={buttonVariants({ size: "sm", variant: "outline" })}
              >
                Next
              </Link>
            ) : null}
          </div>
        </nav>
      ) : null}
    </>
  );
}
