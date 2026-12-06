import type { Metadata } from "next";
import Link from "next/link";
import { safeRedirectPath } from "@helixa/core/redirect";
import { googleSignInEnabled } from "@/lib/google-auth";
import { SignUpForm } from "../forms";
import { GoogleSignIn } from "../google-button";

export const metadata: Metadata = { title: "Create account" };

export default async function SignUpPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const { next } = await searchParams;
  const safeNext = safeRedirectPath(next);
  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">Create your account</h1>
        <p className="text-sm text-muted-foreground">
          You will confirm your email before creating a workspace.
        </p>
      </div>
      {googleSignInEnabled() ? <GoogleSignIn next={safeNext} label="Sign up with Google" /> : null}
      <SignUpForm next={safeNext} />
      <p className="text-center text-sm text-muted-foreground">
        Already have an account?{" "}
        <Link
          href={`/sign-in?next=${encodeURIComponent(safeNext)}`}
          className="text-accent hover:underline"
        >
          Sign in
        </Link>
      </p>
    </div>
  );
}
