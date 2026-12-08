import { LoadingBar } from "@/components/page-loader";

/** Inside a workspace the menu stays; the page area shows its outline while it loads. */
export default function Loading() {
  return (
    <div className="space-y-4" role="status" aria-busy="true" aria-label="Loading">
      <LoadingBar />
      <div className="hx-shimmer h-8 w-48 rounded-md" />
      <div className="grid gap-4 sm:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="hx-shimmer h-24 rounded-xl" />
        ))}
      </div>
      <div className="hx-shimmer h-64 rounded-xl" />
    </div>
  );
}
