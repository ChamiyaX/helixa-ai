"use client";

import { useActionState, useState } from "react";
import {
  formatMoney,
  ORDER_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  REFUND_METHOD_LABELS,
  REFUND_METHODS,
  SOCIAL_LABELS,
  SOCIAL_NETWORKS,
  STORE_CURRENCIES,
  type OrderStatus,
} from "@helixa/core/commerce";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { fieldError, FormMessage, SubmitButton, submitKeepingValues } from "@/components/shared";
import {
  createOrderAction,
  deleteDeliveryZoneAction,
  issueInvoiceAction,
  recordPaymentAction,
  recordRefundAction,
  recordReturnAction,
  saveBusinessProfileAction,
  saveDeliveryZoneAction,
  saveStoreSettingsAction,
  setAssistantOrdersAction,
  setCustomerOrderMessagesAction,
  setOrderStatusAction,
  updateOrderDetailsAction,
  updateOrderItemsAction,
} from "./actions";

const checkboxClass = "size-4 accent-[var(--color-primary)]";

/** Something that can be put on an order: a product, or one option of it. */
export type Sellable = {
  key: string;
  productId: string;
  variantId: string | null;
  label: string;
  price: number;
  /** null when stock is not tracked. */
  available: number | null;
};
export type ZoneOption = {
  id: string;
  name: string;
  method: string;
  fee: number;
  free_over: number | null;
  is_default: boolean;
};

type Line = { key: string; quantity: number };

export function NewOrderForm({
  slug,
  currency,
  sellables,
  zones,
  idempotencyKey,
}: {
  slug: string;
  currency: string;
  sellables: Sellable[];
  zones: ZoneOption[];
  idempotencyKey: string;
}) {
  const [state, action, pending] = useActionState(createOrderAction, null);
  const [lines, setLines] = useState<Line[]>([{ key: "", quantity: 1 }]);
  const [zoneId, setZoneId] = useState(zones.find((z) => z.is_default)?.id ?? "");
  const [discount, setDiscount] = useState("");
  const byKey = new Map(sellables.map((s) => [s.key, s]));
  const chosen = lines.filter((l) => byKey.has(l.key));
  const zone = zones.find((z) => z.id === zoneId) ?? null;
  // An estimate for the person typing; the saved order uses the database's own figures.
  const subtotal = chosen.reduce((n, l) => n + byKey.get(l.key)!.price * l.quantity, 0);
  const discountValue = Math.max(0, Number(discount) || 0);
  const fee = zone
    ? zone.free_over !== null && subtotal - discountValue >= zone.free_over
      ? 0
      : zone.fee
    : 0;
  const items = chosen.map((l) => ({
    product_id: byKey.get(l.key)!.productId,
    variant_id: byKey.get(l.key)!.variantId,
    quantity: l.quantity,
  }));
  const update = (i: number, patch: Partial<Line>) =>
    setLines((prev) => prev.map((l, n) => (n === i ? { ...l, ...patch } : l)));

  return (
    <form onSubmit={submitKeepingValues(action)} className="space-y-6" data-testid="order-form">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      <input type="hidden" name="items" value={JSON.stringify(items)} />

      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold">Items</legend>
        {lines.map((l, i) => {
          const s = byKey.get(l.key);
          const short = s && s.available !== null && l.quantity > s.available;
          return (
            <div key={i} className="flex flex-wrap items-center gap-2" data-testid="order-line">
              <Select
                aria-label={`Item ${i + 1}`}
                value={l.key}
                onChange={(e) => update(i, { key: e.target.value })}
                className="w-full sm:w-96"
              >
                <option value="">Choose a product…</option>
                {sellables.map((o) => (
                  <option
                    key={o.key}
                    value={o.key}
                    disabled={o.available !== null && o.available <= 0}
                  >
                    {o.label} · {formatMoney(o.price, currency)}
                    {o.available === null ? "" : ` · ${Math.max(o.available, 0)} available`}
                  </option>
                ))}
              </Select>
              <Input
                aria-label={`Quantity ${i + 1}`}
                type="number"
                min={1}
                max={999}
                value={l.quantity}
                onChange={(e) =>
                  update(i, {
                    quantity: Math.min(999, Math.max(1, Math.trunc(Number(e.target.value)) || 1)),
                  })
                }
                className="w-24"
              />
              {lines.length > 1 ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setLines((prev) => prev.filter((_, n) => n !== i))}
                >
                  Remove
                </Button>
              ) : null}
              {short ? (
                <span className="text-xs text-destructive" role="alert">
                  Only {Math.max(s.available ?? 0, 0)} available.
                </span>
              ) : null}
            </div>
          );
        })}
        {lines.length < 50 ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setLines((prev) => [...prev, { key: "", quantity: 1 }])}
          >
            Add another item
          </Button>
        ) : null}
        {fieldError(state, "items") ? (
          <p className="text-xs text-destructive" role="alert">
            {fieldError(state, "items")![0]}
          </p>
        ) : null}
      </fieldset>

      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-3 text-sm font-semibold">Customer</legend>
        <Field id="customerName" label="Name" error={fieldError(state, "customerName")}>
          <Input id="customerName" name="customerName" maxLength={120} required />
        </Field>
        <Field
          id="phone"
          label="Phone"
          hint="Orders with the same number are kept under one customer."
          error={fieldError(state, "phone")}
        >
          <Input
            id="phone"
            name="phone"
            inputMode="tel"
            placeholder="077 123 4567"
            maxLength={32}
          />
        </Field>
      </fieldset>

      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-3 text-sm font-semibold">Delivery</legend>
        {zones.length ? (
          <Field id="zoneId" label="Delivery area">
            <Select
              id="zoneId"
              name="zoneId"
              value={zoneId}
              onChange={(e) => setZoneId(e.target.value)}
            >
              {zones.some((z) => z.is_default) ? null : <option value="">Choose…</option>}
              {zones.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.name} · {z.method === "pickup" ? "pickup" : formatMoney(z.fee, currency)}
                </option>
              ))}
            </Select>
          </Field>
        ) : (
          <p className="text-sm text-muted-foreground sm:col-span-2">
            No delivery areas are set up, so no delivery fee is added.
          </p>
        )}
        <Field id="line1" label="Address">
          <Input id="line1" name="line1" maxLength={200} />
        </Field>
        <Field id="line2" label="Address line 2">
          <Input id="line2" name="line2" maxLength={200} />
        </Field>
        <Field id="city" label="City">
          <Input id="city" name="city" maxLength={100} />
        </Field>
        <Field id="instructions" label="Delivery instructions">
          <Input id="instructions" name="instructions" maxLength={300} />
        </Field>
        <Field id="note" label="Note from the customer">
          <Input id="note" name="note" maxLength={500} />
        </Field>
      </fieldset>

      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-3 text-sm font-semibold">Payment</legend>
        <Field id="discount" label={`Discount (${currency})`} error={fieldError(state, "discount")}>
          <Input
            id="discount"
            name="discount"
            inputMode="decimal"
            value={discount}
            onChange={(e) => setDiscount(e.target.value)}
            placeholder="0.00"
          />
        </Field>
        <div className="space-y-1.5 text-sm">
          <p className="font-medium">Payment method</p>
          <p className="text-muted-foreground">Cash on delivery.</p>
        </div>
      </fieldset>

      <dl className="max-w-sm space-y-1 text-sm" data-testid="order-estimate">
        <Row label="Subtotal" value={formatMoney(subtotal, currency)} />
        {discountValue > 0 ? (
          <Row label="Discount" value={`− ${formatMoney(discountValue, currency)}`} />
        ) : null}
        <Row label="Delivery" value={formatMoney(fee, currency)} />
        <Row
          label="Estimated total"
          value={formatMoney(Math.max(subtotal - discountValue, 0) + fee, currency)}
          bold
        />
      </dl>

      <FormMessage state={state} />
      <SubmitButton disabled={pending || items.length === 0} aria-busy={pending}>
        {pending ? "Creating…" : "Create order"}
      </SubmitButton>
    </form>
  );
}

function Row({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <div
      className={`flex justify-between gap-4 ${bold ? "border-t border-border pt-1 font-semibold" : ""}`}
    >
      <dt className={bold ? "" : "text-muted-foreground"}>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

export function OrderStatusForm({
  slug,
  orderId,
  next,
}: {
  slug: string;
  orderId: string;
  next: readonly OrderStatus[];
}) {
  const [state, action] = useActionState(setOrderStatusAction, null);
  const [status, setStatus] = useState<string>(next[0] ?? "");
  if (next.length === 0) return null;
  return (
    <form action={action} className="space-y-2" data-testid="order-status-form">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="orderId" value={orderId} />
      <div className="flex flex-wrap items-center gap-2">
        <Select
          name="status"
          aria-label="New status"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="w-48"
        >
          {next.map((s) => (
            <option key={s} value={s}>
              {s === "cancelled"
                ? "Cancel the order"
                : `Mark as ${ORDER_STATUS_LABELS[s].toLowerCase()}`}
            </option>
          ))}
        </Select>
        {status === "cancelled" ? (
          <Input
            name="reason"
            placeholder="Reason"
            aria-label="Reason"
            maxLength={300}
            required
            className="w-64"
          />
        ) : null}
        <SubmitButton variant={status === "cancelled" ? "destructive" : "default"} pendingText="…">
          Update
        </SubmitButton>
      </div>
      {state ? <FormMessage state={state} /> : null}
    </form>
  );
}

export function PaymentForm({
  slug,
  orderId,
  balance,
  currency,
}: {
  slug: string;
  orderId: string;
  balance: number;
  currency: string;
}) {
  const [state, action] = useActionState(recordPaymentAction, null);
  return (
    <form action={action} className="space-y-2" data-testid="payment-form">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="orderId" value={orderId} />
      <div className="flex flex-wrap items-center gap-2">
        <Input
          name="amount"
          inputMode="decimal"
          defaultValue={balance.toFixed(2)}
          aria-label={`Amount received (${currency})`}
          className="w-36"
          required
        />
        <Select name="method" defaultValue="cod" aria-label="How it was paid" className="w-44">
          {(["cod", "bank_transfer", "other"] as const).map((m) => (
            <option key={m} value={m}>
              {PAYMENT_METHOD_LABELS[m]}
            </option>
          ))}
        </Select>
        <Input
          name="note"
          placeholder="Note (optional)"
          aria-label="Note"
          maxLength={300}
          className="w-56"
        />
        <SubmitButton variant="outline" pendingText="…">
          Record payment
        </SubmitButton>
      </div>
      {state ? <FormMessage state={state} /> : null}
    </form>
  );
}

export function EditItemsForm({
  slug,
  orderId,
  currency,
  items,
  sellables,
}: {
  slug: string;
  orderId: string;
  currency: string;
  items: { id: string; label: string; unitPrice: number; quantity: number }[];
  /** Products that are not on the order yet. */
  sellables: Sellable[];
}) {
  const [state, action] = useActionState(updateOrderItemsAction, null);
  const [quantities, setQuantities] = useState<Record<string, number>>(
    Object.fromEntries(items.map((i) => [i.id, i.quantity])),
  );
  const [added, setAdded] = useState<Line[]>([]);
  const byKey = new Map(sellables.map((s) => [s.key, s]));
  const whole = (value: string, min: number) =>
    Math.min(999, Math.max(min, Math.trunc(Number(value)) || min));
  const changes = items
    .filter((i) => quantities[i.id] !== i.quantity)
    .map((i) => ({ item_id: i.id, quantity: quantities[i.id] ?? i.quantity }));
  const chosen = added.filter((l) => byKey.has(l.key));
  const add = chosen.map((l) => ({
    product_id: byKey.get(l.key)!.productId,
    variant_id: byKey.get(l.key)!.variantId,
    quantity: l.quantity,
  }));
  // An estimate for the person typing; the saved order uses the database's own figures.
  const subtotal =
    items.reduce((n, i) => n + i.unitPrice * (quantities[i.id] ?? i.quantity), 0) +
    chosen.reduce((n, l) => n + byKey.get(l.key)!.price * l.quantity, 0);
  const update = (i: number, patch: Partial<Line>) =>
    setAdded((prev) => prev.map((l, n) => (n === i ? { ...l, ...patch } : l)));

  return (
    <form
      onSubmit={submitKeepingValues(action)}
      className="space-y-6"
      data-testid="edit-items-form"
    >
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="orderId" value={orderId} />
      <input type="hidden" name="changes" value={JSON.stringify(changes)} />
      <input type="hidden" name="add" value={JSON.stringify(add)} />

      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold">On the order</legend>
        {items.map((i) => (
          <div
            key={i.id}
            className="flex flex-wrap items-center gap-3 text-sm"
            data-testid="edit-line"
          >
            <Input
              aria-label={`Quantity of ${i.label}`}
              type="number"
              min={0}
              max={999}
              value={quantities[i.id] ?? i.quantity}
              onChange={(e) =>
                setQuantities((prev) => ({ ...prev, [i.id]: whole(e.target.value, 0) }))
              }
              className="w-24"
            />
            <span>
              {i.label}{" "}
              <span className="text-muted-foreground">
                · {formatMoney(i.unitPrice, currency)} each
              </span>
            </span>
            {quantities[i.id] === 0 ? (
              <span className="text-xs text-destructive">Will be taken off the order</span>
            ) : null}
          </div>
        ))}
        <p className="text-xs text-muted-foreground">Set a quantity to 0 to take the item off.</p>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold">Add items</legend>
        {added.map((l, i) => {
          const s = byKey.get(l.key);
          const short = s && s.available !== null && l.quantity > s.available;
          return (
            <div key={i} className="flex flex-wrap items-center gap-2" data-testid="edit-add-line">
              <Select
                aria-label={`New item ${i + 1}`}
                value={l.key}
                onChange={(e) => update(i, { key: e.target.value })}
                className="w-full sm:w-96"
              >
                <option value="">Choose a product…</option>
                {sellables.map((o) => (
                  <option
                    key={o.key}
                    value={o.key}
                    disabled={
                      (o.available !== null && o.available <= 0) ||
                      added.some((x, n) => n !== i && x.key === o.key)
                    }
                  >
                    {o.label} · {formatMoney(o.price, currency)}
                    {o.available === null ? "" : ` · ${Math.max(o.available, 0)} available`}
                  </option>
                ))}
              </Select>
              <Input
                aria-label={`New quantity ${i + 1}`}
                type="number"
                min={1}
                max={999}
                value={l.quantity}
                onChange={(e) => update(i, { quantity: whole(e.target.value, 1) })}
                className="w-24"
              />
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setAdded((prev) => prev.filter((_, n) => n !== i))}
              >
                Remove
              </Button>
              {short ? (
                <span className="text-xs text-destructive" role="alert">
                  Only {Math.max(s.available ?? 0, 0)} available.
                </span>
              ) : null}
            </div>
          );
        })}
        {sellables.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Every active product is already on this order.
          </p>
        ) : items.length + added.length < 50 ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setAdded((prev) => [...prev, { key: "", quantity: 1 }])}
          >
            Add an item
          </Button>
        ) : null}
      </fieldset>

      <p className="text-sm" data-testid="edit-estimate">
        Items: <span className="font-medium">{formatMoney(subtotal, currency)}</span>{" "}
        <span className="text-muted-foreground">
          (before any discount and delivery fee; worked out again when you save)
        </span>
      </p>
      <SubmitButton pendingText="Saving…">Save changes</SubmitButton>
      {state ? <FormMessage state={state} /> : null}
    </form>
  );
}

export function EditDetailsForm({
  slug,
  orderId,
  currency,
  currentZone,
  zones,
  values,
}: {
  slug: string;
  orderId: string;
  currency: string;
  /** Name of the delivery area saved on the order, if any. */
  currentZone: string | null;
  /** Other delivery areas the order can be moved to. */
  zones: ZoneOption[];
  values: {
    name: string;
    phone: string;
    line1: string;
    line2: string;
    city: string;
    instructions: string;
    note: string;
    discount: number;
  };
}) {
  const [state, action] = useActionState(updateOrderDetailsAction, null);
  return (
    <form
      onSubmit={submitKeepingValues(action)}
      className="space-y-6"
      data-testid="edit-details-form"
    >
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="orderId" value={orderId} />

      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-3 text-sm font-semibold">Customer</legend>
        <Field id="customerName" label="Name" error={fieldError(state, "customerName")}>
          <Input
            id="customerName"
            name="customerName"
            defaultValue={values.name}
            maxLength={120}
            required
          />
        </Field>
        <Field id="phone" label="Phone" error={fieldError(state, "phone")}>
          <Input
            id="phone"
            name="phone"
            inputMode="tel"
            defaultValue={values.phone}
            maxLength={32}
          />
        </Field>
      </fieldset>

      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-3 text-sm font-semibold">Delivery</legend>
        <Field
          id="zoneId"
          label="Delivery area"
          hint="A different area takes that area's fee as it is today."
        >
          <Select id="zoneId" name="zoneId" defaultValue="">
            <option value="">
              {currentZone ? `${currentZone} (as ordered)` : "No delivery area"}
            </option>
            {zones.map((z) => (
              <option key={z.id} value={z.id}>
                {z.name} · {z.method === "pickup" ? "pickup" : formatMoney(z.fee, currency)}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="line1" label="Address">
          <Input id="line1" name="line1" defaultValue={values.line1} maxLength={200} />
        </Field>
        <Field id="line2" label="Address line 2">
          <Input id="line2" name="line2" defaultValue={values.line2} maxLength={200} />
        </Field>
        <Field id="city" label="City">
          <Input id="city" name="city" defaultValue={values.city} maxLength={100} />
        </Field>
        <Field id="instructions" label="Delivery instructions">
          <Input
            id="instructions"
            name="instructions"
            defaultValue={values.instructions}
            maxLength={300}
          />
        </Field>
        <Field id="note" label="Note from the customer">
          <Input id="note" name="note" defaultValue={values.note} maxLength={500} />
        </Field>
      </fieldset>

      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-3 text-sm font-semibold">Payment</legend>
        <Field id="discount" label={`Discount (${currency})`} error={fieldError(state, "discount")}>
          <Input
            id="discount"
            name="discount"
            inputMode="decimal"
            defaultValue={values.discount ? values.discount.toFixed(2) : ""}
            placeholder="0.00"
          />
        </Field>
      </fieldset>

      <SubmitButton pendingText="Saving…">Save changes</SubmitButton>
      {state ? <FormMessage state={state} /> : null}
    </form>
  );
}

export function ReturnForm({
  slug,
  orderId,
  items,
}: {
  slug: string;
  orderId: string;
  /** Items that can still come back. */
  items: { id: string; label: string; remaining: number }[];
}) {
  const [state, action] = useActionState(recordReturnAction, null);
  return (
    <form
      action={action}
      onSubmit={submitKeepingValues(action)}
      className="space-y-3"
      data-testid="return-form"
    >
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="orderId" value={orderId} />
      <ul className="space-y-2 text-sm">
        {items.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center gap-3">
            <Input
              name={`qty:${i.id}`}
              type="number"
              min={0}
              max={i.remaining}
              step={1}
              defaultValue={0}
              aria-label={`Returned: ${i.label}`}
              className="w-20"
            />
            <span>
              {i.label} <span className="text-muted-foreground">(up to {i.remaining})</span>
            </span>
          </li>
        ))}
      </ul>
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          name="restock"
          defaultChecked
          className={`mt-0.5 ${checkboxClass}`}
        />
        <span>
          <span className="font-medium">Put the items back in stock</span>
          <span className="mt-0.5 block text-muted-foreground">
            Untick this if they came back damaged or cannot be sold again.
          </span>
        </span>
      </label>
      <Field id="return-reason" label="Why they came back">
        <Input id="return-reason" name="reason" maxLength={300} required />
      </Field>
      <SubmitButton variant="outline" pendingText="…">
        Record return
      </SubmitButton>
      {state ? <FormMessage state={state} /> : null}
    </form>
  );
}

export function RefundForm({
  slug,
  orderId,
  refundable,
  currency,
}: {
  slug: string;
  orderId: string;
  refundable: number;
  currency: string;
}) {
  const [state, action] = useActionState(recordRefundAction, null);
  return (
    <form
      action={action}
      onSubmit={submitKeepingValues(action)}
      className="space-y-2"
      data-testid="refund-form"
    >
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="orderId" value={orderId} />
      <div className="flex flex-wrap items-center gap-2">
        <Input
          name="amount"
          inputMode="decimal"
          defaultValue={refundable.toFixed(2)}
          aria-label={`Amount given back (${currency})`}
          className="w-36"
          required
        />
        <Select
          name="method"
          defaultValue="cash"
          aria-label="How it was given back"
          className="w-44"
        >
          {REFUND_METHODS.map((m) => (
            <option key={m} value={m}>
              {REFUND_METHOD_LABELS[m]}
            </option>
          ))}
        </Select>
        <Input
          name="reason"
          placeholder="Reason"
          aria-label="Reason for the refund"
          maxLength={300}
          className="w-56"
          required
        />
        <SubmitButton variant="outline" pendingText="…">
          Record refund
        </SubmitButton>
      </div>
      {state ? <FormMessage state={state} /> : null}
    </form>
  );
}

export type ZoneValues = {
  id: string;
  name: string;
  method: string;
  fee: number;
  free_over: number | null;
  eta_text: string | null;
  active: boolean;
  is_default: boolean;
};

export function DeliveryZoneForm({
  slug,
  currency,
  zone,
}: {
  slug: string;
  currency: string;
  zone?: ZoneValues;
}) {
  const [state, action] = useActionState(saveDeliveryZoneAction, null);
  const [removed, remove] = useActionState(deleteDeliveryZoneAction, null);
  const k = zone?.id ?? "new";
  return (
    <div className="space-y-2" data-testid={zone ? "zone-row" : "zone-add"}>
      <form action={action} className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="slug" value={slug} />
        {zone ? <input type="hidden" name="zoneId" value={zone.id} /> : null}
        <div className="w-44">
          <Field id={`zname-${k}`} label="Area">
            <Input
              id={`zname-${k}`}
              name="name"
              defaultValue={zone?.name}
              placeholder="e.g. Colombo"
              maxLength={80}
              required
            />
          </Field>
        </div>
        <div className="w-40">
          <Field id={`zmethod-${k}`} label="Type">
            <Select
              id={`zmethod-${k}`}
              name="method"
              defaultValue={zone?.method ?? "home_delivery"}
            >
              <option value="home_delivery">Home delivery</option>
              <option value="pickup">Pickup</option>
            </Select>
          </Field>
        </div>
        <div className="w-28">
          <Field id={`zfee-${k}`} label={`Fee (${currency})`}>
            <Input
              id={`zfee-${k}`}
              name="fee"
              inputMode="decimal"
              defaultValue={zone?.fee ?? ""}
              placeholder="0"
            />
          </Field>
        </div>
        <div className="w-32">
          <Field id={`zfree-${k}`} label="Free over">
            <Input
              id={`zfree-${k}`}
              name="freeOver"
              inputMode="decimal"
              defaultValue={zone?.free_over ?? ""}
              placeholder="Never"
            />
          </Field>
        </div>
        <div className="w-32">
          <Field id={`zeta-${k}`} label="Usually takes">
            <Input
              id={`zeta-${k}`}
              name="etaText"
              defaultValue={zone?.eta_text ?? ""}
              placeholder="1-2 days"
              maxLength={80}
            />
          </Field>
        </div>
        <label className="flex h-10 items-center gap-2 text-sm">
          <input
            type="checkbox"
            name="isDefault"
            defaultChecked={zone?.is_default ?? false}
            className={checkboxClass}
          />
          Default
        </label>
        {zone ? (
          <label className="flex h-10 items-center gap-2 text-sm">
            <input
              type="checkbox"
              name="active"
              defaultChecked={zone.active}
              className={checkboxClass}
            />
            Active
          </label>
        ) : null}
        <SubmitButton variant="outline" pendingText="…">
          {zone ? "Save" : "Add area"}
        </SubmitButton>
      </form>
      {zone ? (
        <form action={remove}>
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="zoneId" value={zone.id} />
          <SubmitButton
            variant="link"
            size="sm"
            pendingText="…"
            className="h-auto px-0 text-destructive"
          >
            Remove {zone.name}
          </SubmitButton>
        </form>
      ) : null}
      {state ? <FormMessage state={state} /> : null}
      {removed && !removed.ok ? <FormMessage state={removed} /> : null}
    </div>
  );
}

export function AssistantOrdersForm({ slug, enabled }: { slug: string; enabled: boolean }) {
  const [state, action] = useActionState(setAssistantOrdersAction, null);
  return (
    <form action={action} className="space-y-3" data-testid="assistant-orders-form">
      <input type="hidden" name="slug" value={slug} />
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          name="enabled"
          defaultChecked={enabled}
          className={`mt-0.5 ${checkboxClass}`}
        />
        <span>
          <span className="font-medium">Let the assistant take orders on WhatsApp</span>
          <span className="mt-0.5 block text-muted-foreground">
            It offers only your active products at their current prices and stock. The customer
            always gets a summary with the total and must confirm before an order is created.
            Payment is cash on delivery.
          </span>
        </span>
      </label>
      <SubmitButton variant="outline" pendingText="Saving…">
        Save
      </SubmitButton>
      {state ? <FormMessage state={state} /> : null}
    </form>
  );
}

export type StoreValues = {
  name: string;
  description: string;
  contact_phone: string | null;
  contact_email: string | null;
  currency: string;
  order_prefix: string;
  cod_enabled: boolean;
  slug: string;
  published: boolean;
};

export function StoreSettingsForm({
  slug,
  store,
  origin,
}: {
  slug: string;
  store: StoreValues;
  /** e.g. https://app.example.com, to show the store's full address. */
  origin: string;
}) {
  const [state, action, pending] = useActionState(saveStoreSettingsAction, null);
  return (
    <form
      onSubmit={submitKeepingValues(action)}
      className="space-y-4"
      data-testid="store-settings-form"
    >
      <input type="hidden" name="slug" value={slug} />
      <Field id="store-name" label="Business name" error={fieldError(state, "name")}>
        <Input id="store-name" name="name" defaultValue={store.name} maxLength={80} required />
      </Field>
      <Field
        id="store-description"
        label="Short description"
        error={fieldError(state, "description")}
      >
        <Input
          id="store-description"
          name="description"
          defaultValue={store.description}
          maxLength={1000}
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="store-phone" label="Contact phone" error={fieldError(state, "contactPhone")}>
          <Input
            id="store-phone"
            name="contactPhone"
            inputMode="tel"
            defaultValue={store.contact_phone ?? ""}
            placeholder="077 123 4567"
            maxLength={32}
          />
        </Field>
        <Field id="store-email" label="Contact email" error={fieldError(state, "contactEmail")}>
          <Input
            id="store-email"
            name="contactEmail"
            type="email"
            defaultValue={store.contact_email ?? ""}
            maxLength={254}
          />
        </Field>
        <Field id="store-currency" label="Currency" error={fieldError(state, "currency")}>
          <Select id="store-currency" name="currency" defaultValue={store.currency}>
            {[...new Set([store.currency, ...STORE_CURRENCIES])].map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          id="store-prefix"
          label="Order number prefix"
          error={fieldError(state, "orderPrefix")}
        >
          <Input
            id="store-prefix"
            name="orderPrefix"
            defaultValue={store.order_prefix}
            maxLength={6}
            required
          />
        </Field>
      </div>
      <p className="text-xs text-muted-foreground">
        The currency is only a label: changing it does not convert your prices. Orders already
        placed keep their number and currency.
      </p>
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          name="codEnabled"
          defaultChecked={store.cod_enabled}
          className={`mt-0.5 ${checkboxClass}`}
        />
        <span>
          <span className="font-medium">Accept cash on delivery</span>
          <span className="mt-0.5 block text-muted-foreground">
            This is the only payment method for now. If you switch it off, no new orders can be
            created.
          </span>
        </span>
      </label>
      <fieldset className="space-y-4 border-t border-border pt-4">
        <legend className="text-sm font-medium">Online store</legend>
        <Field id="store-slug" label="Store address" error={fieldError(state, "slug")}>
          <Input
            id="store-slug"
            name="storeSlug"
            defaultValue={store.slug}
            maxLength={40}
            required
          />
        </Field>
        <p className="text-xs text-muted-foreground" data-testid="store-url">
          {origin}/store/{store.slug}
        </p>
        <label className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            name="published"
            defaultChecked={store.published}
            className={`mt-0.5 ${checkboxClass}`}
          />
          <span>
            <span className="font-medium">Open the store to the public</span>
            <span className="mt-0.5 block text-muted-foreground">
              Anyone with the address can see your active products, prices and pictures, and place a
              cash-on-delivery order without an account. Orders arrive here as “Website” orders and
              hold stock until you confirm or cancel them, so check them regularly. Changing the
              address breaks links you have already shared.
            </span>
          </span>
        </label>
      </fieldset>
      <SubmitButton pendingText="Saving…" disabled={pending}>
        Save
      </SubmitButton>
      {state ? <FormMessage state={state} /> : null}
    </form>
  );
}

export function IssueInvoiceForm({ slug, orderId }: { slug: string; orderId: string }) {
  const [state, action] = useActionState(issueInvoiceAction, null);
  return (
    <form action={action} className="space-y-3" data-testid="issue-invoice-form">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="orderId" value={orderId} />
      <SubmitButton variant="outline" pendingText="Creating…">
        Create invoice
      </SubmitButton>
      {state && !state.ok ? <FormMessage state={state} /> : null}
    </form>
  );
}

export function CustomerOrderMessagesForm({ slug, enabled }: { slug: string; enabled: boolean }) {
  const [state, action] = useActionState(setCustomerOrderMessagesAction, null);
  return (
    <form action={action} className="space-y-3" data-testid="customer-order-messages-form">
      <input type="hidden" name="slug" value={slug} />
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          name="enabled"
          defaultChecked={enabled}
          className={`mt-0.5 ${checkboxClass}`}
        />
        <span>
          <span className="font-medium">Tell customers when their order moves on</span>
          <span className="mt-0.5 block text-muted-foreground">
            When you confirm, ship, deliver or cancel an order that was placed on WhatsApp, the
            customer gets a short message in that chat. It is sent only within 24 hours of their
            last message and never to someone who asked you to stop; otherwise it is skipped. Orders
            entered by your team are not messaged.
          </span>
        </span>
      </label>
      <SubmitButton variant="outline" pendingText="Saving…">
        Save
      </SubmitButton>
      {state ? <FormMessage state={state} /> : null}
    </form>
  );
}

export type BusinessProfileValues = {
  business_category: string | null;
  address: string | null;
  website: string | null;
  social_links: Record<string, string>;
};

/** Business profile: category, address, website and social pages. */
export function BusinessProfileForm({
  slug,
  profile,
}: {
  slug: string;
  profile: BusinessProfileValues;
}) {
  const [state, action, pending] = useActionState(saveBusinessProfileAction, null);
  return (
    <form
      onSubmit={submitKeepingValues(action)}
      className="space-y-4"
      data-testid="business-profile-form"
    >
      <input type="hidden" name="slug" value={slug} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          id="bp-category"
          label="Business category"
          error={fieldError(state, "businessCategory")}
        >
          <Input
            id="bp-category"
            name="businessCategory"
            defaultValue={profile.business_category ?? ""}
            maxLength={60}
            placeholder="e.g. Clothing store"
          />
        </Field>
        <Field id="bp-website" label="Website" error={fieldError(state, "website")}>
          <Input
            id="bp-website"
            name="website"
            type="url"
            defaultValue={profile.website ?? ""}
            maxLength={300}
            placeholder="https://"
          />
        </Field>
      </div>
      <Field id="bp-address" label="Address" error={fieldError(state, "address")}>
        <Input
          id="bp-address"
          name="address"
          defaultValue={profile.address ?? ""}
          maxLength={300}
        />
      </Field>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Social media pages</legend>
        {fieldError(state, "social") ? (
          <p className="text-sm text-destructive">{fieldError(state, "social")}</p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          {SOCIAL_NETWORKS.map((n) => (
            <Field key={n} id={`bp-${n}`} label={SOCIAL_LABELS[n]}>
              <Input
                id={`bp-${n}`}
                name={`social_${n}`}
                type="url"
                defaultValue={profile.social_links[n] ?? ""}
                maxLength={300}
                placeholder="https://"
              />
            </Field>
          ))}
        </div>
      </fieldset>
      <FormMessage state={state} />
      <SubmitButton disabled={pending} pendingText="Saving…">
        Save business profile
      </SubmitButton>
    </form>
  );
}
