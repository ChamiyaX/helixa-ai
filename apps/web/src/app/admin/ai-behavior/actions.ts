"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  behaviorConfigSchema,
  DEFAULT_BEHAVIOR,
  instructionInputSchema,
} from "@helixa/ai/behavior";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import { runJobAndWait } from "@helixa/jobs";
import { formString, validationFailure } from "@/lib/form";
import { metaEnv } from "@/lib/meta-env";
import { authorizePlatformAction } from "@/lib/platform";
import { RATE_RULES, rateLimited } from "@/lib/rate-limit";
import { createClient } from "@/lib/supabase/server";

type State = ActionResult<never> | null;

/*
 * Global AI Behavior: every change is made by a platform admin (checked here
 * and again in SQL: app.require_platform_admin, aal2), against the version the
 * admin loaded (two admins never silently overwrite each other), and is
 * audited and versioned in the database. Nothing is stored per business; the
 * worker picks the new version up on its next reply (no restart).
 */

const APPLIED = "Saved. Every business assistant uses it from its next reply.";
const version = z.coerce.number().int().min(1);

function done(message: string): State {
  revalidatePath("/admin/ai-behavior", "layout");
  return { ok: true, message };
}

/** Save the settings (all sections at once; an incomplete or invalid configuration is never saved). */
export async function saveBehaviorAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizePlatformAction();
  if (!auth.ok) return auth;
  let raw: unknown;
  try {
    raw = JSON.parse(formString(formData, "config"));
  } catch {
    return { ok: false, error: "The settings could not be read. Reload the page and try again." };
  }
  const parsed = behaviorConfigSchema.safeParse(raw);
  const v = version.safeParse(formString(formData, "version"));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      ok: false,
      error: `Not saved: ${issue?.path.join(" → ") || "settings"}: ${issue?.message ?? "invalid"}.`,
    };
  }
  if (!v.success) return { ok: false, error: "Reload the page and try again." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_ai_behavior_save", {
    p_config: parsed.data,
    p_version: v.data,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };
  return done(APPLIED);
}

/** Reset the settings to the platform defaults (custom instructions are kept). */
export async function resetBehaviorAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizePlatformAction();
  if (!auth.ok) return auth;
  const v = version.safeParse(formString(formData, "version"));
  if (!v.success) return { ok: false, error: "Reload the page and try again." };
  if (formString(formData, "confirm") !== "reset") {
    return { ok: false, error: "Confirm the reset first." };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_ai_behavior_save", {
    p_config: DEFAULT_BEHAVIOR,
    p_version: v.data,
    p_reset: true,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };
  return done("Settings reset to the platform defaults. Custom instructions were kept.");
}

/** Add (no id) or edit a custom instruction. */
export async function saveInstructionAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizePlatformAction();
  if (!auth.ok) return auth;
  const parsed = instructionInputSchema.safeParse({
    title: formString(formData, "title"),
    description: formString(formData, "description"),
    category: formString(formData, "category"),
    priority: formString(formData, "priority"),
    enabled: formData.get("enabled") === "on",
  });
  if (!parsed.success) return validationFailure(parsed.error);
  const v = version.safeParse(formString(formData, "version"));
  if (!v.success) return { ok: false, error: "Reload the page and try again." };
  const id = z.string().uuid().safeParse(formString(formData, "id"));
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_ai_instruction_save", {
    p_id: (id.success ? id.data : null) as unknown as string,
    p_data: parsed.data,
    p_version: v.data,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };
  return done(
    id.success ? "Instruction updated." : "Instruction added. It applies to every business.",
  );
}

const target = z.object({ id: z.string().uuid(), version });

export async function setInstructionEnabledAction(
  _prev: State,
  formData: FormData,
): Promise<State> {
  const auth = await authorizePlatformAction();
  if (!auth.ok) return auth;
  const parsed = target.safeParse({
    id: formString(formData, "id"),
    version: formString(formData, "version"),
  });
  if (!parsed.success) return { ok: false, error: "Reload the page and try again." };
  const enabled = formString(formData, "enabled") === "true";
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_ai_instruction_set_enabled", {
    p_id: parsed.data.id,
    p_enabled: enabled,
    p_version: parsed.data.version,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };
  return done(enabled ? "Instruction enabled." : "Instruction disabled. It is no longer applied.");
}

export async function deleteInstructionAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizePlatformAction();
  if (!auth.ok) return auth;
  const parsed = target.safeParse({
    id: formString(formData, "id"),
    version: formString(formData, "version"),
  });
  if (!parsed.success) return { ok: false, error: "Reload the page and try again." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_ai_instruction_delete", {
    p_id: parsed.data.id,
    p_version: parsed.data.version,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };
  return done("Instruction deleted.");
}

/** Make an earlier version active again (as a new version; history is never rewritten). */
export async function restoreVersionAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizePlatformAction();
  if (!auth.ok) return auth;
  const parsed = z.object({ target: version, version }).safeParse({
    target: formString(formData, "target"),
    version: formString(formData, "version"),
  });
  if (!parsed.success) return { ok: false, error: "Reload the page and try again." };
  if (formString(formData, "confirm") !== String(parsed.data.target)) {
    return { ok: false, error: `Type ${parsed.data.target} to confirm the restore.` };
  }
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_ai_behavior_restore", {
    p_target: parsed.data.target,
    p_version: parsed.data.version,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };
  return done(
    `Version ${parsed.data.target} restored as version ${data}. It applies from the next reply.`,
  );
}

const previewInput = z.object({
  message: z.string().trim().min(1, "Type a message.").max(1000, "At most 1000 characters."),
  scenario: z.enum(["normal", "photo_offer", "after_answer"]),
});
const previewOutput = z.object({
  language: z.string(),
  detected: z.string(),
  steps: z.array(z.string()),
  decision: z.enum(["send", "handover"]),
  reply: z.string().nullable(),
  photos: z.array(z.string()),
  photoOffer: z.array(z.string()),
  consent: z.string().nullable(),
  trigger: z.string().nullable(),
  handoverReason: z.string().nullable(),
  flags: z.array(z.string()),
  modelCalled: z.boolean(),
  model: z.string().nullable(),
  mock: z.boolean(),
  applied: z.object({
    version: z.number(),
    valid: z.boolean(),
    settings: z.array(z.object({ section: z.string(), text: z.string() })),
    instructions: z.array(
      z.object({ title: z.string(), category: z.string(), priority: z.number() }),
    ),
  }),
  error: z.string().nullable(),
});
export type PreviewData = z.infer<typeof previewOutput>;

/**
 * Preview the active Global AI Behavior (spec §12). Safe mode: the worker runs
 * the real reply pipeline on a sample business and only returns the decision.
 * No customer is messaged, no order is created, nothing is stored.
 */
export async function previewBehaviorAction(
  _prev: ActionResult<PreviewData> | null,
  formData: FormData,
): Promise<ActionResult<PreviewData>> {
  const auth = await authorizePlatformAction();
  if (!auth.ok) return auth;
  const parsed = previewInput.safeParse({
    message: formString(formData, "message"),
    scenario: formString(formData, "scenario") || "normal",
  });
  if (!parsed.success) return validationFailure(parsed.error);
  const tooMany = await rateLimited([{ rule: RATE_RULES.behaviorPreviewUser, id: auth.userId }]);
  if (tooMany) return { ok: false, error: tooMany };
  let raw: unknown;
  try {
    raw = await runJobAndWait(
      metaEnv().REDIS_URL,
      "ai.preview",
      { userId: auth.userId, ...parsed.data, requestId: randomUUID() },
      60_000,
    );
  } catch {
    return {
      ok: false,
      error: "The AI worker could not be reached. Check that it is running, then try again.",
    };
  }
  const out = previewOutput.safeParse(raw);
  if (!out.success) return { ok: false, error: "The preview returned an unexpected result." };
  return { ok: true, data: out.data };
}
