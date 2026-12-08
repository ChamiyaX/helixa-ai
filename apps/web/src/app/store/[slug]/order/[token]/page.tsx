import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { formatMoney, ORDER_STATUS_LABELS, type OrderStatus } from "@helixa/core/commerce";
import { createClient } from "@/lib/supabase/server";

// The address of this page is the key to the order: keep it out of search
// engines and out of the Referer header of anything the shopper clicks next.
export const metadata: Metadata = {
  title: "Your order",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

type Tracked = {
  store: {
    slug: string;
    name: string;
    contact_phone: string | null;
    contact_email: string | null;
    published: boolean;
  };
  order_number: string;
  status: string;
  payment_status: string;
  placed_at: string;
  currency: string;
  subtotal: number;
  discount: number;
  delivery_fee: number;
  total: number;
  paid: number;
  customer_name: string | null;
  delivery: { name: string | null; method: string | null; eta: string | null };
  items: {
    name: string;
    option: string | null;
    quantity: number;
    unit_price: number;
    total: number;
  }[];
  steps: { status: string; at: string }[];
};

const STATUS_TEXT: Record<string, string> = {
  pending: "We have your order. The shop will confirm it soon.",
  confirmed: "The shop has confirmed your order.",
  processing: "Your order is being prepared.",
  ready_to_ship: "Your order is packed and ready.",
  shipped: "Your order is on its way.",
  delivered: "Your order has been delivered.",
  cancelled: "This order was cancelled.",
};

const when = (v: string) =>
  new Date(v).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Colombo",
  });

export default async function TrackOrderPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; token: string }>;
  searchParams: Promise<{ placed?: string }>;
}) {
  const { slug, token } = await params;
  const placed = (await searchParams).placed === "1";
  if (!/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(slug) || !/^[A-Za-z0-9_-]{32,128}$/.test(token)) {
    notFound();
  }
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("store_track", { p_slug: slug, p_token: token });
  if (error) throw new Error("Failed to load the order.");
  if (!data) notFound();
  const o = data as unknown as Tracked;
  const money = (n: number) => formatMoney(n, o.currency);
  const balance = Math.max(o.total - o.paid, 0);

  return (
    <>
      <p className="text-sm text-muted-foreground">{o.store.name}</p>
      <h1 className="text-2xl font-semibold tracking-tight" data-testid="track-number">
        Order {o.order_number}
      </h1>
      {placed ? (
        <p
          className="mt-3 rounded-lg border border-success/30 bg-success/5 px-4 py-3 text-sm"
          data-testid="track-placed"
        >
          Thank you{o.customer_name ? `, ${o.customer_name}` : ""}. Your order has been placed. Keep
          this page&rsquo;s address to check on it later; anyone who has the address can see this
          page.
        </p>
      ) : null}
      <p className="mt-4 text-lg font-medium" data-testid="track-status">
        {ORDER_STATUS_LABELS[o.status as OrderStatus] ?? o.status}
      </p>
      <p className="text-sm text-muted-foreground">{STATUS_TEXT[o.status] ?? ""}</p>

      <section className="mt-6 rounded-lg border border-border" aria-label="Items">
        <ul className="divide-y divide-border text-sm" data-testid="track-items">
          {o.items.map((i, n) => (
            <li key={n} className="flex justify-between gap-4 p-3">
              <span>
                {i.quantity} × {i.name}
                {i.option ? ` (${i.option})` : ""}
              </span>
              <span className="tabular-nums">{money(i.total)}</span>
            </li>
          ))}
        </ul>
        <dl className="space-y-1 border-t border-border p-3 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">Subtotal</dt>
            <dd className="tabular-nums">{money(o.subtotal)}</dd>
          </div>
          {o.discount > 0 ? (
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Discount</dt>
              <dd className="tabular-nums">− {money(o.discount)}</dd>
            </div>
          ) : null}
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">
              {o.delivery.method === "pickup" ? "Pickup" : "Delivery"}
              {o.delivery.name ? ` (${o.delivery.name})` : ""}
            </dt>
            <dd className="tabular-nums">{money(o.delivery_fee)}</dd>
          </div>
          <div className="flex justify-between gap-4 font-semibold">
            <dt>Total</dt>
            <dd className="tabular-nums" data-testid="track-total">
              {money(o.total)}
            </dd>
          </div>
          {o.status !== "cancelled" ? (
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">
                {balance > 0 ? "To pay in cash on delivery" : "Paid"}
              </dt>
              <dd className="tabular-nums">{money(balance > 0 ? balance : o.paid)}</dd>
            </div>
          ) : null}
        </dl>
      </section>

      <section className="mt-6 text-sm" aria-label="Progress">
        <h2 className="font-medium">Progress</h2>
        <ol className="mt-2 space-y-1 text-muted-foreground" data-testid="track-steps">
          {o.steps.map((s, n) => (
            <li key={n}>
              {when(s.at)} · {ORDER_STATUS_LABELS[s.status as OrderStatus] ?? s.status}
            </li>
          ))}
        </ol>
        {o.delivery.eta && o.status !== "cancelled" && o.status !== "delivered" ? (
          <p className="mt-2 text-muted-foreground">
            The shop says delivery usually takes: {o.delivery.eta}.
          </p>
        ) : null}
      </section>

      <p className="mt-6 text-sm text-muted-foreground">
        Questions about this order? Contact {o.store.name}
        {o.store.contact_phone ? ` on ${o.store.contact_phone}` : ""}
        {o.store.contact_email
          ? `${o.store.contact_phone ? " or" : " at"} ${o.store.contact_email}`
          : ""}
        .
      </p>
      {o.store.published ? (
        <Link
          href={`/store/${o.store.slug}`}
          className="mt-2 inline-block text-sm text-accent hover:underline"
        >
          Back to the shop
        </Link>
      ) : null}
    </>
  );
}
