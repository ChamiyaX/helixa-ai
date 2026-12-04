import type { Metadata } from "next";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/feedback";

export const metadata: Metadata = { title: "Settings" };

const LANGUAGE_LABELS: Record<string, string> = {
  en: "English",
  si: "Sinhala",
  singlish: "Singlish",
};

export default async function SettingsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { tenant } = await getTenantContext(slug);
  const supabase = await createClient();
  const { data: settings } = await supabase
    .from("tenant_settings")
    .select("timezone, default_language, echo_handover_enabled, meta_billing_mode")
    .eq("tenant_id", tenant.id)
    .maybeSingle();

  const rows: [string, string][] = [
    ["Workspace name", tenant.name],
    ["Workspace address", `/t/${tenant.slug}`],
    ["Time zone", settings?.timezone ?? "—"],
    [
      "Default language",
      settings ? (LANGUAGE_LABELS[settings.default_language] ?? settings.default_language) : "—",
    ],
    [
      "When you reply from the WhatsApp Business App",
      settings?.echo_handover_enabled
        ? "Hand the conversation to a human (AI pauses)"
        : "Keep AI active",
    ],
    [
      "WhatsApp (Meta) messaging charges",
      settings?.meta_billing_mode === "tenant_direct"
        ? "Billed by Meta directly to your business's payment method"
        : "Billed through Helixa AI",
    ],
  ];

  return (
    <>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="text-sm text-muted-foreground">Workspace configuration.</p>
      </div>
      <Alert variant="info">Editing settings will be available in the next release.</Alert>
      <Card>
        <CardHeader>
          <CardTitle>General</CardTitle>
          <CardDescription>Current values for this workspace.</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="divide-y divide-border">
            {rows.map(([k, v]) => (
              <div key={k} className="grid gap-1 py-3 sm:grid-cols-[260px_1fr]">
                <dt className="text-sm text-muted-foreground">{k}</dt>
                <dd className="text-sm">{v}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>
    </>
  );
}
