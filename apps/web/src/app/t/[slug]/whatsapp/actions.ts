"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import { mockEchoWebhook, mockInboundWebhook, mockSignupIds } from "@helixa/meta/mock";
import { signBody } from "@helixa/meta/signature";
import { authorizeTenantAction } from "@/lib/auth";
import { appUrl } from "@/lib/env";
import { formString } from "@/lib/form";
import { jobs } from "@/lib/jobs";
import { metaEnv } from "@/lib/meta-env";
import { createClient } from "@/lib/supabase/server";

type State = ActionResult<never> | null;

const QUEUE_DOWN =
  "The background service is unavailable, so the connection could not be finished. Please try again in a minute.";

export type SignupLaunch = {
  state: string;
  appId: string;
  configId: string;
  embeddedSignupVersion: string;
  graphVersion: string;
};

/** Step 1 (real Meta): issue a single-use state and the public SDK settings. */
export async function startEmbeddedSignupAction(slug: string): Promise<ActionResult<SignupLaunch>> {
  const auth = await authorizeTenantAction(slug, "whatsapp.manage");
  if (!auth.ok) return auth;
  const env = metaEnv();
  if (env.META_USE_MOCK || !env.META_APP_ID || !env.META_EMBEDDED_SIGNUP_CONFIG_ID) {
    return { ok: false, error: "WhatsApp signup is not configured in this environment." };
  }
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("start_whatsapp_signup", {
    p_tenant: auth.ctx.tenant.id,
  });
  if (error || !data) return { ok: false, error: safeErrorMessage(error?.code) };
  return {
    ok: true,
    data: {
      state: data,
      appId: env.META_APP_ID,
      configId: env.META_EMBEDDED_SIGNUP_CONFIG_ID,
      embeddedSignupVersion: env.META_EMBEDDED_SIGNUP_VERSION,
      graphVersion: env.META_GRAPH_API_VERSION,
    },
  };
}

const metaId = z.string().regex(/^[0-9]{1,32}$/);
const completeSchema = z.object({
  slug: z.string(),
  state: z.string().regex(/^[0-9a-f]{64}$/),
  code: z.string().min(1).max(2048),
  phoneNumberId: metaId,
  accountId: metaId,
  businessId: metaId.optional(),
});

/**
 * Step 2 (real Meta): record the IDs the browser reported and hand the code to
 * the worker, which exchanges it and VERIFIES those IDs with Meta before the
 * connection can become active. Nothing from the browser is trusted as-is.
 */
export async function completeEmbeddedSignupAction(
  input: z.input<typeof completeSchema>,
): Promise<ActionResult<never>> {
  const parsed = completeSchema.safeParse(input);
  if (!parsed.success)
    return { ok: false, error: "WhatsApp returned incomplete signup details. Please try again." };
  const auth = await authorizeTenantAction(parsed.data.slug, "whatsapp.manage");
  if (!auth.ok) return auth;
  if (metaEnv().META_USE_MOCK)
    return { ok: false, error: "Real signup is disabled while the mock is on." };

  const supabase = await createClient();
  const { data: connectionId, error } = await supabase.rpc("begin_whatsapp_connection", {
    p_tenant: auth.ctx.tenant.id,
    p_state: parsed.data.state,
    p_business_id: parsed.data.businessId ?? "",
    p_messaging_account_id: parsed.data.accountId,
    p_phone_number_id: parsed.data.phoneNumberId,
    p_is_mock: false,
  });
  if (error || !connectionId) return { ok: false, error: safeErrorMessage(error?.code) };

  try {
    await jobs().add("connection.finalize", {
      tenantId: auth.ctx.tenant.id,
      connectionId,
      code: parsed.data.code,
    });
  } catch {
    return { ok: false, error: QUEUE_DOWN };
  }
  revalidatePath(`/t/${auth.ctx.tenant.slug}/whatsapp`);
  return { ok: true, message: "Finishing the connection with WhatsApp…" };
}

/** ⚠️ LOCAL MOCK: runs the same flow against the mock Graph API (development/tests only). */
export async function mockConnectAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "whatsapp.manage");
  if (!auth.ok) return auth;
  if (!metaEnv().META_USE_MOCK)
    return { ok: false, error: "The mock is disabled in this environment." };

  const supabase = await createClient();
  const { data: state, error: e1 } = await supabase.rpc("start_whatsapp_signup", {
    p_tenant: auth.ctx.tenant.id,
  });
  if (e1 || !state) return { ok: false, error: safeErrorMessage(e1?.code) };
  const ids = mockSignupIds();
  const { data: connectionId, error: e2 } = await supabase.rpc("begin_whatsapp_connection", {
    p_tenant: auth.ctx.tenant.id,
    p_state: state,
    p_business_id: ids.businessId,
    p_messaging_account_id: ids.accountId,
    p_phone_number_id: ids.phoneNumberId,
    p_is_mock: true,
  });
  if (e2 || !connectionId) return { ok: false, error: safeErrorMessage(e2?.code) };
  try {
    await jobs().add("connection.finalize", {
      tenantId: auth.ctx.tenant.id,
      connectionId,
      code: "mock-code-local",
    });
  } catch {
    return { ok: false, error: QUEUE_DOWN };
  }
  revalidatePath(`/t/${auth.ctx.tenant.slug}/whatsapp`);
  return { ok: true, message: "Mock connection started." };
}

export async function disconnectAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "whatsapp.manage");
  if (!auth.ok) return auth;
  if (formString(formData, "confirm") !== "yes") {
    return {
      ok: false,
      error: "Tick the box to confirm.",
      fieldErrors: { confirm: ["Please confirm."] },
    };
  }
  const supabase = await createClient();
  const { data: connectionId, error } = await supabase.rpc("disconnect_whatsapp", {
    p_tenant: auth.ctx.tenant.id,
  });
  if (error || !connectionId) return { ok: false, error: safeErrorMessage(error?.code) };
  try {
    await jobs().add("connection.disconnect", { tenantId: auth.ctx.tenant.id, connectionId });
  } catch {
    // The connection is already disconnected here; the sweeper destroys the token later.
  }
  revalidatePath(`/t/${auth.ctx.tenant.slug}`, "layout");
  return { ok: true, message: "WhatsApp disconnected." };
}

const simulateSchema = z.object({
  kind: z.enum(["customer", "business_app"]),
  name: z.string().trim().min(1).max(60),
  phone: z.string().regex(/^94[0-9]{9}$/, "Use a Sri Lankan number like 94771234567."),
  text: z.string().trim().min(1).max(1000),
});

/**
 * ⚠️ LOCAL MOCK: send a signed webhook to our own endpoint as if Meta had
 * delivered it, exercising signature verification, queueing and processing.
 */
export async function simulateWebhookAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "whatsapp.manage");
  if (!auth.ok) return auth;
  const env = metaEnv();
  if (!env.META_USE_MOCK)
    return { ok: false, error: "Simulation is only available with the local mock." };

  const parsed = simulateSchema.safeParse({
    kind: formString(formData, "kind") || "customer",
    name: formString(formData, "name"),
    phone: formString(formData, "phone"),
    text: formString(formData, "text"),
  });
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the simulated message." };
  }

  const supabase = await createClient();
  const { data: conn } = await supabase
    .from("whatsapp_connections")
    .select("messaging_account_id, phone_number_id, is_mock, status")
    .eq("tenant_id", auth.ctx.tenant.id)
    .eq("provider", "cloud_api")
    .neq("status", "disconnected")
    .maybeSingle();
  if (
    !conn?.is_mock ||
    conn.status === "onboarding" ||
    !conn.messaging_account_id ||
    !conn.phone_number_id
  ) {
    return { ok: false, error: "Connect the mock WhatsApp number first." };
  }

  const who = {
    waId: parsed.data.phone,
    bsuid: `LK.mock.${parsed.data.phone}`,
    name: parsed.data.name,
  };
  const ids = { accountId: conn.messaging_account_id, phoneNumberId: conn.phone_number_id };
  const payload =
    parsed.data.kind === "customer"
      ? mockInboundWebhook({ ...ids, from: who, text: parsed.data.text })
      : mockEchoWebhook({ ...ids, to: who, text: parsed.data.text });
  const body = JSON.stringify(payload);
  try {
    const res = await fetch(appUrl("/api/webhooks/meta"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Hub-Signature-256": signBody(body, env.META_APP_SECRET),
      },
      body,
      cache: "no-store",
    });
    if (!res.ok) return { ok: false, error: `The webhook endpoint answered ${res.status}.` };
  } catch {
    return { ok: false, error: "Could not reach the webhook endpoint." };
  }
  return { ok: true, message: "Simulated webhook delivered. It appears in the inbox in a moment." };
}
