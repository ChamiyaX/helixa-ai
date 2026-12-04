"use client";

import { useActionState } from "react";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { FormMessage, SubmitButton, fieldError } from "@/components/shared";
import { updateProfileAction } from "./actions";

export function ProfileForm({ displayName, locale }: { displayName: string; locale: string }) {
  const [state, action] = useActionState(updateProfileAction, null);
  return (
    <form action={action} className="space-y-5" noValidate>
      <FormMessage state={state} />
      <Field id="displayName" label="Display name" error={fieldError(state, "displayName")}>
        <Input
          id="displayName"
          name="displayName"
          defaultValue={displayName}
          autoComplete="name"
          maxLength={80}
          required
        />
      </Field>
      <Field
        id="locale"
        label="Interface language"
        hint="Sinhala interface translations are being added gradually."
        error={fieldError(state, "locale")}
      >
        <Select id="locale" name="locale" defaultValue={locale}>
          <option value="en">English</option>
          <option value="si">සිංහල (Sinhala)</option>
        </Select>
      </Field>
      <SubmitButton pendingText="Saving…">Save profile</SubmitButton>
    </form>
  );
}
