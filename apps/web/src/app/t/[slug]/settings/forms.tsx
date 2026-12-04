"use client";

import { useActionState } from "react";
import { LANGUAGES, LANGUAGE_LABELS, type Language } from "@helixa/core/schemas";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { FormMessage, SubmitButton, fieldError } from "@/components/shared";
import { transferOwnershipAction, updateSettingsAction } from "./actions";

export type SettingsValues = {
  name: string;
  timezone: string;
  defaultLanguage: Language;
  echoHandover: boolean;
};

export function SettingsForm({
  slug,
  values,
  timezones,
}: {
  slug: string;
  values: SettingsValues;
  timezones: string[];
}) {
  const [state, action] = useActionState(updateSettingsAction, null);

  return (
    <form action={action} className="space-y-5" noValidate>
      <input type="hidden" name="slug" value={slug} />
      <FormMessage state={state} />
      <Field id="name" label="Workspace name" error={fieldError(state, "name")}>
        <Input id="name" name="name" defaultValue={values.name} required maxLength={80} />
      </Field>
      <div className="grid gap-5 sm:grid-cols-2">
        <Field
          id="timezone"
          label="Time zone"
          hint="Used for business hours and reports."
          error={fieldError(state, "timezone")}
        >
          <Select id="timezone" name="timezone" defaultValue={values.timezone}>
            {timezones.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          id="defaultLanguage"
          label="Default customer language"
          hint="Used when a customer's language cannot be detected."
          error={fieldError(state, "defaultLanguage")}
        >
          <Select id="defaultLanguage" name="defaultLanguage" defaultValue={values.defaultLanguage}>
            {LANGUAGES.map((l) => (
              <option key={l} value={l}>
                {LANGUAGE_LABELS[l]}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="flex items-start gap-3 rounded-lg border border-border p-4">
        <input
          id="echoHandover"
          name="echoHandover"
          type="checkbox"
          defaultChecked={values.echoHandover}
          className="mt-1 size-4 accent-[var(--color-primary)]"
        />
        <label htmlFor="echoHandover" className="text-sm">
          <span className="font-medium">
            Pause the AI when we reply from the WhatsApp Business App
          </span>
          <span className="mt-0.5 block text-muted-foreground">
            Recommended. If someone on your team answers from the phone app, the conversation is
            handed to a human so the AI does not reply over them. (Takes effect once WhatsApp is
            connected.)
          </span>
        </label>
      </div>
      <SubmitButton pendingText="Saving…">Save settings</SubmitButton>
    </form>
  );
}

export function TransferOwnershipForm({
  slug,
  members,
}: {
  slug: string;
  members: { id: string; label: string }[];
}) {
  const [state, action] = useActionState(transferOwnershipAction, null);
  if (members.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        Invite another member first. Ownership can only be transferred to an existing member.
      </p>
    );
  }
  return (
    <form action={action} className="space-y-4" noValidate>
      <input type="hidden" name="slug" value={slug} />
      <FormMessage state={state} />
      <Field id="newOwner" label="New owner" error={fieldError(state, "newOwner")}>
        <Select id="newOwner" name="newOwner" defaultValue="">
          <option value="" disabled>
            Choose a member…
          </option>
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </Select>
      </Field>
      <Field
        id="confirm"
        label={`Type ${slug} to confirm`}
        hint="You will become an admin. This cannot be undone by you."
        error={fieldError(state, "confirm")}
      >
        <Input id="confirm" name="confirm" autoComplete="off" />
      </Field>
      <SubmitButton variant="destructive" pendingText="Transferring…">
        Transfer ownership
      </SubmitButton>
    </form>
  );
}
