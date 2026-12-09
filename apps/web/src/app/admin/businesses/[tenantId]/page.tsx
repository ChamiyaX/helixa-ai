import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { uuidSchema } from "@helixa/core/schemas";
import { getPlatformContext } from "@/lib/platform";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, Badge } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { CancelTenantDeletionForm, DeleteTenantForm, TenantStatusForm } from "../../forms";
import { EndManagementForm, StartManagementForm } from "../forms";

export const metadata: Metadata = { title: "Business" };

type Overview = {
  tenant: {
    id: string;
    slug: string;
    name: string;
    status: string;
    created_at: string;
    deletion_scheduled_for: string | null;
  };
  profile: {
    name: string;
    description: string;
    business_category: string | null;
    contact_phone: string | null;
    contact_email: string | null;
    address: string | null;
    website: string | null;
    social_links: Record<string, string>;
    currency: string;
    published: boolean;
    store_slug: string;
  } | null;
  settings: { timezone: string; default_language: string } | null;
  team: { name: string; email: string; role: string }[];
  counts: Record<
    | "products"
    | "products_active"
    | "out_of_stock"
    | "low_stock"
    | "customers"
    | "contacts"
    | "conversations"
    | "orders"
    | "open_orders"
    | "knowledge_sources"
    | "knowledge_ready"
    | "knowledge_failed"
    | "knowledge_pending",
    number
  >;
  whatsapp: {
    id: string;
    provider: string;
    status: string;
    status_reason: string | null;
    baileys_state: string | null;
    is_mock: boolean;
    display_phone_number: string | null;
    verified_name: string | null;
    connected_at: string | null;
    last_webhook_at: string | null;
    last_error_code: string | null;
    last_error_message: string | null;
    disconnected_at: string | null;
  }[];
  my_session: { id: string; expires_at: string; reason: string } | null;
};

const SECTIONS = ["overview", "store", "products", "customers", "orders", "knowledge", "whatsapp"];

function Stat({ label, value, note }: { label: string; value: number; note?: string }) {
  return (
    <div className="rounded-md border border-border p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-xl font-semibold tabular-nums">{value}</div>
      {note ? <div className="text-xs text-muted-foreground">{note}</div> : null}
    </div>
  );
}

export default async function BusinessPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantId: string }>;
  searchParams: Promise<{ section?: string }>;
}) {
  const { tenantId } = await params;
  const id = uuidSchema.safeParse(tenantId);
  if (!id.success) notFound();
  const { isAdmin } = await getPlatformContext(`/admin/businesses/${id.data}`);
  const { section } = await searchParams;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_business_overview", { p_tenant: id.data });
  if (error) throw new Error("Failed to load the business.");
  if (!data) notFound();
  const d = data as unknown as Overview;
  const c = d.counts;
  const base = `/t/${d.tenant.slug}`;
  const defaultSection = (SECTIONS.includes(section ?? "") ? section : "overview") as
    "overview" | "store" | "products" | "customers" | "orders" | "knowledge" | "whatsapp";
  const deleting = Boolean(d.tenant.deletion_scheduled_for);
  const socials = Object.entries(d.profile?.social_links ?? {});

  return (
    <>
      <Link href="/admin/businesses" className="text-sm text-accent hover:underline">
        ← Business Management
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight" data-testid="business-name">
            {d.tenant.name}
          </h1>
          <p className="break-all text-sm text-muted-foreground">
            ID <span className="font-mono">{d.tenant.id}</span> · /t/{d.tenant.slug} · registered{" "}
            {formatDateTime(d.tenant.created_at)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {deleting ? (
            <Badge variant="danger">deletion scheduled</Badge>
          ) : (
            <Badge variant={d.tenant.status === "active" ? "success" : "danger"}>
              {d.tenant.status}
            </Badge>
          )}
          <Link
            href={`/admin/tenants/${d.tenant.id}`}
            className={buttonVariants({ size: "sm", variant: "outline" })}
          >
            Billing &amp; usage
          </Link>
          <Link
            href={`/admin/audit?tenant=${d.tenant.id}`}
            className={buttonVariants({ size: "sm", variant: "outline" })}
          >
            Audit log
          </Link>
        </div>
      </div>

      {deleting ? (
        <Alert variant="warning">
          This business is suspended and will be deleted after{" "}
          {formatDateTime(d.tenant.deletion_scheduled_for!)}. Cancel the deletion below if this is a
          mistake.
        </Alert>
      ) : null}

      <Card id="manage" data-testid="management-card">
        <CardHeader>
          <CardTitle>Manage this business</CardTitle>
          <CardDescription>
            A management session lets you work inside this business with admin rights (products,
            inventory, customers, orders, knowledge, WhatsApp and settings). It is limited to this
            business, ends automatically, and every change is recorded in the audit log under your
            name. Billing, ownership and data export stay with the owner.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {d.my_session ? (
            <>
              <Alert data-testid="management-live">
                Your session is open until {formatDateTime(d.my_session.expires_at)} ·{" "}
                {d.my_session.reason}
              </Alert>
              <div className="flex flex-wrap gap-2">
                {[
                  ["Overview", ""],
                  ["Business profile & store", "/orders/settings"],
                  ["Products & inventory", "/products"],
                  ["Customers", "/customers"],
                  ["Orders", "/orders"],
                  ["Conversations", "/inbox"],
                  ["Knowledge", "/knowledge"],
                  ["WhatsApp", "/whatsapp"],
                  ["Business hours", "/automation"],
                  ["Settings", "/settings"],
                ].map(([label, path]) => (
                  <Link
                    key={label}
                    href={`${base}${path}`}
                    className={buttonVariants({ size: "sm", variant: "outline" })}
                  >
                    {label}
                  </Link>
                ))}
              </div>
              <EndManagementForm tenantId={d.tenant.id} />
            </>
          ) : isAdmin ? (
            deleting ? (
              <p className="text-sm text-muted-foreground">
                A business scheduled for deletion cannot be changed. Cancel the deletion first.
              </p>
            ) : (
              <StartManagementForm tenantId={d.tenant.id} defaultSection={defaultSection} />
            )
          ) : (
            <p className="text-sm text-muted-foreground">
              Only platform admins can manage a business.
            </p>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="business-counts">
        <Stat
          label="Products"
          value={c.products}
          note={`${c.products_active} active · ${c.low_stock} low · ${c.out_of_stock} out of stock`}
        />
        <Stat label="Customers" value={c.customers} note={`${c.contacts} WhatsApp contacts`} />
        <Stat label="Orders" value={c.orders} note={`${c.open_orders} open`} />
        <Stat
          label="Knowledge sources"
          value={c.knowledge_sources}
          note={`${c.knowledge_ready} ready · ${c.knowledge_pending} indexing · ${c.knowledge_failed} failed`}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Business profile</CardTitle>
            <CardDescription>
              Edited in a management session (Business profile &amp; store).
            </CardDescription>
          </CardHeader>
          <CardContent>
            {d.profile ? (
              <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1.5 text-sm">
                <dt className="text-muted-foreground">Name</dt>
                <dd>{d.profile.name}</dd>
                <dt className="text-muted-foreground">Category</dt>
                <dd>{d.profile.business_category ?? "—"}</dd>
                <dt className="text-muted-foreground">Phone</dt>
                <dd>{d.profile.contact_phone ?? "—"}</dd>
                <dt className="text-muted-foreground">Email</dt>
                <dd className="break-all">{d.profile.contact_email ?? "—"}</dd>
                <dt className="text-muted-foreground">Address</dt>
                <dd>{d.profile.address ?? "—"}</dd>
                <dt className="text-muted-foreground">Website</dt>
                <dd className="break-all">{d.profile.website ?? "—"}</dd>
                <dt className="text-muted-foreground">Social</dt>
                <dd className="break-all">
                  {socials.length ? socials.map(([k, v]) => `${k}: ${v}`).join(" · ") : "—"}
                </dd>
                <dt className="text-muted-foreground">Store</dt>
                <dd>
                  /store/{d.profile.store_slug} · {d.profile.published ? "public" : "not public"} ·{" "}
                  {d.profile.currency}
                </dd>
                <dt className="text-muted-foreground">Time zone</dt>
                <dd>{d.settings?.timezone ?? "—"}</dd>
                <dt className="text-muted-foreground">About</dt>
                <dd className="whitespace-pre-line">{d.profile.description || "—"}</dd>
              </dl>
            ) : (
              <p className="text-sm text-muted-foreground">No business profile yet.</p>
            )}
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Team</CardTitle>
            <CardDescription>The business admins and staff of this business.</CardDescription>
          </CardHeader>
          <CardContent>
            {d.team.length === 0 ? (
              <p className="text-sm text-muted-foreground">No members.</p>
            ) : (
              <ul className="space-y-1.5 text-sm">
                {d.team.map((m) => (
                  <li key={m.email} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 break-all">
                      {m.name || m.email}
                      {m.name ? <span className="text-muted-foreground"> · {m.email}</span> : null}
                    </span>
                    <Badge variant="neutral">{m.role}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>WhatsApp</CardTitle>
          <CardDescription>
            Reconnect or disconnect from the business&rsquo;s WhatsApp page in a management session.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {d.whatsapp.length === 0 ? (
            <p className="text-sm text-muted-foreground">No WhatsApp connection.</p>
          ) : (
            <Table data-testid="business-whatsapp">
              <THead>
                <TR>
                  <TH>Number</TH>
                  <TH>Type</TH>
                  <TH>Status</TH>
                  <TH>Last activity</TH>
                  <TH>Errors</TH>
                </TR>
              </THead>
              <TBody>
                {d.whatsapp.map((w) => (
                  <TR key={w.id}>
                    <TD>
                      {w.display_phone_number ?? "—"}
                      {w.verified_name ? ` (${w.verified_name})` : ""}
                      {w.is_mock ? (
                        <Badge variant="warning" className="ml-1">
                          MOCK
                        </Badge>
                      ) : null}
                    </TD>
                    <TD className="text-xs">
                      {w.provider === "baileys" ? "WhatsApp Web link" : "Official API"}
                    </TD>
                    <TD className="text-xs">
                      {w.status}
                      {w.status_reason ? ` · ${w.status_reason}` : ""}
                      {w.baileys_state ? (
                        <div className="text-muted-foreground">link: {w.baileys_state}</div>
                      ) : null}
                    </TD>
                    <TD className="text-xs">
                      {w.last_webhook_at
                        ? formatDateTime(w.last_webhook_at)
                        : w.connected_at
                          ? `connected ${formatDateTime(w.connected_at)}`
                          : "—"}
                    </TD>
                    <TD className="text-xs text-destructive">
                      {w.last_error_code
                        ? `${w.last_error_code}: ${w.last_error_message ?? ""}`
                        : ""}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {isAdmin && deleting ? (
        <Card className="border-destructive/40">
          <CardHeader>
            <CardTitle>Deletion scheduled</CardTitle>
          </CardHeader>
          <CardContent>
            <CancelTenantDeletionForm tenantId={d.tenant.id} />
          </CardContent>
        </Card>
      ) : null}

      {isAdmin && !deleting ? (
        <Card id="status" className="border-destructive/40">
          <CardHeader>
            <CardTitle>
              {d.tenant.status === "active" ? "Suspend business" : "Activate business"}
            </CardTitle>
            <CardDescription>
              {d.tenant.status === "active"
                ? "A suspended business sends nothing to customers (no AI, automation or replies) and its team cannot change data. Incoming messages are still stored and nothing is deleted."
                : "Activating restores sending and editing."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <TenantStatusForm tenantId={d.tenant.id} status={d.tenant.status} />
          </CardContent>
        </Card>
      ) : null}

      {isAdmin && !deleting ? (
        <Card id="delete" className="border-destructive/40" data-testid="business-delete">
          <CardHeader>
            <CardTitle>Delete business</CardTitle>
            <CardDescription>
              Deleting suspends the business at once and removes its data permanently after a 14-day
              grace period, during which it can be canceled and the owner can export their data.
              Invoices and payment records are kept for accounting. Prefer suspending if you may
              need the data. A business with open orders cannot be deleted immediately.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div
              className="rounded-md border border-border p-3 text-sm"
              data-testid="delete-impact"
            >
              <div className="font-medium">What would be removed</div>
              <ul className="mt-1 list-inside list-disc text-muted-foreground">
                <li>
                  {c.products} products, {c.customers} customers, {c.contacts} WhatsApp contacts
                </li>
                <li>
                  {c.orders} orders ({c.open_orders} still open), {c.conversations} conversations
                </li>
                <li>{c.knowledge_sources} knowledge sources with their search index</li>
                <li>The WhatsApp link and all settings</li>
              </ul>
            </div>
            <DeleteTenantForm
              tenantId={d.tenant.id}
              slug={d.tenant.slug}
              scheduled={false}
              openOrders={c.open_orders}
            />
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
