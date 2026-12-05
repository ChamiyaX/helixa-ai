"use client";

import { startTransition, useActionState, useState } from "react";
import { LEAD_FIELD_TYPES, RULE_ACTION_LABELS, RULE_ACTIONS } from "@helixa/core/automation";
import { WEEKDAY_LABELS, WEEKDAYS, type WeeklyHours } from "@helixa/core/hours";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { FormMessage, SubmitButton, fieldError } from "@/components/shared";
import {
  deleteRuleAction,
  saveAutomationAction,
  saveLeadCaptureAction,
  saveRuleAction,
  syncTemplatesAction,
} from "./actions";

const textareaClass =
  "w-full rounded-md border border-border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-primary aria-invalid:border-destructive";
const checkboxClass = "mt-1 size-4 accent-[var(--color-primary)]";

function Check({
  id,
  name,
  defaultChecked,
  title,
  children,
}: {
  id: string;
  name: string;
  defaultChecked?: boolean;
  title: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-3">
      <input
        id={id}
        name={name}
        type="checkbox"
        defaultChecked={defaultChecked}
        className={checkboxClass}
      />
      <label htmlFor={id} className="text-sm">
        <span className="font-medium">{title}</span>
        {children ? <span className="mt-0.5 block text-muted-foreground">{children}</span> : null}
      </label>
    </div>
  );
}

/** Submit without React resetting the form after a validation error. */
function useKeepingForm(action: (data: FormData) => void) {
  return (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    startTransition(() => action(data));
  };
}

export type AutomationValues = {
  enabled: boolean;
  welcomeEnabled: boolean;
  welcomeMessage: string;
  outOfHoursEnabled: boolean;
  outOfHoursMessage: string;
  aiActiveWhen: string;
  hours: WeeklyHours;
  closures: string[];
  followupsEnabled: boolean;
};

export function AutomationForm({
  slug,
  values,
  timezone,
  readOnly,
}: {
  slug: string;
  values: AutomationValues;
  timezone: string;
  readOnly: boolean;
}) {
  const [state, action, pending] = useActionState(saveAutomationAction, null);
  const submit = useKeepingForm(action);
  return (
    <form onSubmit={submit} className="space-y-5">
      <input type="hidden" name="slug" value={slug} />
      <FormMessage state={state} />
      <fieldset disabled={readOnly} className="space-y-5">
        <div className="rounded-md border border-border p-4">
          <Check
            id="au-enabled"
            name="enabled"
            defaultChecked={values.enabled}
            title="Turn on automation"
          >
            Welcome and out-of-hours replies, keyword rules, lead questions and follow-ups.
            Customers who reply STOP are always opted out, even when this is off.
          </Check>
        </div>

        <div className="space-y-3">
          <Check
            id="au-welcome"
            name="welcomeEnabled"
            defaultChecked={values.welcomeEnabled}
            title="Welcome new customers"
          >
            Sent once, to a customer&apos;s very first message.
          </Check>
          <Field
            id="au-welcome-text"
            label="Welcome message"
            hint="You can use {{business_name}} and {{customer_name}}."
            error={fieldError(state, "welcomeMessage")}
          >
            <textarea
              id="au-welcome-text"
              name="welcomeMessage"
              rows={2}
              maxLength={1000}
              defaultValue={values.welcomeMessage}
              className={textareaClass}
            />
          </Field>
        </div>

        <fieldset className="space-y-2" aria-describedby="au-hours-hint">
          <legend className="text-sm font-medium">Business hours</legend>
          <p id="au-hours-hint" className="text-xs text-muted-foreground">
            In your workspace time zone ({timezone}). Change it under Settings.
          </p>
          <div className="space-y-2" data-testid="hours-editor">
            {WEEKDAYS.map((d) => {
              const range = values.hours[d]?.[0];
              return (
                <div
                  key={d}
                  className="grid grid-cols-[5.5rem_minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2 text-sm"
                >
                  <span>{WEEKDAY_LABELS[d]}</span>
                  <Input
                    type="time"
                    name={`open_${d}`}
                    aria-label={`${WEEKDAY_LABELS[d]} opens`}
                    defaultValue={range?.[0] ?? "09:00"}
                  />
                  <Input
                    type="time"
                    name={`close_${d}`}
                    aria-label={`${WEEKDAY_LABELS[d]} closes`}
                    defaultValue={range?.[1] === "24:00" ? "23:59" : (range?.[1] ?? "18:00")}
                  />
                  <label className="flex items-center gap-1.5 text-xs">
                    <input
                      type="checkbox"
                      name={`closed_${d}`}
                      defaultChecked={!range}
                      className="size-4"
                      aria-label={`Closed on ${WEEKDAY_LABELS[d]}`}
                    />
                    Closed
                  </label>
                </div>
              );
            })}
          </div>
          {fieldError(state, "hours") ? (
            <p className="text-xs text-destructive" role="alert">
              {fieldError(state, "hours")![0]}
            </p>
          ) : null}
        </fieldset>

        <Field
          id="au-closures"
          label="Closed dates"
          hint="Holidays and Poya days, as YYYY-MM-DD, separated by commas or spaces."
          error={fieldError(state, "closures")}
        >
          <Input id="au-closures" name="closures" defaultValue={values.closures.join(", ")} />
        </Field>

        <div className="space-y-3">
          <Check
            id="au-ooh"
            name="outOfHoursEnabled"
            defaultChecked={values.outOfHoursEnabled}
            title="Reply when you are closed"
          >
            Sent once per closed period to each customer who writes.
          </Check>
          <Field
            id="au-ooh-text"
            label="Out-of-hours message"
            hint="{{next_opening}} becomes e.g. “Monday 9:00 am”."
            error={fieldError(state, "outOfHoursMessage")}
          >
            <textarea
              id="au-ooh-text"
              name="outOfHoursMessage"
              rows={2}
              maxLength={1000}
              defaultValue={values.outOfHoursMessage}
              className={textareaClass}
            />
          </Field>
        </div>

        <Field id="au-ai" label="When may the AI assistant answer?">
          <Select id="au-ai" name="aiActiveWhen" defaultValue={values.aiActiveWhen}>
            <option value="always">Any time (if the assistant is on)</option>
            <option value="outside_hours">Only when you are closed</option>
            <option value="business_hours">Only during business hours</option>
          </Select>
        </Field>

        <Check
          id="au-followups"
          name="followupsEnabled"
          defaultChecked={values.followupsEnabled}
          title="Allow scheduled follow-ups"
        >
          Your team can schedule follow-ups from a conversation. After 24 hours only an approved
          WhatsApp template can be sent, and only to customers who agreed to follow-ups.
        </Check>
      </fieldset>
      {readOnly ? null : (
        <Button type="submit" disabled={pending} aria-busy={pending}>
          {pending ? "Saving…" : "Save automation"}
        </Button>
      )}
    </form>
  );
}

// ---------------------------------------------------------------------------
// Lead questions
// ---------------------------------------------------------------------------
type FieldDraft = {
  key: string;
  label: string;
  question: string;
  type: (typeof LEAD_FIELD_TYPES)[number];
  options: string;
  required: boolean;
};
const TYPE_LABELS: Record<FieldDraft["type"], string> = {
  text: "Text",
  phone: "Phone number",
  email: "Email",
  number: "Number",
  choice: "Choice",
};

const keyFrom = (label: string, i: number) =>
  label
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/^(\d)/, "q_$1")
    .slice(0, 40) || `question_${i + 1}`;

export function LeadCaptureForm({
  slug,
  enabled,
  fields,
  intro,
  done,
  askConsent,
  readOnly,
}: {
  slug: string;
  enabled: boolean;
  fields: {
    key: string;
    label: string;
    question: string;
    type: FieldDraft["type"];
    options: string[];
    required: boolean;
  }[];
  intro: string;
  done: string;
  askConsent: boolean;
  readOnly: boolean;
}) {
  const [state, action, pending] = useActionState(saveLeadCaptureAction, null);
  const [drafts, setDrafts] = useState<FieldDraft[]>(
    fields.map((f) => ({ ...f, options: f.options.join(", ") })),
  );
  const submit = useKeepingForm(action);
  const update = (i: number, patch: Partial<FieldDraft>) =>
    setDrafts((d) => d.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const serialized = JSON.stringify(
    drafts.map((f, i) => ({
      key: f.key || keyFrom(f.label, i),
      label: f.label.trim(),
      question: f.question.trim(),
      type: f.type,
      options:
        f.type === "choice"
          ? f.options
              .split(",")
              .map((o) => o.trim())
              .filter(Boolean)
          : [],
      required: f.required,
    })),
  );
  return (
    <form onSubmit={submit} className="space-y-4">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="fields" value={serialized} />
      <FormMessage state={state} />
      <fieldset disabled={readOnly} className="space-y-4">
        <Check id="lc-enabled" name="enabled" defaultChecked={enabled} title="Ask lead questions">
          Started by a keyword rule with the action “Start lead capture”. Answers appear under
          Leads.
        </Check>
        <Field id="lc-intro" label="Opening line" error={fieldError(state, "intro")}>
          <Input id="lc-intro" name="intro" maxLength={500} defaultValue={intro} />
        </Field>
        <ol className="space-y-3" data-testid="lead-fields">
          {drafts.map((f, i) => (
            <li key={i} className="space-y-2 rounded-md border border-border p-3">
              <div className="grid gap-2 sm:grid-cols-[1fr_10rem]">
                <Input
                  aria-label={`Question ${i + 1} label`}
                  placeholder="Label, e.g. City"
                  value={f.label}
                  maxLength={60}
                  onChange={(e) => update(i, { label: e.target.value })}
                />
                <Select
                  aria-label={`Question ${i + 1} answer type`}
                  value={f.type}
                  onChange={(e) => update(i, { type: e.target.value as FieldDraft["type"] })}
                >
                  {LEAD_FIELD_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {TYPE_LABELS[t]}
                    </option>
                  ))}
                </Select>
              </div>
              <Input
                aria-label={`Question ${i + 1} text`}
                placeholder="What to ask, e.g. Which city are you in?"
                value={f.question}
                maxLength={300}
                onChange={(e) => update(i, { question: e.target.value })}
              />
              {f.type === "choice" ? (
                <Input
                  aria-label={`Question ${i + 1} choices`}
                  placeholder="Choices, separated by commas"
                  value={f.options}
                  onChange={(e) => update(i, { options: e.target.value })}
                />
              ) : null}
              <div className="flex items-center justify-between">
                <label className="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={f.required}
                    onChange={(e) => update(i, { required: e.target.checked })}
                    className="size-4"
                  />
                  Required
                </label>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setDrafts((d) => d.filter((_, j) => j !== i))}
                >
                  Remove
                </Button>
              </div>
            </li>
          ))}
        </ol>
        {fieldError(state, "fields") ? (
          <p className="text-xs text-destructive" role="alert">
            {fieldError(state, "fields")![0]}
          </p>
        ) : null}
        {drafts.length < 10 ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              setDrafts((d) => [
                ...d,
                { key: "", label: "", question: "", type: "text", options: "", required: true },
              ])
            }
          >
            Add question
          </Button>
        ) : null}
        <Check
          id="lc-consent"
          name="askConsent"
          defaultChecked={askConsent}
          title="Ask for consent to follow up"
        >
          At the end, ask “May we follow up with you on WhatsApp?”. A YES is recorded as consent.
        </Check>
        <Field
          id="lc-done"
          label="Closing message"
          hint="Leave empty for a standard thank-you."
          error={fieldError(state, "done")}
        >
          <Input id="lc-done" name="done" maxLength={500} defaultValue={done} />
        </Field>
      </fieldset>
      {readOnly ? null : (
        <Button type="submit" disabled={pending} aria-busy={pending}>
          {pending ? "Saving…" : "Save lead questions"}
        </Button>
      )}
    </form>
  );
}

// ---------------------------------------------------------------------------
// Keyword rules
// ---------------------------------------------------------------------------
export type RuleValues = {
  id: string | null;
  name: string;
  keywords: string[];
  action: string;
  reply: string;
  enabled: boolean;
  position: number;
};

export function RuleForm({ slug, rule }: { slug: string; rule: RuleValues }) {
  const [state, action, pending] = useActionState(saveRuleAction, null);
  const [kind, setKind] = useState(rule.action);
  const submit = useKeepingForm(action);
  const p = rule.id ?? "new";
  return (
    <form
      onSubmit={submit}
      className="space-y-3"
      data-testid={rule.id ? "rule-form" : "new-rule-form"}
    >
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="ruleId" value={rule.id ?? ""} />
      <FormMessage state={state} />
      <div className="grid gap-3 sm:grid-cols-[1fr_6rem]">
        <Field id={`r-name-${p}`} label="Rule name" error={fieldError(state, "name")}>
          <Input id={`r-name-${p}`} name="name" maxLength={80} defaultValue={rule.name} />
        </Field>
        <Field id={`r-pos-${p}`} label="Order">
          <Input
            id={`r-pos-${p}`}
            name="position"
            type="number"
            min={0}
            max={1000}
            defaultValue={rule.position}
          />
        </Field>
      </div>
      <Field
        id={`r-kw-${p}`}
        label="Keywords"
        hint="Separated by commas. Whole words, any letter case, Sinhala too."
        error={fieldError(state, "keywords")}
      >
        <Input id={`r-kw-${p}`} name="keywords" defaultValue={rule.keywords.join(", ")} />
      </Field>
      <Field id={`r-action-${p}`} label="Then">
        <Select
          id={`r-action-${p}`}
          name="action"
          value={kind}
          onChange={(e) => setKind(e.target.value)}
        >
          {RULE_ACTIONS.map((a) => (
            <option key={a} value={a}>
              {RULE_ACTION_LABELS[a]}
            </option>
          ))}
        </Select>
      </Field>
      {kind === "reply" || kind === "reply_and_handover" ? (
        <Field id={`r-reply-${p}`} label="Reply" error={fieldError(state, "reply")}>
          <textarea
            id={`r-reply-${p}`}
            name="reply"
            rows={2}
            maxLength={1000}
            defaultValue={rule.reply}
            className={textareaClass}
          />
        </Field>
      ) : (
        <input type="hidden" name="reply" value="" />
      )}
      <Check id={`r-on-${p}`} name="enabled" defaultChecked={rule.enabled} title="Enabled" />
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={pending} aria-busy={pending}>
          {pending ? "Saving…" : rule.id ? "Save rule" : "Add rule"}
        </Button>
      </div>
    </form>
  );
}

export function DeleteRuleForm({ slug, ruleId }: { slug: string; ruleId: string }) {
  const [state, action] = useActionState(deleteRuleAction, null);
  return (
    <form action={action}>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="ruleId" value={ruleId} />
      {state && !state.ok ? <FormMessage state={state} /> : null}
      <SubmitButton variant="ghost" size="sm" pendingText="Deleting…">
        Delete
      </SubmitButton>
    </form>
  );
}

export function SyncTemplatesForm({ slug }: { slug: string }) {
  const [state, action] = useActionState(syncTemplatesAction, null);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="slug" value={slug} />
      <FormMessage state={state} />
      <SubmitButton variant="outline" size="sm" pendingText="Requesting…">
        Sync templates from WhatsApp
      </SubmitButton>
    </form>
  );
}
