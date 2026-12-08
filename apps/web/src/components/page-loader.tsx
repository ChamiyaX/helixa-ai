import { brand } from "@helixa/config/brand";
import { cn } from "@/lib/utils";

/** A thin gold bar that sweeps across the top of the window while a page loads. */
export function LoadingBar() {
  return (
    <div
      aria-hidden
      className="pointer-events-none fixed inset-x-0 top-0 z-50 h-0.5 overflow-hidden bg-accent/10"
      data-testid="loading-bar"
    >
      <div className="h-full w-1/3 animate-loading-bar rounded-full bg-linear-to-r from-primary via-accent to-accent-bright" />
    </div>
  );
}

/**
 * The loading animation shown while a page is being prepared: a gold ring
 * turning around the product's initial, with three dots below. Screen readers
 * hear "Loading"; with reduced motion it is shown still.
 */
export function PageLoader({ className }: { className?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn("grid min-h-[60dvh] place-items-center px-6", className)}
      data-testid="page-loader"
    >
      <LoadingBar />
      <div className="flex flex-col items-center gap-5">
        <div className="relative grid size-20 place-items-center">
          <span
            aria-hidden
            className="absolute inset-0 animate-spin rounded-full border-2 border-accent/15 border-t-accent-bright [animation-duration:0.9s]"
          />
          <span
            aria-hidden
            className="absolute inset-2 animate-loading-pulse rounded-full bg-linear-to-br from-primary to-crimson shadow-[0_8px_28px_-10px_rgb(139_30_63/0.9)]"
          />
          <span
            aria-hidden
            className="relative font-display text-xl font-semibold text-accent-bright"
          >
            {brand.productName.slice(0, 1)}
          </span>
        </div>
        <div aria-hidden className="flex gap-1.5">
          {[0, 1, 2].map((i) => (
            <span
              key={i}
              className="size-1.5 animate-loading-dot rounded-full bg-accent"
              style={{ animationDelay: `${i * 160}ms` }}
            />
          ))}
        </div>
        <span className="sr-only">Loading</span>
      </div>
    </div>
  );
}
