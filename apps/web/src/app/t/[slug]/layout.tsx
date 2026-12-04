import Link from "next/link";
import { ArrowLeftRight, UserRound } from "lucide-react";
import { ROLE_LABELS, can } from "@helixa/core/rbac";
import { getTenantContext } from "@/lib/auth";
import { Wordmark } from "@/components/wordmark";
import { SignOutButton } from "@/components/user-menu";
import { Alert, Badge } from "@/components/ui/feedback";
import { buttonVariants } from "@/components/ui/button";
import { TenantNav } from "./nav";
import { MobileNav } from "./mobile-nav";

export default async function TenantLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const { tenant, role, user } = await getTenantContext(slug);

  const switcher = (
    <Link
      href="/workspaces"
      className="flex items-center justify-between rounded-md border border-border px-3 py-2 text-sm hover:bg-muted"
    >
      <span className="truncate font-medium">{tenant.name}</span>
      <ArrowLeftRight className="size-4 text-muted-foreground" aria-label="Switch workspace" />
    </Link>
  );
  const nav = <TenantNav slug={tenant.slug} canReadAudit={can(role, "audit.read")} />;
  const footer = (
    <div className="border-t border-border p-3">
      <p className="truncate text-xs text-muted-foreground">{user.email}</p>
      <div className="mt-1 flex items-center justify-between gap-2">
        <Badge variant="neutral">{ROLE_LABELS[role]}</Badge>
        <div className="flex items-center">
          <Link href="/account" className={buttonVariants({ variant: "ghost", size: "sm" })}>
            <UserRound className="size-4" aria-hidden />
            Account
          </Link>
          <SignOutButton />
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-dvh bg-muted/30 md:flex">
      <MobileNav title={tenant.name}>
        <div className="space-y-3 p-3">
          {switcher}
          {nav}
        </div>
        {footer}
      </MobileNav>

      <aside className="hidden border-r border-border bg-card md:sticky md:top-0 md:flex md:h-dvh md:w-64 md:shrink-0 md:flex-col">
        <div className="flex h-16 items-center px-4">
          <Wordmark href="/workspaces" />
        </div>
        <div className="px-3 pb-3">{switcher}</div>
        <div className="flex-1 overflow-y-auto px-3 pb-3">{nav}</div>
        {footer}
      </aside>

      <main className="min-w-0 flex-1 px-4 py-6 md:px-10 md:py-8">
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
