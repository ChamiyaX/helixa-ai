"use client";

import { useActionState } from "react";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { FormMessage, SubmitButton, fieldError } from "@/components/shared";
import { disconnectAction, mockConnectAction, simulateWebhookAction } from "./actions";

export function MockConnectForm({ slug }: { slug: string }) {
  const [state, action] = useActionState(mockConnectAction, null);
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="slug" value={slug} />
      <FormMessage state={state} />
      <SubmitButton pendingText="Connecting…">Connect mock WhatsApp number</SubmitButton>
    </form>
  );
}

export function DisconnectForm({ slug }: { slug: string }) {
  const [state, action] = useActionState(disconnectAction, null);
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="slug" value={slug} />
      <FormMessage state={state} />
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="confirm" value="yes" className="mt-1 size-4" />
        <span>
          I understand Helixa AI will stop receiving and sending WhatsApp messages for this number.
          {fieldError(state, "confirm") ? (
            <span className="block text-destructive">{fieldError(state, "confirm")}</span>
          ) : null}
        </span>
      </label>
      <SubmitButton variant="destructive" pendingText="Disconnecting…">
        Disconnect WhatsApp
      </SubmitButton>
    </form>
  );
}

export function SimulateForm({ slug }: { slug: string }) {
  const [state, action] = useActionState(simulateWebhookAction, null);
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="slug" value={slug} />
      <FormMessage state={state} />
      <div className="grid gap-4 sm:grid-cols-3">
        <Field id="sim-kind" label="Message from">
          <Select id="sim-kind" name="kind" defaultValue="customer">
            <option value="customer">Customer</option>
            <option value="business_app">You, in the WhatsApp Business App</option>
          </Select>
        </Field>
        <Field id="sim-name" label="Customer name">
          <Input id="sim-name" name="name" defaultValue="Nimal Perera" maxLength={60} />
        </Field>
        <Field id="sim-phone" label="Customer number">
          <Input id="sim-phone" name="phone" defaultValue="94771234567" inputMode="numeric" />
        </Field>
      </div>
      <Field id="sim-text" label="Message">
        <Input
          id="sim-text"
          name="text"
          defaultValue="Hi! Do you deliver to Kandy?"
          maxLength={1000}
        />
      </Field>
      <SubmitButton variant="outline" pendingText="Sending…">
        Simulate incoming webhook
      </SubmitButton>
    </form>
  );
}
