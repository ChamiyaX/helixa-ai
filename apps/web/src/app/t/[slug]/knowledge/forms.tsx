"use client";

import { useActionState, useEffect, useRef } from "react";
import { Field, Input } from "@/components/ui/form-controls";
import { FormMessage, SubmitButton, fieldError } from "@/components/shared";
import {
  addFaqAction,
  addTextAction,
  addWebsiteAction,
  deleteSourceAction,
  reindexAction,
  updateFaqAction,
  updateTextAction,
  uploadFileAction,
} from "./actions";

const textareaClass =
  "w-full rounded-md border border-border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-accent aria-invalid:border-destructive";

/** Clear a form after a successful submit. */
function useResetOnSuccess(state: { ok: boolean } | null) {
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) ref.current?.reset();
  }, [state]);
  return ref;
}

export function UploadForm({ slug, accept }: { slug: string; accept: string }) {
  const [state, action] = useActionState(uploadFileAction, null);
  const ref = useResetOnSuccess(state);
  return (
    <form ref={ref} action={action} className="space-y-4">
      <input type="hidden" name="slug" value={slug} />
      <FormMessage state={state} />
      <Field
        id="kb-file"
        label="File"
        hint="PDF, Word (.docx), text (.txt, .md) or CSV — up to 20 MB. Scanned PDFs (images) are not supported yet."
        error={fieldError(state, "file")}
      >
        <Input
          id="kb-file"
          name="file"
          type="file"
          accept={accept}
          required
          className="h-auto py-1.5"
        />
      </Field>
      <Field id="kb-file-title" label="Title (optional)">
        <Input id="kb-file-title" name="title" maxLength={200} placeholder="e.g. Price list 2026" />
      </Field>
      <SubmitButton pendingText="Uploading…">Upload file</SubmitButton>
    </form>
  );
}

export function WebsiteForm({ slug }: { slug: string }) {
  const [state, action] = useActionState(addWebsiteAction, null);
  const ref = useResetOnSuccess(state);
  return (
    <form ref={ref} action={action} className="space-y-4">
      <input type="hidden" name="slug" value={slug} />
      <FormMessage state={state} />
      <Field
        id="kb-url"
        label="Website address"
        hint="We read public pages on the same site only, follow robots.txt, and never log in."
        error={fieldError(state, "url")}
      >
        <Input
          id="kb-url"
          name="url"
          type="url"
          required
          placeholder="https://www.example.lk"
          maxLength={2048}
        />
      </Field>
      <Field id="kb-pages" label="Pages to read" error={fieldError(state, "maxPages")}>
        <Input
          id="kb-pages"
          name="maxPages"
          type="number"
          min={1}
          max={50}
          defaultValue={10}
          className="w-28"
        />
      </Field>
      <SubmitButton pendingText="Adding…">Add website</SubmitButton>
    </form>
  );
}

function FaqFields({
  state,
  idPrefix,
  question,
  answer,
}: {
  state: Parameters<typeof fieldError>[0];
  idPrefix: string;
  question?: string;
  answer?: string;
}) {
  return (
    <>
      <Field id={`${idPrefix}-q`} label="Question" error={fieldError(state, "question")}>
        <Input
          id={`${idPrefix}-q`}
          name="question"
          required
          maxLength={500}
          defaultValue={question}
          placeholder="Do you deliver to Kandy?"
        />
      </Field>
      <Field id={`${idPrefix}-a`} label="Answer" error={fieldError(state, "answer")}>
        <textarea
          id={`${idPrefix}-a`}
          name="answer"
          required
          rows={4}
          maxLength={5000}
          defaultValue={answer}
          placeholder="Yes — delivery to Kandy is Rs. 350 and takes 2 working days."
          className={textareaClass}
        />
      </Field>
    </>
  );
}

export function FaqForm({ slug }: { slug: string }) {
  const [state, action] = useActionState(addFaqAction, null);
  const ref = useResetOnSuccess(state);
  return (
    <form ref={ref} action={action} className="space-y-4">
      <input type="hidden" name="slug" value={slug} />
      <FormMessage state={state} />
      <FaqFields state={state} idPrefix="kb-faq" />
      <SubmitButton pendingText="Saving…">Add FAQ</SubmitButton>
    </form>
  );
}

export function EditFaqForm({
  slug,
  sourceId,
  question,
  answer,
}: {
  slug: string;
  sourceId: string;
  question: string;
  answer: string;
}) {
  const [state, action] = useActionState(updateFaqAction, null);
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="sourceId" value={sourceId} />
      <FormMessage state={state} />
      <FaqFields state={state} idPrefix={`edit-${sourceId}`} question={question} answer={answer} />
      <SubmitButton size="sm" pendingText="Saving…">
        Save FAQ
      </SubmitButton>
    </form>
  );
}

function TextFields({
  state,
  idPrefix,
  title,
  body,
}: {
  state: Parameters<typeof fieldError>[0];
  idPrefix: string;
  title?: string;
  body?: string;
}) {
  return (
    <>
      <Field id={`${idPrefix}-t`} label="Title" error={fieldError(state, "title")}>
        <Input
          id={`${idPrefix}-t`}
          name="title"
          required
          maxLength={200}
          defaultValue={title}
          placeholder="Delivery and returns"
        />
      </Field>
      <Field id={`${idPrefix}-b`} label="Text" error={fieldError(state, "body")}>
        <textarea
          id={`${idPrefix}-b`}
          name="body"
          required
          rows={6}
          maxLength={20000}
          defaultValue={body}
          placeholder="We deliver island-wide in 2–4 working days…"
          className={textareaClass}
        />
      </Field>
    </>
  );
}

export function TextForm({ slug }: { slug: string }) {
  const [state, action] = useActionState(addTextAction, null);
  const ref = useResetOnSuccess(state);
  return (
    <form ref={ref} action={action} className="space-y-4" data-testid="knowledge-text-form">
      <input type="hidden" name="slug" value={slug} />
      <FormMessage state={state} />
      <TextFields state={state} idPrefix="kb-text" />
      <SubmitButton pendingText="Saving…">Add text</SubmitButton>
    </form>
  );
}

export function EditTextForm({
  slug,
  sourceId,
  title,
  body,
}: {
  slug: string;
  sourceId: string;
  title: string;
  body: string;
}) {
  const [state, action] = useActionState(updateTextAction, null);
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="sourceId" value={sourceId} />
      <FormMessage state={state} />
      <TextFields state={state} idPrefix={`edit-${sourceId}`} title={title} body={body} />
      <SubmitButton size="sm" pendingText="Saving…">
        Save text
      </SubmitButton>
    </form>
  );
}

export function ReindexForm({ slug, sourceId }: { slug: string; sourceId: string }) {
  const [state, action] = useActionState(reindexAction, null);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="sourceId" value={sourceId} />
      {state && !state.ok ? <FormMessage state={state} /> : null}
      <SubmitButton variant="outline" size="sm" pendingText="Queuing…">
        Re-index
      </SubmitButton>
    </form>
  );
}

export function DeleteSourceForm({ slug, sourceId }: { slug: string; sourceId: string }) {
  const [state, action] = useActionState(deleteSourceAction, null);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="sourceId" value={sourceId} />
      {state && !state.ok ? <FormMessage state={state} /> : null}
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="confirm" value="yes" className="mt-1 size-4" />
        <span>
          Delete this source and everything the assistant learned from it. This cannot be undone.
        </span>
      </label>
      <SubmitButton variant="destructive" size="sm" pendingText="Deleting…">
        Delete source
      </SubmitButton>
    </form>
  );
}
