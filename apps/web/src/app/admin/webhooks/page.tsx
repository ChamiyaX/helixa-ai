import type { Metadata } from "next";
import Link from "next/link";
import { uuidSchema } from "@helixa/core/schemas";
import { getPlatformContext } from "@/lib/platform";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/utils";
import { Alert, Badge, EmptyState } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { PayloadViewer } from "../forms";

export const metadata: Metadata = { title: "Webhook events" };

const STATUSES = ["pending", "processed", "ignored", "failed"] as const;

export default async function AdminWebhooksPage({
  searchParams,
}: {
  searchParams: Promise<{ tenant?: string; status?: string }>;
}) {
  await getPlatformContext("/admin/webhooks");
  const { tenant: rawTenant, status: rawStatus } = await searchParams;
  const tenant = uuidSchema.safeParse(rawTenant).success ? rawTenant! : null;
  const status = (STATUSES as readonly string[]).includes(rawStatus ?? "") ? rawStatus! : null;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_webhook_events", {
    // null = all (sent explicitly; the generated types say string).
    p_tenant: tenant as string,
    p_status: status as string,
    p_limit: 200,
  });
  if (error) throw new Error("Failed to load webhook events.");
  const filter = (s: string | null) => {
    const q = new URLSearchParams();
    if (tenant) q.set("tenant", tenant);
    if (s) q.set("status", s);
    return `/admin/webhooks${q.size ? `?${q}` : ""}`;
  };

  return (
    <>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Webhook events</h1>
        <p className="text-sm text-muted-foreground">
          The latest 200 events from Meta{tenant ? " for one workspace" : ""}. Payloads contain
          customer messages: viewing one needs a support access grant for that workspace and is
          recorded in the audit log.
        </p>
      </div>
      <nav aria-label="Status" className="flex flex-wrap gap-1 text-sm">
        {[null, ...STATUSES].map((s) => (
          <Link
            key={s ?? "all"}
            href={filter(s)}
            aria-current={s === status ? "page" : undefined}
            className={
              s === status
                ? "rounded bg-primary/10 px-2 py-1 font-medium text-primary"
                : "rounded px-2 py-1 hover:bg-muted"
            }
          >
            {s ?? "all"}
          </Link>
        ))}
        {tenant ? (
          <Link
            href={status ? `/admin/webhooks?status=${status}` : "/admin/webhooks"}
            className="ml-2 px-2 py-1 text-primary hover:underline"
          >
            all workspaces
          </Link>
        ) : null}
      </nav>
      {!data || data.length === 0 ? (
        <EmptyState title="No events" description="Nothing matches these filters." />
      ) : (
        <Table data-testid="admin-webhooks">
          <THead>
            <TR>
              <TH>Received</TH>
              <TH>Workspace</TH>
              <TH>Field</TH>
              <TH>Status</TH>
              <TH>Attempts</TH>
              <TH>Error</TH>
              <TH>Payload</TH>
            </TR>
          </THead>
          <TBody>
            {data.map((e) => (
              <TR key={e.id}>
                <TD className="whitespace-nowrap">{formatDateTime(e.received_at)}</TD>
                <TD className="text-xs">
                  {e.tenant_id ? (
                    <Link
                      href={`/admin/tenants/${e.tenant_id}`}
                      className="text-primary hover:underline"
                    >
                      {e.tenant_slug}
                    </Link>
                  ) : (
                    <span className="text-muted-foreground">
                      unrouted · {e.phone_number_id ?? "—"}
                    </span>
                  )}
                </TD>
                <TD className="font-mono text-xs">{e.field}</TD>
                <TD>
                  <Badge
                    variant={
                      e.status === "failed"
                        ? "danger"
                        : e.status === "processed"
                          ? "success"
                          : "neutral"
                    }
                  >
                    {e.status}
                  </Badge>
                </TD>
                <TD className="tabular-nums">{e.attempts}</TD>
                <TD className="max-w-xs text-xs text-destructive">{e.last_error ?? ""}</TD>
                <TD className="min-w-40">
                  <PayloadViewer eventId={e.id} />
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
      <Alert>
        No tokens or app secrets are ever stored in webhook payloads; keys that look like secrets
        are redacted anyway.
      </Alert>
    </>
  );
}
