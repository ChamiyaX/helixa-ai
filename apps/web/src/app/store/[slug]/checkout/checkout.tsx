"use client";

import { useActionState, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatMoney } from "@helixa/core/commerce";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { fieldError, FormMessage, SubmitButton, submitKeepingValues } from "@/components/shared";
import { checkoutAction, quoteCartAction } from "../actions";
import { setLine, useCart, writeCart } from "../cart";
import { lineKey, refusalMessage, type CatalogZone, type Quote } from "../shared";

const textareaClass =
  "w-full rounded-md border border-border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-accent";

export function Checkout({
  slug,
  storeName,
  currency,
  zones,
  names,
  idempotencyKey,
}: {
  slug: string;
  storeName: string;
  currency: string;
  zones: CatalogZone[];
  /** "<product>:<option or empty>" → what to call the line. */
  names: Record<string, string>;
  idempotencyKey: string;
}) {
  const router = useRouter();
  const cart = useCart(slug);
  const [zoneId, setZoneId] = useState(zones.find((z) => z.is_default)?.id ?? zones[0]?.id ?? "");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [state, action, pending] = useActionState(checkoutAction, null);
  const zone = zones.find((z) => z.id === zoneId) ?? null;
  const cartJson = JSON.stringify(cart ?? []);

  // Ask the server what this cart costs whenever it, or the delivery area, changes.
  useEffect(() => {
    let current = true;
    const items = JSON.parse(cartJson) as unknown[];
    if (items.length === 0) return;
    void quoteCartAction(slug, items, zoneId || null).then((q) => {
      if (current) setQuote(q);
    });
    return () => {
      current = false;
    };
  }, [slug, cartJson, zoneId]);

  // Order placed: empty the cart and show the order.
  useEffect(() => {
    if (state?.ok && state.data) {
      writeCart(slug, []);
      router.replace(`/store/${slug}/order/${state.data.token}?placed=1`);
    }
  }, [state, slug, router]);

  if (cart === null)
    return <p className="mt-6 text-sm text-muted-foreground">Loading your cart…</p>;
  if (state?.ok) return <p className="mt-6 text-sm">Order placed. Opening your order…</p>;
  if (cart.length === 0) {
    return (
      <div className="mt-6 space-y-3 text-sm" data-testid="cart-empty">
        <p>Your cart is empty.</p>
        <Link href={`/store/${slug}`} className="text-accent hover:underline">
          See what {storeName} sells
        </Link>
      </div>
    );
  }

  const priced = quote?.ok ? new Map(quote.lines.map((l) => [lineKey(l), l])) : null;

  return (
    <div className="mt-6 grid gap-8 lg:grid-cols-2">
      <section aria-label="Cart" data-testid="cart">
        <ul className="divide-y divide-border rounded-lg border border-border">
          {cart.map((l) => {
            const line = priced?.get(lineKey(l));
            return (
              <li
                key={lineKey(l)}
                className="flex items-center gap-3 p-3 text-sm"
                data-testid="cart-line"
              >
                <span className="flex-1">{names[lineKey(l)] ?? "No longer available"}</span>
                <Input
                  type="number"
                  min={1}
                  max={20}
                  value={l.quantity}
                  aria-label={`Quantity of ${names[lineKey(l)] ?? "item"}`}
                  className="w-20"
                  onChange={(e) => {
                    const n = Math.floor(Number(e.target.value));
                    if (n >= 1 && n <= 20) setLine(slug, { ...l, quantity: n }, "set");
                  }}
                />
                <span className="w-28 text-right tabular-nums">
                  {line ? formatMoney(line.line_total, currency) : "—"}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setLine(slug, { ...l, quantity: 0 }, "set")}
                  aria-label={`Remove ${names[lineKey(l)] ?? "item"}`}
                >
                  Remove
                </Button>
              </li>
            );
          })}
        </ul>
        {quote?.ok ? (
          <dl className="ml-auto mt-4 max-w-xs space-y-1 text-sm" data-testid="cart-totals">
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Subtotal</dt>
              <dd className="tabular-nums">{formatMoney(quote.subtotal, currency)}</dd>
            </div>
            {quote.delivery ? (
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">
                  {quote.delivery.method === "pickup" ? "Pickup" : "Delivery"} (
                  {quote.delivery.name})
                </dt>
                <dd className="tabular-nums">{formatMoney(quote.delivery.fee, currency)}</dd>
              </div>
            ) : null}
            <div className="flex justify-between gap-4 border-y border-border py-1 font-semibold">
              <dt>Total</dt>
              <dd className="tabular-nums" data-testid="cart-total">
                {formatMoney(quote.total, currency)}
              </dd>
            </div>
            <p className="text-xs text-muted-foreground">Pay in cash when you receive it.</p>
          </dl>
        ) : quote ? (
          <p className="mt-4 text-sm text-destructive" role="alert" data-testid="cart-problem">
            {refusalMessage(quote)}
          </p>
        ) : (
          <p className="mt-4 text-sm text-muted-foreground">Working out the total…</p>
        )}
      </section>

      <form
        onSubmit={submitKeepingValues(action)}
        className="space-y-4"
        data-testid="checkout-form"
      >
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="key" value={idempotencyKey} />
        <input type="hidden" name="items" value={cartJson} />
        {/* Not for people: hidden from sight and from screen readers. */}
        <div aria-hidden className="hidden">
          <label>
            Website
            <input type="text" name="website" tabIndex={-1} autoComplete="off" />
          </label>
        </div>
        <Field id="co-name" label="Your name" error={fieldError(state, "name")}>
          <Input id="co-name" name="name" autoComplete="name" maxLength={120} required />
        </Field>
        <Field id="co-phone" label="Phone number" error={fieldError(state, "phone")}>
          <Input
            id="co-phone"
            name="phone"
            inputMode="tel"
            autoComplete="tel"
            placeholder="077 123 4567"
            maxLength={32}
            required
          />
        </Field>
        <Field id="co-email" label="Email (optional)" error={fieldError(state, "email")}>
          <Input id="co-email" name="email" type="email" autoComplete="email" maxLength={254} />
        </Field>
        {zones.length ? (
          <Field id="co-zone" label="Delivery">
            <Select
              id="co-zone"
              name="zoneId"
              value={zoneId}
              onChange={(e) => setZoneId(e.target.value)}
            >
              {zones.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.name}
                  {z.method === "pickup" ? " (pickup)" : ""} · {formatMoney(z.fee, currency)}
                  {z.eta ? ` · ${z.eta}` : ""}
                </option>
              ))}
            </Select>
          </Field>
        ) : (
          <input type="hidden" name="zoneId" value="" />
        )}
        {zone?.method === "pickup" ? (
          <>
            <input type="hidden" name="line1" value="" />
            <input type="hidden" name="city" value="" />
          </>
        ) : (
          <>
            <Field id="co-line1" label="Delivery address" error={fieldError(state, "line1")}>
              <Input
                id="co-line1"
                name="line1"
                autoComplete="street-address"
                maxLength={200}
                required={zone?.method === "home_delivery"}
              />
            </Field>
            <Field id="co-city" label="City" error={fieldError(state, "city")}>
              <Input id="co-city" name="city" autoComplete="address-level2" maxLength={100} />
            </Field>
          </>
        )}
        <Field id="co-note" label="Note for the shop (optional)" error={fieldError(state, "note")}>
          <textarea id="co-note" name="note" rows={2} maxLength={500} className={textareaClass} />
        </Field>
        <p className="text-xs text-muted-foreground">
          Your name, phone number and address are given to {storeName} so they can deliver this
          order and contact you about it. The order is placed when you press the button; they will
          confirm it.
        </p>
        <SubmitButton pendingText="Placing your order…" disabled={pending || !quote?.ok}>
          Place order
        </SubmitButton>
        {state && !state.ok ? <FormMessage state={state} /> : null}
      </form>
    </div>
  );
}
