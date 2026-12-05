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
    <main className="flex min-h-dvh flex-col items-center justify-center px-4 py-12">
      <Wordmark className="mb-8 text-lg" />
      <div className="w-full max-w-sm space-y-4 animate-reveal rounded-2xl border border-border bg-card/85 p-6 shadow-[0_30px_80px_-40px_rgb(139_30_63/0.6)] backdrop-blur">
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
