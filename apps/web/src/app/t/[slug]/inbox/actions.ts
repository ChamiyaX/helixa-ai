"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import type { Permission } from "@helixa/core/rbac";
import { zonedInstant } from "@helixa/core/hours";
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

// ---------------------------------------------------------------------------
// Phase 7: opt-out, consent and follow-ups
// ---------------------------------------------------------------------------

/** Contact of a conversation in the caller's workspace (RLS-checked read). */
async function contactOf(supabase: Supabase, tenantId: string, conversationId: string) {
  const { data } = await supabase
    .from("conversations")
    .select("contact_id")
    .eq("tenant_id", tenantId)
    .eq("id", conversationId)
    .maybeSingle();
  return data?.contact_id ?? null;
}

/** Any team member who can reply may record that the customer asked to stop. */
export async function markOptedOutAction(_prev: State, formData: FormData): Promise<State> {
  if (formString(formData, "confirm") !== "yes") {
    return {
      ok: false,
      error: "Confirm that the customer asked to stop.",
      fieldErrors: { confirm: ["Confirm that the customer asked to stop."] },
    };
  }
  const note = formString(formData, "note").trim().slice(0, 500);
  return conversationAction(
    formData,
    "conversations.reply",
    async ({ supabase, conversationId, auth }) => {
      const contactId = await contactOf(supabase, auth.tenant.id, conversationId);
      if (!contactId) return { ok: false, error: "Conversation not found." };
      const { error } = await supabase.rpc("mark_contact_opted_out", {
        p_contact: contactId,
        p_note: note,
      });
      return error
        ? fail(error.code)
        : { ok: true, message: "Recorded. Nothing more will be sent to this customer." };
    },
  );
}

/** Supervisors and up record (or withdraw) follow-up consent, with how it was given. */
export async function recordConsentAction(_prev: State, formData: FormData): Promise<State> {
  const granted = formString(formData, "granted") === "true";
  const note = formString(formData, "note").trim();
  if (granted && (note.length < 5 || note.length > 500)) {
    return {
      ok: false,
      error: "Describe how the customer agreed.",
      fieldErrors: { note: ["Describe how the customer agreed (5–500 characters)."] },
    };
  }
  return conversationAction(
    formData,
    "automation.manage",
    async ({ supabase, conversationId, auth }) => {
      const contactId = await contactOf(supabase, auth.tenant.id, conversationId);
      if (!contactId) return { ok: false, error: "Conversation not found." };
      const { error } = await supabase.rpc("record_follow_up_consent", {
        p_contact: contactId,
        p_granted: granted,
        p_note: note,
      });
      if (error) return fail(error.code);
      return { ok: true, message: granted ? "Consent recorded." : "Consent withdrawn." };
    },
  );
}

const LOCAL_DT = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/;

export async function scheduleFollowUpAction(_prev: State, formData: FormData): Promise<State> {
  const kind = formString(formData, "kind") === "template" ? "template" : "text";
  const body = formString(formData, "body").trim();
  const requestKey = formString(formData, "requestKey");
  const when = LOCAL_DT.exec(formString(formData, "sendAt"));
  if (!when) {
    return {
      ok: false,
      error: "Pick a date and time.",
      fieldErrors: { sendAt: ["Pick a date and time."] },
    };
  }
  if (!/^[A-Za-z0-9-]{8,64}$/.test(requestKey))
    return { ok: false, error: "Please reload the page." };
  if (kind === "text" && (!body || body.length > 4096)) {
    return {
      ok: false,
      error: "Write the message.",
      fieldErrors: { body: ["Write the message (up to 4096 characters)."] },
    };
  }
  let templateId: string | null = null;
  const params: string[] = [];
  if (kind === "template") {
    const t = uuidSchema.safeParse(formString(formData, "templateId"));
    if (!t.success)
      return {
        ok: false,
        error: "Choose a template.",
        fieldErrors: { templateId: ["Choose a template."] },
      };
    templateId = t.data;
    for (let i = 1; i <= 20 && formData.has(`param_${i}`); i++) {
      params.push(formString(formData, `param_${i}`).trim());
    }
    if (params.some((p) => !p || p.length > 200 || /[\n\t]/.test(p))) {
      return {
        ok: false,
        error: "Fill in every template value (one line each).",
        fieldErrors: { params: ["Fill in every value."] },
      };
    }
  }
  return conversationAction(
    formData,
    "conversations.reply",
    async ({ supabase, conversationId, auth }) => {
      // The picked time is in the workspace time zone.
      const { data: tz } = await supabase
        .from("tenant_settings")
        .select("timezone")
        .eq("tenant_id", auth.tenant.id)
        .maybeSingle();
      const sendAt = zonedInstant(
        tz?.timezone ?? "Asia/Colombo",
        when[1]!,
        Number(when[2]) * 60 + Number(when[3]),
      );
      const { error } = await supabase.rpc("schedule_follow_up", {
        p_conversation: conversationId,
        p_send_at: sendAt.toISOString(),
        p_body: kind === "text" ? body : (null as unknown as string),
        p_template: templateId as string,
        p_params: kind === "template" ? params : (null as unknown as string[]),
        p_cancel_on_reply: formData.get("cancelOnReply") === "on",
        p_request_key: requestKey,
      });
      if (error) return fail(error.code);
      return { ok: true, message: "Follow-up scheduled." };
    },
  );
}

export async function cancelFollowUpAction(_prev: State, formData: FormData): Promise<State> {
  const id = uuidSchema.safeParse(formString(formData, "followUpId"));
  if (!id.success) return { ok: false, error: "Follow-up not found." };
  return conversationAction(formData, "conversations.reply", async ({ supabase }) => {
    const { error } = await supabase.rpc("cancel_follow_up", { p_id: id.data });
    return error ? fail(error.code) : { ok: true, message: "Follow-up cancelled." };
  });
}

// ---------------------------------------------------------------------------
// Phase 9: erase a customer's data on request (owner/admin). Works in a
// suspended workspace too: erasure requests must still be honoured.
// ---------------------------------------------------------------------------

export async function eraseCustomerAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "contacts.erase", {
    allowInactive: true,
  });
  if (!auth.ok) return auth;
  if (formString(formData, "confirm").trim().toUpperCase() !== "ERASE") {
    return {
      ok: false,
      error: "Type ERASE to confirm.",
      fieldErrors: { confirm: ["Type ERASE to confirm."] },
    };
  }
  const conversationId = uuidSchema.safeParse(formString(formData, "conversationId"));
  if (!conversationId.success) return { ok: false, error: "Conversation not found." };
  const supabase = await createClient();
  const contactId = await contactOf(supabase, auth.ctx.tenant.id, conversationId.data);
  if (!contactId) return { ok: false, error: "Conversation not found." };
  const { error } = await supabase.rpc("erase_contact", {
    p_tenant: auth.ctx.tenant.id,
    p_contact: contactId,
  });
  if (error) return fail(error.code);
  revalidatePath(`/t/${auth.ctx.tenant.slug}/inbox`);
  redirect(`/t/${auth.ctx.tenant.slug}/inbox?erased=1`);
}
