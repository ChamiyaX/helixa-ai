import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireUser } from "@/lib/auth";
import { getPlatformRole } from "@/lib/platform";
import { createClient } from "@/lib/supabase/server";
import { Wordmark } from "@/components/wordmark";
import { SignOutButton } from "@/components/user-menu";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { buttonVariants } from "@/components/ui/button";
import { ProfileForm } from "./profile-form";

export const metadata: Metadata = { title: "Your account" };

export default async function AccountPage() {
  const user = await requireUser("/account");
  const supabase = await createClient();
  const { data: profile, error } = await supabase
    .from("profiles")
    .select("display_name, locale, email")
    .eq("id", user.id)
    .maybeSingle();
  if (error) throw new Error("Failed to load profile.");
  const hasFactor = (user.factors ?? []).some((f) => f.status === "verified");
  const platformRole = await getPlatformRole();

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
          href="/workspaces"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" aria-hidden />
          Back to workspaces
        </Link>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Your account</h1>
          <p className="text-sm text-muted-foreground">
            These details apply across all your workspaces.
          </p>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Profile</CardTitle>
            <CardDescription>Your name is shown to teammates in every workspace.</CardDescription>
          </CardHeader>
          <CardContent>
            <ProfileForm
              displayName={profile?.display_name ?? ""}
              locale={profile?.locale ?? "en"}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Sign-in</CardTitle>
            <CardDescription>Email: {user.email ?? profile?.email}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <p className="text-muted-foreground">
              To change your password, we email you a secure reset link.
            </p>
            <div className="flex flex-wrap gap-2">
              <Link href="/forgot-password" className={buttonVariants({ variant: "outline" })}>
                Change password
              </Link>
              <Link href="/account/security" className={buttonVariants({ variant: "outline" })}>
                Two-step verification {hasFactor ? "(on)" : "(off)"}
              </Link>
            </div>
          </CardContent>
        </Card>

        {platformRole ? (
          <Card>
            <CardHeader>
              <CardTitle>Helixa platform</CardTitle>
              <CardDescription>You are Helixa staff.</CardDescription>
            </CardHeader>
            <CardContent>
              <Link href="/admin" className={buttonVariants({ variant: "outline" })}>
                Open the platform admin area
              </Link>
            </CardContent>
          </Card>
        ) : null}
      </main>
    </div>
  );
}
