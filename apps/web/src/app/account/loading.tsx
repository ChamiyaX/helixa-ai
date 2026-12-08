import { PageLoader } from "@/components/page-loader";

/**
 * Shown while this page is being prepared. There is deliberately no loading
 * state at the root of the app: it would make every page stream, and a page
 * that does not exist would then answer 200 instead of 404.
 */
export default function Loading() {
  return <PageLoader className="min-h-dvh" />;
}
