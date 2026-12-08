import type { Metadata } from "next";
import { brand } from "@helixa/config/brand";

export const metadata: Metadata = {
  // Shop pages belong to the shop, not to the platform.
  title: { default: "Store", template: "%s" },
};

export default function StoreLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <div className="mx-auto w-full max-w-5xl flex-1 px-4 py-8">{children}</div>
      <footer className="border-t border-border">
        <div className="mx-auto max-w-5xl px-4 py-5 text-xs text-muted-foreground">
          This shop is run by the business named above. Orders, delivery and payment are between you
          and them. Store software by {brand.productName}.
        </div>
      </footer>
    </div>
  );
}
