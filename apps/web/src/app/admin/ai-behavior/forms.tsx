"use client";

import { useActionState } from "react";
import { Field } from "@/components/ui/form-controls";
import { FormMessage, SubmitButton, fieldError } from "@/components/shared";
import { saveGlobalAiBehaviorAction } from "./actions";

export function GlobalAiBehaviorForm({
  instructions,
  version,
  canEdit,
}: {
  instructions: string;
  version: number;
  canEdit: boolean;
}) {
  const [state, action] = useActionState(saveGlobalAiBehaviorAction, null);
  return (
    <form action={action} className="space-y-3" data-testid="global-ai-form">
      <input type="hidden" name="version" value={version} />
      <FormMessage state={state} />
      <Field
        id="global-ai"
        label="Instructions for every business assistant"
        error={fieldError(state, "instructions")}
      >
        <textarea
          id="global-ai"
          name="instructions"
          rows={12}
          maxLength={4000}
          defaultValue={instructions}
          readOnly={!canEdit}
          placeholder="e.g. Always greet customers politely. Never discuss competitors. Keep replies under four short paragraphs."
          className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-accent"
        />
      </Field>
      {canEdit ? (
        <SubmitButton size="sm" pendingText="Saving…">
          Save Global AI Behavior
        </SubmitButton>
      ) : null}
    </form>
  );
}
