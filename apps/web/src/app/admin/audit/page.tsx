import type { Metadata } from "next";
import Link from "next/link";
import { getPlatformContext } from "@/lib/platform";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/utils";
import { EmptyState } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";

export const metadata: Metadata = { title: "Admin audit log" };

/** Every action taken by platform staff (append-only). */
export default async function AdminAuditPage() {
  await getPlatformContext("/admin/audit");
  const supabase = await createClient();
  const [{ data, error }, { data: staff }] = await Promise.all([
    supabase
      .from("audit_logs")
      .select("id, tenant_id, actor_user_id, action, target_type, target_id, metadata, created_at")
      .eq("actor_type", "platform_admin")
      .order("created_at", { ascending: false })
      .limit(200),
    supabase.from("platform_admins").select("user_id, profiles (email)"),
  ]);
  if (error) throw new Error("Failed to load the audit log.");
  const who = (uid: string | null) =>
    (staff ?? []).find((s) => s.user_id === uid)?.profiles?.email ??
    (uid ? uid.slice(0, 8) : "system");

  return (
    <>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Admin audit log</h1>
        <p className="text-sm text-muted-foreground">
          The latest 200 actions by Helixa staff. It cannot be edited.
        </p>
      </div>
      {!data || data.length === 0 ? (
        <EmptyState title="Nothing yet" description="Staff actions appear here." />
      ) : (
        <Table data-testid="admin-audit">
          <THead>
            <TR>
              <TH>When</TH>
              <TH>Who</TH>
              <TH>Action</TH>
              <TH>Workspace</TH>
              <TH>Details</TH>
            </TR>
          </THead>
          <TBody>
            {data.map((a) => (
              <TR key={a.id}>
                <TD className="whitespace-nowrap">{formatDateTime(a.created_at)}</TD>
                <TD className="text-xs">{who(a.actor_user_id)}</TD>
                <TD className="font-mono text-xs">{a.action}</TD>
                <TD className="text-xs">
                  {a.tenant_id ? (
                    <Link
                      href={`/admin/tenants/${a.tenant_id}`}
                      className="text-primary hover:underline"
                    >
                      open
                    </Link>
                  ) : (
                    "—"
                  )}
                </TD>
                <TD className="max-w-md break-words font-mono text-xs text-muted-foreground">
                  {JSON.stringify(a.metadata)}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
    </>
  );
}
