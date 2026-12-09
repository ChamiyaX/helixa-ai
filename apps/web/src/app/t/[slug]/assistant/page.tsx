import type { Metadata } from "next";
import { can } from "@helixa/core/rbac";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/utils";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, Badge, EmptyState } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { AssistForm, AssistantForm, TestConsole, type AssistantValues } from "./forms";

export const metadata: Metadata = { title: "Assistant" };

const OUTCOME: Record<
  string,
  { label: string; badge: "success" | "neutral" | "warning" | "danger" }
> = {
  sent: { label: "Answered", badge: "success" },
  clarify: { label: "Asked a question", badge: "success" },
  handover: { label: "Handed over", badge: "neutral" },
  blocked: { label: "Blocked by check", badge: "warning" },
  superseded: { label: "Team took over", badge: "neutral" },
  skipped_limit: { label: "Limit reached", badge: "warning" },
  error: { label: "AI unavailable", badge: "danger" },
  test: { label: "Test", badge: "neutral" },
};
const LANGUAGE: Record<string, string> = { en: "English", si: "Sinhala", singlish: "Singlish" };

const number = new Intl.NumberFormat("en-US");

export default async function AssistantPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { tenant, role } = await getTenantContext(slug);
  const active = tenant.status === "active";
  const canManage = can(role, "assistant.manage") && active;
  const canTest = can(role, "knowledge.manage") && active;
  const supabase = await createClient();

  const [
    { data: config, error },
    { data: summary },
    { data: recent },
    { count: readySources },
    { data: subscription },
  ] = await Promise.all([
    supabase
      .from("assistant_configurations")
      .select(
        "enabled, display_name, tone, reply_language_mode, fixed_language, business_description, tenant_instructions, weak_context_action, send_handover_message, handover_message, assist_after_handover, agent_idle_minutes, monthly_reply_limit, monthly_token_limit",
      )
      .eq("tenant_id", tenant.id)
      .maybeSingle(),
    supabase.rpc("ai_usage_summary", { p_tenant: tenant.id }).maybeSingle(),
    supabase
      .from("ai_usage_records")
      .select(
        "id, kind, outcome, language, model, mock, input_tokens, output_tokens, embedding_tokens, cost_usd, latency_ms, flags, error_code, created_at",
      )
      .eq("tenant_id", tenant.id)
      .order("created_at", { ascending: false })
      .limit(20),
    supabase
      .from("knowledge_sources")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenant.id)
      .eq("status", "ready"),
    // The plan decides the monthly allowance (the lower of it and the assistant's own cap).
    supabase
      .from("subscriptions")
      .select("plans(max_ai_replies_month, max_ai_tokens_month)")
      .eq("tenant_id", tenant.id)
      .maybeSingle(),
  ]);
  if (error) throw new Error("Failed to load the assistant.");

  const values: AssistantValues = {
    enabled: config?.enabled ?? false,
    displayName: config?.display_name ?? "Assistant",
    tone: config?.tone ?? "friendly",
    languageMode: config?.reply_language_mode ?? "match_customer",
    fixedLanguage: config?.fixed_language ?? "en",
    businessDescription: config?.business_description ?? "",
    instructions: config?.tenant_instructions ?? "",
    weakContextAction: config?.weak_context_action ?? "handover",
    sendHandoverMessage: config?.send_handover_message ?? true,
    handoverMessage: config?.handover_message ?? "",
  };
  const plan = subscription?.plans ?? null;
  const lower = (a: number, b: number | null | undefined) => (b == null ? a : Math.min(a, b));
  const replyLimit = lower(config?.monthly_reply_limit ?? 1_000_000, plan?.max_ai_replies_month);
  const tokenLimit = lower(
    Number(config?.monthly_token_limit ?? 10_000_000_000),
    plan?.max_ai_tokens_month == null ? null : Number(plan.max_ai_tokens_month),
  );
  const replies = Number(summary?.replies ?? 0);
  const tokens = Number(summary?.tokens ?? 0);
  const outcomes = (summary?.outcomes ?? {}) as Record<string, number>;
  const rows = recent ?? [];
  const usesMock = rows.some((r) => r.mock);

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Assistant</h1>
          <p className="text-sm text-muted-foreground">
            Answers customers on WhatsApp from your knowledge only — in Sinhala, English or Singlish
            — and hands over to your team whenever it is not sure.
          </p>
        </div>
        <div className="flex flex-wrap gap-2" data-testid="assistant-status">
          {values.enabled ? (
            <Badge variant="success">On</Badge>
          ) : (
            <Badge variant="neutral">Off</Badge>
          )}
          {usesMock ? (
            <Badge variant="warning" data-testid="mock-assistant-badge">
              MOCK assistant — not an AI model
            </Badge>
          ) : null}
        </div>
      </div>

      {usesMock ? (
        <Alert variant="warning" className="mt-4">
          This environment uses a <strong>local MOCK assistant</strong> that quotes the best
          matching sentence from your knowledge. It is not an AI model, does not translate, and its
          answers are not representative. Add an OpenAI API key to the worker for real replies.
        </Alert>
      ) : null}
      {!readySources ? (
        <Alert className="mt-4">
          Your knowledge base is empty, so the assistant would hand every question to your team. Add
          FAQs, files or your website under Knowledge first.
        </Alert>
      ) : null}

      <div className="mt-6 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Settings</CardTitle>
            <CardDescription>
              {canManage
                ? "Only owners and admins can change these."
                : "You can view these settings. Owners and admins can change them."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <AssistantForm slug={tenant.slug} values={values} readOnly={!canManage} />
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>This month</CardTitle>
              <CardDescription>
                AI usage only. WhatsApp conversation charges are billed by Meta separately.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm" data-testid="assistant-usage">
              <div>
                <div className="flex justify-between">
                  <span>Replies</span>
                  <span>
                    {number.format(replies)} / {number.format(replyLimit)}
                  </span>
                </div>
                <Meter value={replies} max={replyLimit} />
              </div>
              <div>
                <div className="flex justify-between">
                  <span>Tokens</span>
                  <span>
                    {number.format(tokens)} / {number.format(tokenLimit)}
                  </span>
                </div>
                <Meter value={tokens} max={tokenLimit} />
              </div>
              <div className="flex justify-between text-muted-foreground">
                <span>Estimated AI cost</span>
                <span>US${Number(summary?.cost_usd ?? 0).toFixed(2)}</span>
              </div>
              {Object.keys(outcomes).length ? (
                <ul className="space-y-1 border-t border-border pt-3">
                  {Object.entries(outcomes).map(([k, n]) => (
                    <li key={k} className="flex justify-between">
                      <span>{OUTCOME[k]?.label ?? k}</span>
                      <span>{number.format(n)}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
              <p className="text-xs text-muted-foreground">
                When a limit is reached, new questions go to your team instead.
              </p>
            </CardContent>
          </Card>

          {canTest ? (
            <Card>
              <CardHeader>
                <CardTitle>Try it</CardTitle>
                <CardDescription>
                  See what the assistant would answer, and from where.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <TestConsole slug={tenant.slug} />
              </CardContent>
            </Card>
          ) : null}
        </div>
      </div>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>After a handover</CardTitle>
          <CardDescription>
            Keep customers answered while your team is away. Owners and admins can change this.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <AssistForm
            slug={tenant.slug}
            enabled={config?.assist_after_handover ?? true}
            idleMinutes={config?.agent_idle_minutes ?? 10}
            readOnly={!canManage}
          />
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Recent decisions</CardTitle>
          <CardDescription>The last 20 answers, handovers and tests.</CardDescription>
        </CardHeader>
        <CardContent>
          {rows.length === 0 ? (
            <EmptyState
              title="Nothing yet"
              description="Decisions appear here once the assistant handles a message or you try it."
            />
          ) : (
            <Table>
              <THead>
                <TR>
                  <TH>When</TH>
                  <TH>Outcome</TH>
                  <TH>Language</TH>
                  <TH>Model</TH>
                  <TH className="text-right">Tokens</TH>
                  <TH className="text-right">Cost</TH>
                  <TH>Checks</TH>
                </TR>
              </THead>
              <TBody>
                {rows.map((r) => {
                  const o = OUTCOME[r.outcome] ?? { label: r.outcome, badge: "neutral" as const };
                  return (
                    <TR key={r.id}>
                      <TD className="whitespace-nowrap">{formatDateTime(r.created_at)}</TD>
                      <TD>
                        <Badge variant={o.badge}>{o.label}</Badge>
                      </TD>
                      <TD>{r.language ? (LANGUAGE[r.language] ?? r.language) : "—"}</TD>
                      <TD className="text-xs">{r.mock ? "MOCK" : r.model}</TD>
                      <TD className="text-right">
                        {number.format(r.input_tokens + r.output_tokens + r.embedding_tokens)}
                      </TD>
                      <TD className="text-right">
                        {r.cost_usd === null ? "—" : `$${Number(r.cost_usd).toFixed(4)}`}
                      </TD>
                      <TD className="text-xs text-muted-foreground">
                        {[...r.flags, r.error_code].filter(Boolean).join(", ") || "—"}
                      </TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}

function Meter({ value, max }: { value: number; max: number }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 100;
  return (
    <div
      className="mt-1 h-2 rounded-full bg-muted"
      role="meter"
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
    >
      <div
        className={pct >= 90 ? "h-2 rounded-full bg-warning" : "h-2 rounded-full bg-primary"}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}
