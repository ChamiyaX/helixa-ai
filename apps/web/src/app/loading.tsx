import { PageLoader } from "@/components/page-loader";

/** Shown while any page without its own loading state is being prepared. */
export default function Loading() {
  return <PageLoader className="min-h-dvh" />;
}
