"use client";

import { useActionState, useState } from "react";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { FormMessage, SubmitButton, fieldError } from "@/components/shared";
import {
  cancelTenantDeletionAction,
  createInvoiceAction,
  deleteTenantAction,
  grantSupportAction,
  recordPaymentAction,
  revokeSupportAction,
  savePlanAction,
  setTenantStatusAction,
  updateSubscriptionAction,
  viewWebhookPayloadAction,
  voidInvoiceAction,
} from "./actions";

const newKey = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;

const textarea = "w-full rounded-md border border-border bg-background px-3 py-2 text-sm";

export function TenantStatusForm({ tenantId, status }: { tenantId: string; status: string }) {
  const [state, action] = useActionState(setTenantStatusAction, null);
  const suspend = status === "active";
  return (
    <form action={action} className="space-y-3" data-testid="tenant-status-form">
      <input type="hidden" name="tenantId" value={tenantId} />
      <input type="hidden" name="status" value={suspend ? "suspended" : "active"} />
      <FormMessage state={state} />
      <Field
        id="ts-reason"
        label="Reason (kept in the audit log)"
        error={fieldError(state, "reason")}
      >
        <Input id="ts-reason" name="reason" maxLength={300} required />
      </Field>
      <SubmitButton variant={suspend ? "destructive" : "default"} size="sm" pendingText="Saving…">
        {suspend ? "Suspend workspace" : "Reactivate workspace"}
      </SubmitButton>
    </form>
  );
}

export function CancelTenantDeletionForm({ tenantId }: { tenantId: string }) {
  const [state, action] = useActionState(cancelTenantDeletionAction, null);
  return (
    <form action={action} className="space-y-2" data-testid="admin-cancel-deletion-form">
      <input type="hidden" name="tenantId" value={tenantId} />
      <FormMessage state={state} />
      <SubmitButton size="sm" pendingText="Canceling…">
        Cancel the deletion
      </SubmitButton>
    </form>
  );
}

export function DeleteTenantForm({
  tenantId,
  slug,
  scheduled,
  openOrders = 0,
}: {
  tenantId: string;
  slug: string;
  /** A deletion is already scheduled: only "delete now" is offered. */
  scheduled: boolean;
  /** Open orders block "delete now" (the database enforces this too: HX073). */
  openOrders?: number;
}) {
  const [state, action] = useActionState(deleteTenantAction, null);
  const [when, setWhen] = useState<"grace" | "now">(scheduled ? "now" : "grace");
  return (
    <form action={action} className="space-y-3" data-testid="admin-delete-form">
      <input type="hidden" name="tenantId" value={tenantId} />
      <FormMessage state={state} />
      {scheduled ? (
        <input type="hidden" name="when" value="now" />
      ) : (
        <Field id="del-when" label="When">
          <Select
            id="del-when"
            name="when"
            value={when}
            onChange={(e) => setWhen(e.target.value === "now" ? "now" : "grace")}
          >
            <option value="grace">In 14 days (can be canceled until then)</option>
            <option value="now" disabled={openOrders > 0}>
              {openOrders > 0
                ? `Now (unavailable: ${openOrders} open orders)`
                : "Now (cannot be undone)"}
            </option>
          </Select>
        </Field>
      )}
      <Field
        id="del-reason"
        label="Reason (kept in the audit log)"
        error={fieldError(state, "reason")}
      >
        <Input id="del-reason" name="reason" maxLength={300} required />
      </Field>
      <Field
        id="del-confirm"
        label={`Type ${slug} to confirm`}
        error={fieldError(state, "confirm")}
      >
        <Input id="del-confirm" name="confirm" autoComplete="off" required />
      </Field>
      <SubmitButton variant="destructive" size="sm" pendingText="Deleting…">
        {when === "now" ? "Delete permanently now" : "Delete workspace"}
      </SubmitButton>
    </form>
  );
}

export function SubscriptionForm({
  tenantId,
  plans,
  values,
}: {
  tenantId: string;
  plans: { id: string; name: string }[];
  values: {
    plan: string;
    status: string;
    trialEnds: string;
    periodEnd: string;
    cancelAtPeriodEnd: boolean;
  };
}) {
  const [state, action] = useActionState(updateSubscriptionAction, null);
  return (
    <form action={action} className="space-y-3" data-testid="subscription-form">
      <input type="hidden" name="tenantId" value={tenantId} />
      <FormMessage state={state} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="sub-plan" label="Plan">
          <Select id="sub-plan" name="plan" defaultValue={values.plan}>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.id})
              </option>
            ))}
          </Select>
        </Field>
        <Field id="sub-status" label="Status">
          <Select id="sub-status" name="status" defaultValue={values.status}>
            <option value="trialing">Trialing</option>
            <option value="active">Active</option>
            <option value="past_due">Past due</option>
            <option value="canceled">Canceled</option>
            <option value="expired">Expired</option>
          </Select>
        </Field>
        <Field id="sub-trial" label="Trial ends (date)" error={fieldError(state, "trialEnds")}>
          <Input id="sub-trial" name="trialEnds" type="date" defaultValue={values.trialEnds} />
        </Field>
        <Field id="sub-period" label="Paid until (date)" error={fieldError(state, "periodEnd")}>
          <Input id="sub-period" name="periodEnd" type="date" defaultValue={values.periodEnd} />
        </Field>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          name="cancelAtPeriodEnd"
          defaultChecked={values.cancelAtPeriodEnd}
          className="size-4"
        />
        Cancel at the end of the period
      </label>
      <Field
        id="sub-reason"
        label="Reason (kept in the audit log)"
        error={fieldError(state, "reason")}
      >
        <Input id="sub-reason" name="reason" maxLength={300} required />
      </Field>
      <SubmitButton size="sm" pendingText="Saving…">
        Update subscription
      </SubmitButton>
    </form>
  );
}

export function InvoiceForm({
  tenantId,
  plans,
  defaults,
}: {
  tenantId: string;
  plans: { id: string; name: string }[];
  defaults: {
    plan: string;
    currency: string;
    amount: string;
    periodStart: string;
    periodEnd: string;
    dueDate: string;
  };
}) {
  const [state, action] = useActionState(createInvoiceAction, null);
  return (
    <form action={action} className="space-y-3" data-testid="invoice-form">
      <input type="hidden" name="tenantId" value={tenantId} />
      <FormMessage state={state} />
      <div className="grid gap-3 sm:grid-cols-3">
        <Field id="inv-plan" label="Plan (sets the plan when paid)">
          <Select id="inv-plan" name="plan" defaultValue={defaults.plan}>
            <option value="">— none —</option>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="inv-amount" label="Amount" error={fieldError(state, "amount")}>
          <Input
            id="inv-amount"
            name="amount"
            inputMode="decimal"
            defaultValue={defaults.amount}
            required
          />
        </Field>
        <Field id="inv-currency" label="Currency" error={fieldError(state, "currency")}>
          <Input
            id="inv-currency"
            name="currency"
            maxLength={3}
            defaultValue={defaults.currency}
            required
          />
        </Field>
      </div>
      <Field id="inv-desc" label="Description" error={fieldError(state, "description")}>
        <Input id="inv-desc" name="description" maxLength={300} required />
      </Field>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field id="inv-start" label="Period starts" error={fieldError(state, "periodStart")}>
          <Input
            id="inv-start"
            name="periodStart"
            type="date"
            defaultValue={defaults.periodStart}
            required
          />
        </Field>
        <Field id="inv-end" label="Period ends" error={fieldError(state, "periodEnd")}>
          <Input
            id="inv-end"
            name="periodEnd"
            type="date"
            defaultValue={defaults.periodEnd}
            required
          />
        </Field>
        <Field id="inv-due" label="Due" error={fieldError(state, "dueDate")}>
          <Input id="inv-due" name="dueDate" type="date" defaultValue={defaults.dueDate} required />
        </Field>
      </div>
      <SubmitButton size="sm" pendingText="Issuing…">
        Issue invoice
      </SubmitButton>
    </form>
  );
}

export function PaymentForm({
  tenantId,
  invoiceId,
  currency,
  amount,
}: {
  tenantId: string;
  invoiceId: string;
  currency: string;
  amount: string;
}) {
  const [state, action] = useActionState(recordPaymentAction, null);
  // One key per recording attempt: a double click or retry records once.
  const [requestKey] = useState(newKey);
  return (
    <form action={action} className="space-y-3" data-testid="payment-form">
      <input type="hidden" name="tenantId" value={tenantId} />
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <input type="hidden" name="currency" value={currency} />
      <input type="hidden" name="requestKey" value={requestKey} />
      <FormMessage state={state} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          id={`pay-amount-${invoiceId}`}
          label={`Amount received (${currency})`}
          error={fieldError(state, "amount")}
        >
          <Input
            id={`pay-amount-${invoiceId}`}
            name="amount"
            inputMode="decimal"
            defaultValue={amount}
            required
          />
        </Field>
        <Field
          id={`pay-ref-${invoiceId}`}
          label="Bank / receipt reference"
          error={fieldError(state, "reference")}
        >
          <Input id={`pay-ref-${invoiceId}`} name="reference" maxLength={200} required />
        </Field>
      </div>
      <Input name="note" maxLength={500} placeholder="Note (optional)" aria-label="Payment note" />
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="confirm" value="yes" required className="mt-1 size-4" />
        <span>
          I have checked that this money has arrived in Helixa&apos;s account.
          {fieldError(state, "confirm") ? (
            <span className="block text-destructive">{fieldError(state, "confirm")![0]}</span>
          ) : null}
        </span>
      </label>
      <SubmitButton size="sm" pendingText="Recording…">
        Record payment
      </SubmitButton>
    </form>
  );
}

export function VoidInvoiceForm({ tenantId, invoiceId }: { tenantId: string; invoiceId: string }) {
  const [state, action] = useActionState(voidInvoiceAction, null);
  return (
    <form action={action} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="tenantId" value={tenantId} />
      <input type="hidden" name="invoiceId" value={invoiceId} />
      <div className="w-full">
        <FormMessage state={state} />
      </div>
      <Input
        name="reason"
        maxLength={300}
        placeholder="Reason"
        aria-label="Reason for voiding"
        className="max-w-xs"
        required
      />
      <SubmitButton variant="outline" size="sm" pendingText="…">
        Void
      </SubmitButton>
    </form>
  );
}

export function SupportGrantForm({
  tenantId,
  staff,
  selfId,
}: {
  tenantId: string;
  staff: { id: string; label: string }[];
  selfId: string;
}) {
  const [state, action] = useActionState(grantSupportAction, null);
  return (
    <form action={action} className="space-y-3" data-testid="support-grant-form">
      <input type="hidden" name="tenantId" value={tenantId} />
      <FormMessage state={state} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="sg-grantee" label="Who">
          <Select id="sg-grantee" name="grantee" defaultValue={selfId}>
            {staff.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="sg-hours" label="For how long">
          <Select id="sg-hours" name="hours" defaultValue="2">
            <option value="1">1 hour</option>
            <option value="2">2 hours</option>
            <option value="8">8 hours</option>
            <option value="24">24 hours</option>
            <option value="72">3 days</option>
          </Select>
        </Field>
      </div>
      <Field
        id="sg-reason"
        label="Why (e.g. the support ticket)"
        error={fieldError(state, "reason")}
      >
        <Input id="sg-reason" name="reason" maxLength={300} required />
      </Field>
      <SubmitButton size="sm" pendingText="Granting…">
        Grant support access
      </SubmitButton>
    </form>
  );
}

export function RevokeSupportForm({ tenantId, grantId }: { tenantId: string; grantId: string }) {
  const [state, action] = useActionState(revokeSupportAction, null);
  return (
    <form action={action}>
      <input type="hidden" name="tenantId" value={tenantId} />
      <input type="hidden" name="grantId" value={grantId} />
      {state && !state.ok ? <FormMessage state={state} /> : null}
      <SubmitButton variant="ghost" size="sm" pendingText="…">
        Revoke
      </SubmitButton>
    </form>
  );
}

export type PlanValues = {
  id: string;
  name: string;
  description: string;
  currency: string;
  price: string;
  interval: "month" | "year";
  trialDays: number;
  position: number;
  isPublic: boolean;
  isActive: boolean;
  maxSeats: string;
  maxAiReplies: string;
  maxAiTokens: string;
  maxSources: string;
  maxStorageMb: string;
};

export function PlanForm({ plan, isNew }: { plan: PlanValues; isNew: boolean }) {
  const [state, action] = useActionState(savePlanAction, null);
  const p = isNew ? "new" : plan.id;
  const limit = (name: keyof PlanValues, label: string) => (
    <Field
      id={`${p}-${name}`}
      label={label}
      hint="Empty = no limit"
      error={fieldError(state, name)}
    >
      <Input
        id={`${p}-${name}`}
        name={name}
        inputMode="numeric"
        defaultValue={String(plan[name])}
      />
    </Field>
  );
  return (
    <form action={action} className="space-y-3" data-testid={isNew ? "new-plan-form" : "plan-form"}>
      <FormMessage state={state} />
      {isNew ? (
        <Field id={`${p}-id`} label="Plan id (cannot change later)" error={fieldError(state, "id")}>
          <Input id={`${p}-id`} name="id" maxLength={32} placeholder="e.g. growth_2027" required />
        </Field>
      ) : (
        <input type="hidden" name="id" value={plan.id} />
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id={`${p}-name`} label="Name" error={fieldError(state, "name")}>
          <Input id={`${p}-name`} name="name" defaultValue={plan.name} maxLength={60} required />
        </Field>
        <Field id={`${p}-position`} label="Order">
          <Input
            id={`${p}-position`}
            name="position"
            type="number"
            min={0}
            max={1000}
            defaultValue={plan.position}
          />
        </Field>
      </div>
      <Field id={`${p}-description`} label="Description">
        <textarea
          id={`${p}-description`}
          name="description"
          rows={2}
          maxLength={300}
          defaultValue={plan.description}
          className={textarea}
        />
      </Field>
      <div className="grid gap-3 sm:grid-cols-4">
        <Field id={`${p}-price`} label="Price" error={fieldError(state, "price")}>
          <Input id={`${p}-price`} name="price" inputMode="decimal" defaultValue={plan.price} />
        </Field>
        <Field id={`${p}-currency`} label="Currency" error={fieldError(state, "currency")}>
          <Input
            id={`${p}-currency`}
            name="currency"
            maxLength={3}
            defaultValue={plan.currency}
            required
          />
        </Field>
        <Field id={`${p}-interval`} label="Every">
          <Select id={`${p}-interval`} name="interval" defaultValue={plan.interval}>
            <option value="month">Month</option>
            <option value="year">Year</option>
          </Select>
        </Field>
        <Field id={`${p}-trialDays`} label="Trial days">
          <Input
            id={`${p}-trialDays`}
            name="trialDays"
            type="number"
            min={0}
            max={90}
            defaultValue={plan.trialDays}
          />
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {limit("maxSeats", "Seats")}
        {limit("maxAiReplies", "AI replies / month")}
        {limit("maxAiTokens", "AI tokens / month")}
        {limit("maxSources", "Knowledge sources")}
        {limit("maxStorageMb", "Storage (MB)")}
      </div>
      <div className="flex flex-wrap gap-4 text-sm">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            name="isPublic"
            defaultChecked={plan.isPublic}
            className="size-4"
          />
          Shown to customers
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            name="isActive"
            defaultChecked={plan.isActive}
            className="size-4"
          />
          Available
        </label>
      </div>
      <SubmitButton size="sm" pendingText="Saving…">
        {isNew ? "Create plan" : "Save plan"}
      </SubmitButton>
    </form>
  );
}

export function PayloadViewer({ eventId }: { eventId: string }) {
  const [state, action] = useActionState(viewWebhookPayloadAction, null);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="eventId" value={eventId} />
      {state && !state.ok ? <FormMessage state={state} /> : null}
      {state?.ok && state.data ? (
        <pre
          className="max-h-96 overflow-auto rounded-md bg-muted p-3 text-xs"
          data-testid="webhook-payload"
        >
          {state.data}
        </pre>
      ) : (
        <SubmitButton variant="outline" size="sm" pendingText="Loading…">
          View payload (audited)
        </SubmitButton>
      )}
    </form>
  );
}
