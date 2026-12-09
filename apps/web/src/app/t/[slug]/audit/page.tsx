import type { Metadata } from "next";
import Link from "next/link";
import { can } from "@helixa/core/rbac";
import { AUDIT_CATEGORIES, auditFilterSchema } from "@helixa/core/schemas";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/utils";
import {
  ACTION_LABELS,
  AUDIT_PAGE_SIZE,
  CATEGORY_LABELS,
  auditHref,
  dateBounds,
  describeAuditEntry,
  referencedUserIds,
} from "@/lib/audit";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge, EmptyState } from "@/components/ui/feedback";
import { Input, Label, Select } from "@/components/ui/form-controls";
import { buttonVariants } from "@/components/ui/button";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { NoAccess } from "@/components/no-access";

export const metadata: Metadata = { title: "Audit log" };

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function AuditPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { slug } = await params;
  const { tenant, role } = await getTenantContext(slug);
  if (!can(role, "audit.read")) return <NoAccess />;

  const raw = await searchParams;
  // Invalid values are dropped rather than rejected (see auditFilterSchema).
  const filter = auditFilterSchema.parse({
    category: first(raw.category),
    actor: first(raw.actor),
    from: first(raw.from),
    to: first(raw.to),
    before: first(raw.before),
    beforeId: first(raw.beforeId),
  });
  const { gte, lt } = dateBounds(filter);

  const supabase = await createClient();
  let query = supabase
    .from("audit_logs")
    .select("id, action, actor_user_id, actor_type, metadata, created_at")
    .eq("tenant_id", tenant.id);
  if (filter.category) query = query.like("action", `${filter.category}.%`);
  if (filter.actor) query = query.eq("actor_user_id", filter.actor);
  if (gte) query = query.gte("created_at", gte);
  if (lt) query = query.lt("created_at", lt);
  if (filter.before && filter.beforeId) {
    // Values are schema-validated (ISO timestamp, UUID), so they are safe in a filter string.
    query = query.or(
      `created_at.lt."${filter.before}",and(created_at.eq."${filter.before}",id.lt.${filter.beforeId})`,
    );
  } else if (filter.before) {
    query = query.lt("created_at", filter.before);
  }
  const { data, error } = await query
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(AUDIT_PAGE_SIZE + 1);
  if (error) throw new Error("Failed to load audit log.");

  const hasMore = (data ?? []).length > AUDIT_PAGE_SIZE;
  const logs = (data ?? []).slice(0, AUDIT_PAGE_SIZE);
  const last = logs.at(-1);

  // Current members for the "who" filter; names for anyone referenced on this page.
  const { data: members } = await supabase
    .from("tenant_memberships")
    .select("user_id, profiles (display_name, email)")
    .eq("tenant_id", tenant.id);
  const userIds = [
    ...new Set(
      logs.flatMap((l) => [
        ...(l.actor_user_id ? [l.actor_user_id] : []),
        ...referencedUserIds(l.metadata),
      ]),
    ),
  ];
  const { data: people } = userIds.length
    ? await supabase.from("profiles").select("id, display_name, email").in("id", userIds)
    : { data: [] };
  const names = new Map((people ?? []).map((p) => [p.id, p.display_name || p.email]));
  const nameOf = (id: string) => names.get(id) ?? "Former member";

  const isFiltered = Boolean(filter.category || filter.actor || filter.from || filter.to);
  const isPaged = Boolean(filter.before);

  return (
    <>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Audit log</h1>
        <p className="text-sm text-muted-foreground">
          Security-relevant changes in this workspace. Entries cannot be edited or deleted.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Filter</CardTitle>
          <CardDescription>Dates use Sri Lanka time.</CardDescription>
        </CardHeader>
        <CardContent>
          <form
            method="get"
            action={`/t/${tenant.slug}/audit`}
            className="grid gap-4 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_auto_auto_auto] lg:items-end"
          >
            <div className="space-y-1.5">
              <Label htmlFor="category">Event type</Label>
              <Select id="category" name="category" defaultValue={filter.category ?? ""}>
                <option value="">All events</option>
                {AUDIT_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {CATEGORY_LABELS[c]}
                  </option>
                ))}
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="actor">Who</Label>
              <Select id="actor" name="actor" defaultValue={filter.actor ?? ""}>
                <option value="">Anyone</option>
                {(members ?? []).map((m) => (
                  <option key={m.user_id} value={m.user_id}>
                    {m.profiles?.display_name || m.profiles?.email || "Member"}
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
                <Link
                  href={`/t/${tenant.slug}/audit`}
                  className={buttonVariants({ variant: "ghost" })}
                >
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
          <CardDescription>Newest first, {AUDIT_PAGE_SIZE} per page.</CardDescription>
        </CardHeader>
        <CardContent className="px-3">
          {logs.length > 0 ? (
            <Table>
              <THead>
                <TR>
                  <TH>When</TH>
                  <TH>Who</TH>
                  <TH>Event</TH>
                  <TH>Details</TH>
                </TR>
              </THead>
              <TBody>
                {logs.map((l) => (
                  <TR key={l.id}>
                    <TD className="whitespace-nowrap text-muted-foreground">
                      {formatDateTime(l.created_at)}
                    </TD>
                    <TD>
                      {l.actor_type === "platform_admin" ? (
                        <span className="flex flex-wrap items-center gap-1.5">
                          {names.get(l.actor_user_id ?? "") ?? "Helixa staff"}
                          <Badge variant="warning">Platform admin</Badge>
                        </span>
                      ) : l.actor_user_id ? (
                        nameOf(l.actor_user_id)
                      ) : (
                        <Badge variant="neutral">{l.actor_type}</Badge>
                      )}
                    </TD>
                    <TD>{ACTION_LABELS[l.action] ?? l.action}</TD>
                    <TD className="text-muted-foreground">
                      {describeAuditEntry(l.metadata, nameOf)}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          ) : (
            <EmptyState
              title={isFiltered ? "No matching activity" : "No activity yet"}
              description={
                isFiltered
                  ? "Try a different event type, person or date range."
                  : "Changes to your workspace will appear here."
              }
            />
          )}
          <div className="flex justify-between gap-2 px-3 pt-4">
            {isPaged ? (
              <Link
                href={auditHref(tenant.slug, { ...filter, before: undefined, beforeId: undefined })}
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                Back to newest
              </Link>
            ) : (
              <span />
            )}
            {hasMore && last ? (
              <Link
                href={auditHref(tenant.slug, {
                  ...filter,
                  before: last.created_at,
                  beforeId: last.id,
                })}
                className={buttonVariants({ variant: "outline", size: "sm" })}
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
