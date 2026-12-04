import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { brand } from "@helixa/config/brand";
import "./globals.css";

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
    <html lang="en">
      <body className="min-h-dvh">{children}</body>
    </html>
  );
}
