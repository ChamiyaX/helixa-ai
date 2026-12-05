"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { keywordRuleSchema, leadFieldsSchema } from "@helixa/core/automation";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import { closuresSchema, WEEKDAYS, weeklyHoursSchema } from "@helixa/core/hours";
import { uuidSchema } from "@helixa/core/schemas";
import { authorizeTenantAction } from "@/lib/auth";
import { formString, validationFailure } from "@/lib/form";
import { jobs } from "@/lib/jobs";
import { createClient } from "@/lib/supabase/server";

type State = ActionResult<never> | null;
const fail = (code: string | undefined): State => ({ ok: false, error: safeErrorMessage(code) });

const settingsSchema = z
  .object({
    enabled: z.boolean(),
    welcomeEnabled: z.boolean(),
    welcomeMessage: z.string().trim().max(1000, "At most 1000 characters."),
    outOfHoursEnabled: z.boolean(),
    outOfHoursMessage: z.string().trim().max(1000, "At most 1000 characters."),
    aiActiveWhen: z.enum(["always", "outside_hours", "business_hours"]),
    hours: weeklyHoursSchema,
    closures: closuresSchema,
    followupsEnabled: z.boolean(),
  })
  .superRefine((v, ctx) => {
    if (v.welcomeEnabled && !v.welcomeMessage) {
      ctx.addIssue({
        code: "custom",
        path: ["welcomeMessage"],
        message: "Write the welcome message.",
      });
    }
    if (v.outOfHoursEnabled && !v.outOfHoursMessage) {
      ctx.addIssue({
        code: "custom",
        path: ["outOfHoursMessage"],
        message: "Write the out-of-hours message.",
      });
    }
  });

/** One opening range per day from the form ("Closed" ticked = no range). */
function hoursFrom(formData: FormData) {
  return Object.fromEntries(
    WEEKDAYS.map((d) => [
      d,
      formData.get(`closed_${d}`) === "on"
        ? []
        : [[formString(formData, `open_${d}`), formString(formData, `close_${d}`)]],
    ]),
  );
}

export async function saveAutomationAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "automation.manage");
  if (!auth.ok) return auth;
  const parsed = settingsSchema.safeParse({
    enabled: formData.get("enabled") === "on",
    welcomeEnabled: formData.get("welcomeEnabled") === "on",
    welcomeMessage: formString(formData, "welcomeMessage"),
    outOfHoursEnabled: formData.get("outOfHoursEnabled") === "on",
    outOfHoursMessage: formString(formData, "outOfHoursMessage"),
    aiActiveWhen: formString(formData, "aiActiveWhen"),
    hours: hoursFrom(formData),
    closures: formString(formData, "closures")
      .split(/[\s,]+/)
      .filter(Boolean),
    followupsEnabled: formData.get("followupsEnabled") === "on",
  });
  if (!parsed.success) {
    const failure = validationFailure(parsed.error);
    // Day-level errors arrive under "hours"; closures under "closures".
    return failure;
  }
  const v = parsed.data;
  const supabase = await createClient();
  const { error } = await supabase.rpc("update_automation_settings", {
    p_tenant: auth.ctx.tenant.id,
    p_enabled: v.enabled,
    p_welcome_enabled: v.welcomeEnabled,
    p_welcome_message: v.welcomeMessage,
    p_out_of_hours_enabled: v.outOfHoursEnabled,
    p_out_of_hours_message: v.outOfHoursMessage,
    p_ai_active_when: v.aiActiveWhen,
    p_business_hours: v.hours,
    p_closures: v.closures,
    p_followups_enabled: v.followupsEnabled,
  });
  if (error) return fail(error.code);
  revalidatePath(`/t/${auth.ctx.tenant.slug}/automation`);
  return {
    ok: true,
    message: v.enabled
      ? "Saved. Automation is on."
      : "Saved. Automation is off (STOP is still honoured).",
  };
}

export async function saveLeadCaptureAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "automation.manage");
  if (!auth.ok) return auth;
  let rawFields: unknown;
  try {
    rawFields = JSON.parse(formString(formData, "fields") || "[]");
  } catch {
    return { ok: false, error: "Please check the questions." };
  }
  const parsed = z
    .object({
      enabled: z.boolean(),
      fields: leadFieldsSchema,
      intro: z.string().trim().max(500, "At most 500 characters."),
      done: z.string().trim().max(500, "At most 500 characters."),
      askConsent: z.boolean(),
    })
    .superRefine((v, ctx) => {
      if (v.enabled && v.fields.length === 0) {
        ctx.addIssue({ code: "custom", path: ["fields"], message: "Add at least one question." });
      }
    })
    .safeParse({
      enabled: formData.get("enabled") === "on",
      fields: rawFields,
      intro: formString(formData, "intro"),
      done: formString(formData, "done"),
      askConsent: formData.get("askConsent") === "on",
    });
  if (!parsed.success) return validationFailure(parsed.error);
  const v = parsed.data;
  const supabase = await createClient();
  const { error } = await supabase.rpc("update_lead_capture", {
    p_tenant: auth.ctx.tenant.id,
    p_enabled: v.enabled,
    p_fields: v.fields,
    p_intro: v.intro,
    p_done_message: v.done,
    p_ask_consent: v.askConsent,
  });
  if (error) return fail(error.code);
  revalidatePath(`/t/${auth.ctx.tenant.slug}/automation`);
  return { ok: true, message: "Lead questions saved." };
}

export async function saveRuleAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "automation.manage");
  if (!auth.ok) return auth;
  const rawId = formString(formData, "ruleId");
  const id = rawId ? uuidSchema.safeParse(rawId) : null;
  if (id && !id.success) return { ok: false, error: "Rule not found." };
  const parsed = keywordRuleSchema.safeParse({
    name: formString(formData, "name"),
    keywords: formString(formData, "keywords")
      .split(",")
      .map((k) => k.trim())
      .filter(Boolean),
    action: formString(formData, "action"),
    reply: formString(formData, "reply"),
    enabled: formData.get("enabled") === "on",
  });
  if (!parsed.success) return validationFailure(parsed.error);
  const position = Math.max(0, Math.min(1000, Number(formString(formData, "position")) || 0));
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_keyword_rule", {
    p_tenant: auth.ctx.tenant.id,
    // null (not undefined: it must be sent) means "create"; the generated type says string.
    p_id: (id?.data ?? null) as string,
    p_name: parsed.data.name,
    p_keywords: parsed.data.keywords,
    p_action: parsed.data.action,
    p_reply: parsed.data.reply,
    p_enabled: parsed.data.enabled,
    p_position: position,
  });
  if (error) return fail(error.code);
  revalidatePath(`/t/${auth.ctx.tenant.slug}/automation`);
  return { ok: true, message: id ? "Rule saved." : "Rule added." };
}

export async function deleteRuleAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "automation.manage");
  if (!auth.ok) return auth;
  const id = uuidSchema.safeParse(formString(formData, "ruleId"));
  if (!id.success) return { ok: false, error: "Rule not found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("delete_keyword_rule", { p_rule: id.data });
  if (error) return fail(error.code);
  revalidatePath(`/t/${auth.ctx.tenant.slug}/automation`);
  return { ok: true, message: "Rule deleted." };
}

export async function syncTemplatesAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "automation.manage");
  if (!auth.ok) return auth;
  const supabase = await createClient();
  const { data: conn } = await supabase
    .from("whatsapp_connections")
    .select("id")
    .eq("tenant_id", auth.ctx.tenant.id)
    .eq("status", "connected")
    .maybeSingle();
  if (!conn) return fail("HX014");
  try {
    await jobs().add("templates.sync", {
      tenantId: auth.ctx.tenant.id,
      connectionId: conn.id,
      requestId: randomUUID(),
    });
  } catch {
    return { ok: false, error: "The background worker could not be reached. Try again shortly." };
  }
  return { ok: true, message: "Syncing templates from WhatsApp. Refresh in a moment." };
}
