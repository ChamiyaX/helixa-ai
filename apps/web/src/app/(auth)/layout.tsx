import Link from "next/link";
import { brand } from "@helixa/config/brand";
import { Wordmark } from "@/components/wordmark";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center px-4 py-12">
      <Wordmark className="mb-8 text-lg" />
      <div className="w-full max-w-sm animate-reveal rounded-2xl border border-border bg-card/85 p-6 shadow-[0_30px_80px_-40px_rgb(139_30_63/0.6)] backdrop-blur">
        {children}
      </div>
      <nav className="mt-6 flex gap-4 text-xs text-muted-foreground">
        <Link href={brand.legal.privacyUrl} className="hover:text-foreground">
          Privacy Policy
        </Link>
        <Link href={brand.legal.termsUrl} className="hover:text-foreground">
          Terms of Service
        </Link>
      </nav>
    </main>
  );
}
