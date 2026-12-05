import type { Metadata } from "next";
import { formatMoney, minorDigits } from "@helixa/billing";
import { getPlatformContext } from "@/lib/platform";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, Badge } from "@/components/ui/feedback";
import { PlanForm, type PlanValues } from "../forms";

export const metadata: Metadata = { title: "Plans" };

const str = (n: number | null) => (n === null ? "" : String(n));

export default async function AdminPlansPage() {
  const { isAdmin } = await getPlatformContext("/admin/plans");
  const supabase = await createClient();
  const [{ data: plans, error }, { data: subs }] = await Promise.all([
    supabase.from("plans").select("*").order("position").order("id"),
    supabase.from("subscriptions").select("plan_id"),
  ]);
  if (error) throw new Error("Failed to load plans.");
  const inUse = new Map<string, number>();
  for (const s of subs ?? []) inUse.set(s.plan_id, (inUse.get(s.plan_id) ?? 0) + 1);

  return (
    <>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Plans</h1>
        <p className="text-sm text-muted-foreground">
          Prices and limits. Limits are enforced on the server: seats, AI replies and tokens per
          month, knowledge sources and storage. Changes apply to every workspace on the plan
          straight away.
        </p>
      </div>
      <Alert>
        The seeded prices are placeholders. Set your real prices before invoicing customers.
      </Alert>

      <div className="space-y-4" data-testid="admin-plans">
        {(plans ?? []).map((p) => {
          const values: PlanValues = {
            id: p.id,
            name: p.name,
            description: p.description,
            currency: p.currency,
            price:
              p.price_minor === 0
                ? "0"
                : (p.price_minor / 10 ** minorDigits(p.currency)).toFixed(minorDigits(p.currency)),
            interval: p.billing_interval as "month" | "year",
            trialDays: p.trial_days,
            position: p.position,
            isPublic: p.is_public,
            isActive: p.is_active,
            maxSeats: str(p.max_seats),
            maxAiReplies: str(p.max_ai_replies_month),
            maxAiTokens: str(p.max_ai_tokens_month),
            maxSources: str(p.max_knowledge_sources),
            maxStorageMb: str(p.max_storage_mb),
          };
          return (
            <Card key={p.id}>
              <CardHeader>
                <div className="flex flex-wrap items-center gap-2">
                  <CardTitle>{p.name}</CardTitle>
                  <code className="text-xs text-muted-foreground">{p.id}</code>
                  {p.is_default ? <Badge>default for new workspaces</Badge> : null}
                  {!p.is_public ? <Badge variant="neutral">private</Badge> : null}
                  {!p.is_active ? <Badge variant="danger">not available</Badge> : null}
                </div>
                <CardDescription>
                  {p.price_minor === 0
                    ? "Free"
                    : `${formatMoney(p.price_minor, p.currency)} / ${p.billing_interval}`}
                  {p.trial_days ? ` · ${p.trial_days}-day trial` : ""} · {inUse.get(p.id) ?? 0}{" "}
                  {(inUse.get(p.id) ?? 0) === 1 ? "workspace" : "workspaces"}
                </CardDescription>
              </CardHeader>
              {isAdmin ? (
                <CardContent>
                  <details>
                    <summary className="cursor-pointer text-sm text-primary">Edit</summary>
                    <div className="mt-3">
                      <PlanForm plan={values} isNew={false} />
                    </div>
                  </details>
                </CardContent>
              ) : null}
            </Card>
          );
        })}
      </div>

      {isAdmin ? (
        <Card>
          <CardHeader>
            <CardTitle>New plan</CardTitle>
            <CardDescription>
              For a special customer, create a private plan and move them to it.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <PlanForm
              isNew
              plan={{
                id: "",
                name: "",
                description: "",
                currency: "LKR",
                price: "",
                interval: "month",
                trialDays: 0,
                position: (plans ?? []).length,
                isPublic: false,
                isActive: true,
                maxSeats: "",
                maxAiReplies: "",
                maxAiTokens: "",
                maxSources: "",
                maxStorageMb: "",
              }}
            />
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
