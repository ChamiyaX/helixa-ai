"use client";

import { useActionState, useEffect, useRef } from "react";
import { Select } from "@/components/ui/form-controls";
import { FormMessage, SubmitButton, fieldError } from "@/components/shared";
import {
  addNoteAction,
  assignAction,
  resumeAiAction,
  setStatusAction,
  takeOverAction,
} from "./actions";
import { CONVERSATION_STATUS_LABELS } from "./shared";

type Ids = { slug: string; conversationId: string };

function Hidden({ slug, conversationId }: Ids) {
  return (
    <>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="conversationId" value={conversationId} />
    </>
  );
}

export function TakeOverForm(ids: Ids) {
  const [state, action] = useActionState(takeOverAction, null);
  return (
    <form action={action} className="space-y-2">
      <Hidden {...ids} />
      {state && !state.ok ? <FormMessage state={state} /> : null}
      <SubmitButton pendingText="Taking over…">Take over from AI</SubmitButton>
    </form>
  );
}

export function ResumeAiForm(ids: Ids) {
  const [state, action] = useActionState(resumeAiAction, null);
  return (
    <form action={action} className="space-y-2">
      <Hidden {...ids} />
      {state && !state.ok ? <FormMessage state={state} /> : null}
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="confirm" value="yes" className="mt-1 size-4" />
        <span>
          Let the AI assistant answer this customer again.
          {fieldError(state, "confirm") ? (
            <span className="block text-destructive">{fieldError(state, "confirm")}</span>
          ) : null}
        </span>
      </label>
      <SubmitButton variant="outline" pendingText="Handing back…">
        Resume AI
      </SubmitButton>
    </form>
  );
}

export function StatusForm({ status, ...ids }: Ids & { status: string }) {
  const [state, action] = useActionState(setStatusAction, null);
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <Hidden {...ids} />
      <label htmlFor="conv-status" className="sr-only">
        Status
      </label>
      <Select id="conv-status" name="status" defaultValue={status} key={status} className="w-36">
        {Object.entries(CONVERSATION_STATUS_LABELS).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </Select>
      <SubmitButton variant="outline" size="sm" pendingText="Saving…">
        Update status
      </SubmitButton>
      {state && !state.ok ? <FormMessage state={state} /> : null}
    </form>
  );
}

/** Managers choose anyone who can reply; agents can claim or release for themselves. */
export function AssignForm({
  assigneeId,
  meId,
  canAssignOthers,
  members,
  ...ids
}: Ids & {
  assigneeId: string | null;
  meId: string;
  canAssignOthers: boolean;
  members: { id: string; name: string }[];
}) {
  const [state, action] = useActionState(assignAction, null);
  if (!canAssignOthers) {
    if (assigneeId && assigneeId !== meId) return null;
    return (
      <form action={action} className="space-y-2">
        <Hidden {...ids} />
        <input type="hidden" name="assignee" value={assigneeId === meId ? "none" : "me"} />
        {state && !state.ok ? <FormMessage state={state} /> : null}
        <SubmitButton variant="outline" size="sm" pendingText="Saving…">
          {assigneeId === meId ? "Unassign me" : "Assign to me"}
        </SubmitButton>
      </form>
    );
  }
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <Hidden {...ids} />
      <label htmlFor="conv-assignee" className="sr-only">
        Assignee
      </label>
      <Select
        id="conv-assignee"
        name="assignee"
        defaultValue={assigneeId ?? "none"}
        key={assigneeId ?? "none"}
        className="w-48"
      >
        <option value="none">Unassigned</option>
        {members.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
            {m.id === meId ? " (you)" : ""}
          </option>
        ))}
      </Select>
      <SubmitButton variant="outline" size="sm" pendingText="Saving…">
        Assign
      </SubmitButton>
      {state && !state.ok ? <FormMessage state={state} /> : null}
    </form>
  );
}

export function NoteForm(ids: Ids) {
  const [state, action] = useActionState(addNoteAction, null);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) ref.current?.reset();
  }, [state]);
  return (
    <form ref={ref} action={action} className="space-y-2">
      <Hidden {...ids} />
      {state && !state.ok ? <FormMessage state={state} /> : null}
      <label htmlFor="note" className="text-sm font-medium">
        Internal note
      </label>
      <textarea
        id="note"
        name="note"
        rows={2}
        maxLength={2000}
        required
        placeholder="Only your team sees this"
        className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-primary"
      />
      <SubmitButton variant="outline" size="sm" pendingText="Saving…">
        Add note
      </SubmitButton>
    </form>
  );
}
