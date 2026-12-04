"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import type { ActionResult } from "@helixa/core/errors";
import { emailSchema, passwordSchema, signInSchema, signUpSchema } from "@helixa/core/schemas";
import { safeRedirectPath } from "@helixa/core/redirect";
import { createClient } from "@/lib/supabase/server";
import { appUrl } from "@/lib/env";
import { formString, validationFailure } from "@/lib/form";

type State = ActionResult<never> | null;

export async function signUpAction(_prev: State, formData: FormData): Promise<State> {
  const parsed = signUpSchema.safeParse({
    displayName: formString(formData, "displayName"),
    email: formString(formData, "email"),
    password: formString(formData, "password"),
  });
  if (!parsed.success) return validationFailure(parsed.error);

  const next = safeRedirectPath(formString(formData, "next"));
  const supabase = await createClient();
  const { error } = await supabase.auth.signUp({
    email: parsed.data.email,
    password: parsed.data.password,
    options: {
      data: { display_name: parsed.data.displayName },
      emailRedirectTo: appUrl(next),
    },
  });

  if (error) {
    if (error.code === "weak_password") {
      return { ok: false, error: "That password is too weak. Choose a longer, less common one." };
    }
    if (error.status === 429) {
      return { ok: false, error: "Too many attempts. Please wait a few minutes and try again." };
    }
    console.error("signUp failed", { code: error.code, status: error.status });
    return { ok: false, error: "We could not create your account. Please try again." };
  }

  // Supabase does not reveal whether the email already exists (prevents enumeration).
  redirect("/check-email");
}

export async function signInAction(_prev: State, formData: FormData): Promise<State> {
  const parsed = signInSchema.safeParse({
    email: formString(formData, "email"),
    password: formString(formData, "password"),
  });
  if (!parsed.success) return validationFailure(parsed.error);

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword(parsed.data);

  if (error) {
    if (error.code === "email_not_confirmed") {
      return { ok: false, error: "Please confirm your email address first. Check your inbox." };
    }
    if (error.status === 429) {
      return { ok: false, error: "Too many attempts. Please wait a few minutes and try again." };
    }
    return { ok: false, error: "Incorrect email or password." };
  }

  redirect(safeRedirectPath(formString(formData, "next")));
}

export async function forgotPasswordAction(_prev: State, formData: FormData): Promise<State> {
  const parsed = z
    .object({ email: emailSchema })
    .safeParse({ email: formString(formData, "email") });
  if (!parsed.success) return validationFailure(parsed.error);

  const supabase = await createClient();
  const { error } = await supabase.auth.resetPasswordForEmail(parsed.data.email, {
    redirectTo: appUrl("/reset-password"),
  });
  if (error && error.status === 429) {
    return { ok: false, error: "Too many requests. Please wait a few minutes and try again." };
  }
  // Same response whether or not the account exists.
  return {
    ok: true,
    message: "If an account exists for that email, a password reset link is on its way.",
  };
}

export async function resetPasswordAction(_prev: State, formData: FormData): Promise<State> {
  const parsed = z
    .object({ password: passwordSchema, confirm: z.string() })
    .refine((v) => v.password === v.confirm, {
      message: "Passwords do not match.",
      path: ["confirm"],
    })
    .safeParse({
      password: formString(formData, "password"),
      confirm: formString(formData, "confirm"),
    });
  if (!parsed.success) return validationFailure(parsed.error);

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Your reset link has expired. Please request a new one." };

  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
  if (error) {
    if (error.code === "same_password") {
      return { ok: false, error: "Choose a password different from your current one." };
    }
    if (error.code === "weak_password") {
      return { ok: false, error: "That password is too weak. Choose a longer, less common one." };
    }
    return { ok: false, error: "We could not update your password. Please request a new link." };
  }
  redirect("/workspaces");
}
