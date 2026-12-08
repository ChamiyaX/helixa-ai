import Link from "next/link";
import { brand } from "@helixa/config/brand";

/**
 * The footer of the public pages: copyright on one side, the two legal links
 * on the other. `notice` adds the WhatsApp trademark line (pages that market
 * the WhatsApp integration).
 */
export function SiteFooter({
  width = "max-w-6xl",
  notice = false,
}: {
  width?: string;
  notice?: boolean;
}) {
  return (
    <footer className="border-t border-border" data-testid="site-footer">
      <div className={`mx-auto ${width} px-4 py-6 text-sm text-muted-foreground`}>
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <span>
            © {new Date().getFullYear()} {brand.productName}
          </span>
          <nav className="flex gap-6" aria-label="Legal">
            <Link href={brand.legal.privacyUrl} className="hover:text-foreground">
              Privacy
            </Link>
            <Link href={brand.legal.termsUrl} className="hover:text-foreground">
              Terms
            </Link>
          </nav>
        </div>
        {notice ? (
          <p className="mt-3 text-xs opacity-70">WhatsApp is a trademark of Meta Platforms, Inc.</p>
        ) : null}
      </div>
    </footer>
  );
}
