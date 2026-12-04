import type { Metadata } from "next";
import { can } from "@helixa/core/rbac";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/utils";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge, EmptyState } from "@/components/ui/feedback";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { NoAccess } from "@/components/no-access";

export const metadata: Metadata = { title: "Audit log" };

const ACTION_LABELS: Record<string, string> = {
  "tenant.created": "Workspace created",
  "tenant.seeded": "Workspace seeded (development)",
  "invitation.created": "Invitation created",
  "invitation.revoked": "Invitation revoked",
  "invitation.accepted": "Invitation accepted",
  "member.role_changed": "Member role changed",
  "member.removed": "Member removed",
  "member.left": "Member left",
};

function describe(metadata: unknown): string {
  if (!metadata || typeof metadata !== "object") return "";
  const m = metadata as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof m.email === "string") parts.push(m.email);
  if (typeof m.from === "string" && typeof m.to === "string") parts.push(`${m.from} → ${m.to}`);
  else if (typeof m.role === "string") parts.push(m.role);
  if (typeof m.slug === "string") parts.push(`/t/${m.slug}`);
  return parts.join(" · ");
}

export default async function AuditPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { tenant, role } = await getTenantContext(slug);
  if (!can(role, "audit.read")) return <NoAccess />;

  const supabase = await createClient();
  const { data: logs, error } = await supabase
    .from("audit_logs")
    .select("id, action, actor_user_id, actor_type, target_type, metadata, created_at")
    .eq("tenant_id", tenant.id)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) throw new Error("Failed to load audit log.");

  const actorIds = [
    ...new Set((logs ?? []).map((l) => l.actor_user_id).filter((x): x is string => !!x)),
  ];
  const { data: actors } = actorIds.length
    ? await supabase.from("profiles").select("id, display_name, email").in("id", actorIds)
    : { data: [] };
  const actorName = new Map((actors ?? []).map((a) => [a.id, a.display_name || a.email]));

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
          <CardTitle>Recent activity</CardTitle>
          <CardDescription>Latest 100 events. Filters arrive in a later release.</CardDescription>
        </CardHeader>
        <CardContent className="px-3">
          {logs && logs.length > 0 ? (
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
                      {l.actor_user_id ? (
                        (actorName.get(l.actor_user_id) ?? "Former member")
                      ) : (
                        <Badge variant="neutral">{l.actor_type}</Badge>
                      )}
                    </TD>
                    <TD>{ACTION_LABELS[l.action] ?? l.action}</TD>
                    <TD className="text-muted-foreground">{describe(l.metadata)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          ) : (
            <EmptyState
              title="No activity yet"
              description="Changes to your workspace will appear here."
            />
          )}
        </CardContent>
      </Card>
    </>
  );
}
