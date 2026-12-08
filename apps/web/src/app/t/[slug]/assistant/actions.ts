"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import { runJobAndWait } from "@helixa/jobs";
import { authorizeTenantAction } from "@/lib/auth";
import { formString, validationFailure } from "@/lib/form";
import { metaEnv } from "@/lib/meta-env";
import { RATE_RULES, rateLimited } from "@/lib/rate-limit";
import { createClient } from "@/lib/supabase/server";

type State = ActionResult<never> | null;

const configSchema = z
  .object({
    enabled: z.boolean(),
    confirmEnable: z.boolean(),
    displayName: z.string().trim().min(1, "Enter a name.").max(60, "At most 60 characters."),
    tone: z.enum(["friendly", "professional", "casual", "concise"]),
    languageMode: z.enum(["match_customer", "fixed"]),
    fixedLanguage: z.enum(["en", "si", "singlish"]),
    businessDescription: z.string().trim().max(1500, "At most 1500 characters."),
    instructions: z.string().trim().max(2000, "At most 2000 characters."),
    weakContextAction: z.enum(["handover", "clarify"]),
    sendHandoverMessage: z.boolean(),
    handoverMessage: z.string().trim().max(500, "At most 500 characters."),
  })
  .superRefine((v, ctx) => {
    if (v.enabled && !v.confirmEnable) {
      ctx.addIssue({
        code: "custom",
        path: ["confirmEnable"],
        message: "Confirm that the assistant may reply to customers on its own.",
      });
    }
  });

export async function saveAssistantAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "assistant.manage");
  if (!auth.ok) return auth;
  const wasEnabled = formString(formData, "wasEnabled") === "true";
  const enabled = formData.get("enabled") === "on";
  const parsed = configSchema.safeParse({
    enabled,
    // Turning it on needs an explicit confirmation; staying on does not.
    confirmEnable: wasEnabled || formData.get("confirmEnable") === "on",
    displayName: formString(formData, "displayName"),
    tone: formString(formData, "tone"),
    languageMode: formString(formData, "languageMode"),
    fixedLanguage: formString(formData, "fixedLanguage") || "en",
    businessDescription: formString(formData, "businessDescription"),
    instructions: formString(formData, "instructions"),
    weakContextAction: formString(formData, "weakContextAction"),
    sendHandoverMessage: formData.get("sendHandoverMessage") === "on",
    handoverMessage: formString(formData, "handoverMessage"),
  });
  if (!parsed.success) return validationFailure(parsed.error);
  const v = parsed.data;

  const supabase = await createClient();
  const { error } = await supabase.rpc("update_assistant_configuration", {
    p_tenant: auth.ctx.tenant.id,
    p_enabled: v.enabled,
    p_display_name: v.displayName,
    p_tone: v.tone,
    p_reply_language_mode: v.languageMode,
    p_fixed_language: v.fixedLanguage,
    p_business_description: v.businessDescription,
    p_tenant_instructions: v.instructions,
    p_weak_context_action: v.weakContextAction,
    p_send_handover_message: v.sendHandoverMessage,
    // Empty means "use the default text in the reply language" (stored as null).
    p_handover_message: v.handoverMessage,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };
  revalidatePath(`/t/${auth.ctx.tenant.slug}/assistant`);
  return {
    ok: true,
    message:
      v.enabled && !wasEnabled
        ? "Saved. The assistant now replies to new customer messages."
        : v.enabled
          ? "Saved."
          : "Saved. The assistant is off: it will not reply to anyone.",
  };
}

const assistSchema = z.object({
  enabled: z.boolean(),
  idleMinutes: z.coerce
    .number({ message: "Enter a number of minutes." })
    .int("Enter whole minutes.")
    .min(1, "At least 1 minute.")
    .max(1440, "At most 1440 minutes (24 hours)."),
});

/** AI help after a handover: answer known questions while the team is not replying. */
export async function saveAssistAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "assistant.manage");
  if (!auth.ok) return auth;
  const parsed = assistSchema.safeParse({
    enabled: formData.get("assistEnabled") === "on",
    idleMinutes: formString(formData, "idleMinutes"),
  });
  if (!parsed.success) return validationFailure(parsed.error);
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_assistant_assist", {
    p_tenant: auth.ctx.tenant.id,
    p_enabled: parsed.data.enabled,
    p_idle_minutes: parsed.data.idleMinutes,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };
  revalidatePath(`/t/${auth.ctx.tenant.slug}/assistant`);
  return {
    ok: true,
    message: parsed.data.enabled
      ? `Saved. After a handover, the assistant answers known questions when your team has not replied for ${parsed.data.idleMinutes} minutes.`
      : "Saved. After a handover, the assistant stays silent.",
  };
}

/** What the worker returns for a test question (validated: it crossed Redis). */
const testResultSchema = z.object({
  mock: z.boolean(),
  model: z.string(),
  language: z.string(),
  detected: z.string(),
  decision: z.enum(["send", "handover"]),
  action: z.string().nullable(),
  reason: z.string().nullable(),
  reply: z.string().nullable(),
  flags: z.array(z.string()),
  passages: z.array(
    z.object({
      ref: z.string(),
      title: z.string().nullable(),
      similarity: z.number(),
      cited: z.boolean(),
      excerpt: z.string(),
    }),
  ),
  latencyMs: z.number(),
  error: z.string().nullable(),
});
export type TestResult = z.infer<typeof testResultSchema>;

const TEST_LIMIT_PER_10_MIN = 20;

export async function testAssistantAction(
  _prev: ActionResult<TestResult> | null,
  formData: FormData,
): Promise<ActionResult<TestResult>> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "knowledge.manage");
  if (!auth.ok) return auth;
  const question = formString(formData, "question").trim();
  if (!question) {
    return {
      ok: false,
      error: "Type a question.",
      fieldErrors: { question: ["Type a question."] },
    };
  }
  if (question.length > 1000) {
    return {
      ok: false,
      error: "At most 1000 characters.",
      fieldErrors: { question: ["Too long."] },
    };
  }

  const tooMany = await rateLimited([
    { rule: RATE_RULES.assistantTestTenant, id: auth.ctx.tenant.id },
  ]);
  if (tooMany) return { ok: false, error: tooMany };

  // Test questions cost real tokens: a simple per-user cap.
  const supabase = await createClient();
  const { count } = await supabase
    .from("ai_usage_records")
    .select("id", { count: "exact", head: true })
    .eq("tenant_id", auth.ctx.tenant.id)
    .eq("kind", "test")
    .eq("actor_user_id", auth.ctx.user.id)
    .gte("created_at", new Date(Date.now() - 10 * 60_000).toISOString());
  if ((count ?? 0) >= TEST_LIMIT_PER_10_MIN) {
    return { ok: false, error: "That's a lot of test questions. Try again in a few minutes." };
  }

  let raw: unknown;
  try {
    raw = await runJobAndWait(
      metaEnv().REDIS_URL,
      "ai.test",
      { tenantId: auth.ctx.tenant.id, userId: auth.ctx.user.id, question, requestId: randomUUID() },
      60_000,
    );
  } catch {
    return {
      ok: false,
      error:
        "The assistant could not be reached. Check that the worker is running, then try again.",
    };
  }
  const parsed = testResultSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "The assistant returned an unexpected result." };
  return { ok: true, data: parsed.data };
}
