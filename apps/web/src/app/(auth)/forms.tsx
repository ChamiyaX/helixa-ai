"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { Check } from "lucide-react";
import { PasswordInput } from "@/components/password-input";
import { Field, Input } from "@/components/ui/form-controls";
import { FormMessage, SubmitButton, fieldError } from "@/components/shared";
import { forgotPasswordAction, resetPasswordAction, signInAction, signUpAction } from "./actions";

export function SignInForm({ next }: { next: string }) {
  const [state, action] = useActionState(signInAction, null);
  return (
    <form action={action} className="space-y-4" noValidate>
      <input type="hidden" name="next" value={next} />
      <FormMessage state={state} />
      <Field id="email" label="Email" error={fieldError(state, "email")}>
        <Input id="email" name="email" type="email" autoComplete="email" required />
      </Field>
      <Field id="password" label="Password" error={fieldError(state, "password")}>
        <PasswordInput id="password" name="password" autoComplete="current-password" required />
      </Field>
      <div className="flex justify-end">
        <Link href="/forgot-password" className="text-sm text-accent hover:underline">
          Forgot password?
        </Link>
      </div>
      <SubmitButton className="w-full" pendingText="Signing in…">
        Sign in
      </SubmitButton>
    </form>
  );
}

export function SignUpForm({ next }: { next: string }) {
  const [state, action] = useActionState(signUpAction, null);
  return (
    <form action={action} className="space-y-4" noValidate>
      <input type="hidden" name="next" value={next} />
      <FormMessage state={state} />
      <Field id="displayName" label="Your name" error={fieldError(state, "displayName")}>
        <Input id="displayName" name="displayName" autoComplete="name" required maxLength={80} />
      </Field>
      <Field id="email" label="Work email" error={fieldError(state, "email")}>
        <Input id="email" name="email" type="email" autoComplete="email" required />
      </Field>
      <Field id="password" label="Password" error={fieldError(state, "password")}>
        <PasswordInput
          id="password"
          name="password"
          autoComplete="new-password"
          required
          showRules
        />
      </Field>
      <SubmitButton className="w-full" pendingText="Creating account…">
        Create account
      </SubmitButton>
    </form>
  );
}

export function ForgotPasswordForm() {
  const [state, action] = useActionState(forgotPasswordAction, null);
  return (
    <form action={action} className="space-y-4" noValidate>
      <FormMessage state={state} />
      <Field id="email" label="Email" error={fieldError(state, "email")}>
        <Input id="email" name="email" type="email" autoComplete="email" required />
      </Field>
      <SubmitButton className="w-full" pendingText="Sending…">
        Send reset link
      </SubmitButton>
    </form>
  );
}

export function ResetPasswordForm() {
  const [state, action] = useActionState(resetPasswordAction, null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  return (
    <form action={action} className="space-y-4" noValidate>
      <FormMessage state={state} />
      <Field id="password" label="New password" error={fieldError(state, "password")}>
        <PasswordInput
          id="password"
          name="password"
          autoComplete="new-password"
          required
          showRules
          onValueChange={setPassword}
        />
      </Field>
      <Field id="confirm" label="Confirm new password" error={fieldError(state, "confirm")}>
        <PasswordInput
          id="confirm"
          name="confirm"
          autoComplete="new-password"
          required
          onValueChange={setConfirm}
        />
        {confirm ? (
          <p
            data-testid="password-match"
            aria-live="polite"
            className={
              confirm === password
                ? "flex items-center gap-1.5 text-xs text-success"
                : "text-xs text-muted-foreground"
            }
          >
            {confirm === password ? (
              <>
                <Check className="size-3.5" aria-hidden /> The passwords match
              </>
            ) : (
              "The passwords do not match yet"
            )}
          </p>
        ) : null}
      </Field>
      <SubmitButton className="w-full" pendingText="Saving…">
        Update password
      </SubmitButton>
    </form>
  );
}
