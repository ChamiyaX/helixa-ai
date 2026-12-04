import type { Metadata } from "next";
import Link from "next/link";
import { CheckCircle2, Circle } from "lucide-react";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/feedback";

export const metadata: Metadata = { title: "Overview" };

const STEPS: {
  step: string;
  label: string;
  description: string;
  href?: (slug: string) => string;
}[] = [
  {
    step: "workspace_created",
    label: "Create your workspace",
    description: "Done — welcome aboard.",
  },
  {
    step: "team_invited",
    label: "Invite your team",
    description: "Add agents and supervisors who will handle conversations.",
    href: (s) => `/t/${s}/members`,
  },
  {
    step: "whatsapp_connected",
    label: "Connect WhatsApp",
    description: "Link your existing WhatsApp Business App number (available in a later release).",
  },
  {
    step: "assistant_configured",
    label: "Configure your assistant",
    description: "Set its name, tone, languages and business hours (available in a later release).",
  },
  {
    step: "knowledge_added",
    label: "Add knowledge",
    description: "Upload FAQs, documents or your website (available in a later release).",
  },
  {
    step: "test_conversation",
    label: "Run a test conversation",
    description: "Check answers before going live (available in a later release).",
  },
];

export default async function OverviewPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { tenant } = await getTenantContext(slug);
  const supabase = await createClient();

  const [{ data: progress }, { count: memberCount }] = await Promise.all([
    supabase.from("onboarding_progress").select("step, completed_at").eq("tenant_id", tenant.id),
    supabase
      .from("tenant_memberships")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenant.id),
  ]);

  const done = new Set((progress ?? []).filter((p) => p.completed_at).map((p) => p.step));
  const completed = STEPS.filter((s) => done.has(s.step)).length;

  return (
    <>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{tenant.name}</h1>
        <p className="text-sm text-muted-foreground">Workspace overview</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader>
            <CardDescription>WhatsApp</CardDescription>
            <CardTitle>
              <Badge variant="neutral">Not connected</Badge>
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>Team members</CardDescription>
            <CardTitle className="text-2xl">{memberCount ?? "—"}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>Setup progress</CardDescription>
            <CardTitle className="text-2xl">
              {completed}/{STEPS.length}
            </CardTitle>
          </CardHeader>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Get set up</CardTitle>
          <CardDescription>Complete these steps to start answering customers.</CardDescription>
        </CardHeader>
        <CardContent>
          <ol className="divide-y divide-border">
            {STEPS.map((s) => {
              const isDone = done.has(s.step);
              const body = (
                <div className="flex items-start gap-3 py-3">
                  {isDone ? (
                    <CheckCircle2 className="mt-0.5 size-5 text-success" aria-label="Completed" />
                  ) : (
                    <Circle
                      className="mt-0.5 size-5 text-muted-foreground"
                      aria-label="Not completed"
                    />
                  )}
                  <div>
                    <p
                      className={
                        isDone ? "font-medium text-muted-foreground line-through" : "font-medium"
                      }
                    >
                      {s.label}
                    </p>
                    <p className="text-sm text-muted-foreground">{s.description}</p>
                  </div>
                </div>
              );
              return (
                <li key={s.step}>
                  {s.href && !isDone ? (
                    <Link href={s.href(tenant.slug)} className="block rounded-md hover:bg-muted/60">
                      {body}
                    </Link>
                  ) : (
                    body
                  )}
                </li>
              );
            })}
          </ol>
        </CardContent>
      </Card>
    </>
  );
}
