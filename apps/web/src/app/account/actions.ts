"use server";

import { revalidatePath } from "next/cache";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import { profileSchema } from "@helixa/core/schemas";
import { getUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formString, validationFailure } from "@/lib/form";

type State = ActionResult<never> | null;

/**
 * Personal profile only. RLS (profiles_update_self) and the column grant
 * (display_name, locale) are the authority; this action adds validation.
 */
export async function updateProfileAction(_prev: State, formData: FormData): Promise<State> {
  const user = await getUser();
  if (!user) return { ok: false, error: "Your session has expired. Please sign in again." };

  const parsed = profileSchema.safeParse({
    displayName: formString(formData, "displayName"),
    locale: formString(formData, "locale"),
  });
  if (!parsed.success) return validationFailure(parsed.error);

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("profiles")
    .update({ display_name: parsed.data.displayName, locale: parsed.data.locale })
    .eq("id", user.id)
    .select("id");
  if (error) return { ok: false, error: safeErrorMessage(error.code) };
  if (!data || data.length === 0) return { ok: false, error: safeErrorMessage("42501") };

  revalidatePath("/", "layout");
  return { ok: true, message: "Profile saved." };
}
