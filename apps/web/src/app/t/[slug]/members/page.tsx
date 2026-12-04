import type { Metadata } from "next";
import { ROLE_LABELS, assignableRoles, can, isTenantRole } from "@helixa/core/rbac";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/utils";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge, EmptyState } from "@/components/ui/feedback";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { InviteForm, RemoveMemberForm, RevokeInvitationForm, RoleForm } from "./forms";

export const metadata: Metadata = { title: "Team" };

export default async function MembersPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { tenant, role, user } = await getTenantContext(slug);
  const supabase = await createClient();
  const canManage = can(role, "members.manage");
  const canInvite = can(role, "invitations.manage");
  const grantable = assignableRoles(role);

  const { data: members, error } = await supabase
    .from("tenant_memberships")
    .select("user_id, role, created_at, profiles (display_name, email)")
    .eq("tenant_id", tenant.id)
    .order("created_at", { ascending: true });
  if (error) throw new Error("Failed to load members.");

  const { data: invitations } = canInvite
    ? await supabase
        .from("tenant_invitations")
        .select("id, email, role, expires_at, created_at")
        .eq("tenant_id", tenant.id)
        .is("accepted_at", null)
        .is("revoked_at", null)
        .gt("expires_at", new Date().toISOString())
        .order("created_at", { ascending: false })
    : { data: [] };

  return (
    <>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Team</h1>
        <p className="text-sm text-muted-foreground">People who can access {tenant.name}.</p>
      </div>

      {canInvite ? (
        <Card>
          <CardHeader>
            <CardTitle>Invite a team member</CardTitle>
            <CardDescription>
              You will get a single-use link to send them. Email delivery is added in a later
              release.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <InviteForm slug={tenant.slug} roles={grantable} />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Members</CardTitle>
        </CardHeader>
        <CardContent className="px-3">
          <Table>
            <THead>
              <TR>
                <TH>Name</TH>
                <TH>Role</TH>
                <TH>Joined</TH>
                <TH className="text-right">
                  <span className="sr-only">Actions</span>
                </TH>
              </TR>
            </THead>
            <TBody>
              {(members ?? []).map((m) => {
                if (!isTenantRole(m.role)) return null;
                const isSelf = m.user_id === user.id;
                const canEditThis =
                  canManage && !isSelf && (role === "owner" || m.role !== "owner");
                return (
                  <TR key={m.user_id}>
                    <TD>
                      <p className="font-medium">
                        {m.profiles?.display_name || "—"}{" "}
                        {isSelf ? <Badge variant="neutral">You</Badge> : null}
                      </p>
                      <p className="text-xs text-muted-foreground">{m.profiles?.email}</p>
                    </TD>
                    <TD>
                      {canEditThis ? (
                        <RoleForm
                          slug={tenant.slug}
                          userId={m.user_id}
                          currentRole={m.role}
                          roles={grantable}
                        />
                      ) : (
                        <Badge variant={m.role === "owner" ? "default" : "neutral"}>
                          {ROLE_LABELS[m.role]}
                        </Badge>
                      )}
                    </TD>
                    <TD className="text-muted-foreground">{formatDateTime(m.created_at)}</TD>
                    <TD className="text-right">
                      {isSelf ? (
                        <RemoveMemberForm
                          slug={tenant.slug}
                          userId={m.user_id}
                          label="Leave"
                          confirmText={`Leave ${tenant.name}? You will lose access immediately.`}
                        />
                      ) : canEditThis ? (
                        <RemoveMemberForm
                          slug={tenant.slug}
                          userId={m.user_id}
                          label="Remove"
                          confirmText="Remove this member? They will lose access immediately."
                        />
                      ) : null}
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </CardContent>
      </Card>

      {canInvite ? (
        <Card>
          <CardHeader>
            <CardTitle>Pending invitations</CardTitle>
          </CardHeader>
          <CardContent className="px-3">
            {invitations && invitations.length > 0 ? (
              <Table>
                <THead>
                  <TR>
                    <TH>Email</TH>
                    <TH>Role</TH>
                    <TH>Expires</TH>
                    <TH className="text-right">
                      <span className="sr-only">Actions</span>
                    </TH>
                  </TR>
                </THead>
                <TBody>
                  {invitations.map((i) => (
                    <TR key={i.id}>
                      <TD>{i.email}</TD>
                      <TD>{isTenantRole(i.role) ? ROLE_LABELS[i.role] : i.role}</TD>
                      <TD className="text-muted-foreground">{formatDateTime(i.expires_at)}</TD>
                      <TD className="text-right">
                        <RevokeInvitationForm slug={tenant.slug} invitationId={i.id} />
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            ) : (
              <EmptyState
                title="No pending invitations"
                description="Invitations you create appear here until accepted."
              />
            )}
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
