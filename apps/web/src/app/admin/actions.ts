"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { parseMoney } from "@helixa/billing";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import { zonedInstant } from "@helixa/core/hours";
import { uuidSchema } from "@helixa/core/schemas";
import { formString, validationFailure } from "@/lib/form";
import { authorizePlatformAction } from "@/lib/platform";
import { createClient } from "@/lib/supabase/server";

type State = ActionResult<never> | null;

/** Dates typed in the admin area are Sri Lanka dates (the operator's time zone). */
const PLATFORM_TZ = "Asia/Colombo";
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date.");
const startOfDay = (d: string) => zonedInstant(PLATFORM_TZ, d, 0).toISOString();
const endOfDay = (d: string) => zonedInstant(PLATFORM_TZ, d, 1439).toISOString();
const reasonSchema = z.string().trim().min(5, "Give a reason (5+ characters).").max(300);
const currencySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, "Use a 3-letter currency code.");

function fail(error: { code?: string; message?: string }): State {
  return { ok: false, error: safeErrorMessage(error.code) };
}

const tenantPath = (id: string) => `/admin/tenants/${id}`;

export async function setTenantStatusAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizePlatformAction();
  if (!auth.ok) return auth;
  const parsed = z
    .object({ tenantId: uuidSchema, status: z.enum(["active", "suspended"]), reason: reasonSchema })
    .safeParse({
      tenantId: formString(formData, "tenantId"),
      status: formString(formData, "status"),
      reason: formString(formData, "reason"),
    });
  if (!parsed.success) return validationFailure(parsed.error);
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_set_tenant_status", {
    p_tenant: parsed.data.tenantId,
    p_status: parsed.data.status,
    p_reason: parsed.data.reason,
  });
  if (error) return fail(error);
  revalidatePath(tenantPath(parsed.data.tenantId));
  revalidatePath("/admin/businesses", "layout");
  return {
    ok: true,
    message: parsed.data.status === "suspended" ? "Workspace suspended." : "Workspace reactivated.",
  };
}

export async function updateSubscriptionAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizePlatformAction();
  if (!auth.ok) return auth;
  const parsed = z
    .object({
      tenantId: uuidSchema,
      plan: z.string().regex(/^[a-z0-9_]{2,32}$/, "Pick a plan."),
      status: z.enum(["trialing", "active", "past_due", "canceled", "expired"]),
      trialEnds: dateSchema.or(z.literal("")),
      periodEnd: dateSchema.or(z.literal("")),
      cancelAtPeriodEnd: z.boolean(),
      reason: reasonSchema,
    })
    .superRefine((v, ctx) => {
      if (v.status === "trialing" && !v.trialEnds) {
        ctx.addIssue({
          code: "custom",
          path: ["trialEnds"],
          message: "A trial needs an end date.",
        });
      }
    })
    .safeParse({
      tenantId: formString(formData, "tenantId"),
      plan: formString(formData, "plan"),
      status: formString(formData, "status"),
      trialEnds: formString(formData, "trialEnds"),
      periodEnd: formString(formData, "periodEnd"),
      cancelAtPeriodEnd: formData.get("cancelAtPeriodEnd") === "on",
      reason: formString(formData, "reason"),
    });
  if (!parsed.success) return validationFailure(parsed.error);
  const v = parsed.data;
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_update_subscription", {
    p_tenant: v.tenantId,
    p_plan: v.plan,
    p_status: v.status,
    // null clears the date (sent explicitly; the generated type says string).
    p_trial_ends_at: (v.trialEnds ? endOfDay(v.trialEnds) : null) as string,
    p_current_period_end: (v.periodEnd ? endOfDay(v.periodEnd) : null) as string,
    p_cancel_at_period_end: v.cancelAtPeriodEnd,
    p_reason: v.reason,
  });
  if (error) return fail(error);
  revalidatePath(tenantPath(v.tenantId));
  return { ok: true, message: "Subscription updated." };
}

export async function createInvoiceAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizePlatformAction();
  if (!auth.ok) return auth;
  const parsed = z
    .object({
      tenantId: uuidSchema,
      plan: z
        .string()
        .regex(/^[a-z0-9_]{2,32}$/)
        .or(z.literal("")),
      currency: currencySchema,
      amount: z.string().min(1, "Enter the amount."),
      description: z.string().trim().min(2, "Describe the invoice.").max(300),
      periodStart: dateSchema,
      periodEnd: dateSchema,
      dueDate: dateSchema,
    })
    .safeParse({
      tenantId: formString(formData, "tenantId"),
      plan: formString(formData, "plan"),
      currency: formString(formData, "currency"),
      amount: formString(formData, "amount"),
      description: formString(formData, "description"),
      periodStart: formString(formData, "periodStart"),
      periodEnd: formString(formData, "periodEnd"),
      dueDate: formString(formData, "dueDate"),
    });
  if (!parsed.success) return validationFailure(parsed.error);
  const v = parsed.data;
  const amount = parseMoney(v.amount, v.currency);
  if (!amount)
    return {
      ok: false,
      error: "Check the amount.",
      fieldErrors: { amount: ["Enter an amount like 5000 or 5,000.00."] },
    };
  if (v.periodEnd <= v.periodStart) {
    return {
      ok: false,
      error: "Check the dates.",
      fieldErrors: { periodEnd: ["The period must end after it starts."] },
    };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_create_invoice", {
    p_tenant: v.tenantId,
    p_plan: (v.plan || null) as string,
    p_amount_minor: amount,
    p_currency: v.currency,
    p_description: v.description,
    p_period_start: startOfDay(v.periodStart),
    p_period_end: endOfDay(v.periodEnd),
    p_due_at: endOfDay(v.dueDate),
  });
  if (error) return fail(error);
  revalidatePath(tenantPath(v.tenantId));
  return { ok: true, message: "Invoice issued." };
}

export async function voidInvoiceAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizePlatformAction();
  if (!auth.ok) return auth;
  const parsed = z
    .object({ tenantId: uuidSchema, invoiceId: uuidSchema, reason: reasonSchema })
    .safeParse({
      tenantId: formString(formData, "tenantId"),
      invoiceId: formString(formData, "invoiceId"),
      reason: formString(formData, "reason"),
    });
  if (!parsed.success) return validationFailure(parsed.error);
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_void_invoice", {
    p_invoice: parsed.data.invoiceId,
    p_reason: parsed.data.reason,
  });
  if (error) return fail(error);
  revalidatePath(tenantPath(parsed.data.tenantId));
  return { ok: true, message: "Invoice voided." };
}

const PAYMENT_RESULTS: Record<string, ActionResult<never>> = {
  applied: { ok: true, message: "Payment recorded. The invoice is paid." },
  duplicate: { ok: true, message: "This payment was already recorded." },
  amount_mismatch: {
    ok: false,
    error:
      "The amount or currency does not match the invoice. The payment was logged but the invoice is still open.",
  },
  invoice_not_open: { ok: false, error: "This invoice is not open. The payment was logged only." },
};

export async function recordPaymentAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizePlatformAction();
  if (!auth.ok) return auth;
  const parsed = z
    .object({
      tenantId: uuidSchema,
      invoiceId: uuidSchema,
      currency: currencySchema,
      amount: z.string().min(1, "Enter the amount received."),
      reference: z.string().trim().min(3, "Enter the bank or receipt reference.").max(200),
      note: z.string().trim().max(500),
      requestKey: z.string().min(8).max(100),
      confirm: z.literal("yes", { error: "Confirm that the money has arrived." }),
    })
    .safeParse({
      tenantId: formString(formData, "tenantId"),
      invoiceId: formString(formData, "invoiceId"),
      currency: formString(formData, "currency"),
      amount: formString(formData, "amount"),
      reference: formString(formData, "reference"),
      note: formString(formData, "note"),
      requestKey: formString(formData, "requestKey"),
      confirm: formString(formData, "confirm"),
    });
  if (!parsed.success) return validationFailure(parsed.error);
  const v = parsed.data;
  const amount = parseMoney(v.amount, v.currency);
  if (!amount)
    return {
      ok: false,
      error: "Check the amount.",
      fieldErrors: { amount: ["Enter an amount like 5000 or 5,000.00."] },
    };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_record_manual_payment", {
    p_invoice: v.invoiceId,
    p_amount_minor: amount,
    p_currency: v.currency,
    p_reference: v.reference,
    p_note: v.note,
    p_request_key: v.requestKey,
  });
  if (error) return fail(error);
  revalidatePath(tenantPath(v.tenantId));
  return PAYMENT_RESULTS[data as string] ?? { ok: false, error: "Unexpected result." };
}

export async function grantSupportAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizePlatformAction();
  if (!auth.ok) return auth;
  const parsed = z
    .object({
      tenantId: uuidSchema,
      grantee: uuidSchema,
      reason: z.string().trim().min(10, "Describe why access is needed (10+ characters).").max(300),
      hours: z.coerce.number().int().min(1).max(72),
    })
    .safeParse({
      tenantId: formString(formData, "tenantId"),
      grantee: formString(formData, "grantee"),
      reason: formString(formData, "reason"),
      hours: formString(formData, "hours"),
    });
  if (!parsed.success) return validationFailure(parsed.error);
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_grant_support_access", {
    p_tenant: parsed.data.tenantId,
    p_admin_user: parsed.data.grantee,
    p_reason: parsed.data.reason,
    p_hours: parsed.data.hours,
  });
  if (error) return fail(error);
  revalidatePath(tenantPath(parsed.data.tenantId));
  return { ok: true, message: `Support access granted for ${parsed.data.hours} hours.` };
}

export async function revokeSupportAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizePlatformAction();
  if (!auth.ok) return auth;
  const tenantId = uuidSchema.safeParse(formString(formData, "tenantId"));
  const grantId = uuidSchema.safeParse(formString(formData, "grantId"));
  if (!tenantId.success || !grantId.success) return { ok: false, error: "Not found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_revoke_support_access", { p_grant: grantId.data });
  if (error) return fail(error);
  revalidatePath(tenantPath(tenantId.data));
  return { ok: true, message: "Access revoked." };
}

const limitSchema = z
  .string()
  .trim()
  .transform((s) => (s === "" ? null : Number(s)))
  .refine(
    (n) => n === null || (Number.isInteger(n) && n >= 0),
    "A whole number, or empty for no limit.",
  );

export async function savePlanAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizePlatformAction();
  if (!auth.ok) return auth;
  const parsed = z
    .object({
      id: z.string().regex(/^[a-z0-9_]{2,32}$/, "Lowercase letters, numbers and _ (2–32)."),
      name: z.string().trim().min(2, "Name the plan.").max(60),
      description: z.string().trim().max(300),
      currency: currencySchema,
      price: z.string(),
      interval: z.enum(["month", "year"]),
      trialDays: z.coerce.number().int().min(0).max(90),
      position: z.coerce.number().int().min(0).max(1000),
      isPublic: z.boolean(),
      isActive: z.boolean(),
      maxSeats: limitSchema,
      maxAiReplies: limitSchema,
      maxAiTokens: limitSchema,
      maxSources: limitSchema,
      maxStorageMb: limitSchema,
    })
    .safeParse({
      id: formString(formData, "id"),
      name: formString(formData, "name"),
      description: formString(formData, "description"),
      currency: formString(formData, "currency"),
      price: formString(formData, "price"),
      interval: formString(formData, "interval"),
      trialDays: formString(formData, "trialDays") || "0",
      position: formString(formData, "position") || "0",
      isPublic: formData.get("isPublic") === "on",
      isActive: formData.get("isActive") === "on",
      maxSeats: formString(formData, "maxSeats"),
      maxAiReplies: formString(formData, "maxAiReplies"),
      maxAiTokens: formString(formData, "maxAiTokens"),
      maxSources: formString(formData, "maxSources"),
      maxStorageMb: formString(formData, "maxStorageMb"),
    });
  if (!parsed.success) return validationFailure(parsed.error);
  const v = parsed.data;
  const price =
    v.price.trim() === "" || v.price.trim() === "0" ? 0 : parseMoney(v.price, v.currency);
  if (price === null)
    return {
      ok: false,
      error: "Check the price.",
      fieldErrors: { price: ["Enter a price like 5000 or 5,000.00."] },
    };
  if (v.maxSeats === 0)
    return {
      ok: false,
      error: "Check the limits.",
      fieldErrors: { maxSeats: ["At least 1 seat."] },
    };
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_save_plan", {
    p_id: v.id,
    p_name: v.name,
    p_description: v.description,
    p_price_minor: price,
    p_currency: v.currency,
    p_billing_interval: v.interval,
    p_trial_days: v.trialDays,
    p_is_public: v.isPublic,
    p_is_active: v.isActive,
    p_position: v.position,
    // null = no plan limit (sent explicitly; the generated types say number).
    p_max_seats: v.maxSeats as number,
    p_max_ai_replies_month: v.maxAiReplies as number,
    p_max_ai_tokens_month: v.maxAiTokens as number,
    p_max_knowledge_sources: v.maxSources as number,
    p_max_storage_mb: v.maxStorageMb as number,
  });
  if (error)
    return error.code === "23514" ? { ok: false, error: "A value is out of range." } : fail(error);
  revalidatePath("/admin/plans");
  return { ok: true, message: "Plan saved." };
}

const SECRET_KEY = /token|secret|password|signature|authorization|api[_-]?key/i;

/** Replace values under secret-looking keys (payloads should hold none; defence in depth). */
function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        SECRET_KEY.test(k) ? "[redacted]" : redactSecrets(v),
      ]),
    );
  }
  return value;
}

/** View one webhook payload: needs a support grant for its workspace; audited in the database. */
export async function viewWebhookPayloadAction(
  _prev: ActionResult<string> | null,
  formData: FormData,
): Promise<ActionResult<string> | null> {
  const auth = await authorizePlatformAction(false);
  if (!auth.ok) return auth;
  const eventId = uuidSchema.safeParse(formString(formData, "eventId"));
  if (!eventId.success) return { ok: false, error: "Not found." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_webhook_event_payload", {
    p_event: eventId.data,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };
  return { ok: true, data: JSON.stringify(redactSecrets(data), null, 2) };
}

export async function deleteTenantAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizePlatformAction();
  if (!auth.ok) return auth;
  const parsed = z
    .object({
      tenantId: uuidSchema,
      confirm: z.string().trim().min(1, "Type the workspace address to confirm."),
      reason: reasonSchema,
      when: z.enum(["grace", "now"]),
    })
    .safeParse({
      tenantId: formString(formData, "tenantId"),
      confirm: formString(formData, "confirm"),
      reason: formString(formData, "reason"),
      when: formString(formData, "when"),
    });
  if (!parsed.success) return validationFailure(parsed.error);
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_delete_workspace", {
    p_tenant: parsed.data.tenantId,
    p_confirm: parsed.data.confirm,
    p_reason: parsed.data.reason,
    p_immediate: parsed.data.when === "now",
  });
  if (error) return fail(error);
  revalidatePath(tenantPath(parsed.data.tenantId));
  revalidatePath("/admin/businesses", "layout");
  revalidatePath("/admin/tenants");
  return {
    ok: true,
    message:
      parsed.data.when === "now"
        ? "The workspace is suspended and will be deleted permanently within the hour."
        : "The workspace is suspended and will be deleted in 14 days unless the deletion is canceled.",
  };
}

export async function cancelTenantDeletionAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizePlatformAction();
  if (!auth.ok) return auth;
  const tenantId = uuidSchema.safeParse(formString(formData, "tenantId"));
  if (!tenantId.success) return { ok: false, error: "Not found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("cancel_workspace_deletion", { p_tenant: tenantId.data });
  if (error) return fail(error);
  revalidatePath(tenantPath(tenantId.data));
  revalidatePath("/admin/businesses", "layout");
  revalidatePath("/admin/tenants");
  return { ok: true, message: "Deletion canceled. The workspace has its earlier status again." };
}
