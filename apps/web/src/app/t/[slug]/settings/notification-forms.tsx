"use client";

import { useActionState } from "react";
import { CALLING_CODES } from "@helixa/core/notifications";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { FormMessage, SubmitButton, fieldError } from "@/components/shared";
import {
  removeNotificationNumberAction,
  resendNotificationCodeAction,
  retryNotificationAction,
  saveNotificationSettingsAction,
  sendTestNotificationAction,
  setNotificationNumberAction,
  verifyNotificationNumberAction,
} from "./notification-actions";

const CHECKBOX = "mt-1 size-4 accent-[var(--color-primary)]";

export function NotificationNumberForm({ slug, changing }: { slug: string; changing?: boolean }) {
  const [state, action] = useActionState(setNotificationNumberAction, null);
  return (
    <form action={action} className="space-y-4" noValidate data-testid="notify-number-form">
      <input type="hidden" name="slug" value={slug} />
      <FormMessage state={state} />
      <div className="grid gap-4 sm:grid-cols-[220px_1fr]">
        <Field id="ntf-cc" label="Country">
          <Select id="ntf-cc" name="callingCode" defaultValue="94">
            {CALLING_CODES.map((c) => (
              <option key={c.code} value={c.code}>
                {c.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          id="ntf-number"
          label="Personal WhatsApp number"
          hint="Your own mobile number, not the business number. For another country, type it with + and the country code."
          error={fieldError(state, "number")}
        >
          <Input
            id="ntf-number"
            name="number"
            type="tel"
            inputMode="tel"
            autoComplete="off"
            placeholder="77 123 4567"
            maxLength={24}
            required
          />
        </Field>
      </div>
      <div className="flex items-start gap-3 rounded-lg border border-border p-4">
        <input id="ntf-consent" name="consent" type="checkbox" className={CHECKBOX} />
        <label htmlFor="ntf-consent" className="text-sm">
          <span className="font-medium">
            I agree that Helixa AI sends notifications to this number
          </span>
          <span className="mt-0.5 block text-muted-foreground">
            They can include a customer&apos;s name, WhatsApp number and last message. You choose
            what is included below, and you can remove the number at any time.
          </span>
          {fieldError(state, "consent") ? (
            <span className="mt-1 block text-destructive">{fieldError(state, "consent")![0]}</span>
          ) : null}
        </label>
      </div>
      <SubmitButton pendingText="Sending code…">
        {changing ? "Change number and send code" : "Send verification code"}
      </SubmitButton>
    </form>
  );
}

export function VerifyNumberForm({ slug }: { slug: string }) {
  const [state, action] = useActionState(verifyNotificationNumberAction, null);
  const [resent, resend] = useActionState(resendNotificationCodeAction, null);
  return (
    <div className="space-y-3" data-testid="notify-verify">
      <form action={action} className="space-y-3" noValidate>
        <input type="hidden" name="slug" value={slug} />
        <FormMessage state={state} />
        <Field
          id="ntf-code"
          label="Verification code"
          hint="The 6-digit code we sent to that number on WhatsApp. It expires after 15 minutes."
          error={fieldError(state, "code")}
        >
          <Input
            id="ntf-code"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={8}
            className="max-w-40 tracking-widest"
            required
          />
        </Field>
        <SubmitButton pendingText="Checking…">Verify number</SubmitButton>
      </form>
      <form action={resend} className="space-y-2">
        <input type="hidden" name="slug" value={slug} />
        <FormMessage state={resent} />
        <SubmitButton variant="outline" size="sm" pendingText="Sending…">
          Send a new code
        </SubmitButton>
      </form>
    </div>
  );
}

export type NotificationPrefs = {
  enabled: boolean;
  humanHandover: boolean;
  customerDetails: boolean;
  conversationSummary: boolean;
  lastCustomerMessage: boolean;
  urgent: boolean;
  newOrders: boolean;
  orderStatus: boolean;
};

function Toggle({
  id,
  name,
  label,
  hint,
  checked,
  disabled,
}: {
  id: string;
  name?: string;
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-start gap-3">
      <input
        id={id}
        name={name}
        type="checkbox"
        defaultChecked={checked}
        disabled={disabled}
        className={CHECKBOX}
      />
      <label htmlFor={id} className={`text-sm ${disabled ? "text-muted-foreground" : ""}`}>
        <span className="font-medium">{label}</span>
        {hint ? <span className="mt-0.5 block text-muted-foreground">{hint}</span> : null}
      </label>
    </div>
  );
}

export function NotificationPrefsForm({ slug, prefs }: { slug: string; prefs: NotificationPrefs }) {
  const [state, action] = useActionState(saveNotificationSettingsAction, null);
  return (
    <form action={action} className="space-y-4" data-testid="notify-prefs-form">
      <input type="hidden" name="slug" value={slug} />
      <FormMessage state={state} />
      <div className="rounded-lg border border-border p-4">
        <Toggle
          id="ntf-enabled"
          name="enabled"
          label="Send notifications to my personal WhatsApp"
          hint="Turn this off to pause all notifications without removing the number."
          checked={prefs.enabled}
        />
      </div>
      <fieldset className="space-y-3">
        <legend className="mb-2 text-sm font-medium">Notify me when</legend>
        <Toggle
          id="ntf-handover"
          name="humanHandover"
          label="A conversation is handed to a person"
          hint="The assistant could not answer, the customer asked for a person, or a keyword rule sent it to the team."
          checked={prefs.humanHandover}
        />
        <Toggle
          id="ntf-urgent"
          name="urgent"
          label="Mark complaints and sensitive topics as urgent"
          hint="Complaints, payments, refunds and personal data problems are sent as “Urgent handover”, even if the option above is off."
          checked={prefs.urgent}
        />
        <Toggle
          id="ntf-orders"
          name="newOrders"
          label="A new order is placed"
          hint="Sent with the items, total and delivery details of the order."
          checked={prefs.newOrders}
        />
        <Toggle
          id="ntf-order-status"
          name="orderStatus"
          label="An order's status changes"
          hint="Confirmed, shipped, delivered or cancelled."
          checked={prefs.orderStatus}
        />
      </fieldset>
      <fieldset className="space-y-3">
        <legend className="mb-2 text-sm font-medium">Include in the message</legend>
        <Toggle
          id="ntf-details"
          name="customerDetails"
          label="Customer name and WhatsApp number"
          checked={prefs.customerDetails}
        />
        <Toggle
          id="ntf-last"
          name="lastCustomerMessage"
          label="The customer's last message"
          checked={prefs.lastCustomerMessage}
        />
        <Toggle
          id="ntf-summary"
          name="conversationSummary"
          label="The assistant's short summary"
          hint="One or two sentences on what the customer wants, when the assistant wrote one."
          checked={prefs.conversationSummary}
        />
      </fieldset>
      <SubmitButton pendingText="Saving…">Save notification settings</SubmitButton>
    </form>
  );
}

export function TestNotificationForm({ slug }: { slug: string }) {
  const [state, action] = useActionState(sendTestNotificationAction, null);
  return (
    <form action={action} className="space-y-2" data-testid="notify-test-form">
      <input type="hidden" name="slug" value={slug} />
      <FormMessage state={state} />
      <SubmitButton variant="outline" pendingText="Sending…">
        Send a test notification
      </SubmitButton>
    </form>
  );
}

export function RemoveNumberForm({ slug }: { slug: string }) {
  const [state, action] = useActionState(removeNotificationNumberAction, null);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="slug" value={slug} />
      <FormMessage state={state} />
      <SubmitButton variant="outline" size="sm" pendingText="Removing…">
        Remove number
      </SubmitButton>
    </form>
  );
}

export function RetryNotificationForm({ slug, id }: { slug: string; id: string }) {
  const [state, action] = useActionState(retryNotificationAction, null);
  return (
    <form action={action}>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="notificationId" value={id} />
      {state && !state.ok ? <p className="mb-1 text-xs text-destructive">{state.error}</p> : null}
      <SubmitButton variant="outline" size="sm" pendingText="Sending…">
        Retry
      </SubmitButton>
    </form>
  );
}
