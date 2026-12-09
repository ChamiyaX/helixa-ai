"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  BarChart3,
  Bot,
  Briefcase,
  Building2,
  ClipboardList,
  Layers,
  Webhook,
} from "lucide-react";
import { cn } from "@/lib/utils";

const ITEMS = [
  { label: "Overview", href: "/admin", icon: Activity },
  { label: "Business Management", href: "/admin/businesses", icon: Briefcase },
  { label: "Billing", href: "/admin/tenants", icon: Building2 },
  // Platform admins only (spec §15): support staff do not see it.
  { label: "Global AI Behavior", href: "/admin/ai-behavior", icon: Bot, adminOnly: true },
  { label: "Plans", href: "/admin/plans", icon: Layers },
  { label: "Usage & cost", href: "/admin/usage", icon: BarChart3 },
  { label: "Webhook events", href: "/admin/webhooks", icon: Webhook },
  { label: "Audit logs", href: "/admin/audit", icon: ClipboardList },
];

export function AdminNav({ isAdmin }: { isAdmin: boolean }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Platform admin" className="flex flex-wrap gap-1">
      {ITEMS.filter((item) => isAdmin || !("adminOnly" in item)).map((item) => {
        const active =
          item.href === "/admin" ? pathname === "/admin" : pathname.startsWith(item.href);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm",
              active ? "bg-primary/20 font-medium text-accent" : "text-foreground hover:bg-muted",
            )}
          >
            <item.icon className="size-4" aria-hidden />
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
