import Link from "next/link";
import { Bot, Languages, MessageSquareText, ShieldCheck, Users, BookOpen } from "lucide-react";
import { brand } from "@helixa/config/brand";
import { Wordmark } from "@/components/wordmark";
import { buttonVariants } from "@/components/ui/button";
import { getUser } from "@/lib/auth";

const features = [
  {
    icon: MessageSquareText,
    title: "Keep your WhatsApp number",
    body: "Connect the WhatsApp Business App number your customers already know through Meta's official coexistence onboarding.",
  },
  {
    icon: Languages,
    title: "Sinhala, English and Singlish",
    body: "Customers are answered naturally in the language they write in.",
  },
  {
    icon: BookOpen,
    title: "Answers from your knowledge",
    body: "Train the assistant on your FAQs, documents and website. It never invents prices or policies.",
  },
  {
    icon: Users,
    title: "Human handover",
    body: "Your team can take over any conversation. The AI pauses until you explicitly resume it.",
  },
  {
    icon: ShieldCheck,
    title: "Built for business data",
    body: "Each workspace is strictly isolated, with role-based access and a full audit trail.",
  },
  {
    icon: Bot,
    title: "Clear usage and plans",
    body: "Track AI and messaging usage per workspace. Meta's own charges are shown separately.",
  },
];

const steps = [
  { n: 1, title: "Create your workspace", body: "Sign up and invite your team." },
  { n: 2, title: "Connect WhatsApp", body: "Link your existing WhatsApp Business App number." },
  { n: 3, title: "Train your assistant", body: "Add FAQs, documents and your website." },
  { n: 4, title: "Go live", body: "The assistant replies; your team steps in when needed." },
];

export default async function LandingPage() {
  const user = await getUser();

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4">
          <Wordmark />
          <nav className="flex items-center gap-2">
            {user ? (
              <Link href="/workspaces" className={buttonVariants()}>
                Go to workspaces
              </Link>
            ) : (
              <>
                <Link href="/sign-in" className={buttonVariants({ variant: "ghost" })}>
                  Sign in
                </Link>
                <Link href="/sign-up" className={buttonVariants()}>
                  Get started
                </Link>
              </>
            )}
          </nav>
        </div>
      </header>

      <main className="flex-1">
        <section className="mx-auto max-w-6xl px-4 py-20 text-center">
          <p className="text-sm font-medium text-primary">{brand.productName}</p>
          <h1 className="mx-auto mt-3 max-w-3xl text-4xl font-semibold tracking-tight sm:text-5xl">
            {brand.tagline}
          </h1>
          <p className="mx-auto mt-5 max-w-2xl text-lg text-muted-foreground">
            {brand.description}
          </p>
          <div className="mt-8 flex justify-center gap-3">
            <Link href="/sign-up" className={buttonVariants({ size: "lg" })}>
              Create a workspace
            </Link>
            <a href="#how-it-works" className={buttonVariants({ size: "lg", variant: "outline" })}>
              How it works
            </a>
          </div>
        </section>

        <section className="border-y border-border bg-card">
          <div className="mx-auto grid max-w-6xl gap-6 px-4 py-16 sm:grid-cols-2 lg:grid-cols-3">
            {features.map((f) => (
              <div key={f.title} className="space-y-2">
                <f.icon className="size-6 text-primary" aria-hidden />
                <h2 className="font-semibold">{f.title}</h2>
                <p className="text-sm text-muted-foreground">{f.body}</p>
              </div>
            ))}
          </div>
        </section>

        <section id="how-it-works" className="mx-auto max-w-6xl px-4 py-16">
          <h2 className="text-2xl font-semibold tracking-tight">How it works</h2>
          <ol className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {steps.map((s) => (
              <li key={s.n} className="rounded-xl border border-border bg-card p-5">
                <span className="grid size-8 place-items-center rounded-full bg-primary/10 text-sm font-semibold text-primary">
                  {s.n}
                </span>
                <h3 className="mt-3 font-medium">{s.title}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{s.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="mx-auto max-w-6xl px-4 pb-20">
          <div className="rounded-xl border border-border bg-card p-8">
            <h2 className="text-2xl font-semibold tracking-tight">Plans</h2>
            <p className="mt-2 text-muted-foreground">
              Pricing will be published before launch. WhatsApp messaging fees are charged by Meta
              directly to your business and are separate from your {brand.productName} subscription.
            </p>
          </div>
        </section>
      </main>

      <footer className="border-t border-border">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-6 text-sm text-muted-foreground">
          <span>
            © {new Date().getFullYear()} {brand.productName}
          </span>
          <span>WhatsApp is a trademark of Meta Platforms, Inc.</span>
        </div>
      </footer>
    </div>
  );
}
