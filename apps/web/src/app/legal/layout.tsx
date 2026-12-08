import Link from "next/link";
import { brand } from "@helixa/config/brand";
import { Wordmark } from "@/components/wordmark";

export default function LegalLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="border-b border-border">
        <div className="mx-auto flex h-16 max-w-3xl items-center justify-between px-4">
          <Wordmark />
          <nav className="flex gap-4 text-sm text-muted-foreground">
            <Link href={brand.legal.privacyUrl} className="hover:text-foreground">
              Privacy
            </Link>
            <Link href={brand.legal.termsUrl} className="hover:text-foreground">
              Terms
            </Link>
          </nav>
        </div>
      </header>
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-10">
        <article className="legal space-y-4 text-sm leading-relaxed text-muted-foreground [&_a]:text-accent [&_a]:underline [&_h1]:text-3xl [&_h1]:font-semibold [&_h1]:text-foreground [&_h2]:pt-4 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:text-foreground [&_li]:ml-5 [&_li]:list-disc [&_strong]:text-foreground [&_ul]:space-y-1">
          {children}
        </article>
      </main>
      <footer className="border-t border-border">
        <div className="mx-auto max-w-3xl px-4 py-6 text-xs text-muted-foreground">
          © {new Date().getFullYear()} {brand.productName} · Developed by{" "}
          <a href="https://helacode.lk" className="text-accent hover:underline" rel="noopener">
            helacode.lk
          </a>{" "}
          ·{" "}
          <a href={`mailto:${brand.contactEmail}`} className="text-accent hover:underline">
            {brand.contactEmail}
          </a>
        </div>
      </footer>
    </div>
  );
}
