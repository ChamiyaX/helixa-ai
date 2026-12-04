import type { Metadata } from "next";
import { can } from "@helixa/core/rbac";
import { LANGUAGES, LANGUAGE_LABELS, type Language } from "@helixa/core/schemas";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/feedback";
import { SettingsForm, TransferOwnershipForm } from "./forms";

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
    .select("timezone, default_language, echo_handover_enabled, meta_billing_mode")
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
  if (isOwner) {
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
