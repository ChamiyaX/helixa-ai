import Link from "next/link";
import { brand } from "@helixa/config/brand";
import { cn } from "@/lib/utils";

/** Text wordmark placeholder until approved brand assets exist (see packages/config/src/brand.ts). */
export function Wordmark({ href = "/", className }: { href?: string; className?: string }) {
  return (
    <Link
      href={href}
      className={cn("inline-flex items-center gap-2 font-semibold tracking-tight", className)}
    >
      <span
        aria-hidden
        className="grid size-7 place-items-center rounded-md bg-primary text-sm font-bold text-primary-foreground"
      >
        H
      </span>
      <span>{brand.productName}</span>
    </Link>
  );
}
