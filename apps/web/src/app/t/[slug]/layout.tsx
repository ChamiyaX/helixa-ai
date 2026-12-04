import Link from "next/link";
import { ArrowLeftRight } from "lucide-react";
import { ROLE_LABELS, can } from "@helixa/core/rbac";
import { getTenantContext } from "@/lib/auth";
import { Wordmark } from "@/components/wordmark";
import { SignOutButton } from "@/components/user-menu";
import { Alert, Badge } from "@/components/ui/feedback";
import { TenantNav } from "./nav";

export default async function TenantLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const { tenant, role, user } = await getTenantContext(slug);

  return (
    <div className="flex min-h-dvh flex-col bg-muted/30 md:flex-row">
      <aside className="border-b border-border bg-card md:sticky md:top-0 md:flex md:h-dvh md:w-64 md:shrink-0 md:flex-col md:border-r md:border-b-0">
        <div className="flex h-16 items-center px-4">
          <Wordmark href="/workspaces" />
        </div>
        <div className="px-3 pb-3">
          <Link
            href="/workspaces"
            className="flex items-center justify-between rounded-md border border-border px-3 py-2 text-sm hover:bg-muted"
          >
            <span className="truncate font-medium">{tenant.name}</span>
            <ArrowLeftRight
              className="size-4 text-muted-foreground"
              aria-label="Switch workspace"
            />
          </Link>
        </div>
        <div className="flex-1 overflow-y-auto px-3 pb-3">
          <TenantNav slug={tenant.slug} canReadAudit={can(role, "audit.read")} />
        </div>
        <div className="hidden border-t border-border p-3 md:block">
          <p className="truncate text-xs text-muted-foreground">{user.email}</p>
          <div className="mt-1 flex items-center justify-between">
            <Badge variant="neutral">{ROLE_LABELS[role]}</Badge>
            <SignOutButton />
          </div>
        </div>
      </aside>

      <main className="flex-1 px-4 py-8 md:px-10">
        <div className="mx-auto max-w-5xl space-y-6">
          {tenant.status !== "active" ? (
            <Alert variant="warning">
              This workspace is {tenant.status}. Some actions are unavailable. Contact support if
              you believe this is a mistake.
            </Alert>
          ) : null}
          {children}
        </div>
      </main>
    </div>
  );
}
