import Image from "next/image";
import Link from "next/link";
import { brand } from "@helixa/config/brand";
import { cn } from "@/lib/utils";

/** The logo beside the product name (a text mark if no logo is configured; see packages/config/src/brand.ts). */
export function Wordmark({ href = "/", className }: { href?: string; className?: string }) {
  return (
    <Link
      href={href}
      className={cn(
        "inline-flex items-center gap-2 font-display font-medium tracking-tight",
        className,
      )}
    >
      {brand.logoPath ? (
        <Image
          src={brand.logoPath}
          alt=""
          width={44}
          height={32}
          priority
          className="h-8 w-auto"
          data-testid="brand-logo"
        />
      ) : (
        <span
          aria-hidden
          className="grid size-7 place-items-center rounded-lg bg-linear-to-br from-primary to-crimson font-display text-sm font-semibold text-accent-bright shadow-[0_6px_18px_-8px_rgb(139_30_63/0.8)]"
        >
          H
        </span>
      )}
      <span>{brand.productName}</span>
    </Link>
  );
}
