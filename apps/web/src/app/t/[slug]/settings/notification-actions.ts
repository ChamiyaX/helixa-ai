"use server";

/**
 * Personal WhatsApp notifications (owner and admin). Every change goes through
 * a database function that checks the role again; the verification code is
 * created in the database and only ever leaves in the WhatsApp message.
 */
import { revalidatePath } from "next/cache";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import { toE164 } from "@helixa/core/notifications";
import { uuidSchema } from "@helixa/core/schemas";
import { authorizeTenantAction } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formString } from "@/lib/form";
import { jobs } from "@/lib/jobs";

type State = ActionResult<never> | null;

/** Hand the notification to the WhatsApp service now; the sweeper covers a lost job. */
async function deliver(tenantId: string, notificationId: string, attempt = 0) {
  try {
    await jobs().add("baileys.notify", { tenantId, notificationId, attempt });
  } catch {
    // Picked up by the worker's sweeper within a minute or two.
  }
}

const done = (slug: string) => revalidatePath(`/t/${slug}/settings`);

export async function setNotificationNumberAction(
  _prev: State,
  formData: FormData,
): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "settings.manage");
  if (!auth.ok) return auth;
  const phone = toE164(formString(formData, "callingCode"), formString(formData, "number"));
  if (!phone) {
    const message = "Enter a valid mobile number, for example 77 123 4567.";
    return { ok: false, error: message, fieldErrors: { number: [message] } };
  }
  const supabase = await createClient();
  const { data: id, error } = await supabase.rpc("set_owner_notification_number", {
    p_tenant: auth.ctx.tenant.id,
    p_phone: phone,
    p_consent: formData.get("consent") === "on",
  });
  if (error || !id) {
    const message = safeErrorMessage(error?.code);
    if (error?.code === "HX047")
      return { ok: false, error: message, fieldErrors: { consent: [message] } };
    if (error?.code === "HX046" || error?.code === "22023") {
      const text = error.code === "22023" ? "That number is not valid." : message;
      return { ok: false, error: text, fieldErrors: { number: [text] } };
    }
    return { ok: false, error: message };
  }
  await deliver(auth.ctx.tenant.id, id);
  done(auth.ctx.tenant.slug);
  return {
    ok: true,
    message: "We sent a 6-digit code to that number on WhatsApp. Enter it below.",
  };
}

export async function resendNotificationCodeAction(
  _prev: State,
  formData: FormData,
): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "settings.manage");
  if (!auth.ok) return auth;
  const supabase = await createClient();
  const { data: row } = await supabase
    .from("owner_notification_settings")
    .select("phone_e164, verified_at, consent_at")
    .eq("tenant_id", auth.ctx.tenant.id)
    .maybeSingle();
  if (!row?.phone_e164 || row.verified_at || !row.consent_at) {
    return { ok: false, error: "Enter the number again to get a new code." };
  }
  const { data: id, error } = await supabase.rpc("set_owner_notification_number", {
    p_tenant: auth.ctx.tenant.id,
    p_phone: row.phone_e164,
    p_consent: true,
  });
  if (error || !id) return { ok: false, error: safeErrorMessage(error?.code) };
  await deliver(auth.ctx.tenant.id, id);
  done(auth.ctx.tenant.slug);
  return { ok: true, message: "A new code is on its way. The old code no longer works." };
}

export async function verifyNotificationNumberAction(
  _prev: State,
  formData: FormData,
): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "settings.manage");
  if (!auth.ok) return auth;
  const code = formString(formData, "code").replace(/\s+/g, "");
  if (!/^[0-9]{6}$/.test(code)) {
    const message = "Enter the 6-digit code from the WhatsApp message.";
    return { ok: false, error: message, fieldErrors: { code: [message] } };
  }
  const supabase = await createClient();
  const { data: ok, error } = await supabase.rpc("verify_owner_notification_number", {
    p_tenant: auth.ctx.tenant.id,
    p_code: code,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };
  done(auth.ctx.tenant.slug);
  if (!ok) {
    const message = "That code is not correct or has expired. Check it, or send a new code.";
    return { ok: false, error: message, fieldErrors: { code: [message] } };
  }
  return { ok: true, message: "Number verified. Notifications are on." };
}

export async function removeNotificationNumberAction(
  _prev: State,
  formData: FormData,
): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "settings.manage");
  if (!auth.ok) return auth;
  const supabase = await createClient();
  const { error } = await supabase.rpc("remove_owner_notification_number", {
    p_tenant: auth.ctx.tenant.id,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };
  done(auth.ctx.tenant.slug);
  return { ok: true, message: "Number removed. No more notifications will be sent to it." };
}

export async function saveNotificationSettingsAction(
  _prev: State,
  formData: FormData,
): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "settings.manage");
  if (!auth.ok) return auth;
  const on = (name: string) => formData.get(name) === "on";
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_owner_notification_settings", {
    p_tenant: auth.ctx.tenant.id,
    p_enabled: on("enabled"),
    p_human_handover: on("humanHandover"),
    p_customer_details: on("customerDetails"),
    p_conversation_summary: on("conversationSummary"),
    p_last_customer_message: on("lastCustomerMessage"),
    p_urgent: on("urgent"),
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };
  const orders = await supabase.rpc("save_owner_order_notification_settings", {
    p_tenant: auth.ctx.tenant.id,
    p_new_orders: on("newOrders"),
    p_status_changes: on("orderStatus"),
  });
  if (orders.error) return { ok: false, error: safeErrorMessage(orders.error.code) };
  done(auth.ctx.tenant.slug);
  return {
    ok: true,
    message: on("enabled") ? "Saved. Notifications are on." : "Saved. Notifications are off.",
  };
}

export async function sendTestNotificationAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "settings.manage");
  if (!auth.ok) return auth;
  const supabase = await createClient();
  const { data: id, error } = await supabase.rpc("send_owner_test_notification", {
    p_tenant: auth.ctx.tenant.id,
  });
  if (error || !id) return { ok: false, error: safeErrorMessage(error?.code) };
  await deliver(auth.ctx.tenant.id, id);
  done(auth.ctx.tenant.slug);
  return {
    ok: true,
    message:
      "Test message queued. It should arrive on WhatsApp within a minute; the result shows in the history below.",
  };
}

export async function retryNotificationAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "settings.manage");
  if (!auth.ok) return auth;
  const notification = uuidSchema.safeParse(formString(formData, "notificationId"));
  if (!notification.success) return { ok: false, error: "Notification not found." };
  const supabase = await createClient();
  const { data: id, error } = await supabase.rpc("retry_owner_notification", {
    p_tenant: auth.ctx.tenant.id,
    p_notification: notification.data,
  });
  if (error || !id) return { ok: false, error: safeErrorMessage(error?.code) };
  const { data: row } = await supabase
    .from("owner_notifications")
    .select("attempt_count")
    .eq("id", id)
    .maybeSingle();
  await deliver(auth.ctx.tenant.id, id, row?.attempt_count ?? 1);
  done(auth.ctx.tenant.slug);
  return { ok: true, message: "Sending again." };
}
