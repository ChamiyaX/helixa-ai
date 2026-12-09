"use server";

import { createHash, randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import {
  detectFileKind,
  FILE_KINDS,
  safeFileName,
  UnsupportedFileError,
} from "@helixa/ingest/files";
import { BlockedUrlError, validateUrl } from "@helixa/ingest/safe-fetch";
import { authorizeTenantAction } from "@/lib/auth";
import { formString, validationFailure } from "@/lib/form";
import { jobs } from "@/lib/jobs";
import { RATE_RULES, rateLimited } from "@/lib/rate-limit";
import { createClient } from "@/lib/supabase/server";

type State = ActionResult<never> | null;

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const QUEUED = "Added. Indexing starts in a moment.";

/** Hand the work to the worker. If Redis is down the sweeper picks it up within minutes. */
async function enqueueIndex(tenantId: string, sourceId: string, revision: number) {
  try {
    await jobs().add("knowledge.index", { tenantId, sourceId, revision });
  } catch {
    // The source stays "queued"; the worker's sweeper re-queues it.
  }
}

async function authorize(formData: FormData) {
  return authorizeTenantAction(formString(formData, "slug"), "knowledge.manage");
}

/** Adding or changing sources costs scanning, parsing and embedding work. */
async function limitKnowledge(tenantId: string): Promise<State> {
  const tooMany = await rateLimited([{ rule: RATE_RULES.knowledgeTenant, id: tenantId }]);
  return tooMany ? { ok: false, error: tooMany } : null;
}

function done(slug: string, message: string): State {
  revalidatePath(`/t/${slug}/knowledge`);
  return { ok: true, message };
}

export async function uploadFileAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorize(formData);
  if (!auth.ok) return auth;
  const limited = await limitKnowledge(auth.ctx.tenant.id);
  if (limited) return limited;
  const { tenant } = auth.ctx;

  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return {
      ok: false,
      error: "Choose a file to upload.",
      fieldErrors: { file: ["Choose a file."] },
    };
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return {
      ok: false,
      error: "Files can be at most 20 MB.",
      fieldErrors: { file: ["Max 20 MB."] },
    };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  let kind;
  try {
    kind = detectFileKind(file.name, bytes);
  } catch (e) {
    const msg = e instanceof UnsupportedFileError ? e.message : "This file type is not supported.";
    return { ok: false, error: msg, fieldErrors: { file: [msg] } };
  }
  const name = safeFileName(file.name);
  const title =
    formString(formData, "title").trim().slice(0, 200) || name.replace(/\.[^.]+$/, "") || name;
  const ext = name.toLowerCase().endsWith(".md") ? "md" : kind;
  const path = `tenant/${tenant.id}/uploads/${randomUUID()}.${ext}`;
  const sha256 = createHash("sha256").update(bytes).digest("hex");

  const supabase = await createClient();
  // Uploaded with the user's session: the storage policy only allows this
  // tenant's uploads folder, for knowledge managers.
  const { error: upErr } = await supabase.storage.from("knowledge").upload(path, bytes, {
    contentType: ext === "md" ? "text/markdown" : FILE_KINDS[kind].mime,
    upsert: false,
  });
  if (upErr) return { ok: false, error: "The file could not be uploaded. Please try again." };

  const { data: id, error } = await supabase.rpc("create_file_source", {
    p_tenant: tenant.id,
    p_title: title,
    p_object_path: path,
    p_file_name: name,
    p_file_kind: kind,
    p_file_size: bytes.length,
    p_sha256: sha256,
  });
  if (error || !id) {
    await supabase.rpc("discard_knowledge_upload", { p_tenant: tenant.id, p_object_path: path });
    return { ok: false, error: safeErrorMessage(error?.code) };
  }
  await enqueueIndex(tenant.id, id, 1);
  return done(tenant.slug, QUEUED);
}

const urlSchema = z.object({
  url: z.string().trim().min(8, "Enter a website address.").max(2048),
  maxPages: z.coerce.number().int().min(1, "At least 1 page.").max(50, "At most 50 pages."),
});

export async function addWebsiteAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorize(formData);
  if (!auth.ok) return auth;
  const limited = await limitKnowledge(auth.ctx.tenant.id);
  if (limited) return limited;
  const parsed = urlSchema.safeParse({
    url: formString(formData, "url"),
    maxPages: formString(formData, "maxPages") || "10",
  });
  if (!parsed.success) return validationFailure(parsed.error);

  let url: string;
  try {
    // Quick check here; the worker re-checks DNS and every redirect when it crawls.
    url = validateUrl(parsed.data.url).toString();
  } catch (e) {
    const msg =
      e instanceof BlockedUrlError
        ? `This address can't be used: ${e.reason}.`
        : "Enter a valid website address.";
    return { ok: false, error: msg, fieldErrors: { url: [msg] } };
  }

  const supabase = await createClient();
  const { data: id, error } = await supabase.rpc("create_url_source", {
    p_tenant: auth.ctx.tenant.id,
    p_url: url,
    p_max_pages: parsed.data.maxPages,
  });
  if (error || !id) return { ok: false, error: safeErrorMessage(error?.code) };
  await enqueueIndex(auth.ctx.tenant.id, id, 1);
  return done(auth.ctx.tenant.slug, QUEUED);
}

const faqSchema = z.object({
  question: z.string().trim().min(1, "Enter a question.").max(500, "At most 500 characters."),
  answer: z.string().trim().min(1, "Enter an answer.").max(5000, "At most 5000 characters."),
});

export async function addFaqAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorize(formData);
  if (!auth.ok) return auth;
  const limited = await limitKnowledge(auth.ctx.tenant.id);
  if (limited) return limited;
  const parsed = faqSchema.safeParse({
    question: formString(formData, "question"),
    answer: formString(formData, "answer"),
  });
  if (!parsed.success) return validationFailure(parsed.error);
  const supabase = await createClient();
  const { data: id, error } = await supabase.rpc("create_faq_source", {
    p_tenant: auth.ctx.tenant.id,
    p_question: parsed.data.question,
    p_answer: parsed.data.answer,
  });
  if (error || !id) return { ok: false, error: safeErrorMessage(error?.code) };
  await enqueueIndex(auth.ctx.tenant.id, id, 1);
  return done(auth.ctx.tenant.slug, "FAQ added. Indexing starts in a moment.");
}

/** The source must belong to the workspace in the URL (RLS also limits what is visible). */
async function ownSource(tenantId: string, sourceId: string) {
  if (!z.uuid().safeParse(sourceId).success) return null;
  const supabase = await createClient();
  const { data } = await supabase
    .from("knowledge_sources")
    .select("id, type, revision")
    .eq("tenant_id", tenantId)
    .eq("id", sourceId)
    .maybeSingle();
  return data;
}

export async function updateFaqAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorize(formData);
  if (!auth.ok) return auth;
  const limited = await limitKnowledge(auth.ctx.tenant.id);
  if (limited) return limited;
  const src = await ownSource(auth.ctx.tenant.id, formString(formData, "sourceId"));
  if (!src || src.type !== "faq") return { ok: false, error: "That FAQ was not found." };
  const parsed = faqSchema.safeParse({
    question: formString(formData, "question"),
    answer: formString(formData, "answer"),
  });
  if (!parsed.success) return validationFailure(parsed.error);
  const supabase = await createClient();
  const { error } = await supabase.rpc("update_faq_source", {
    p_source: src.id,
    p_question: parsed.data.question,
    p_answer: parsed.data.answer,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };
  await enqueueIndex(auth.ctx.tenant.id, src.id, src.revision + 1);
  return done(auth.ctx.tenant.slug, "FAQ updated. Re-indexing…");
}

const textSchema = z.object({
  title: z.string().trim().min(1, "Enter a title.").max(200, "At most 200 characters."),
  body: z.string().trim().min(1, "Enter the text.").max(20000, "At most 20000 characters."),
});

/** Manual text (e.g. delivery policy, opening notes), indexed like an FAQ. */
export async function addTextAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorize(formData);
  if (!auth.ok) return auth;
  const limited = await limitKnowledge(auth.ctx.tenant.id);
  if (limited) return limited;
  const parsed = textSchema.safeParse({
    title: formString(formData, "title"),
    body: formString(formData, "body"),
  });
  if (!parsed.success) return validationFailure(parsed.error);
  const supabase = await createClient();
  const { data: id, error } = await supabase.rpc("create_text_source", {
    p_tenant: auth.ctx.tenant.id,
    p_title: parsed.data.title,
    p_body: parsed.data.body,
  });
  if (error || !id) return { ok: false, error: safeErrorMessage(error?.code) };
  await enqueueIndex(auth.ctx.tenant.id, id, 1);
  return done(auth.ctx.tenant.slug, "Text added. Indexing starts in a moment.");
}

export async function updateTextAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorize(formData);
  if (!auth.ok) return auth;
  const limited = await limitKnowledge(auth.ctx.tenant.id);
  if (limited) return limited;
  const src = await ownSource(auth.ctx.tenant.id, formString(formData, "sourceId"));
  if (!src || src.type !== "text") return { ok: false, error: "That text was not found." };
  const parsed = textSchema.safeParse({
    title: formString(formData, "title"),
    body: formString(formData, "body"),
  });
  if (!parsed.success) return validationFailure(parsed.error);
  const supabase = await createClient();
  const { error } = await supabase.rpc("update_text_source", {
    p_source: src.id,
    p_title: parsed.data.title,
    p_body: parsed.data.body,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };
  await enqueueIndex(auth.ctx.tenant.id, src.id, src.revision + 1);
  return done(auth.ctx.tenant.slug, "Text updated. Re-indexing…");
}

export async function reindexAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorize(formData);
  if (!auth.ok) return auth;
  const src = await ownSource(auth.ctx.tenant.id, formString(formData, "sourceId"));
  if (!src) return { ok: false, error: "That source was not found." };
  const supabase = await createClient();
  const { data: revision, error } = await supabase.rpc("reindex_knowledge_source", {
    p_source: src.id,
  });
  if (error || !revision) return { ok: false, error: safeErrorMessage(error?.code) };
  await enqueueIndex(auth.ctx.tenant.id, src.id, revision);
  return done(auth.ctx.tenant.slug, "Re-indexing. Current answers stay available meanwhile.");
}

export async function deleteSourceAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorize(formData);
  if (!auth.ok) return auth;
  if (formString(formData, "confirm") !== "yes") {
    return {
      ok: false,
      error: "Tick the box to confirm.",
      fieldErrors: { confirm: ["Please confirm."] },
    };
  }
  const src = await ownSource(auth.ctx.tenant.id, formString(formData, "sourceId"));
  if (!src) return { ok: false, error: "That source was not found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("delete_knowledge_source", { p_source: src.id });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };
  // Chunks are already gone (same transaction); the worker removes the stored file.
  return done(auth.ctx.tenant.slug, "Source deleted. The assistant no longer uses it.");
}
