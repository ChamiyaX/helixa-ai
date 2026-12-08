"use client";

import { useMemo, useSyncExternalStore } from "react";
import { storeCartSchema } from "@helixa/core/commerce";
import { lineKey, type CartLine } from "./shared";

/**
 * The cart lives in the shopper's browser only (localStorage, one per store).
 * It holds product IDs and quantities; prices always come from the server.
 */
const keyFor = (slug: string) => `helixa-store-cart:${slug}`;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function readRaw(slug: string): string {
  try {
    return window.localStorage.getItem(keyFor(slug)) ?? "[]";
  } catch {
    return "[]";
  }
}

function parse(raw: string): CartLine[] {
  try {
    const parsed = storeCartSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

/** null until the browser has read the cart (so the server render matches). */
export function useCart(slug: string): CartLine[] | null {
  const raw = useSyncExternalStore(
    subscribe,
    () => readRaw(slug),
    () => null,
  );
  return useMemo(() => (raw === null ? null : parse(raw)), [raw]);
}

export function writeCart(slug: string, lines: CartLine[]) {
  try {
    window.localStorage.setItem(keyFor(slug), JSON.stringify(lines.slice(0, 20)));
  } catch {
    // Private browsing without storage: the cart simply does not persist.
  }
  for (const l of listeners) l();
}

/** Add to (or change) a line; a quantity of 0 removes it. Quantities stay within 1 to 20. */
export function setLine(slug: string, line: CartLine, mode: "add" | "set") {
  const lines = parse(readRaw(slug));
  const existing = lines.find((l) => lineKey(l) === lineKey(line));
  const quantity = Math.min(
    20,
    mode === "add" ? (existing?.quantity ?? 0) + line.quantity : line.quantity,
  );
  const rest = lines.filter((l) => lineKey(l) !== lineKey(line));
  writeCart(slug, quantity > 0 ? [...rest, { ...line, quantity }] : rest);
}
