"use client";

import { useActionState } from "react";
import { FormMessage, SubmitButton, fieldError } from "@/components/shared";
import { setCancellationAction } from "./actions";

export function CancellationForm({
  slug,
  cancel,
  isTrial,
}: {
  slug: string;
  /** true: offer to cancel; false: offer to undo a cancellation. */
  cancel: boolean;
  isTrial: boolean;
}) {
  const [state, action] = useActionState(setCancellationAction, null);
  return (
    <form action={action} className="space-y-2" data-testid="cancellation-form">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="cancel" value={String(cancel)} />
      <FormMessage state={state} />
      {cancel ? (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="confirm" value="yes" required className="mt-1 size-4" />
          <span>
            {isTrial
              ? "End the free trial now. AI replies and automation stop straight away."
              : "Cancel at the end of the current period. Until then everything keeps working."}
            {fieldError(state, "confirm") ? (
              <span className="block text-destructive">{fieldError(state, "confirm")![0]}</span>
            ) : null}
          </span>
        </label>
      ) : null}
      <SubmitButton variant={cancel ? "outline" : "default"} size="sm" pendingText="Saving…">
        {cancel ? (isTrial ? "End trial" : "Cancel subscription") : "Keep my subscription"}
      </SubmitButton>
    </form>
  );
}
