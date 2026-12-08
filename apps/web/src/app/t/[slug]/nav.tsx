"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BookOpen,
  Bot,
  ClipboardList,
  Contact,
  CreditCard,
  Inbox,
  LayoutDashboard,
  MessageCircle,
  Package,
  Settings,
  ShoppingCart,
  UserPlus,
  Users,
  Workflow,
} from "lucide-react";
import { cn } from "@/lib/utils";

type NavItem = {
  label: string;
  href?: string;
  icon: React.ComponentType<{ className?: string }>;
  soon?: boolean;
  visible?: boolean;
};

export function TenantNav({
  slug,
  canReadAudit,
  canSeeBilling,
}: {
  slug: string;
  canReadAudit: boolean;
  canSeeBilling: boolean;
}) {
  const pathname = usePathname();
  const base = `/t/${slug}`;
  const items: NavItem[] = [
    { label: "Overview", href: base, icon: LayoutDashboard },
    { label: "Inbox", href: `${base}/inbox`, icon: Inbox },
    { label: "WhatsApp", href: `${base}/whatsapp`, icon: MessageCircle },
    { label: "Assistant", href: `${base}/assistant`, icon: Bot },
    { label: "Knowledge", href: `${base}/knowledge`, icon: BookOpen },
    { label: "Automation", href: `${base}/automation`, icon: Workflow },
    { label: "Leads", href: `${base}/leads`, icon: UserPlus },
    { label: "Orders", href: `${base}/orders`, icon: ShoppingCart },
    { label: "Products", href: `${base}/products`, icon: Package },
    { label: "Customers", href: `${base}/customers`, icon: Contact },
    { label: "Team", href: `${base}/members`, icon: Users },
    {
      label: "Usage & billing",
      href: `${base}/billing`,
      icon: CreditCard,
      visible: canSeeBilling,
    },
    { label: "Audit log", href: `${base}/audit`, icon: ClipboardList, visible: canReadAudit },
    { label: "Settings", href: `${base}/settings`, icon: Settings },
  ];

  return (
    <nav aria-label="Workspace" className="space-y-0.5">
      {items
        .filter((i) => i.visible !== false)
        .map((item) => {
          const active =
            item.href && (item.href === base ? pathname === base : pathname.startsWith(item.href));
          const content = (
            <>
              <item.icon className="size-4 shrink-0" aria-hidden />
              <span className="flex-1">{item.label}</span>
              {item.soon ? (
                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium uppercase text-muted-foreground">
                  Soon
                </span>
              ) : null}
            </>
          );
          const cls = "flex items-center gap-2.5 rounded-md px-3 py-2 text-sm";
          return item.href && !item.soon ? (
            <Link
              key={item.label}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                cls,
                active ? "bg-primary/20 font-medium text-accent" : "text-foreground hover:bg-muted",
              )}
            >
              {content}
            </Link>
          ) : (
            <span
              key={item.label}
              className={cn(cls, "cursor-not-allowed text-muted-foreground")}
              aria-disabled
            >
              {content}
            </span>
          );
        })}
    </nav>
  );
}
