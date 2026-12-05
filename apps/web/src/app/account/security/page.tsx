import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { safeRedirectPath } from "@helixa/core/redirect";
import { getAssurance, requireUser } from "@/lib/auth";
import { formatDateTime } from "@/lib/utils";
import { Wordmark } from "@/components/wordmark";
import { SignOutButton } from "@/components/user-menu";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, Badge } from "@/components/ui/feedback";
import { EnrollForm, RemoveFactorForm } from "./forms";

export const metadata: Metadata = { title: "Sign-in security" };

export default async function SecurityPage({
  searchParams,
}: {
  searchParams: Promise<{ required?: string; next?: string }>;
}) {
  const { required, next } = await searchParams;
  const user = await requireUser("/account/security");
  const assurance = await getAssurance();
  const factors = (user.factors ?? []).filter((f) => f.status === "verified");
  const safeNext = next ? safeRedirectPath(next, "/account/security") : null;

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-20 border-b border-border bg-background/80 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-3xl items-center justify-between px-4">
          <Wordmark href="/workspaces" />
          <SignOutButton />
        </div>
      </header>
      <main className="hx-page mx-auto max-w-3xl space-y-6 px-4 py-10">
        <Link
          href="/account"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" aria-hidden />
          Back to your account
        </Link>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Two-step verification</h1>
          <p className="text-sm text-muted-foreground">
            Protect your account with a code from an authenticator app each time you sign in.
          </p>
        </div>
        {required ? (
          <Alert variant="warning">
            Helixa platform access needs two-step verification. Set it up below to continue.
          </Alert>
        ) : null}

        <Card>
          <CardHeader>
            <CardTitle>Authenticator apps</CardTitle>
            <CardDescription>
              {factors.length > 0 ? (
                <>
                  Two-step verification is <Badge variant="success">On</Badge>
                </>
              ) : (
                <>
                  Two-step verification is <Badge variant="neutral">Off</Badge>
                </>
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {factors.length > 0 ? (
              <ul className="space-y-2" data-testid="mfa-factors">
                {factors.map((f) => (
                  <li
                    key={f.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm"
                  >
                    <span>
                      {f.friendly_name || "Authenticator app"}{" "}
                      <span className="text-muted-foreground">
                        added {formatDateTime(f.created_at)}
                      </span>
                    </span>
                    {assurance?.current === "aal2" ? <RemoveFactorForm factorId={f.id} /> : null}
                  </li>
                ))}
              </ul>
            ) : (
              <EnrollForm next={safeNext} />
            )}
            {factors.length > 0 && safeNext ? (
              <Link href={safeNext} className="text-sm text-accent hover:underline">
                Continue
              </Link>
            ) : null}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
