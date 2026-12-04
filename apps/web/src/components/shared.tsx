"use client";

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
