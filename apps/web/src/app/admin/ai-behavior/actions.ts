"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import { formString, validationFailure } from "@/lib/form";
import { authorizePlatformAction } from "@/lib/platform";
import { createClient } from "@/lib/supabase/server";

type State = ActionResult<never> | null;

/**
 * Save the Global AI Behavior (platform admins only; checked again in SQL).
 * The version is the one the editor loaded, so two admins cannot silently
 * overwrite each other.
 */
export async function saveGlobalAiBehaviorAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizePlatformAction();
  if (!auth.ok) return auth;
  const parsed = z
    .object({
      instructions: z.string().trim().max(4000, "At most 4000 characters."),
      version: z.coerce.number().int().min(1),
    })
    .safeParse({
      instructions: formString(formData, "instructions"),
      version: formString(formData, "version"),
    });
  if (!parsed.success) return validationFailure(parsed.error);
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_save_global_ai_behavior", {
    p_instructions: parsed.data.instructions,
    p_version: parsed.data.version,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };
  revalidatePath("/admin/ai-behavior");
  return { ok: true, message: "Saved. Every business assistant uses it from its next reply." };
}
