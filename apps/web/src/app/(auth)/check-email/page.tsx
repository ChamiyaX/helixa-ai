import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Check your email" };

export default function CheckEmailPage() {
  return (
    <div className="space-y-4 text-center">
      <h1 className="text-xl font-semibold">Check your email</h1>
      <p className="text-sm text-muted-foreground">
        We sent a confirmation link to your email address. Open it on this or any device to activate
        your account. The link expires in one hour.
      </p>
      <Link href="/sign-in" className="text-sm text-primary hover:underline">
        Back to sign in
      </Link>
    </div>
  );
}
