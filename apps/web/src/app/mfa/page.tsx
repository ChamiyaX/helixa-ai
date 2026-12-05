import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { safeRedirectPath } from "@helixa/core/redirect";
import { getAssurance, requireUser } from "@/lib/auth";
import { Wordmark } from "@/components/wordmark";
import { SignOutButton } from "@/components/user-menu";
import { ChallengeForm } from "../account/security/forms";

export const metadata: Metadata = { title: "Two-step verification" };

export default async function MfaPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const { next } = await searchParams;
  const safeNext = safeRedirectPath(next);
  await requireUser(`/mfa?next=${encodeURIComponent(safeNext)}`, { allowStepUp: true });
  const assurance = await getAssurance();
  if (!assurance?.hasFactor) redirect(`/account/security?next=${encodeURIComponent(safeNext)}`);
  if (assurance.current === "aal2") redirect(safeNext);

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-muted/40 px-4 py-12">
      <Wordmark className="mb-8 text-lg" />
      <div className="w-full max-w-sm space-y-4 rounded-xl border border-border bg-card p-6 shadow-xs">
        <div>
          <h1 className="text-lg font-semibold">Two-step verification</h1>
          <p className="text-sm text-muted-foreground">
            Enter the code from your authenticator app.
          </p>
        </div>
        <ChallengeForm next={safeNext} />
        <div className="flex justify-end">
          <SignOutButton />
        </div>
      </div>
    </main>
  );
}
