import type { Metadata } from "next";
import { can } from "@helixa/core/rbac";
import { LANGUAGES, LANGUAGE_LABELS, type Language } from "@helixa/core/schemas";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/feedback";
import { Badge } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatBytes } from "@/components/usage";
import { formatDateTime } from "@/lib/utils";
import { SettingsForm, TransferOwnershipForm } from "./forms";
import { NotificationsCard } from "./notifications-card";
import {
  CancelDeletionForm,
  DeleteWorkspaceForm,
  DownloadExportForm,
  RequestExportForm,
  RetentionForm,
} from "./data-forms";

export const metadata: Metadata = { title: "Settings" };

/** Computed on the server so the server and client render the same list. */
function timezoneOptions(current: string): string[] {
  const zones = Intl.supportedValuesOf("timeZone");
  return zones.includes(current) ? zones : [current, ...zones];
}

function asLanguage(value: string | undefined): Language {
  return (LANGUAGES as readonly string[]).includes(value ?? "") ? (value as Language) : "en";
}

export default async function SettingsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { tenant, role, user } = await getTenantContext(slug);
  const supabase = await createClient();
  const { data: settings, error } = await supabase
    .from("tenant_settings")
    .select(
      "timezone, default_language, echo_handover_enabled, meta_billing_mode, message_retention_months",
    )
    .eq("tenant_id", tenant.id)
    .maybeSingle();
  if (error) throw new Error("Failed to load settings.");

  const canEdit = can(role, "settings.manage") && tenant.status === "active";
  const isOwner = role === "owner";
  const values = {
    name: tenant.name,
    timezone: settings?.timezone ?? "Asia/Colombo",
    defaultLanguage: asLanguage(settings?.default_language),
    echoHandover: settings?.echo_handover_enabled ?? true,
  };

  let transferCandidates: { id: string; label: string }[] = [];
  let exports: {
    id: string;
    status: string;
    file_size: number | null;
    created_at: string;
    expires_at: string | null;
  }[] = [];
  let deletion: { scheduled: string | null; requested: string | null } = {
    scheduled: null,
    requested: null,
  };
  if (isOwner) {
    const [{ data: ex }, { data: t }] = await Promise.all([
      supabase
        .from("data_exports")
        .select("id, status, file_size, created_at, expires_at")
        .eq("tenant_id", tenant.id)
        .order("created_at", { ascending: false })
        .limit(5),
      supabase
        .from("tenants")
        .select("deletion_scheduled_for, deletion_requested_at")
        .eq("id", tenant.id)
        .maybeSingle(),
    ]);
    exports = ex ?? [];
    deletion = {
      scheduled: t?.deletion_scheduled_for ?? null,
      requested: t?.deletion_requested_at ?? null,
    };
    const { data: members } = await supabase
      .from("tenant_memberships")
      .select("user_id, role, profiles (display_name, email)")
      .eq("tenant_id", tenant.id)
      .neq("user_id", user.id);
    transferCandidates = (members ?? []).map((m) => ({
      id: m.user_id,
      label: `${m.profiles?.display_name || m.profiles?.email || "Member"} (${m.profiles?.email ?? ""})`,
    }));
  }

  return (
    <>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="text-sm text-muted-foreground">Workspace configuration.</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>General</CardTitle>
          <CardDescription>
            {canEdit
              ? "Changes are recorded in the audit log."
              : "Only owners and admins can change these settings."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {canEdit ? (
            <SettingsForm
              slug={tenant.slug}
              values={values}
              timezones={timezoneOptions(values.timezone)}
            />
          ) : (
            <dl className="divide-y divide-border">
              {(
                [
                  ["Workspace name", values.name],
                  ["Time zone", values.timezone],
                  ["Default customer language", LANGUAGE_LABELS[values.defaultLanguage]],
                  [
                    "When we reply from the WhatsApp Business App",
                    values.echoHandover ? "AI pauses (human takes over)" : "AI keeps replying",
                  ],
                ] as const
              ).map(([k, v]) => (
                <div key={k} className="grid gap-1 py-3 sm:grid-cols-[260px_1fr]">
                  <dt className="text-sm text-muted-foreground">{k}</dt>
                  <dd className="text-sm">{v}</dd>
                </div>
              ))}
            </dl>
          )}
        </CardContent>
      </Card>

      {can(role, "settings.manage") ? (
        <NotificationsCard
          tenantId={tenant.id}
          slug={tenant.slug}
          active={tenant.status === "active"}
        />
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>WhatsApp messaging charges</CardTitle>
        </CardHeader>
        <CardContent>
          <Alert variant="info">
            {settings?.meta_billing_mode === "tenant_direct"
              ? "Meta bills WhatsApp messages sent through the API directly to the payment method on your business's Meta account. These charges are separate from your Helixa AI subscription. Messages you send yourself from the WhatsApp Business App remain free."
              : "WhatsApp messaging charges are billed through Helixa AI."}
          </Alert>
        </CardContent>
      </Card>

      {isOwner ? (
        <Card data-testid="data-privacy">
          <CardHeader>
            <CardTitle>Data and privacy</CardTitle>
            <CardDescription>
              Your workspace&apos;s data belongs to you. Export it at any time, choose how long
              conversations are kept, or delete the workspace.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <section className="space-y-2">
              <h3 className="text-sm font-medium">Keep conversations</h3>
              {tenant.status === "active" ? (
                <RetentionForm
                  slug={tenant.slug}
                  months={settings?.message_retention_months ?? null}
                />
              ) : (
                <p className="text-sm text-muted-foreground">
                  Unavailable while the workspace is inactive.
                </p>
              )}
            </section>

            <section className="space-y-2">
              <h3 className="text-sm font-medium">Export all data</h3>
              <p className="text-sm text-muted-foreground">
                One file (gzip-compressed JSON) with your settings, team, customers, conversations,
                messages, notes, leads, consent records, knowledge sources, invoices and audit log.
                Uploaded files are not included. Downloads are recorded in the audit log, and the
                file is deleted after 7 days.
              </p>
              {exports.some((e) => e.status === "pending" || e.status === "running") ? (
                <p className="text-sm" data-testid="export-pending">
                  An export is being prepared. Refresh this page in a minute.
                </p>
              ) : (
                <RequestExportForm slug={tenant.slug} />
              )}
              {exports.length > 0 ? (
                <Table data-testid="exports">
                  <THead>
                    <TR>
                      <TH>Requested</TH>
                      <TH>Status</TH>
                      <TH>Size</TH>
                      <TH>Available until</TH>
                      <TH />
                    </TR>
                  </THead>
                  <TBody>
                    {exports.map((e) => (
                      <TR key={e.id}>
                        <TD className="whitespace-nowrap">{formatDateTime(e.created_at)}</TD>
                        <TD>
                          <Badge
                            variant={
                              e.status === "ready"
                                ? "success"
                                : e.status === "failed"
                                  ? "danger"
                                  : "neutral"
                            }
                          >
                            {e.status === "running" ? "preparing" : e.status}
                          </Badge>
                        </TD>
                        <TD className="tabular-nums">
                          {e.file_size != null ? formatBytes(e.file_size) : "—"}
                        </TD>
                        <TD className="whitespace-nowrap">
                          {e.status === "ready" && e.expires_at
                            ? formatDateTime(e.expires_at)
                            : "—"}
                        </TD>
                        <TD>
                          {e.status === "ready" ? (
                            <DownloadExportForm slug={tenant.slug} exportId={e.id} />
                          ) : null}
                        </TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              ) : null}
            </section>

            <section className="space-y-2 rounded-md border border-destructive/40 p-4">
              <h3 className="text-sm font-medium">Delete this workspace</h3>
              {deletion.scheduled ? (
                <>
                  <Alert variant="warning" data-testid="deletion-scheduled">
                    This workspace will be deleted permanently on{" "}
                    {formatDateTime(deletion.scheduled)}. Until then nothing is sent to customers.
                    Export your data before that date if you need it.
                  </Alert>
                  <CancelDeletionForm slug={tenant.slug} />
                </>
              ) : (
                <>
                  <p className="text-sm text-muted-foreground">
                    The workspace is suspended at once and deleted permanently after 14 days. You
                    can cancel during those 14 days. Invoices are kept for accounting; everything
                    else (customers, conversations, files, settings, team access, WhatsApp
                    connection) is deleted.
                  </p>
                  <DeleteWorkspaceForm slug={tenant.slug} />
                </>
              )}
            </section>
          </CardContent>
        </Card>
      ) : null}

      {isOwner ? (
        <Card className="border-destructive/40">
          <CardHeader>
            <CardTitle>Transfer ownership</CardTitle>
            <CardDescription>
              Make another member the owner of {tenant.name}. You will remain a member as an admin.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {tenant.status === "active" ? (
              <TransferOwnershipForm slug={tenant.slug} members={transferCandidates} />
            ) : (
              <p className="text-sm text-muted-foreground">
                Unavailable while the workspace is inactive.
              </p>
            )}
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
