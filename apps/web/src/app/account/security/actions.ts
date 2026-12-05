"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import type { ActionResult } from "@helixa/core/errors";
import { safeRedirectPath } from "@helixa/core/redirect";
import { getAssurance, getUser } from "@/lib/auth";
import { formString } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";
import { RATE_RULES, blockedNow, recordFailure } from "@/lib/rate-limit";

type Enrollment = { factorId: string; qrCode: string; secret: string };
type EnrollState = ActionResult<Enrollment> | null;
type State = ActionResult<never> | null;

const codeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, "Enter the 6-digit code from your app.");

/** Start setting up an authenticator app (TOTP). Removes earlier unfinished attempts. */
export async function startEnrollmentAction(): Promise<EnrollState> {
  const user = await getUser();
  if (!user) return { ok: false, error: "Your session has expired. Please sign in again." };
  if ((await getAssurance())?.needsStepUp) {
    return { ok: false, error: "Enter a code from your current authenticator first." };
  }
  const supabase = await createClient();
  for (const f of user.factors ?? []) {
    if (f.status === "unverified") await supabase.auth.mfa.unenroll({ factorId: f.id });
  }
  const { data, error } = await supabase.auth.mfa.enroll({
    factorType: "totp",
    friendlyName: `Authenticator ${new Date().toISOString().slice(0, 16)}`,
  });
  if (error || !data) return { ok: false, error: "Could not start setup. Please try again." };
  return {
    ok: true,
    data: { factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret },
  };
}

/** Finish setup with a code from the app. The session becomes two-step verified. */
export async function verifyEnrollmentAction(_prev: State, formData: FormData): Promise<State> {
  const user = await getUser();
  if (!user) return { ok: false, error: "Your session has expired. Please sign in again." };
  const code = codeSchema.safeParse(formString(formData, "code"));
  if (!code.success)
    return {
      ok: false,
      error: code.error.issues[0]!.message,
      fieldErrors: { code: [code.error.issues[0]!.message] },
    };
  const factorId = z.uuid().safeParse(formString(formData, "factorId"));
  if (!factorId.success) return { ok: false, error: "Start the setup again." };
  const limit = [{ rule: RATE_RULES.mfaUser, id: user.id }];
  const blocked = await blockedNow(limit);
  if (blocked) return { ok: false, error: blocked };
  const supabase = await createClient();
  const { error } = await supabase.auth.mfa.challengeAndVerify({
    factorId: factorId.data,
    code: code.data,
  });
  if (error) {
    await recordFailure(limit);
    return {
      ok: false,
      error: "That code did not work. Check the time on your phone and try again.",
    };
  }
  revalidatePath("/", "layout");
  const next = formString(formData, "next");
  if (next) redirect(safeRedirectPath(next, "/account/security"));
  return { ok: true, message: "Two-step verification is on." };
}

/** Remove an authenticator (needs a two-step verified session). */
export async function removeFactorAction(_prev: State, formData: FormData): Promise<State> {
  const user = await getUser();
  if (!user) return { ok: false, error: "Your session has expired. Please sign in again." };
  if ((await getAssurance())?.current !== "aal2") {
    return { ok: false, error: "Enter a code from your authenticator first." };
  }
  const factorId = z.uuid().safeParse(formString(formData, "factorId"));
  if (!factorId.success || !(user.factors ?? []).some((f) => f.id === factorId.data)) {
    return { ok: false, error: "Authenticator not found." };
  }
  const supabase = await createClient();
  const { error } = await supabase.auth.mfa.unenroll({ factorId: factorId.data });
  if (error) return { ok: false, error: "Could not remove it. Please try again." };
  revalidatePath("/", "layout");
  return { ok: true, message: "Authenticator removed." };
}

/** Sign-in step two: a code from the authenticator. */
export async function mfaChallengeAction(_prev: State, formData: FormData): Promise<State> {
  const user = await getUser();
  if (!user) return { ok: false, error: "Your session has expired. Please sign in again." };
  const code = codeSchema.safeParse(formString(formData, "code"));
  if (!code.success)
    return {
      ok: false,
      error: code.error.issues[0]!.message,
      fieldErrors: { code: [code.error.issues[0]!.message] },
    };
  const factor = (user.factors ?? []).find(
    (f) => f.status === "verified" && f.factor_type === "totp",
  );
  if (!factor) return { ok: false, error: "No authenticator is set up for this account." };
  const limit = [{ rule: RATE_RULES.mfaUser, id: user.id }];
  const blocked = await blockedNow(limit);
  if (blocked) return { ok: false, error: blocked };
  const supabase = await createClient();
  const { error } = await supabase.auth.mfa.challengeAndVerify({
    factorId: factor.id,
    code: code.data,
  });
  if (error) {
    await recordFailure(limit);
    return {
      ok: false,
      error: "That code did not work. Check the time on your phone and try again.",
    };
  }
  revalidatePath("/", "layout");
  redirect(safeRedirectPath(formString(formData, "next")));
}
