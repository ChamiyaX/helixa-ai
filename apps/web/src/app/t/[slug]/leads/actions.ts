"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import { uuidSchema } from "@helixa/core/schemas";
import { authorizeTenantAction } from "@/lib/auth";
import { formString } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";

type State = ActionResult<never> | null;

const LEAD_STATUSES = ["new", "qualified", "won", "lost"] as const;

export async function updateLeadStatusAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "conversations.reply");
  if (!auth.ok) return auth;
  const id = uuidSchema.safeParse(formString(formData, "leadId"));
  const status = z.enum(LEAD_STATUSES).safeParse(formString(formData, "status"));
  if (!id.success || !status.success) return { ok: false, error: "Please check the details." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("update_lead_status", {
    p_lead: id.data,
    p_status: status.data,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };
  revalidatePath(`/t/${auth.ctx.tenant.slug}/leads`);
  return { ok: true, message: "Lead updated." };
}
