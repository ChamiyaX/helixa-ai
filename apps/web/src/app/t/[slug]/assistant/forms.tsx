"use client";

import { startTransition, useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { Alert, Badge } from "@/components/ui/feedback";
import { FormMessage, SubmitButton, fieldError } from "@/components/shared";
import { saveAssistAction, saveAssistantAction, testAssistantAction } from "./actions";

const textareaClass =
  "w-full rounded-md border border-border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-accent aria-invalid:border-destructive";
const checkboxClass = "mt-1 size-4 accent-[var(--color-primary)]";

export type AssistantValues = {
  enabled: boolean;
  displayName: string;
  tone: string;
  languageMode: string;
  fixedLanguage: string;
  businessDescription: string;
  instructions: string;
  weakContextAction: string;
  sendHandoverMessage: boolean;
  handoverMessage: string;
};

function Check({
  id,
  name,
  defaultChecked,
  checked,
  onChange,
  title,
  children,
}: {
  id: string;
  name: string;
  defaultChecked?: boolean;
  checked?: boolean;
  onChange?: (v: boolean) => void;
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
        checked={checked}
        onChange={onChange ? (e) => onChange(e.target.checked) : undefined}
        className={checkboxClass}
      />
      <label htmlFor={id} className="text-sm">
        <span className="font-medium">{title}</span>
        {children ? <span className="mt-0.5 block text-muted-foreground">{children}</span> : null}
      </label>
    </div>
  );
}

export function AssistantForm({
  slug,
  values,
  readOnly,
}: {
  slug: string;
  values: AssistantValues;
  readOnly: boolean;
}) {
  const [state, action, pending] = useActionState(saveAssistantAction, null);
  const [enabled, setEnabled] = useState(values.enabled);
  const [mode, setMode] = useState(values.languageMode);
  const [notice, setNotice] = useState(values.sendHandoverMessage);
  return (
    <form
      // Submitted via a transition (not the action prop) so a validation error
      // does not reset what the user typed or the on/off switch.
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startTransition(() => action(data));
      }}
      className="space-y-5"
    >
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="wasEnabled" value={String(values.enabled)} />
      <FormMessage state={state} />
      <fieldset disabled={readOnly} className="space-y-5">
        <div className="rounded-md border border-border p-4">
          <Check
            id="as-enabled"
            name="enabled"
            checked={enabled}
            onChange={setEnabled}
            title="Let the assistant reply to customers"
          >
            When on, new customer messages in conversations the AI is handling get an answer from
            your knowledge. Anything it cannot answer from your knowledge goes to your team.
          </Check>
          {enabled && !values.enabled ? (
            <div className="mt-3 border-t border-border pt-3">
              <Check
                id="as-confirm"
                name="confirmEnable"
                title="I understand the assistant will message customers on its own"
              />
              {fieldError(state, "confirmEnable") ? (
                <p className="mt-1 text-xs text-destructive" role="alert">
                  {fieldError(state, "confirmEnable")![0]}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="as-name" label="Assistant name" error={fieldError(state, "displayName")}>
            <Input
              id="as-name"
              name="displayName"
              required
              maxLength={60}
              defaultValue={values.displayName}
            />
          </Field>
          <Field id="as-tone" label="Tone">
            <Select id="as-tone" name="tone" defaultValue={values.tone}>
              <option value="friendly">Friendly</option>
              <option value="professional">Professional</option>
              <option value="casual">Casual</option>
              <option value="concise">Short and to the point</option>
            </Select>
          </Field>
          <Field
            id="as-lang"
            label="Reply language"
            hint="Customers who write in Sinhala, English or Singlish get answers in the same language."
          >
            <Select
              id="as-lang"
              name="languageMode"
              value={mode}
              onChange={(e) => setMode(e.target.value)}
            >
              <option value="match_customer">Same as the customer</option>
              <option value="fixed">Always one language</option>
            </Select>
          </Field>
          {mode === "fixed" ? (
            <Field id="as-fixed" label="Always reply in">
              <Select id="as-fixed" name="fixedLanguage" defaultValue={values.fixedLanguage}>
                <option value="en">English</option>
                <option value="si">Sinhala (සිංහල)</option>
                <option value="singlish">Singlish</option>
              </Select>
            </Field>
          ) : (
            <input type="hidden" name="fixedLanguage" value={values.fixedLanguage} />
          )}
        </div>

        <Field
          id="as-desc"
          label="About your business"
          hint="One or two sentences the assistant may use to introduce you. Facts like prices belong in Knowledge."
          error={fieldError(state, "businessDescription")}
        >
          <textarea
            id="as-desc"
            name="businessDescription"
            rows={3}
            maxLength={1500}
            defaultValue={values.businessDescription}
            className={textareaClass}
          />
        </Field>
        <Field
          id="as-instr"
          label="Extra instructions"
          hint="For example: “Call customers ‘sir’ or ‘madam’.” These cannot override Helixa's safety rules — the assistant still answers only from your knowledge and hands over when unsure."
          error={fieldError(state, "instructions")}
        >
          <textarea
            id="as-instr"
            name="instructions"
            rows={4}
            maxLength={2000}
            defaultValue={values.instructions}
            className={textareaClass}
          />
        </Field>

        <Field id="as-weak" label="When your knowledge doesn't answer a question">
          <Select id="as-weak" name="weakContextAction" defaultValue={values.weakContextAction}>
            <option value="handover">Hand the conversation to the team (recommended)</option>
            <option value="clarify">Ask the customer a clarifying question first</option>
          </Select>
        </Field>

        <div className="space-y-3">
          <Check
            id="as-notice"
            name="sendHandoverMessage"
            checked={notice}
            onChange={setNotice}
            title="Tell the customer when the team takes over"
          />
          {notice ? (
            <Field
              id="as-notice-text"
              label="Message (optional)"
              hint="Leave empty to use a short default in the customer's language."
              error={fieldError(state, "handoverMessage")}
            >
              <Input
                id="as-notice-text"
                name="handoverMessage"
                maxLength={500}
                defaultValue={values.handoverMessage}
                placeholder="Thanks! One of our team will reply soon."
              />
            </Field>
          ) : (
            <input type="hidden" name="handoverMessage" value={values.handoverMessage} />
          )}
        </div>

        {readOnly ? null : (
          <Button type="submit" disabled={pending} aria-busy={pending}>
            {pending ? "Saving…" : "Save assistant"}
          </Button>
        )}
      </fieldset>
    </form>
  );
}

const REASON: Record<string, string> = {
  no_information: "the knowledge does not answer this",
  customer_request: "the customer asked for a person",
  complaint: "it looks like a complaint",
  sensitive: "it is a sensitive request",
  other: "it needs a person",
  guard_blocked: "the answer did not pass the grounding check",
  ai_unavailable: "the AI service is unavailable",
};
const LANGUAGE: Record<string, string> = { en: "English", si: "Sinhala", singlish: "Singlish" };

export function AssistForm({
  slug,
  enabled,
  idleMinutes,
  readOnly,
}: {
  slug: string;
  enabled: boolean;
  idleMinutes: number;
  readOnly: boolean;
}) {
  const [state, action] = useActionState(saveAssistAction, null);
  return (
    <form action={action} className="space-y-4" data-testid="assist-form">
      <input type="hidden" name="slug" value={slug} />
      <FormMessage state={state} />
      <fieldset disabled={readOnly} className="space-y-4">
        <Check
          id="as-assist"
          name="assistEnabled"
          defaultChecked={enabled}
          title="Keep answering known questions after a handover"
        >
          When a conversation is with your team and nobody on the team has replied or taken over for
          the time below, the assistant still answers questions it can answer from your knowledge.
          It stays silent when it is not sure, never answers while a team member is active, and the
          conversation stays with your team.
        </Check>
        <Field
          id="as-idle"
          label="Team inactive for (minutes)"
          error={fieldError(state, "idleMinutes")}
        >
          <Input
            id="as-idle"
            name="idleMinutes"
            type="number"
            min={1}
            max={1440}
            defaultValue={idleMinutes}
            className="max-w-32"
          />
        </Field>
        {readOnly ? null : (
          <SubmitButton variant="outline" pendingText="Saving…">
            Save
          </SubmitButton>
        )}
      </fieldset>
    </form>
  );
}

export function TestConsole({ slug }: { slug: string }) {
  const [state, action] = useActionState(testAssistantAction, null);
  const result = state?.ok ? state.data : null;
  return (
    <div className="space-y-4">
      <form action={action} className="space-y-3">
        <input type="hidden" name="slug" value={slug} />
        <Field
          id="as-test-q"
          label="Ask like a customer would"
          hint="Nothing is sent to anyone. Test questions count towards AI usage."
          error={fieldError(state, "question")}
        >
          <Input
            id="as-test-q"
            name="question"
            required
            maxLength={1000}
            placeholder="Kandy walata delivery kiyada?"
          />
        </Field>
        <SubmitButton pendingText="Thinking…">Ask</SubmitButton>
      </form>
      {state && !state.ok ? <Alert variant="error">{state.error}</Alert> : null}
      {result ? (
        <div className="space-y-3 rounded-md border border-border p-4" data-testid="test-result">
          <div className="flex flex-wrap items-center gap-2">
            {result.decision === "send" ? (
              <Badge variant="success">
                {result.action === "clarify" ? "Would ask a question" : "Would answer"}
              </Badge>
            ) : (
              <Badge variant="warning">Would hand over to your team</Badge>
            )}
            <Badge variant="neutral">
              Reply language: {LANGUAGE[result.language] ?? result.language}
            </Badge>
            {result.mock ? (
              <Badge variant="warning" data-testid="mock-assistant-badge">
                MOCK assistant — not an AI model
              </Badge>
            ) : (
              <Badge variant="neutral">{result.model}</Badge>
            )}
          </div>
          {result.reply ? (
            <p
              className="whitespace-pre-wrap rounded-md bg-muted p-3 text-sm"
              data-testid="test-reply"
            >
              {result.reply}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              No answer would be sent: {REASON[result.reason ?? "other"] ?? "it needs a person"}.
            </p>
          )}
          {result.flags.length ? (
            <p className="text-xs text-muted-foreground">Checks: {result.flags.join(", ")}</p>
          ) : null}
          <div>
            <p className="text-xs font-medium text-muted-foreground">
              Knowledge used ({result.passages.length})
            </p>
            {result.passages.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing in your knowledge matched.</p>
            ) : (
              <ul className="mt-1 space-y-2">
                {result.passages.map((p) => (
                  <li key={p.ref} className="rounded border border-border p-2 text-xs">
                    <span className="font-medium">
                      {p.title ?? "Untitled"} · match {Math.round(p.similarity * 100)}%
                    </span>
                    {p.cited ? (
                      <Badge variant="success" className="ml-2">
                        Cited
                      </Badge>
                    ) : null}
                    <p className="mt-1 text-muted-foreground">{p.excerpt}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
