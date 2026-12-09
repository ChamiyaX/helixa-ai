import Link from "next/link";
import { formatDateTime } from "@/lib/utils";
import { ArrowLeftRight, UserRound } from "lucide-react";
import { ROLE_LABELS, can } from "@helixa/core/rbac";
import { SERVICE_STATE_TEXT } from "@helixa/billing";
import { brand } from "@helixa/config/brand";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { Wordmark } from "@/components/wordmark";
import { SignOutButton } from "@/components/user-menu";
import { Alert, Badge } from "@/components/ui/feedback";
import { buttonVariants } from "@/components/ui/button";
import { EndManagementForm } from "@/app/admin/businesses/forms";
import { TenantNav } from "./nav";
import { MobileNav } from "./mobile-nav";

/** Whole days from now until a time (rounded up). */
function daysUntil(iso: string): number {
  return Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000);
}

export default async function TenantLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const { tenant, role, user, access } = await getTenantContext(slug);
  const managing = access.via === "platform_admin";

  const switcher = (
    <Link
      href={managing ? `/admin/businesses/${tenant.id}` : "/workspaces"}
      className="flex items-center justify-between rounded-md border border-border px-3 py-2 text-sm hover:bg-muted"
    >
      <span className="truncate font-medium">{tenant.name}</span>
      <ArrowLeftRight className="size-4 text-muted-foreground" aria-label="Switch workspace" />
    </Link>
  );
  const nav = (
    <TenantNav
      slug={tenant.slug}
      canReadAudit={can(role, "audit.read")}
      canSeeBilling={can(role, "settings.manage")}
    />
  );
  const supabase = await createClient();
  const [{ data: svc }, { data: deletion }] = await Promise.all([
    supabase.rpc("workspace_service", { p_tenant: tenant.id }),
    supabase.from("tenants").select("deletion_scheduled_for").eq("id", tenant.id).maybeSingle(),
  ]);
  const deletionAt = deletion?.deletion_scheduled_for ?? null;
  const service = (svc ?? null) as {
    service: "active" | "paused" | "suspended";
    subscription_state: string;
    trial_ends_at: string | null;
  } | null;
  const trialDaysLeft =
    service?.subscription_state === "trialing" && service.trial_ends_at
      ? daysUntil(service.trial_ends_at)
      : null;
  const billingLink = can(role, "settings.manage") ? (
    <>
      {" "}
      <Link href={`/t/${tenant.slug}/billing`} className="font-medium text-accent hover:underline">
        See usage &amp; billing
      </Link>
      .
    </>
  ) : (
    " Ask the workspace owner."
  );
  const footer = (
    <div className="border-t border-border p-3">
      <div className="flex items-center justify-between gap-2">
        <p
          className="min-w-0 truncate text-xs text-muted-foreground"
          title={user.email ?? undefined}
        >
          {user.email}
        </p>
        <Badge variant={managing ? "warning" : "neutral"} className="shrink-0">
          {managing ? "Platform admin" : ROLE_LABELS[role]}
        </Badge>
      </div>
      {/* Two equal buttons on their own row, so neither is pushed outside the sidebar. */}
      <div className="mt-2 grid grid-cols-2 gap-2" data-testid="sidebar-account">
        <Link
          href="/account"
          className={buttonVariants({ variant: "outline", size: "sm", className: "w-full" })}
        >
          <UserRound className="size-4" aria-hidden />
          Account
        </Link>
        <SignOutButton className="w-full" />
      </div>
    </div>
  );

  return (
    <div className="min-h-dvh md:flex">
      <MobileNav title={tenant.name}>
        <div className="space-y-3 p-3">
          {switcher}
          {nav}
        </div>
        {footer}
      </MobileNav>

      <aside className="hidden border-r border-border bg-card/70 backdrop-blur-xl md:sticky md:top-0 md:flex md:h-dvh md:w-64 md:shrink-0 md:flex-col">
        <div className="flex h-16 items-center px-4">
          <Wordmark href="/workspaces" />
        </div>
        <div className="px-3 pb-3">{switcher}</div>
        <div className="flex-1 overflow-y-auto px-3 pb-3">{nav}</div>
        {footer}
      </aside>

      <main className="min-w-0 flex-1 px-4 py-6 md:px-10 md:py-8">
        <div className="hx-page mx-auto max-w-5xl space-y-6">
          {managing ? (
            <Alert variant="warning" data-testid="management-banner">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span>
                  You are managing <strong>{tenant.name}</strong> as a platform admin
                  {access.expiresAt ? ` until ${formatDateTime(access.expiresAt)}` : ""}. Every
                  change is recorded in the audit log under your name.{" "}
                  <Link
                    href="/admin/businesses"
                    className="font-medium text-accent hover:underline"
                  >
                    Business Management
                  </Link>
                </span>
                <EndManagementForm tenantId={tenant.id} />
              </div>
            </Alert>
          ) : null}
          {deletionAt ? (
            <Alert variant="warning" data-testid="workspace-banner">
              This workspace is scheduled for deletion on {formatDateTime(deletionAt)}. Nothing is
              sent to customers until then.{" "}
              {role === "owner" ? (
                <Link
                  href={`/t/${tenant.slug}/settings`}
                  className="font-medium text-accent hover:underline"
                >
                  Export your data or cancel the deletion
                </Link>
              ) : (
                "Ask the workspace owner if this is a mistake."
              )}
            </Alert>
          ) : tenant.status !== "active" ? (
            <Alert variant="warning" data-testid="workspace-banner">
              This workspace is {tenant.status}. Nothing is sent to customers and changes are
              disabled. If you believe this is a mistake, contact{" "}
              <a
                href={`mailto:${brand.supportEmail}`}
                className="font-medium text-accent hover:underline"
              >
                {brand.supportEmail}
              </a>
              .
            </Alert>
          ) : service?.service === "paused" ? (
            <Alert variant="warning" data-testid="workspace-banner">
              {SERVICE_STATE_TEXT.paused}
              {billingLink}
            </Alert>
          ) : trialDaysLeft !== null && trialDaysLeft <= 3 ? (
            <Alert data-testid="workspace-banner">
              Your free trial ends in {trialDaysLeft} {trialDaysLeft === 1 ? "day" : "days"}.
              {billingLink}
            </Alert>
          ) : null}
          {children}
        </div>
      </main>
    </div>
  );
}
