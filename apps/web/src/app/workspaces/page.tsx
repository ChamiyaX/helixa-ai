import type { Metadata } from "next";
import Link from "next/link";
import { ChevronRight, UserRound } from "lucide-react";
import { ROLE_LABELS, isTenantRole } from "@helixa/core/rbac";
import { requireUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { Wordmark } from "@/components/wordmark";
import { buttonVariants } from "@/components/ui/button";
import { SignOutButton } from "@/components/user-menu";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/feedback";
import { CreateWorkspaceForm } from "./create-workspace-form";

export const metadata: Metadata = { title: "Workspaces" };

export default async function WorkspacesPage() {
  const user = await requireUser("/workspaces");
  const supabase = await createClient();
  const { data: memberships, error } = await supabase
    .from("tenant_memberships")
    .select("role, tenants (id, slug, name, status)")
    .eq("user_id", user.id)
    .order("created_at", { ascending: true });
  if (error) throw new Error("Failed to load workspaces.");

  const workspaces = (memberships ?? []).flatMap((m) =>
    m.tenants && isTenantRole(m.role) ? [{ ...m.tenants, role: m.role }] : [],
  );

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
          <h1 className="text-2xl font-semibold tracking-tight">Your workspaces</h1>
          <p className="text-sm text-muted-foreground">
            Each workspace is one business, with its own WhatsApp number, assistant and team.
          </p>
        </div>

        {workspaces.length > 0 ? (
          <Card>
            <ul className="divide-y divide-border">
              {workspaces.map((w) => (
                <li key={w.id}>
                  <Link
                    href={`/t/${w.slug}`}
                    className="flex items-center justify-between gap-4 px-6 py-4 hover:bg-muted/60"
                  >
                    <div>
                      <p className="font-medium">{w.name}</p>
                      <p className="text-xs text-muted-foreground">/t/{w.slug}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      {w.status !== "active" ? <Badge variant="warning">{w.status}</Badge> : null}
                      <Badge variant="neutral">{ROLE_LABELS[w.role]}</Badge>
                      <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}

        <Card>
          <CardHeader>
            <CardTitle>
              {workspaces.length ? "Create another workspace" : "Create your first workspace"}
            </CardTitle>
            <CardDescription>
              You will be the owner. You can invite your team right after.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <CreateWorkspaceForm />
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
