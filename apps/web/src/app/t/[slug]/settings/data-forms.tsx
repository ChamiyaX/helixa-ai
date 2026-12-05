"use client";

import { useActionState, useEffect } from "react";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { FormMessage, SubmitButton, fieldError } from "@/components/shared";
import {
  cancelDeletionAction,
  downloadExportAction,
  requestDeletionAction,
  requestExportAction,
  setRetentionAction,
} from "./actions";

const RETENTION_LABELS: [string, string][] = [
  ["", "Keep until deleted"],
  ["3", "3 months"],
  ["6", "6 months"],
  ["12", "12 months"],
  ["24", "24 months"],
  ["36", "36 months"],
  ["60", "60 months"],
];

export function RetentionForm({ slug, months }: { slug: string; months: number | null }) {
  const [state, action] = useActionState(setRetentionAction, null);
  return (
    <form action={action} className="space-y-3" data-testid="retention-form">
      <input type="hidden" name="slug" value={slug} />
      <FormMessage state={state} />
      <Field
        id="months"
        label="Delete conversations with no activity for"
        hint="Checked every hour. Deleted conversations cannot be recovered. Consent records and opt-outs are kept with the customer."
        error={fieldError(state, "months")}
      >
        <Select id="months" name="months" defaultValue={months ? String(months) : ""}>
          {RETENTION_LABELS.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </Select>
      </Field>
      <SubmitButton size="sm" pendingText="Saving…">
        Save retention
      </SubmitButton>
    </form>
  );
}

export function RequestExportForm({ slug }: { slug: string }) {
  const [state, action] = useActionState(requestExportAction, null);
  return (
    <form action={action} className="space-y-2" data-testid="export-form">
      <input type="hidden" name="slug" value={slug} />
      <FormMessage state={state} />
      <SubmitButton size="sm" variant="outline" pendingText="Requesting…">
        Prepare an export
      </SubmitButton>
    </form>
  );
}

export function DownloadExportForm({ slug, exportId }: { slug: string; exportId: string }) {
  const [state, action] = useActionState(downloadExportAction, null);
  const url = state?.ok ? state.data?.url : undefined;
  useEffect(() => {
    // Same-tab navigation to the signed link; the file's Content-Disposition
    // makes the browser download it and stay on this page.
    if (url) window.location.assign(url);
  }, [url]);
  return (
    <form action={action}>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="exportId" value={exportId} />
      <FormMessage state={state} />
      <SubmitButton size="sm" variant="outline" pendingText="Preparing…">
        Download
      </SubmitButton>
    </form>
  );
}

export function DeleteWorkspaceForm({ slug }: { slug: string }) {
  const [state, action] = useActionState(requestDeletionAction, null);
  return (
    <form action={action} className="space-y-4" data-testid="delete-workspace-form" noValidate>
      <input type="hidden" name="slug" value={slug} />
      <FormMessage state={state} />
      <Field
        id="delete-confirm"
        label={`Type ${slug} to delete the workspace`}
        error={fieldError(state, "confirm")}
      >
        <Input id="delete-confirm" name="confirm" autoComplete="off" />
      </Field>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="understand" value="yes" required className="mt-1 size-4" />
        <span>
          I understand that after 14 days every conversation, customer, file and setting of this
          workspace is deleted permanently, and WhatsApp is disconnected.
          {fieldError(state, "understand") ? (
            <span className="block text-destructive">{fieldError(state, "understand")![0]}</span>
          ) : null}
        </span>
      </label>
      <SubmitButton variant="destructive" pendingText="Scheduling…">
        Delete workspace
      </SubmitButton>
    </form>
  );
}

export function CancelDeletionForm({ slug }: { slug: string }) {
  const [state, action] = useActionState(cancelDeletionAction, null);
  return (
    <form action={action} className="space-y-2" data-testid="cancel-deletion-form">
      <input type="hidden" name="slug" value={slug} />
      <FormMessage state={state} />
      <SubmitButton size="sm" pendingText="Canceling…">
        Cancel the deletion
      </SubmitButton>
    </form>
  );
}
