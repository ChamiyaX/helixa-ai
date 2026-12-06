import type { Metadata } from "next";
import Link from "next/link";
import { safeRedirectPath } from "@helixa/core/redirect";
import { Alert } from "@/components/ui/feedback";
import { googleSignInEnabled } from "@/lib/google-auth";
import { SignInForm } from "../forms";
import { GoogleSignIn } from "../google-button";

export const metadata: Metadata = { title: "Sign in" };

const errorMessages: Record<string, string> = {
  link: "That link is invalid or has expired. Please try again.",
  google: "We could not sign you in with Google. Please try again.",
  google_cancelled: "Google sign-in was cancelled.",
  too_many: "Too many attempts. Please wait a few minutes and try again.",
};

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string }>;
}) {
  const { next, error } = await searchParams;
  const safeNext = safeRedirectPath(next);
  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">Sign in</h1>
        <p className="text-sm text-muted-foreground">Welcome back.</p>
      </div>
      {error && errorMessages[error] ? <Alert variant="error">{errorMessages[error]}</Alert> : null}
      {googleSignInEnabled() ? <GoogleSignIn next={safeNext} label="Continue with Google" /> : null}
      <SignInForm next={safeNext} />
      <p className="text-center text-sm text-muted-foreground">
        New here?{" "}
        <Link
          href={`/sign-up?next=${encodeURIComponent(safeNext)}`}
          className="text-accent hover:underline"
        >
          Create an account
        </Link>
      </p>
    </div>
  );
}
