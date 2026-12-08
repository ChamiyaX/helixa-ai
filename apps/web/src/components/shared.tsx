"use client";

import { startTransition, type FormEvent } from "react";
import { useFormStatus } from "react-dom";
import type { ActionResult } from "@helixa/core/errors";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";

export function SubmitButton({
  children,
  pendingText,
  ...props
}: ButtonProps & { pendingText?: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending || props.disabled} aria-busy={pending} {...props}>
      {pending ? (pendingText ?? "Please wait…") : children}
    </Button>
  );
}

/**
 * Submit a form to a server action without React clearing what was typed.
 * (A plain `action={…}` form is reset after every submit, so one wrong field
 * would wipe a long form.) Use with useActionState's `pending` for the button.
 */
export function submitKeepingValues(action: (formData: FormData) => void) {
  return (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(() => action(formData));
  };
}

export function FormMessage({ state }: { state: ActionResult<unknown> | null }) {
  if (!state) return null;
  if (state.ok) return state.message ? <Alert variant="success">{state.message}</Alert> : null;
  return <Alert variant="error">{state.error}</Alert>;
}

export function fieldError(
  state: ActionResult<unknown> | null,
  field: string,
): string[] | undefined {
  return state && !state.ok ? state.fieldErrors?.[field] : undefined;
}
