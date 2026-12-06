"use server";

/**
 * Optional, EXPERIMENTAL WhatsApp Web (Baileys) link. Separate from the
 * Official Cloud API actions in ./actions.ts, which this file never touches.
 * Owners/admins only (whatsapp.manage); the database enforces the same rules.
 */
import { revalidatePath } from "next/cache";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import { readQr, withRedis, type QrMatrix } from "@helixa/jobs/baileys-qr";
import { authorizeTenantAction } from "@/lib/auth";
import { baileysEnv } from "@/lib/baileys-env";
import { formString } from "@/lib/form";
import { jobs } from "@/lib/jobs";
import { metaEnv } from "@/lib/meta-env";
import { createClient } from "@/lib/supabase/server";
import { BAILEYS_DISCLOSURES } from "./baileys-disclosure";

type State = ActionResult<never> | null;

const SERVICE_DOWN =
  "The WhatsApp Web service is unavailable right now. Please try again in a minute.";

export async function startBaileysAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "whatsapp.manage");
  if (!auth.ok) return auth;
  const env = baileysEnv();
  if (!env.WHATSAPP_BAILEYS_ENABLED) return { ok: false, error: safeErrorMessage("HX038") };

  const version = env.WHATSAPP_BAILEYS_DISCLOSURE_VERSION;
  if (!BAILEYS_DISCLOSURES[version]) return { ok: false, error: safeErrorMessage("HX038") };
  // The notice the owner read must be the one in force now.
  if (formString(formData, "disclosure_version") !== version) {
    return { ok: false, error: "The notice was updated. Please read it again before continuing." };
  }
  // One combined statement (newer notices) confirms both; older notices tick each.
  const combined = BAILEYS_DISCLOSURES[version]!.agreement !== undefined;
  const agreed = formString(formData, "agree") === "yes";
  const ownership = combined ? agreed : formString(formData, "ownership") === "yes";
  const risk = combined ? agreed : formString(formData, "risk") === "yes";
  if (!ownership || !risk) {
    return {
      ok: false,
      error: combined ? "Tick the box to continue." : safeErrorMessage("HX039"),
      fieldErrors: combined
        ? { agree: ["Required."] }
        : {
            ...(ownership ? {} : { ownership: ["Required."] }),
            ...(risk ? {} : { risk: ["Required."] }),
          },
    };
  }

  const supabase = await createClient();
  const { data: connectionId, error } = await supabase.rpc("start_baileys_connection", {
    p_tenant: auth.ctx.tenant.id,
    p_disclosure_version: version,
    p_ownership_confirmed: ownership,
    p_risk_acknowledged: risk,
  });
  if (error || !connectionId) return { ok: false, error: safeErrorMessage(error?.code) };

  if (env.WHATSAPP_BAILEYS_AUTOMATION_DEFAULT) {
    await supabase.rpc("set_baileys_automation", { p_tenant: auth.ctx.tenant.id, p_enabled: true });
  }
  try {
    await jobs().add("baileys.start", { tenantId: auth.ctx.tenant.id, connectionId });
  } catch {
    // The service also picks up new links on its own within a minute.
    return { ok: false, error: SERVICE_DOWN };
  }
  revalidatePath(`/t/${auth.ctx.tenant.slug}/whatsapp`);
  return { ok: true, message: "Preparing the QR code…" };
}

export type BaileysStatus = {
  state: string | null;
  reason: string | null;
  phone: string | null;
  automation: boolean;
  /** Only while linking; held in memory by the page, never stored. */
  qr: QrMatrix | null;
};

/** Polled by the panel while linking. Returns the QR only to owners/admins. */
export async function baileysStatusAction(slug: string): Promise<ActionResult<BaileysStatus>> {
  const auth = await authorizeTenantAction(slug, "whatsapp.manage");
  if (!auth.ok) return auth;
  const supabase = await createClient();
  const { data: row } = await supabase
    .from("whatsapp_connections")
    .select("id, baileys_state, status_reason, baileys_phone, automation_enabled")
    .eq("tenant_id", auth.ctx.tenant.id)
    .eq("provider", "baileys")
    .neq("status", "disconnected")
    .maybeSingle();
  if (!row) {
    return {
      ok: true,
      data: { state: null, reason: null, phone: null, automation: false, qr: null },
    };
  }
  let qr: QrMatrix | null = null;
  if (row.baileys_state === "qr_ready") {
    qr = await withRedis(metaEnv().REDIS_URL, (r) => readQr(r, row.id)).catch(() => null);
  }
  return {
    ok: true,
    data: {
      state: row.baileys_state,
      reason: row.status_reason,
      phone: row.baileys_phone,
      automation: row.automation_enabled,
      qr,
    },
  };
}

export async function disconnectBaileysAction(_prev: State, formData: FormData): Promise<State> {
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
  const { data: connectionId, error } = await supabase.rpc("disconnect_baileys", {
    p_tenant: auth.ctx.tenant.id,
  });
  if (error || !connectionId) return { ok: false, error: safeErrorMessage(error?.code) };
  try {
    await jobs().add("baileys.stop", { tenantId: auth.ctx.tenant.id, connectionId });
  } catch {
    // Secrets are already deleted; the service logs the device out on its next check.
  }
  revalidatePath(`/t/${auth.ctx.tenant.slug}`, "layout");
  return { ok: true, message: "WhatsApp Web link disconnected. Its session keys were deleted." };
}

/** Cancel a link that is still being set up (same effect as disconnect). */
export async function cancelBaileysAction(_prev: State, formData: FormData): Promise<State> {
  formData.set("confirm", "yes");
  return disconnectBaileysAction(_prev, formData);
}

export async function setBaileysAutomationAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "whatsapp.manage");
  if (!auth.ok) return auth;
  const enabled = formString(formData, "enabled") === "yes";
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_baileys_automation", {
    p_tenant: auth.ctx.tenant.id,
    p_enabled: enabled,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };
  revalidatePath(`/t/${auth.ctx.tenant.slug}/whatsapp`);
  return {
    ok: true,
    message: enabled
      ? "Automated replies are on for the WhatsApp Web link."
      : "Automated replies are off for the WhatsApp Web link.",
  };
}

/** Try the saved session again after the link dropped (owner-initiated, once per click). */
export async function reconnectBaileysAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "whatsapp.manage");
  if (!auth.ok) return auth;
  if (!baileysEnv().WHATSAPP_BAILEYS_ENABLED)
    return { ok: false, error: safeErrorMessage("HX038") };
  const supabase = await createClient();
  const { data: row } = await supabase
    .from("whatsapp_connections")
    .select("id, baileys_state")
    .eq("tenant_id", auth.ctx.tenant.id)
    .eq("provider", "baileys")
    .neq("status", "disconnected")
    .maybeSingle();
  if (!row || row.baileys_state !== "connection_lost") {
    return {
      ok: false,
      error: "Only a dropped link can be reconnected. Start a new link instead.",
    };
  }
  try {
    await jobs().add("baileys.start", { tenantId: auth.ctx.tenant.id, connectionId: row.id });
  } catch {
    return { ok: false, error: SERVICE_DOWN };
  }
  return { ok: true, message: "Reconnecting…" };
}
