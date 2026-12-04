"use server";

import { revalidatePath } from "next/cache";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import { uuidSchema } from "@helixa/core/schemas";
import { authorizeTenantAction } from "@/lib/auth";
import { formString } from "@/lib/form";
import { jobs } from "@/lib/jobs";
import { createClient } from "@/lib/supabase/server";

type State = ActionResult<never> | null;

export async function sendReplyAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "conversations.reply");
  if (!auth.ok) return auth;
  const conversationId = uuidSchema.safeParse(formString(formData, "conversationId"));
  if (!conversationId.success) return { ok: false, error: "Conversation not found." };
  const body = formString(formData, "body").trim();
  if (!body)
    return {
      ok: false,
      error: "Write a message first.",
      fieldErrors: { body: ["Write a message first."] },
    };
  if (body.length > 4096) return { ok: false, error: "Messages can be up to 4096 characters." };

  const supabase = await createClient();
  // The RPC re-checks role, tenant, connection, opt-out and the 24-hour window.
  const { data: messageId, error } = await supabase.rpc("send_text_message", {
    p_conversation: conversationId.data,
    p_body: body,
  });
  if (error || !messageId) return { ok: false, error: safeErrorMessage(error?.code) };

  try {
    await jobs().add("message.send", { tenantId: auth.ctx.tenant.id, messageId });
  } catch {
    // Saved as pending; the worker's sweeper sends it once the queue is back.
  }
  revalidatePath(`/t/${auth.ctx.tenant.slug}/inbox/${conversationId.data}`);
  return { ok: true };
}
