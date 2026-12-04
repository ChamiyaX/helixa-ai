"use server";

import { redirect } from "next/navigation";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import { createWorkspaceSchema } from "@helixa/core/schemas";
import { createClient } from "@/lib/supabase/server";
import { getUser } from "@/lib/auth";
import { formString, validationFailure } from "@/lib/form";

type State = ActionResult<never> | null;

export async function createWorkspaceAction(_prev: State, formData: FormData): Promise<State> {
  const parsed = createWorkspaceSchema.safeParse({
    name: formString(formData, "name"),
    slug: formString(formData, "slug"),
  });
  if (!parsed.success) return validationFailure(parsed.error);

  if (!(await getUser()))
    return { ok: false, error: "Your session has expired. Please sign in again." };

  const supabase = await createClient();
  // Atomic: tenant + owner membership + settings + onboarding + audit (see SQL create_tenant).
  const { data, error } = await supabase.rpc("create_tenant", {
    p_name: parsed.data.name,
    p_slug: parsed.data.slug,
  });
  if (error) {
    if (error.code === "HX002") {
      return {
        ok: false,
        error: safeErrorMessage(error.code),
        fieldErrors: { slug: [safeErrorMessage(error.code)] },
      };
    }
    return { ok: false, error: safeErrorMessage(error.code) };
  }

  const slug = (data as { slug?: string } | null)?.slug ?? parsed.data.slug;
  redirect(`/t/${slug}`);
}
