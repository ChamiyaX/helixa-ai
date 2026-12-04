"use client";

import { useEffect, useId, useState } from "react";
import { usePathname } from "next/navigation";
import { Menu, X } from "lucide-react";
import { Wordmark } from "@/components/wordmark";
import { Button } from "@/components/ui/button";

/**
 * Small-screen header with a collapsible menu. The panel content is rendered
 * on the server and passed in; it is only mounted while open, so the
 * navigation landmark is never duplicated in the accessibility tree.
 */
export function MobileNav({ title, children }: { title: string; children: React.ReactNode }) {
  const pathname = usePathname();
  const panelId = useId();
  // The menu is open only on the page where it was opened, so navigating closes it.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const setOpen = (value: boolean) => setOpenOn(value ? pathname : null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenOn(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <div className="sticky top-0 z-30 border-b border-border bg-card md:hidden">
      <div className="flex h-14 items-center justify-between gap-3 px-4">
        <Wordmark href="/workspaces" />
        <span className="min-w-0 flex-1 truncate text-right text-sm font-medium">{title}</span>
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={open ? "Close menu" : "Open menu"}
          onClick={() => setOpen(!open)}
        >
          {open ? <X className="size-5" aria-hidden /> : <Menu className="size-5" aria-hidden />}
        </Button>
      </div>
      {open ? (
        <div
          id={panelId}
          className="max-h-[calc(100dvh-3.5rem)] overflow-y-auto border-t border-border"
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}
