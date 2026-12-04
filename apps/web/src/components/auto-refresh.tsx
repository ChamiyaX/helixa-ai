"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Re-render server data periodically while the tab is visible (no websockets yet). */
export function AutoRefresh({ seconds = 4 }: { seconds?: number }) {
  const router = useRouter();
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, seconds * 1000);
    return () => clearInterval(id);
  }, [router, seconds]);
  return null;
}
