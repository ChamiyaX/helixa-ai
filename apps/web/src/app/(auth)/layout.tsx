import { Wordmark } from "@/components/wordmark";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-muted/40 px-4 py-12">
      <Wordmark className="mb-8 text-lg" />
      <div className="w-full max-w-sm rounded-xl border border-border bg-card p-6 shadow-xs">
        {children}
      </div>
    </main>
  );
}
