import type { Metadata } from "next";
import Link from "next/link";
import { ROLE_LABELS, isTenantRole } from "@helixa/core/rbac";
import { brand } from "@helixa/config/brand";
import { getUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { Wordmark } from "@/components/wordmark";
import { buttonVariants } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";
import { SignOutButton } from "@/components/user-menu";
import { AcceptInvitationForm } from "./accept-form";

export const metadata: Metadata = { title: "Invitation", referrer: "no-referrer" };

type Invitation = {
  tenant_name: string;
  email: string;
  role: string;
  expires_at: string;
  status: "pending" | "accepted" | "revoked" | "expired";
};

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center px-4 py-12">
      <Wordmark className="mb-8 text-lg" />
      <div className="w-full max-w-md space-y-5 animate-reveal rounded-2xl border border-border bg-card/85 p-6 shadow-[0_30px_80px_-40px_rgb(139_30_63/0.6)] backdrop-blur">
        {children}
      </div>
    </main>
  );
}

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const validToken = /^[0-9a-f]{64}$/.test(token);
  const user = await getUser();
  const here = `/invite/${validToken ? token : ""}`;

  if (!user) {
    return (
      <Shell>
        <h1 className="text-xl font-semibold">You have been invited</h1>
        <p className="text-sm text-muted-foreground">
          Someone invited you to join their workspace on {brand.productName}. Sign in, or create an
          account with the email address the invitation was sent to.
        </p>
        <div className="flex gap-3">
          <Link href={`/sign-in?next=${encodeURIComponent(here)}`} className={buttonVariants()}>
            Sign in
          </Link>
          <Link
            href={`/sign-up?next=${encodeURIComponent(here)}`}
            className={buttonVariants({ variant: "outline" })}
          >
            Create account
          </Link>
        </div>
      </Shell>
    );
  }

  let invitation: Invitation | null = null;
  if (validToken) {
    const supabase = await createClient();
    const { data } = await supabase.rpc("get_invitation", { p_token: token });
    invitation = (data as Invitation | null) ?? null;
  }

  if (!invitation || invitation.status !== "pending") {
    const reason =
      invitation?.status === "accepted"
        ? "This invitation has already been used."
        : invitation?.status === "expired"
          ? "This invitation has expired. Ask the workspace admin to send a new one."
          : "This invitation link is invalid or has been revoked.";
    return (
      <Shell>
        <h1 className="text-xl font-semibold">Invitation unavailable</h1>
        <Alert variant="warning">{reason}</Alert>
        <Link href="/workspaces" className={buttonVariants({ variant: "outline" })}>
          Go to your workspaces
        </Link>
      </Shell>
    );
  }

  const roleLabel = isTenantRole(invitation.role) ? ROLE_LABELS[invitation.role] : invitation.role;
  const emailMatches = user.email?.toLowerCase() === invitation.email;

  return (
    <Shell>
      <h1 className="text-xl font-semibold">Join {invitation.tenant_name}</h1>
      <p className="text-sm text-muted-foreground">
        You have been invited as <strong className="text-foreground">{roleLabel}</strong>.
      </p>
      {emailMatches ? (
        <AcceptInvitationForm token={token} />
      ) : (
        <>
          <Alert variant="warning">
            This invitation was sent to {invitation.email}, but you are signed in as {user.email}.
            Sign out and sign in with the invited address.
          </Alert>
          <SignOutButton />
        </>
      )}
    </Shell>
  );
}
