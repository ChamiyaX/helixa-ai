"use client";

import { startTransition, useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { FormMessage, SubmitButton, fieldError } from "@/components/shared";
import {
  cancelFollowUpAction,
  eraseCustomerAction,
  markOptedOutAction,
  recordConsentAction,
  scheduleFollowUpAction,
} from "./actions";

type Ids = { slug: string; conversationId: string };

function Hidden({ slug, conversationId }: Ids) {
  return (
    <>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="conversationId" value={conversationId} />
    </>
  );
}

export function OptOutForm(ids: Ids) {
  const [state, action] = useActionState(markOptedOutAction, null);
  return (
    <form action={action} className="space-y-2">
      <Hidden {...ids} />
      <FormMessage state={state} />
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="confirm" value="yes" className="mt-1 size-4" />
        <span>
          The customer asked us to stop messaging them (for example by phone).
          {fieldError(state, "confirm") ? (
            <span className="block text-destructive">{fieldError(state, "confirm")![0]}</span>
          ) : null}
        </span>
      </label>
      <Input name="note" maxLength={500} placeholder="Note (optional)" aria-label="Opt-out note" />
      <SubmitButton variant="outline" size="sm" pendingText="Recording…">
        Record opt-out
      </SubmitButton>
    </form>
  );
}

export function ConsentForm({ granted, ...ids }: Ids & { granted: boolean }) {
  const [state, action] = useActionState(recordConsentAction, null);
  return (
    <form action={action} className="space-y-2">
      <Hidden {...ids} />
      <input type="hidden" name="granted" value={String(!granted)} />
      <FormMessage state={state} />
      {granted ? (
        <input type="hidden" name="note" value="" />
      ) : (
        <Field
          id={`consent-note-${ids.conversationId}`}
          label="How did the customer agree?"
          error={fieldError(state, "note")}
        >
          <Input
            id={`consent-note-${ids.conversationId}`}
            name="note"
            maxLength={500}
            placeholder="e.g. Agreed on the phone on 5 Dec"
          />
        </Field>
      )}
      <SubmitButton variant="outline" size="sm" pendingText="Saving…">
        {granted ? "Withdraw follow-up consent" : "Record follow-up consent"}
      </SubmitButton>
    </form>
  );
}

export type TemplateOption = {
  id: string;
  name: string;
  language: string;
  category: string;
  body: string;
  paramCount: number;
};

const newKey = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;

export function FollowUpForm({
  templates,
  inWindow,
  hasConsent,
  defaultAt,
  ...ids
}: Ids & {
  templates: TemplateOption[];
  inWindow: boolean;
  hasConsent: boolean;
  /** "YYYY-MM-DDTHH:MM" in the workspace time zone. */
  defaultAt: string;
}) {
  const [state, action, pending] = useActionState(scheduleFollowUpAction, null);
  const [kind, setKind] = useState(inWindow ? "text" : "template");
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? "");
  // One key per scheduling attempt: a double click or a retry never schedules twice.
  const [requestKey, setRequestKey] = useState(newKey);
  const template = templates.find((t) => t.id === templateId);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startTransition(async () => {
          await action(data);
        });
      }}
      className="space-y-3"
      data-testid="follow-up-form"
    >
      <Hidden {...ids} />
      <input type="hidden" name="requestKey" value={requestKey} />
      <FormMessage state={state} />
      <Field id="fu-at" label="Send at" error={fieldError(state, "sendAt")}>
        <Input id="fu-at" name="sendAt" type="datetime-local" defaultValue={defaultAt} required />
      </Field>
      <Field id="fu-kind" label="Message">
        <Select id="fu-kind" name="kind" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="text">Free text (only within 24 hours of their last message)</option>
          <option value="template">Approved template</option>
        </Select>
      </Field>
      {kind === "text" ? (
        <Field id="fu-body" label="Text" error={fieldError(state, "body")}>
          <textarea
            id="fu-body"
            name="body"
            rows={2}
            maxLength={4096}
            className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
          />
        </Field>
      ) : templates.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No approved templates. Sync them under Automation.
        </p>
      ) : (
        <>
          {!hasConsent ? (
            <p className="text-xs text-warning-foreground">
              Templates need this customer&apos;s recorded consent to follow-ups.
            </p>
          ) : null}
          <Field id="fu-tpl" label="Template" error={fieldError(state, "templateId")}>
            <Select
              id="fu-tpl"
              name="templateId"
              value={templateId}
              onChange={(e) => setTemplateId(e.target.value)}
            >
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.language}, {t.category.toLowerCase()})
                </option>
              ))}
            </Select>
          </Field>
          {template ? <p className="text-xs text-muted-foreground">{template.body}</p> : null}
          {template
            ? Array.from({ length: template.paramCount }, (_, i) => (
                <Input
                  key={`${template.id}-${i}`}
                  name={`param_${i + 1}`}
                  aria-label={`Value for {{${i + 1}}}`}
                  placeholder={`{{${i + 1}}}`}
                  maxLength={200}
                />
              ))
            : null}
          {fieldError(state, "params") ? (
            <p className="text-xs text-destructive">{fieldError(state, "params")![0]}</p>
          ) : null}
        </>
      )}
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" name="cancelOnReply" defaultChecked className="size-4" />
        Cancel if the customer replies first
      </label>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={pending} aria-busy={pending}>
          {pending ? "Scheduling…" : "Schedule follow-up"}
        </Button>
        {state?.ok ? (
          <Button size="sm" variant="ghost" onClick={() => setRequestKey(newKey())}>
            Schedule another
          </Button>
        ) : null}
      </div>
    </form>
  );
}

export function CancelFollowUpForm({ followUpId, ...ids }: Ids & { followUpId: string }) {
  const [state, action] = useActionState(cancelFollowUpAction, null);
  return (
    <form action={action}>
      <Hidden {...ids} />
      <input type="hidden" name="followUpId" value={followUpId} />
      {state && !state.ok ? <FormMessage state={state} /> : null}
      <SubmitButton variant="ghost" size="sm" pendingText="…">
        Cancel
      </SubmitButton>
    </form>
  );
}

/** Owner/admin: delete everything about this customer (their erasure request). */
export function EraseCustomerForm(ids: Ids) {
  const [state, action] = useActionState(eraseCustomerAction, null);
  return (
    <form action={action} className="space-y-2" data-testid="erase-customer-form">
      <Hidden {...ids} />
      <FormMessage state={state} />
      <p className="text-sm text-muted-foreground">
        Deletes this customer, all their conversations, messages, notes, leads and consent records.
        It cannot be undone, and is recorded in the audit log (without their details). If they write
        again, they start as a new customer.
      </p>
      <Field
        id={`erase-${ids.conversationId}`}
        label="Type ERASE to confirm"
        error={fieldError(state, "confirm")}
      >
        <Input id={`erase-${ids.conversationId}`} name="confirm" autoComplete="off" />
      </Field>
      <SubmitButton variant="destructive" size="sm" pendingText="Erasing…">
        Erase customer data
      </SubmitButton>
    </form>
  );
}
