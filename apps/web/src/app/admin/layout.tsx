import type { Metadata } from "next";
import Link from "next/link";
import { getPlatformContext } from "@/lib/platform";
import { Wordmark } from "@/components/wordmark";
import { SignOutButton } from "@/components/user-menu";
import { Badge } from "@/components/ui/feedback";
import { AdminNav } from "./nav";

export const metadata: Metadata = {
  title: { default: "Platform admin", template: "%s · Platform admin" },
};

/**
 * Helixa platform admin area. Staff only, with two-step verification in this
 * session; every admin RPC re-checks both in the database. Workspace content is
 * not shown here without a support access grant.
 */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const { user, isAdmin } = await getPlatformContext("/admin");
  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-20 border-b border-border bg-background/80 backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <Wordmark href="/admin" />
            <Badge variant="warning">Platform admin</Badge>
          </div>
          <div className="flex items-center gap-3 text-sm">
            <span className="text-muted-foreground">
              {user.email} · {isAdmin ? "Admin" : "Support (read-only)"}
            </span>
            <Link href="/workspaces" className="text-accent hover:underline">
              Workspaces
            </Link>
            <SignOutButton />
          </div>
        </div>
        <div className="mx-auto max-w-6xl px-4 pb-2">
          <AdminNav isAdmin={isAdmin} />
        </div>
      </header>
      <main className="hx-page mx-auto max-w-6xl space-y-6 px-4 py-8">{children}</main>
    </div>
  );
}
