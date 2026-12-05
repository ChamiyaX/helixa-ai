import type { Metadata } from "next";
import Link from "next/link";
import { RULE_ACTION_LABELS, type LeadField, type RuleAction } from "@helixa/core/automation";
import { DEFAULT_HOURS, WEEKDAYS, weeklyHoursSchema } from "@helixa/core/hours";
import { can } from "@helixa/core/rbac";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/utils";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, Badge, EmptyState } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import {
  AutomationForm,
  DeleteRuleForm,
  LeadCaptureForm,
  RuleForm,
  SyncTemplatesForm,
  type AutomationValues,
} from "./forms";

export const metadata: Metadata = { title: "Automation" };

const RUN_LABELS: Record<string, string> = {
  welcome: "Welcome message",
  out_of_hours: "Out-of-hours reply",
  keyword: "Keyword rule",
  opt_out: "Customer opted out (STOP)",
  opt_in: "Customer opted in (START)",
  lead: "Lead answer",
  follow_up: "Follow-up",
};
const TEMPLATE_STATUS: Record<string, "success" | "warning" | "danger" | "neutral"> = {
  APPROVED: "success",
  PENDING: "warning",
  IN_APPEAL: "warning",
  REJECTED: "danger",
  PAUSED: "danger",
  DISABLED: "danger",
};

export default async function AutomationPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { tenant, role } = await getTenantContext(slug);
  const canManage = can(role, "automation.manage") && tenant.status === "active";
  const supabase = await createClient();

  const [
    { data: settings, error },
    { data: rules },
    { data: templates },
    { data: runs },
    { data: tz },
    { data: conn },
  ] = await Promise.all([
    supabase
      .from("automation_settings")
      .select(
        "enabled, welcome_enabled, welcome_message, out_of_hours_enabled, out_of_hours_message, business_hours, closures, ai_active_when, lead_capture_enabled, lead_fields, lead_intro, lead_done_message, lead_ask_consent, followups_enabled",
      )
      .eq("tenant_id", tenant.id)
      .maybeSingle(),
    supabase
      .from("keyword_rules")
      .select("id, name, keywords, action, reply, enabled, position")
      .eq("tenant_id", tenant.id)
      .order("position")
      .order("created_at"),
    supabase
      .from("whatsapp_templates")
      .select("id, name, language, category, status, body, param_count, supported, synced_at")
      .eq("tenant_id", tenant.id)
      .order("name"),
    supabase
      .from("automation_runs")
      .select("id, kind, outcome, conversation_id, created_at")
      .eq("tenant_id", tenant.id)
      .neq("kind", "inbound")
      .order("created_at", { ascending: false })
      .limit(20),
    supabase.from("tenant_settings").select("timezone").eq("tenant_id", tenant.id).maybeSingle(),
    supabase
      .from("whatsapp_connections")
      .select("id, is_mock")
      .eq("tenant_id", tenant.id)
      .eq("status", "connected")
      .maybeSingle(),
  ]);
  if (error) throw new Error("Failed to load automation.");

  const rawHours = (settings?.business_hours ?? DEFAULT_HOURS) as Record<string, unknown>;
  const hours = weeklyHoursSchema.safeParse(
    Object.fromEntries(WEEKDAYS.map((d) => [d, rawHours[d] ?? []])),
  );
  const values: AutomationValues = {
    enabled: settings?.enabled ?? false,
    welcomeEnabled: settings?.welcome_enabled ?? false,
    welcomeMessage:
      settings?.welcome_message ?? "Hi {{customer_name}}, welcome to {{business_name}}!",
    outOfHoursEnabled: settings?.out_of_hours_enabled ?? false,
    outOfHoursMessage:
      settings?.out_of_hours_message ||
      "Thanks for your message! We're closed right now and will reply {{next_opening}}.",
    aiActiveWhen: settings?.ai_active_when ?? "always",
    hours: hours.success ? hours.data : DEFAULT_HOURS,
    closures: settings?.closures ?? [],
    followupsEnabled: settings?.followups_enabled ?? false,
  };
  const leadFields = (
    Array.isArray(settings?.lead_fields) ? settings.lead_fields : []
  ) as LeadField[];
  const timezone = tz?.timezone ?? "Asia/Colombo";

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Automation</h1>
          <p className="text-sm text-muted-foreground">
            Welcome and out-of-hours replies, keyword rules, lead questions and follow-ups — within
            WhatsApp&apos;s rules: replies only inside the 24-hour window, and nothing to customers
            who opted out.
          </p>
        </div>
        <div data-testid="automation-status">
          {values.enabled ? (
            <Badge variant="success">On</Badge>
          ) : (
            <Badge variant="neutral">Off</Badge>
          )}
        </div>
      </div>

      <Alert className="mt-4">
        Customers who reply <strong>STOP</strong> (or නවත්වන්න) are opted out straight away and get
        one confirmation; <strong>START</strong> opts them back in. This always works, even when
        automation is off. You are responsible for getting customers&apos; permission before sending
        them templates; Helixa records the consent you note.
      </Alert>

      <div className="mt-6 grid gap-4 xl:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Replies and hours</CardTitle>
            <CardDescription>
              {canManage
                ? "Owners, admins and supervisors can change these."
                : "You can view these settings. Owners, admins and supervisors can change them."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <AutomationForm
              slug={tenant.slug}
              values={values}
              timezone={timezone}
              readOnly={!canManage}
            />
          </CardContent>
        </Card>

        <div className="min-w-0 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Keyword rules</CardTitle>
              <CardDescription>
                The first enabled rule (lowest order) whose keywords appear in a customer&apos;s
                message runs, while the AI (not a person) is handling the conversation.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {(rules ?? []).length === 0 ? (
                <p className="text-sm text-muted-foreground">No rules yet.</p>
              ) : (
                <ul className="space-y-2" data-testid="keyword-rules">
                  {(rules ?? []).map((r) => (
                    <li key={r.id} className="rounded-md border border-border">
                      <details>
                        <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-3 py-2 text-sm">
                          <span className="font-medium">{r.name}</span>
                          <span className="text-muted-foreground">{r.keywords.join(", ")}</span>
                          <Badge variant="neutral">
                            {RULE_ACTION_LABELS[r.action as RuleAction] ?? r.action}
                          </Badge>
                          {r.enabled ? null : <Badge variant="warning">Off</Badge>}
                        </summary>
                        {canManage ? (
                          <div className="space-y-2 border-t border-border p-3">
                            <RuleForm slug={tenant.slug} rule={r} />
                            <DeleteRuleForm slug={tenant.slug} ruleId={r.id} />
                          </div>
                        ) : r.reply ? (
                          <p className="border-t border-border p-3 text-sm whitespace-pre-wrap">
                            {r.reply}
                          </p>
                        ) : null}
                      </details>
                    </li>
                  ))}
                </ul>
              )}
              {canManage ? (
                <details className="rounded-md border border-dashed border-border">
                  <summary className="cursor-pointer px-3 py-2 text-sm font-medium">
                    Add a rule
                  </summary>
                  <div className="border-t border-border p-3">
                    <RuleForm
                      slug={tenant.slug}
                      rule={{
                        id: null,
                        name: "",
                        keywords: [],
                        action: "reply",
                        reply: "",
                        enabled: true,
                        position: (rules ?? []).length,
                      }}
                    />
                  </div>
                </details>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Lead questions</CardTitle>
              <CardDescription>
                Short questions asked one by one on WhatsApp. See the answers under{" "}
                <Link href={`/t/${tenant.slug}/leads`} className="text-primary hover:underline">
                  Leads
                </Link>
                .
              </CardDescription>
            </CardHeader>
            <CardContent>
              <LeadCaptureForm
                slug={tenant.slug}
                enabled={settings?.lead_capture_enabled ?? false}
                fields={leadFields}
                intro={settings?.lead_intro ?? ""}
                done={settings?.lead_done_message ?? ""}
                askConsent={settings?.lead_ask_consent ?? true}
                readOnly={!canManage}
              />
            </CardContent>
          </Card>
        </div>
      </div>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>WhatsApp templates</CardTitle>
          <CardDescription>
            Needed to message a customer more than 24 hours after their last message. Create
            templates and get them approved in WhatsApp Manager, then sync them here.
            {conn?.is_mock ? " (MOCK connection: these are sample templates.)" : ""}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {canManage && conn ? <SyncTemplatesForm slug={tenant.slug} /> : null}
          {!conn ? (
            <p className="text-sm text-muted-foreground">Connect WhatsApp to use templates.</p>
          ) : null}
          {(templates ?? []).length === 0 ? (
            <EmptyState
              title="No templates yet"
              description="Sync to load your approved templates."
            />
          ) : (
            <Table data-testid="templates">
              <THead>
                <TR>
                  <TH>Name</TH>
                  <TH>Language</TH>
                  <TH>Category</TH>
                  <TH>Status</TH>
                  <TH>Text</TH>
                </TR>
              </THead>
              <TBody>
                {(templates ?? []).map((t) => (
                  <TR key={t.id}>
                    <TD className="font-mono text-xs">{t.name}</TD>
                    <TD>{t.language}</TD>
                    <TD>{t.category.toLowerCase()}</TD>
                    <TD>
                      <Badge variant={TEMPLATE_STATUS[t.status] ?? "neutral"}>
                        {t.status.toLowerCase()}
                      </Badge>
                      {t.supported ? null : (
                        <span className="ml-1 text-xs text-muted-foreground">
                          (not supported here)
                        </span>
                      )}
                    </TD>
                    <TD className="max-w-md text-xs text-muted-foreground">{t.body}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Recent activity</CardTitle>
          <CardDescription>The last 20 automated actions.</CardDescription>
        </CardHeader>
        <CardContent>
          {(runs ?? []).length === 0 ? (
            <EmptyState
              title="Nothing yet"
              description="Automated replies and opt-outs appear here."
            />
          ) : (
            <Table data-testid="automation-runs">
              <THead>
                <TR>
                  <TH>When</TH>
                  <TH>What</TH>
                  <TH>Result</TH>
                  <TH />
                </TR>
              </THead>
              <TBody>
                {(runs ?? []).map((r) => (
                  <TR key={r.id}>
                    <TD className="whitespace-nowrap">{formatDateTime(r.created_at)}</TD>
                    <TD>{RUN_LABELS[r.kind] ?? r.kind}</TD>
                    <TD className="text-xs text-muted-foreground">
                      {r.outcome.replace(/_/g, " ")}
                    </TD>
                    <TD>
                      {r.conversation_id ? (
                        <Link
                          href={`/t/${tenant.slug}/inbox/${r.conversation_id}`}
                          className="text-sm text-primary hover:underline"
                        >
                          Open
                        </Link>
                      ) : null}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}
