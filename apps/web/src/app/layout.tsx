import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { Figtree, JetBrains_Mono, Outfit } from "next/font/google";
import { brand } from "@helixa/config/brand";
import { Backdrop } from "@/components/backdrop";
import "./globals.css";

// HelaCode typefaces (helacode.lk). Self-hosted by Next at build time: no request to Google at runtime.
const figtree = Figtree({ subsets: ["latin"], variable: "--font-figtree", display: "swap" });
const outfit = Outfit({ subsets: ["latin"], variable: "--font-outfit", display: "swap" });
const mono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: { default: brand.productName, template: `%s · ${brand.productName}` },
  description: brand.description,
  robots: { index: false, follow: false }, // flipped on when the public site launches
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Reading the nonce makes every page dynamic, which the nonce-based CSP requires.
  await headers();
  return (
    <html lang="en" className={`${figtree.variable} ${outfit.variable} ${mono.variable}`}>
      <body className="min-h-dvh">
        <Backdrop />
        {children}
      </body>
    </html>
  );
}
