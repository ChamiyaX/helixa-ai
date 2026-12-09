import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { getPlatformContext } from "@/lib/platform";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/utils";
import { ACTION_LABELS, dateBounds, describeAuditEntry } from "@/lib/audit";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge, EmptyState } from "@/components/ui/feedback";
import { Input, Label, Select } from "@/components/ui/form-controls";
import { buttonVariants } from "@/components/ui/button";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";

export const metadata: Metadata = { title: "Audit logs" };

const PAGE_SIZE = 50;

/** The first part of an action name ("product" in "product.updated"). */
const MODULES = {
  tenant: "Businesses",
  store: "Business profile & store",
  product: "Products",
  inventory: "Inventory",
  customer: "Customers",
  order: "Orders",
  knowledge: "Knowledge",
  whatsapp: "WhatsApp",
  conversation: "Conversations",
  assistant: "Assistant",
  ai: "Global AI Behavior",
  automation: "Automation",
  followup: "Follow-ups",
  contact: "Contacts & consent",
  lead: "Leads",
  member: "Members",
  invitation: "Invitations",
  ownership: "Ownership",
  settings: "Settings",
  support: "Platform admin access",
  billing: "Billing",
  plan: "Plans",
  subscription: "Subscriptions",
  data_export: "Data exports",
} as const;

const ACTORS = {
  platform_admin: "Platform admins",
  user: "Business users",
  worker: "Background worker",
  system: "System",
} as const;

const ROLE_LABELS: Record<string, string> = {
  platform_admin: "Platform admin",
  platform_support: "Platform support",
  owner: "Owner",
  admin: "Business admin",
  supervisor: "Supervisor",
  agent: "Agent",
  viewer: "Viewer",
  user: "User",
  worker: "Worker",
  system: "System",
};

// Invalid values are dropped, never trusted (the database checks staff access).
const filterSchema = z.object({
  tenant: z.uuid().optional().catch(undefined),
  // Default: staff actions. "all" shows everyone's actions.
  actor: z
    .enum([...(Object.keys(ACTORS) as (keyof typeof ACTORS)[]), "all"])
    .catch("platform_admin"),
  module: z
    .enum(Object.keys(MODULES) as [keyof typeof MODULES, ...(keyof typeof MODULES)[]])
    .optional()
    .catch(undefined),
  q: z.string().trim().max(100).optional().catch(undefined),
  from: z.iso.date().optional().catch(undefined),
  to: z.iso.date().optional().catch(undefined),
  before: z.iso.datetime({ offset: true }).optional().catch(undefined),
  beforeId: z.uuid().optional().catch(undefined),
});
type Filter = z.infer<typeof filterSchema>;

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

function hrefFor(filter: Filter): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filter)) {
    if (typeof value === "string" && value && !(key === "actor" && value === "platform_admin")) {
      params.set(key, value);
    }
  }
  const qs = params.toString();
  return `/admin/audit${qs ? `?${qs}` : ""}`;
}

/** Every audited action on the platform, searchable by business, actor, module and date. */
export default async function AdminAuditPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await getPlatformContext("/admin/audit");
  const raw = await searchParams;
  const filter = filterSchema.parse({
    tenant: first(raw.tenant),
    actor: first(raw.actor) ?? "platform_admin",
    module: first(raw.module),
    q: first(raw.q) || undefined,
    from: first(raw.from),
    to: first(raw.to),
    before: first(raw.before),
    beforeId: first(raw.beforeId),
  });
  const { gte, lt } = dateBounds(filter);

  const supabase = await createClient();
  const [{ data, error }, { data: business }] = await Promise.all([
    supabase.rpc("admin_audit_search", {
      p_tenant: filter.tenant,
      p_actor_type: filter.actor === "all" ? undefined : filter.actor,
      p_module: filter.module,
      p_query: filter.q,
      p_from: gte,
      p_to: lt,
      p_before_at: filter.before && filter.beforeId ? filter.before : undefined,
      p_before_id: filter.before && filter.beforeId ? filter.beforeId : undefined,
      p_limit: PAGE_SIZE + 1,
    }),
    filter.tenant
      ? supabase.from("tenants").select("id, name").eq("id", filter.tenant).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  if (error) throw new Error("Failed to load the audit log.");

  const rows = data ?? [];
  const hasMore = rows.length > PAGE_SIZE;
  const logs = rows.slice(0, PAGE_SIZE);
  const last = logs.at(-1);
  const isFiltered = Boolean(
    filter.tenant ||
    filter.module ||
    filter.q ||
    filter.from ||
    filter.to ||
    filter.actor !== "platform_admin",
  );
  const isPaged = Boolean(filter.before);

  return (
    <>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Audit logs</h1>
        <p className="text-sm text-muted-foreground">
          Every audited change on the platform. Entries cannot be edited or deleted; passwords,
          tokens and keys are never stored.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Filter</CardTitle>
          <CardDescription>
            {business ? (
              <>
                Showing{" "}
                <Link
                  href={`/admin/businesses/${business.id}`}
                  className="text-accent hover:underline"
                >
                  {business.name}
                </Link>{" "}
                only. Dates use Sri Lanka time.
              </>
            ) : (
              "Dates use Sri Lanka time."
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            method="get"
            action="/admin/audit"
            data-testid="admin-audit-filters"
            className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-[1.4fr_1fr_1fr_auto_auto_auto] xl:items-end"
          >
            {filter.tenant ? <input type="hidden" name="tenant" value={filter.tenant} /> : null}
            <div className="space-y-1.5">
              <Label htmlFor="q">Search</Label>
              <Input
                id="q"
                name="q"
                defaultValue={filter.q ?? ""}
                placeholder="Action, business, email, ID…"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="actor">Who</Label>
              <Select id="actor" name="actor" defaultValue={filter.actor}>
                {Object.entries(ACTORS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
                <option value="all">Everyone</option>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="module">Module</Label>
              <Select id="module" name="module" defaultValue={filter.module ?? ""}>
                <option value="">All modules</option>
                {Object.entries(MODULES).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="from">From</Label>
              <Input id="from" name="from" type="date" defaultValue={filter.from ?? ""} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="to">To</Label>
              <Input id="to" name="to" type="date" defaultValue={filter.to ?? ""} />
            </div>
            <div className="flex gap-2">
              <button type="submit" className={buttonVariants()}>
                Apply
              </button>
              {isFiltered || isPaged ? (
                <Link href="/admin/audit" className={buttonVariants({ variant: "ghost" })}>
                  Clear
                </Link>
              ) : null}
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{isPaged ? "Older activity" : "Recent activity"}</CardTitle>
          <CardDescription>Newest first, {PAGE_SIZE} per page.</CardDescription>
        </CardHeader>
        <CardContent className="px-3">
          {logs.length === 0 ? (
            <EmptyState
              title={isFiltered ? "No matching activity" : "Nothing yet"}
              description={
                isFiltered
                  ? "Try another module, person, date range or “Everyone”."
                  : "Staff actions appear here."
              }
            />
          ) : (
            <div className="overflow-x-auto">
              <Table data-testid="admin-audit">
                <THead>
                  <TR>
                    <TH>When</TH>
                    <TH>Who</TH>
                    <TH>Action</TH>
                    <TH>Business</TH>
                    <TH>Details</TH>
                  </TR>
                </THead>
                <TBody>
                  {logs.map((a) => (
                    <TR key={a.id}>
                      <TD className="whitespace-nowrap text-muted-foreground">
                        {formatDateTime(a.created_at)}
                      </TD>
                      <TD className="text-xs">
                        <div>{a.actor_email ?? (a.actor_user_id ? "Deleted user" : "—")}</div>
                        <Badge variant={a.actor_type === "platform_admin" ? "warning" : "neutral"}>
                          {ROLE_LABELS[a.actor_role ?? a.actor_type] ??
                            a.actor_role ??
                            a.actor_type}
                        </Badge>
                      </TD>
                      <TD>
                        <div>{ACTION_LABELS[a.action] ?? a.action}</div>
                        <div className="font-mono text-xs text-muted-foreground">{a.action}</div>
                      </TD>
                      <TD className="text-xs">
                        {a.tenant_id ? (
                          <Link
                            href={hrefFor({
                              ...filter,
                              tenant: a.tenant_id,
                              before: undefined,
                              beforeId: undefined,
                            })}
                            className="text-accent hover:underline"
                            title="Show only this business"
                          >
                            {a.tenant_name ?? "Deleted business"}
                          </Link>
                        ) : (
                          "Platform"
                        )}
                      </TD>
                      <TD className="max-w-md break-words text-xs text-muted-foreground">
                        {describeAuditEntry(a.metadata, () => "a user") ||
                          (a.target_type ? `${a.target_type} ${a.target_id ?? ""}` : "")}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </div>
          )}
          <div className="flex justify-between gap-2 px-3 pt-4">
            {isPaged ? (
              <Link
                href={hrefFor({ ...filter, before: undefined, beforeId: undefined })}
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                Back to newest
              </Link>
            ) : (
              <span />
            )}
            {hasMore && last ? (
              <Link
                href={hrefFor({ ...filter, before: last.created_at, beforeId: last.id })}
                className={buttonVariants({ variant: "outline", size: "sm" })}
                data-testid="admin-audit-older"
              >
                Load older
              </Link>
            ) : null}
          </div>
        </CardContent>
      </Card>
    </>
  );
}
