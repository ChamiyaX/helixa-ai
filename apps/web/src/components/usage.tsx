import { formatMoney, usageRatio } from "@helixa/billing";
import { cn } from "@/lib/utils";

/** The shape returned by app.tenant_usage (via billing_overview / admin RPCs). */
export type Usage = {
  period_start: string;
  period_end: string;
  seats: number;
  pending_invitations: number;
  ai: {
    replies: number;
    decisions: number;
    tests: number;
    input_tokens: number;
    output_tokens: number;
    embedding_tokens: number;
    cost_usd: number;
    cost_unknown: number;
  };
  whatsapp: {
    inbound: number;
    outbound_api: number;
    outbound_templates: number;
    outbound_failed: number;
    business_app: number;
  };
  webhook_events: number;
  knowledge_sources: number;
  storage_bytes: number;
};

export type PlanLimits = {
  max_seats: number | null;
  max_ai_replies_month: number | null;
  max_ai_tokens_month: number | null;
  max_knowledge_sources: number | null;
  max_storage_mb: number | null;
};

const num = new Intl.NumberFormat("en-GB");

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${num.format(Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function UsageMeter({
  label,
  used,
  limit,
  format = (n: number) => num.format(n),
  testId,
}: {
  label: string;
  used: number;
  limit: number | null;
  format?: (n: number) => string;
  testId?: string;
}) {
  const ratio = usageRatio(used, limit);
  return (
    <div className="space-y-1" data-testid={testId}>
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span>{label}</span>
        <span className="text-muted-foreground tabular-nums">
          {format(used)} {limit === null ? "(no limit)" : `of ${format(limit)}`}
        </span>
      </div>
      {ratio !== null ? (
        <div
          className="h-2 overflow-hidden rounded-full bg-muted"
          role="meter"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={limit ?? 0}
          aria-valuenow={used}
        >
          <div
            className={cn(
              "h-full rounded-full",
              ratio >= 1 ? "bg-destructive" : ratio >= 0.8 ? "bg-warning" : "bg-primary",
            )}
            style={{ width: `${Math.max(ratio * 100, used > 0 ? 2 : 0)}%` }}
          />
        </div>
      ) : null}
    </div>
  );
}

export function PlanUsage({ usage, limits }: { usage: Usage; limits: PlanLimits }) {
  return (
    <div className="space-y-4">
      <UsageMeter
        label="AI replies this month"
        used={usage.ai.replies}
        limit={limits.max_ai_replies_month}
        testId="usage-ai-replies"
      />
      <UsageMeter
        label="AI tokens this month"
        used={usage.ai.input_tokens + usage.ai.output_tokens}
        limit={limits.max_ai_tokens_month}
      />
      <UsageMeter
        label="Seats (members and pending invitations)"
        used={usage.seats + usage.pending_invitations}
        limit={limits.max_seats}
        testId="usage-seats"
      />
      <UsageMeter
        label="Knowledge sources"
        used={usage.knowledge_sources}
        limit={limits.max_knowledge_sources}
      />
      <UsageMeter
        label="File storage"
        used={usage.storage_bytes}
        limit={limits.max_storage_mb === null ? null : limits.max_storage_mb * 1024 * 1024}
        format={formatBytes}
      />
    </div>
  );
}

/** WhatsApp messages, shown apart from the subscription and AI usage. */
export function WhatsAppUsage({ usage }: { usage: Usage }) {
  const rows: [string, number][] = [
    ["Customer messages received", usage.whatsapp.inbound],
    ["Sent through the API (team, AI, automation)", usage.whatsapp.outbound_api],
    ["…of which templates", usage.whatsapp.outbound_templates],
    ["Failed to send", usage.whatsapp.outbound_failed],
    ["Sent from the WhatsApp Business App (free)", usage.whatsapp.business_app],
  ];
  return (
    <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2" data-testid="usage-whatsapp">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-2 border-b border-border/60 pb-1">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="tabular-nums">{num.format(v)}</dd>
        </div>
      ))}
    </dl>
  );
}

export function AiCost({ usage }: { usage: Usage }) {
  return (
    <p className="text-sm text-muted-foreground">
      Estimated AI provider cost this month:{" "}
      <span className="font-medium text-foreground">
        {formatMoney(Math.round(usage.ai.cost_usd * 100), "USD", "en-US")}
      </span>
      {usage.ai.cost_unknown > 0
        ? ` (plus ${usage.ai.cost_unknown} replies with an unknown price)`
        : ""}
      . This is an estimate from published model prices, for information only.
    </p>
  );
}

export const META_BILLING_TEXT: Record<string, string> = {
  tenant_direct:
    "Meta bills WhatsApp messages sent through the API directly to the payment method on your business's Meta (WhatsApp) account. These charges are separate from your Helixa AI subscription and are not included in it. Messages you send yourself from the WhatsApp Business App remain free.",
  operator_credit_line:
    "WhatsApp messaging charges are paid by Helixa AI through its Meta credit line and passed on to you as agreed in your contract.",
};
