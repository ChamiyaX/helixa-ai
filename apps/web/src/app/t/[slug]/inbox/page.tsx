import type { Metadata } from "next";
import Link from "next/link";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { cn, formatDateTime } from "@/lib/utils";
import { RealtimeRefresh } from "@/components/realtime-refresh";
import { Card } from "@/components/ui/card";
import { Alert, Badge, EmptyState } from "@/components/ui/feedback";
import { Input } from "@/components/ui/form-controls";
import { Button, buttonVariants } from "@/components/ui/button";
import { INBOX_PAGE_SIZE, INBOX_VIEWS, inboxHref, parseInboxFilter } from "./filters";
import { CONVERSATION_STATUS_LABELS, STATUS_BADGE, contactLabel } from "./shared";

export const metadata: Metadata = { title: "Inbox" };

export default async function InboxPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  const { tenant, user } = await getTenantContext(slug);
  const sp = await searchParams;
  const filter = parseInboxFilter(sp);
  const erased = sp.erased === "1";
  const supabase = await createClient();

  // Search first (RLS-scoped RPC), then list only the matching conversations.
  let matchIds: string[] | null = null;
  if (filter.q) {
    const { data, error } = await supabase.rpc("search_conversations", {
      p_tenant: tenant.id,
      p_query: filter.q,
      p_limit: 200,
    });
    if (error) throw new Error("Search failed.");
    matchIds = (data ?? []) as string[];
  }

  let query = supabase
    .from("conversations")
    .select(
      "id, status, control_mode, unread_count, assigned_user_id, last_message_at, last_message_preview, contacts (profile_name, app_contact_name, wa_id, username)",
    )
    .eq("tenant_id", tenant.id);
  switch (filter.view) {
    case "open":
      query = query.in("status", ["open", "pending"]);
      break;
    case "mine":
      query = query.eq("assigned_user_id", user.id).neq("status", "resolved");
      break;
    case "unassigned":
      query = query.is("assigned_user_id", null).neq("status", "resolved");
      break;
    case "human":
      query = query.eq("control_mode", "human").neq("status", "resolved");
      break;
    case "resolved":
      query = query.eq("status", "resolved");
      break;
  }
  if (matchIds)
    query = query.in("id", matchIds.length ? matchIds : ["00000000-0000-0000-0000-000000000000"]);
  if (filter.before && filter.beforeId) {
    // Both values are schema-validated (ISO timestamp, UUID), so they are safe in a filter string.
    query = query.or(
      `last_message_at.lt."${filter.before}",and(last_message_at.eq."${filter.before}",id.lt.${filter.beforeId})`,
    );
  }

  const [{ data, error }, { data: live }, { data: members }] = await Promise.all([
    query
      .order("last_message_at", { ascending: false, nullsFirst: false })
      .order("id", { ascending: false })
      .limit(INBOX_PAGE_SIZE + 1),
    supabase
      .from("whatsapp_connections")
      .select("status, is_mock")
      .eq("tenant_id", tenant.id)
      .neq("status", "disconnected")
      .maybeSingle(),
    supabase
      .from("tenant_memberships")
      .select("user_id, profiles (display_name, email)")
      .eq("tenant_id", tenant.id),
  ]);
  if (error) throw new Error("Failed to load conversations.");

  const rows = (data ?? []).slice(0, INBOX_PAGE_SIZE);
  const hasMore = (data ?? []).length > INBOX_PAGE_SIZE;
  const last = rows.at(-1);
  const names = new Map(
    (members ?? []).map((m) => [
      m.user_id,
      m.profiles?.display_name || m.profiles?.email || "Team member",
    ]),
  );

  return (
    <>
      {erased ? (
        <Alert variant="success" data-testid="erased-notice">
          The customer&apos;s data was erased.
        </Alert>
      ) : null}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Inbox</h1>
          <p className="text-sm text-muted-foreground">
            WhatsApp conversations with your customers.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {live?.is_mock ? <Badge variant="warning">MOCK</Badge> : null}
          <RealtimeRefresh tenantId={tenant.id} tables={["conversations"]} />
        </div>
      </div>

      {live?.status !== "connected" ? (
        <Alert variant="info">
          WhatsApp is not connected, so new messages will not arrive.{" "}
          <Link href={`/t/${tenant.slug}/whatsapp`} className="font-medium underline">
            Connect WhatsApp
          </Link>
        </Alert>
      ) : null}

      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <nav aria-label="Inbox views" className="flex flex-wrap gap-1">
          {INBOX_VIEWS.map((v) => (
            <Link
              key={v.id}
              href={inboxHref(tenant.slug, { view: v.id, q: filter.q })}
              aria-current={filter.view === v.id ? "page" : undefined}
              className={cn(
                "rounded-md px-3 py-1.5 text-sm",
                filter.view === v.id
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:bg-muted",
              )}
            >
              {v.label}
            </Link>
          ))}
        </nav>
        <form role="search" className="flex gap-2" action={`/t/${tenant.slug}/inbox`}>
          {filter.view !== "open" ? <input type="hidden" name="view" value={filter.view} /> : null}
          <label htmlFor="inbox-search" className="sr-only">
            Search conversations
          </label>
          <Input
            id="inbox-search"
            name="q"
            type="search"
            defaultValue={filter.q ?? ""}
            placeholder="Search names, numbers, messages"
            maxLength={100}
            className="md:w-72"
          />
          <Button type="submit" variant="outline">
            Search
          </Button>
        </form>
      </div>

      <Card>
        {rows.length > 0 ? (
          <ul className="divide-y divide-border" data-testid="conversation-list">
            {rows.map((c) => (
              <li key={c.id}>
                <Link
                  href={`/t/${tenant.slug}/inbox/${c.id}`}
                  className="flex items-start justify-between gap-4 px-5 py-4 hover:bg-muted/60"
                >
                  <div className="min-w-0">
                    <p
                      className={cn(
                        "truncate",
                        c.unread_count > 0 ? "font-semibold" : "font-medium",
                      )}
                    >
                      {contactLabel(c.contacts)}
                    </p>
                    <p className="truncate text-sm text-muted-foreground">
                      {c.last_message_preview ?? "—"}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {c.assigned_user_id
                        ? `Assigned to ${names.get(c.assigned_user_id) ?? "former member"}`
                        : "Unassigned"}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <span className="text-xs text-muted-foreground">
                      {c.last_message_at ? formatDateTime(c.last_message_at) : ""}
                    </span>
                    <div className="flex gap-1">
                      {c.unread_count > 0 ? (
                        <Badge variant="default" aria-label={`${c.unread_count} unread`}>
                          {c.unread_count}
                        </Badge>
                      ) : null}
                      <Badge variant={c.control_mode === "human" ? "warning" : "neutral"}>
                        {c.control_mode === "human" ? "Human" : "AI"}
                      </Badge>
                      {c.status !== "open" ? (
                        <Badge variant={STATUS_BADGE[c.status] ?? "neutral"}>
                          {CONVERSATION_STATUS_LABELS[c.status] ?? c.status}
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            title={filter.q ? "No matching conversations" : "No conversations here"}
            description={
              filter.q
                ? "Try a different name, number or word."
                : "Messages from your customers appear here once WhatsApp is connected."
            }
          />
        )}
      </Card>

      {hasMore && last?.last_message_at ? (
        <div className="flex justify-center">
          <Link
            href={inboxHref(tenant.slug, filter, {
              before: last.last_message_at,
              beforeId: last.id,
            })}
            className={buttonVariants({ variant: "outline" })}
          >
            Older conversations
          </Link>
        </div>
      ) : null}
    </>
  );
}
