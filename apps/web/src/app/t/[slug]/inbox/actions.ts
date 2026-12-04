"use server";

import { revalidatePath } from "next/cache";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import type { Permission } from "@helixa/core/rbac";
import { uuidSchema } from "@helixa/core/schemas";
import { authorizeTenantAction, type TenantContext } from "@/lib/auth";
import { formString } from "@/lib/form";
import { jobs } from "@/lib/jobs";
import { createClient } from "@/lib/supabase/server";

type State = ActionResult<never> | null;
type Supabase = Awaited<ReturnType<typeof createClient>>;

/**
 * Shared shape of every inbox action: authorize against the URL's workspace,
 * validate the conversation id, run the RPC (which re-checks role, tenant and
 * workspace status in SQL), then refresh the thread and the list.
 */
async function conversationAction(
  formData: FormData,
  permission: Permission,
  run: (ctx: { supabase: Supabase; conversationId: string; auth: TenantContext }) => Promise<State>,
): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), permission);
  if (!auth.ok) return auth;
  const id = uuidSchema.safeParse(formString(formData, "conversationId"));
  if (!id.success) return { ok: false, error: "Conversation not found." };
  const supabase = await createClient();
  const result = await run({ supabase, conversationId: id.data, auth: auth.ctx });
  if (result?.ok) {
    revalidatePath(`/t/${auth.ctx.tenant.slug}/inbox/${id.data}`);
    revalidatePath(`/t/${auth.ctx.tenant.slug}/inbox`);
  }
  return result;
}

const fail = (code: string | undefined): State => ({ ok: false, error: safeErrorMessage(code) });

export async function sendReplyAction(_prev: State, formData: FormData): Promise<State> {
  const body = formString(formData, "body").trim();
  if (!body) {
    return {
      ok: false,
      error: "Write a message first.",
      fieldErrors: { body: ["Write a message first."] },
    };
  }
  if (body.length > 4096) return { ok: false, error: "Messages can be up to 4096 characters." };
  return conversationAction(
    formData,
    "conversations.reply",
    async ({ supabase, conversationId, auth }) => {
      const { data: messageId, error } = await supabase.rpc("send_text_message", {
        p_conversation: conversationId,
        p_body: body,
      });
      if (error || !messageId) return fail(error?.code);
      try {
        await jobs().add("message.send", { tenantId: auth.tenant.id, messageId });
      } catch {
        // Saved as pending; the worker's sweeper sends it once the queue is back.
      }
      return { ok: true };
    },
  );
}

export async function addNoteAction(_prev: State, formData: FormData): Promise<State> {
  const body = formString(formData, "note").trim();
  if (!body) {
    return {
      ok: false,
      error: "Write a note first.",
      fieldErrors: { note: ["Write a note first."] },
    };
  }
  if (body.length > 2000) return { ok: false, error: "Notes can be up to 2000 characters." };
  return conversationAction(
    formData,
    "conversations.reply",
    async ({ supabase, conversationId }) => {
      const { error } = await supabase.rpc("add_internal_note", {
        p_conversation: conversationId,
        p_body: body,
      });
      return error ? fail(error.code) : { ok: true };
    },
  );
}

export async function takeOverAction(_prev: State, formData: FormData): Promise<State> {
  return conversationAction(
    formData,
    "conversations.reply",
    async ({ supabase, conversationId }) => {
      const { error } = await supabase.rpc("take_over_conversation", {
        p_conversation: conversationId,
      });
      return error
        ? fail(error.code)
        : { ok: true, message: "You are now handling this conversation." };
    },
  );
}

export async function resumeAiAction(_prev: State, formData: FormData): Promise<State> {
  if (formString(formData, "confirm") !== "yes") {
    return {
      ok: false,
      error: "Tick the box to confirm.",
      fieldErrors: { confirm: ["Please confirm."] },
    };
  }
  return conversationAction(
    formData,
    "conversations.resume_ai",
    async ({ supabase, conversationId }) => {
      const { error } = await supabase.rpc("resume_ai", { p_conversation: conversationId });
      return error ? fail(error.code) : { ok: true, message: "Handed back to the AI assistant." };
    },
  );
}

const STATUSES = ["open", "pending", "resolved"] as const;

export async function setStatusAction(_prev: State, formData: FormData): Promise<State> {
  const status = formString(formData, "status");
  if (!(STATUSES as readonly string[]).includes(status))
    return { ok: false, error: "Choose a status." };
  return conversationAction(
    formData,
    "conversations.reply",
    async ({ supabase, conversationId }) => {
      const { error } = await supabase.rpc("set_conversation_status", {
        p_conversation: conversationId,
        p_status: status,
      });
      return error ? fail(error.code) : { ok: true };
    },
  );
}

/**
 * Assign. "me" claims for the caller; "none" unassigns; otherwise a member id.
 * Agents may only claim/release for themselves; the RPC enforces it.
 */
export async function assignAction(_prev: State, formData: FormData): Promise<State> {
  const raw = formString(formData, "assignee");
  return conversationAction(
    formData,
    "conversations.reply",
    async ({ supabase, conversationId, auth }) => {
      let userId: string | null;
      if (raw === "none") userId = null;
      else if (raw === "me") userId = auth.user.id;
      else {
        const parsed = uuidSchema.safeParse(raw);
        if (!parsed.success) return { ok: false, error: "Choose a team member." };
        userId = parsed.data;
      }
      const { error } = await supabase.rpc("assign_conversation", {
        p_conversation: conversationId,
        p_user: userId as string,
      });
      return error ? fail(error.code) : { ok: true };
    },
  );
}
