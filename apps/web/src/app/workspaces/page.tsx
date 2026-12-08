import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Plus, UserRound } from "lucide-react";
import { ROLE_LABELS, isTenantRole } from "@helixa/core/rbac";
import { requireUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";
import { Wordmark } from "@/components/wordmark";
import { buttonVariants } from "@/components/ui/button";
import { SignOutButton } from "@/components/user-menu";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/feedback";
import { CreateWorkspaceForm } from "./create-workspace-form";

export const metadata: Metadata = { title: "Workspaces" };

type Plan = { name: string; price_minor: number } | null;
type Subscription = { status: string; plans: Plan } | null;

/** The subscription of a workspace (the API gives the one-to-one relation as an object or a list). */
function subscriptionOf(raw: unknown): Subscription {
  const one = Array.isArray(raw) ? raw[0] : raw;
  return (one as Subscription) ?? null;
}

const paid = (s: Subscription) =>
  !!s && (s.status === "active" || s.status === "past_due") && (s.plans?.price_minor ?? 0) > 0;

export default async function WorkspacesPage() {
  const user = await requireUser("/workspaces");
  const supabase = await createClient();
  const [{ data: memberships, error }, { data: allowance }] = await Promise.all([
    supabase
      .from("tenant_memberships")
      .select(
        "role, tenants (id, slug, name, status, subscriptions (status, plans (name, price_minor)))",
      )
      .eq("user_id", user.id)
      .order("created_at", { ascending: true }),
    // Whether another workspace may be added (the database decides; see create_tenant).
    supabase.rpc("workspace_allowance"),
  ]);
  if (error) throw new Error("Failed to load workspaces.");

  const workspaces = (memberships ?? []).flatMap((m) =>
    m.tenants && isTenantRole(m.role)
      ? [{ ...m.tenants, role: m.role, subscription: subscriptionOf(m.tenants.subscriptions) }]
      : [],
  );
  const single = workspaces.length === 1;
  // The workspace to upgrade before another can be added: the first one the user owns that is not paid for.
  const toUpgrade = workspaces.find((w) => w.role === "owner" && !paid(w.subscription));

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-20 border-b border-border bg-background/80 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-3xl items-center justify-between px-4">
          <Wordmark href="/workspaces" />
          <div className="flex items-center gap-3">
            <span className="hidden text-sm text-muted-foreground sm:inline">{user.email}</span>
            <Link href="/account" className={buttonVariants({ variant: "ghost", size: "sm" })}>
              <UserRound className="size-4" aria-hidden />
              Account
            </Link>
            <SignOutButton />
          </div>
        </div>
      </header>

      <main className="hx-page mx-auto max-w-3xl space-y-6 px-4 py-10">
        <div>
          <p className="hx-eyebrow">{workspaces.length ? "Welcome back" : "Get started"}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">
            {single ? "Your workspace" : "Your workspaces"}
          </h1>
          <p className="text-sm text-muted-foreground">
            {workspaces.length
              ? "Pick up where you left off."
              : "Each workspace is one business, with its own WhatsApp number, assistant and team."}
          </p>
        </div>

        {workspaces.length > 0 ? (
          <ul
            className={cn("grid gap-4", single ? "" : "sm:grid-cols-2")}
            data-testid="workspace-list"
          >
            {workspaces.map((w) => (
              <li key={w.id}>
                <Link
                  href={`/t/${w.slug}`}
                  data-testid="workspace-card"
                  className={cn(
                    "group relative flex h-full flex-col gap-5 overflow-hidden rounded-2xl border border-accent/25 bg-linear-to-br from-primary/25 via-card to-card p-6 shadow-[0_18px_50px_-28px_rgb(139_30_63/0.9)] transition duration-300 ease-(--ease-premium)",
                    "hover:-translate-y-0.5 hover:border-accent/60 hover:shadow-[0_24px_60px_-26px_rgb(217_164_65/0.55)] focus-visible:outline-2 focus-visible:outline-offset-2",
                    single ? "sm:flex-row sm:items-center sm:p-8" : "",
                  )}
                >
                  <span
                    aria-hidden
                    className="pointer-events-none absolute -top-16 -right-16 size-48 rounded-full bg-accent/10 blur-3xl transition-opacity duration-500 group-hover:opacity-100 sm:opacity-60"
                  />
                  <span
                    aria-hidden
                    className={cn(
                      "grid shrink-0 place-items-center rounded-2xl bg-linear-to-br from-primary to-crimson font-display font-semibold text-accent-bright shadow-[0_10px_30px_-12px_rgb(139_30_63/0.9)]",
                      single ? "size-16 text-2xl" : "size-12 text-xl",
                    )}
                  >
                    {w.name.trim().slice(0, 1).toUpperCase()}
                  </span>
                  <div className="min-w-0 flex-1 space-y-2">
                    <p
                      className={cn(
                        "truncate font-display font-semibold tracking-tight",
                        single ? "text-2xl" : "text-lg",
                      )}
                    >
                      {w.name}
                    </p>
                    <p className="truncate font-mono text-xs text-muted-foreground">/t/{w.slug}</p>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="neutral">{ROLE_LABELS[w.role]}</Badge>
                      {w.subscription?.plans?.name ? (
                        <Badge variant="neutral" data-testid="workspace-plan">
                          {w.subscription.plans.name}
                        </Badge>
                      ) : null}
                      {w.status !== "active" ? <Badge variant="warning">{w.status}</Badge> : null}
                    </div>
                  </div>
                  <span
                    className={cn(
                      buttonVariants({ size: single ? "default" : "sm" }),
                      "shrink-0 self-start sm:self-center",
                    )}
                  >
                    Open
                    <ArrowRight
                      className="size-4 transition-transform duration-300 group-hover:translate-x-0.5"
                      aria-hidden
                    />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <Card>
            <CardHeader>
              <CardTitle>Create your first workspace</CardTitle>
              <CardDescription>
                You will be the owner. You can invite your team right after.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <CreateWorkspaceForm />
            </CardContent>
          </Card>
        )}

        {workspaces.length > 0 ? (
          allowance === "ok" ? (
            // Kept small on purpose: most people run one business.
            <details className="group/add text-sm" data-testid="add-workspace">
              <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-md px-1 py-1 text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
                <Plus
                  className="size-3.5 transition-transform group-open/add:rotate-45"
                  aria-hidden
                />
                Add another workspace
              </summary>
              <Card className="mt-3">
                <CardHeader>
                  <CardDescription>
                    For a separate business. It starts on the free plan, and you will be its owner.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <CreateWorkspaceForm />
                </CardContent>
              </Card>
            </details>
          ) : (
            <p className="px-1 text-xs text-muted-foreground" data-testid="add-workspace-blocked">
              {allowance === "free_plan" ? (
                <>
                  The free plan includes one workspace.{" "}
                  {toUpgrade ? (
                    <Link
                      href={`/t/${toUpgrade.slug}/billing`}
                      className="text-accent underline-offset-4 hover:underline"
                    >
                      Upgrade {toUpgrade.name}
                    </Link>
                  ) : (
                    "Upgrade your workspace"
                  )}{" "}
                  to add another.
                </>
              ) : (
                "You have reached the number of workspaces one person can own."
              )}
            </p>
          )
        ) : null}
      </main>
    </div>
  );
}
