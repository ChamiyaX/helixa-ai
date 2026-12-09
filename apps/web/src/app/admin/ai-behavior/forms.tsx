"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import {
  AFTER_HANDOVER,
  CLOSING_OPTIONS,
  DEFAULT_BEHAVIOR,
  EMOJI_OPTIONS,
  ENGAGEMENT_OPTIONS,
  GREETING_OPTIONS,
  IMAGE_MODES,
  LANGUAGE_MODES,
  PERSONALITIES,
  RECOMMENDATION_OPTIONS,
  REPEATED_QUESTIONS,
  RESPONSE_LENGTHS,
  SINGLISH_STYLES,
  SINHALA_STYLES,
  STOCK_DISPLAY,
  TONE_OPTIONS,
  UNKNOWN_OPTIONS,
  behaviorConfigSchema,
  type BehaviorConfig,
  type Personality,
} from "@helixa/ai/behavior";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/feedback";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { FormMessage, submitKeepingValues } from "@/components/shared";
import { resetBehaviorAction, saveBehaviorAction } from "./actions";

type SectionKey = keyof BehaviorConfig;
type Control =
  | { kind: "select"; key: string; label: string; options: Record<string, string>; hint?: string }
  | { kind: "toggle"; key: string; label: string; hint?: string }
  | { kind: "number"; key: string; label: string; min: number; max: number; hint?: string }
  | { kind: "text"; key: string; label: string; max: number; hint?: string }
  | { kind: "traits" };

/** The ten settings sections (spec §11; the eleventh, custom instructions, has its own tab). */
const SECTIONS: { key: SectionKey; title: string; description: string; controls: Control[] }[] = [
  {
    key: "personality",
    title: "1. Personality",
    description: "The assistant's character. Pick one to four traits.",
    controls: [
      { kind: "traits" },
      {
        kind: "text",
        key: "custom",
        label: "Custom personality description (optional)",
        max: 600,
        hint: "e.g. Patient and reassuring, like an experienced shop assistant.",
      },
    ],
  },
  {
    key: "communication",
    title: "2. Communication style",
    description: "Length, tone, emojis, greetings and closings.",
    controls: [
      { kind: "select", key: "length", label: "Response length", options: RESPONSE_LENGTHS },
      { kind: "select", key: "tone", label: "Tone", options: TONE_OPTIONS },
      {
        kind: "select",
        key: "emoji",
        label: "Emoji usage",
        options: EMOJI_OPTIONS,
        hint: "Enforced on every reply: extra emojis are removed.",
      },
      { kind: "select", key: "greeting", label: "Greeting", options: GREETING_OPTIONS },
      { kind: "select", key: "closing", label: "Closing", options: CLOSING_OPTIONS },
      {
        kind: "toggle",
        key: "natural",
        label: "Natural, human-like replies (no robotic phrasing)",
      },
      { kind: "toggle", key: "avoidRepetition", label: "Avoid repeating the same phrases" },
      { kind: "toggle", key: "avoidIntroductions", label: "No unnecessary introductions" },
    ],
  },
  {
    key: "language",
    title: "3. Language",
    description: "Sinhala, Singlish and English.",
    controls: [
      { kind: "select", key: "mode", label: "Reply language", options: LANGUAGE_MODES },
      {
        kind: "toggle",
        key: "allowSwitching",
        label: "Follow the customer when they switch language mid-chat",
        hint: "Off: the chat stays in the language it started in.",
      },
      { kind: "toggle", key: "understandMixed", label: "Understand mixed-language messages" },
      { kind: "select", key: "sinhalaStyle", label: "Sinhala style", options: SINHALA_STYLES },
      { kind: "select", key: "singlishStyle", label: "Singlish style", options: SINGLISH_STYLES },
    ],
  },
  {
    key: "sales",
    title: "4. Sales behavior",
    description: "How the assistant sells. It never invents offers or prices.",
    controls: [
      { kind: "toggle", key: "intentDetection", label: "Detect buying intent" },
      {
        kind: "select",
        key: "recommendations",
        label: "Product recommendations",
        options: RECOMMENDATION_OPTIONS,
      },
      { kind: "toggle", key: "upselling", label: "Upselling (a better fitting option)" },
      { kind: "toggle", key: "crossSelling", label: "Cross-selling (a matching extra)" },
      { kind: "toggle", key: "objectionHandling", label: "Handle objections calmly" },
      { kind: "toggle", key: "followUpQuestions", label: "Ask a helpful follow-up question" },
      { kind: "select", key: "engagement", label: "Engagement", options: ENGAGEMENT_OPTIONS },
      { kind: "toggle", key: "explainSimply", label: "Explain products simply" },
    ],
  },
  {
    key: "products",
    title: "5. Product behavior",
    description: "Prices and stock always come from the business's live catalog.",
    controls: [
      { kind: "select", key: "stockDisplay", label: "Stock", options: STOCK_DISPLAY },
      { kind: "toggle", key: "mentionPrice", label: "Mention the price when describing a product" },
    ],
  },
  {
    key: "images",
    title: "6. Image handling",
    description:
      "Consent is kept in the conversation by the backend: a photo goes out only after a clear yes (Sinhala, Singlish or English) or an explicit request, and each product is offered once per chat.",
    controls: [
      { kind: "select", key: "mode", label: "Product photos", options: IMAGE_MODES },
      {
        kind: "number",
        key: "offerMinutes",
        label: "An offer waits for an answer for (minutes)",
        min: 5,
        max: 1440,
      },
      { kind: "number", key: "maxPhotos", label: "Photos per reply (at most)", min: 1, max: 3 },
    ],
  },
  {
    key: "orders",
    title: "7. Orders & bookings",
    description:
      "Orders are always quoted, then placed only after the customer confirms, by the database. A reply that claims an order, booking or payment the system did not make is blocked and handed to the team. Bookings and appointments are handed to the team.",
    controls: [
      {
        kind: "number",
        key: "maxDetailRequests",
        label: "Ask for missing order details at most (times) before handing over",
        min: 1,
        max: 3,
      },
      { kind: "toggle", key: "statusQuestions", label: "Answer order status questions" },
    ],
  },
  {
    key: "knowledge",
    title: "8. Knowledge & accuracy",
    description:
      "Always: only the business's own knowledge and verified data; never invented prices, stock, policies or promises; never another business's information.",
    controls: [
      {
        kind: "select",
        key: "unknown",
        label: "When the answer is not known",
        options: UNKNOWN_OPTIONS,
      },
      { kind: "toggle", key: "clarifyUnclear", label: "Ask when a message is unclear" },
    ],
  },
  {
    key: "handover",
    title: "9. Human handover",
    description: "When the team takes over, and what happens next.",
    controls: [
      {
        kind: "toggle",
        key: "onHumanRequest",
        label: "Hand over at once when the customer asks for a person",
      },
      { kind: "toggle", key: "onComplaint", label: "Hand over complaints" },
      { kind: "toggle", key: "onAngry", label: "Hand over angry or dissatisfied customers" },
      {
        kind: "number",
        key: "maxClarifications",
        label: "Clarifying questions in a row before handing over (0 = no limit)",
        min: 0,
        max: 5,
      },
      { kind: "toggle", key: "includeSummary", label: "Write a summary for the team" },
      {
        kind: "toggle",
        key: "notifyOwner",
        label: "Notify the business when a chat is handed over",
      },
      {
        kind: "select",
        key: "afterHandover",
        label: "After a handover",
        options: AFTER_HANDOVER,
      },
      {
        kind: "number",
        key: "idleMinutes",
        label: "Team idle time before the assistant answers again (minutes)",
        min: 1,
        max: 1440,
        hint: "A business can wait longer or switch this off, never less.",
      },
    ],
  },
  {
    key: "conversation",
    title: "10. Conversation management",
    description: "Context, repeated questions and consistency.",
    controls: [
      {
        kind: "number",
        key: "historyTurns",
        label: "Earlier messages the assistant reads",
        min: 4,
        max: 20,
      },
      {
        kind: "select",
        key: "repeatedQuestions",
        label: "Repeated questions",
        options: REPEATED_QUESTIONS,
      },
      { kind: "toggle", key: "consistency", label: "Stay consistent with earlier answers" },
    ],
  },
];

type State = Parameters<typeof saveBehaviorAction>[0];

export function BehaviorSettingsForm({
  config,
  version,
  enabledInstructions,
}: {
  config: BehaviorConfig;
  version: number;
  enabledInstructions: number;
}) {
  const [value, setValue] = useState<BehaviorConfig>(config);
  // A newer saved version (save, reset, restore): show it, keeping any message.
  const [base, setBase] = useState(config);
  if (JSON.stringify(base) !== JSON.stringify(config)) {
    setBase(config);
    setValue(config);
  }
  const [state, action, pending] = useActionState<State, FormData>(saveBehaviorAction, null);
  const check = behaviorConfigSchema.safeParse(value);
  const dirty = JSON.stringify(value) !== JSON.stringify(base);

  const set = (section: SectionKey, key: string, v: unknown) =>
    setValue((cur) => ({ ...cur, [section]: { ...cur[section], [key]: v } }));
  const get = (section: SectionKey, key: string) =>
    (value[section] as Record<string, unknown>)[key];

  return (
    <div className="space-y-4">
      <form
        onSubmit={submitKeepingValues(action)}
        className="space-y-4"
        data-testid="behavior-settings"
      >
        <input type="hidden" name="version" value={version} />
        <input type="hidden" name="config" value={JSON.stringify(value)} />
        {SECTIONS.map((s) => (
          <Card key={s.key} data-testid={`section-${s.key}`}>
            <CardHeader>
              <CardTitle>{s.title}</CardTitle>
              <CardDescription>{s.description}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              {s.controls.map((c) => {
                if (c.kind === "traits") {
                  const traits = value.personality.traits;
                  return (
                    <fieldset key="traits" className="space-y-2 sm:col-span-2">
                      <legend className="text-sm font-medium">Personality traits</legend>
                      <div className="flex flex-wrap gap-2">
                        {(Object.keys(PERSONALITIES) as Personality[]).map((p) => {
                          const on = traits.includes(p);
                          return (
                            <label
                              key={p}
                              className="flex cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm"
                            >
                              <input
                                type="checkbox"
                                checked={on}
                                onChange={() =>
                                  set(
                                    "personality",
                                    "traits",
                                    on ? traits.filter((t) => t !== p) : [...traits, p],
                                  )
                                }
                              />
                              {PERSONALITIES[p]}
                            </label>
                          );
                        })}
                      </div>
                      {traits.length < 1 || traits.length > 4 ? (
                        <p className="text-xs text-destructive" role="alert">
                          Pick one to four traits.
                        </p>
                      ) : null}
                    </fieldset>
                  );
                }
                const id = `${s.key}-${c.key}`;
                const current = get(s.key, c.key);
                if (c.kind === "toggle") {
                  return (
                    <label key={id} className="flex items-start gap-2 text-sm sm:col-span-2">
                      <input
                        id={id}
                        type="checkbox"
                        className="mt-0.5"
                        checked={current === true}
                        onChange={(e) => set(s.key, c.key, e.target.checked)}
                      />
                      <span>
                        {c.label}
                        {c.hint ? (
                          <span className="block text-xs text-muted-foreground">{c.hint}</span>
                        ) : null}
                      </span>
                    </label>
                  );
                }
                if (c.kind === "select") {
                  return (
                    <Field key={id} id={id} label={c.label} hint={c.hint}>
                      <Select
                        id={id}
                        value={String(current)}
                        onChange={(e) => set(s.key, c.key, e.target.value)}
                      >
                        {Object.entries(c.options).map(([k, label]) => (
                          <option key={k} value={k}>
                            {label}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  );
                }
                if (c.kind === "number") {
                  const n = Number(current);
                  const bad = !Number.isInteger(n) || n < c.min || n > c.max;
                  return (
                    <Field
                      key={id}
                      id={id}
                      label={c.label}
                      hint={c.hint ?? `${c.min} to ${c.max}.`}
                      error={bad ? [`Enter a whole number from ${c.min} to ${c.max}.`] : undefined}
                    >
                      <Input
                        id={id}
                        type="number"
                        min={c.min}
                        max={c.max}
                        step={1}
                        value={Number.isNaN(n) ? "" : n}
                        aria-invalid={bad}
                        onChange={(e) =>
                          set(
                            s.key,
                            c.key,
                            e.target.value === "" ? Number.NaN : Number(e.target.value),
                          )
                        }
                      />
                    </Field>
                  );
                }
                return (
                  <div key={id} className="sm:col-span-2">
                    <Field id={id} label={c.label} hint={c.hint}>
                      <textarea
                        id={id}
                        rows={2}
                        maxLength={c.max}
                        value={String(current ?? "")}
                        onChange={(e) => set(s.key, c.key, e.target.value)}
                        className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-accent"
                      />
                    </Field>
                  </div>
                );
              })}
            </CardContent>
          </Card>
        ))}
        <Card data-testid="section-instructions">
          <CardHeader>
            <CardTitle>11. Custom instructions</CardTitle>
            <CardDescription>
              {enabledInstructions} enabled. Any extra rule, with a category and a priority.{" "}
              <Link href="/admin/ai-behavior/instructions" className="text-accent hover:underline">
                Manage custom instructions
              </Link>
            </CardDescription>
          </CardHeader>
        </Card>

        <div className="sticky bottom-0 z-10 space-y-2 border-t border-border bg-background/90 py-3 backdrop-blur">
          <FormMessage state={state} />
          {!check.success ? (
            <Alert variant="warning">
              Fix the highlighted settings before saving. Nothing invalid is ever saved.
            </Alert>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="submit"
              disabled={pending || !check.success || !dirty}
              aria-busy={pending}
            >
              {pending ? "Saving…" : "Save Changes"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={!dirty || pending}
              onClick={() => setValue(base)}
            >
              Discard changes
            </Button>
            {dirty ? <span className="text-xs text-muted-foreground">Unsaved changes</span> : null}
          </div>
        </div>
      </form>
      <ResetDefaults
        version={version}
        isDefault={JSON.stringify(config) === JSON.stringify(DEFAULT_BEHAVIOR)}
      />
    </div>
  );
}

function ResetDefaults({ version, isDefault }: { version: number; isDefault: boolean }) {
  const [state, action, pending] = useActionState<State, FormData>(resetBehaviorAction, null);
  const [open, setOpen] = useState(false);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Reset to Defaults</CardTitle>
        <CardDescription>
          Puts every setting above back to the platform default. Custom instructions are kept. The
          current settings stay in the history and can be restored.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        <FormMessage state={state} />
        {open ? (
          <form
            onSubmit={submitKeepingValues(action)}
            className="flex flex-wrap items-center gap-2"
          >
            <input type="hidden" name="version" value={version} />
            <input type="hidden" name="confirm" value="reset" />
            <span className="text-sm">Reset every setting for every business?</span>
            <Button type="submit" variant="destructive" size="sm" disabled={pending}>
              {pending ? "Resetting…" : "Yes, reset to defaults"}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </form>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isDefault}
            onClick={() => setOpen(true)}
          >
            Reset to Defaults
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
