"use server";

import { revalidatePath } from "next/cache";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import { authorizeTenantAction } from "@/lib/auth";
import { formString } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";

type State = ActionResult<never> | null;

/** Owner: cancel at the end of the period (a trial ends at once), or undo it. */
export async function setCancellationAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "tenant.billing");
  if (!auth.ok) return auth;
  const cancel = formString(formData, "cancel") === "true";
  if (cancel && formData.get("confirm") !== "yes") {
    return {
      ok: false,
      error: "Tick the box to confirm.",
      fieldErrors: { confirm: ["Please confirm."] },
    };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_subscription_cancellation", {
    p_tenant: auth.ctx.tenant.id,
    p_cancel: cancel,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };
  revalidatePath(`/t/${auth.ctx.tenant.slug}`, "layout");
  return {
    ok: true,
    message: cancel
      ? "Your subscription will end as shown below."
      : "Your subscription will continue.",
  };
}
