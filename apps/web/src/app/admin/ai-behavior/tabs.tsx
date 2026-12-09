"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const TABS = [
  { label: "Settings", href: "/admin/ai-behavior" },
  { label: "Custom instructions", href: "/admin/ai-behavior/instructions" },
  { label: "Preview & test", href: "/admin/ai-behavior/preview" },
  { label: "History", href: "/admin/ai-behavior/history" },
];

export function BehaviorTabs({ instructionCount }: { instructionCount: number }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Global AI Behavior" className="flex flex-wrap gap-1 border-b border-border">
      {TABS.map((t) => {
        const active = pathname === t.href;
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "-mb-px border-b-2 px-3 py-2 text-sm",
              active
                ? "border-accent font-medium text-accent"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {t.label}
            {t.href.endsWith("instructions") ? ` (${instructionCount})` : null}
          </Link>
        );
      })}
    </nav>
  );
}
