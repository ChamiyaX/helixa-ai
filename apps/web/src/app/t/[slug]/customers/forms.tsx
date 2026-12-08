"use client";

import { useActionState } from "react";
import { Field, Input } from "@/components/ui/form-controls";
import { fieldError, FormMessage, SubmitButton, submitKeepingValues } from "@/components/shared";
import { saveCustomerAction } from "./actions";

const textareaClass =
  "w-full rounded-md border border-border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-accent aria-invalid:border-destructive";

export function CustomerForm({
  slug,
  customer,
}: {
  slug: string;
  customer: { id: string; name: string; email: string | null; notes: string };
}) {
  const [state, action, pending] = useActionState(saveCustomerAction, null);
  return (
    <form onSubmit={submitKeepingValues(action)} className="space-y-4" data-testid="customer-form">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="customerId" value={customer.id} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="customer-name" label="Name" error={fieldError(state, "name")}>
          <Input
            id="customer-name"
            name="name"
            defaultValue={customer.name}
            maxLength={120}
            required
          />
        </Field>
        <Field id="customer-email" label="Email" error={fieldError(state, "email")}>
          <Input
            id="customer-email"
            name="email"
            type="email"
            defaultValue={customer.email ?? ""}
            maxLength={254}
          />
        </Field>
      </div>
      <Field
        id="customer-notes"
        label="Notes (only your team sees these)"
        error={fieldError(state, "notes")}
      >
        <textarea
          id="customer-notes"
          name="notes"
          rows={3}
          maxLength={2000}
          defaultValue={customer.notes}
          className={textareaClass}
        />
      </Field>
      <SubmitButton pendingText="Saving…" disabled={pending}>
        Save
      </SubmitButton>
      {state ? <FormMessage state={state} /> : null}
    </form>
  );
}
