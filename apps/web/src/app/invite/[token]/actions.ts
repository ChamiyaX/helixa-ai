"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import { createClient } from "@/lib/supabase/server";
import { formString } from "@/lib/form";

const tokenSchema = z.string().regex(/^[0-9a-f]{64}$/);

export async function acceptInvitationAction(
  _prev: ActionResult<never> | null,
  formData: FormData,
): Promise<ActionResult<never> | null> {
  const token = tokenSchema.safeParse(formString(formData, "token"));
  if (!token.success) return { ok: false, error: safeErrorMessage("HX004") };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("accept_invitation", { p_token: token.data });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };

  const slug = (data as { slug?: string } | null)?.slug;
  redirect(slug ? `/t/${slug}` : "/workspaces");
}
