import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";

export default function NotFound() {
  return (
    <main className="grid min-h-dvh place-items-center px-4">
      <div className="max-w-md text-center">
        <p className="text-sm font-medium text-primary">404</p>
        <h1 className="mt-2 text-2xl font-semibold">Page not found</h1>
        <p className="mt-2 text-muted-foreground">
          This page does not exist, or you do not have access to it.
        </p>
        <Link href="/workspaces" className={buttonVariants({ className: "mt-6" })}>
          Back to workspaces
        </Link>
      </div>
    </main>
  );
}
