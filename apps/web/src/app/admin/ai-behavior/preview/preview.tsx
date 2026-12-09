"use client";

import { useActionState, useState } from "react";
import { PRIORITIES } from "@helixa/ai/behavior";
import {
  PREVIEW_SAMPLES,
  PREVIEW_SCENARIOS,
  type PreviewScenario,
} from "@helixa/ai/preview-samples";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, Badge } from "@/components/ui/feedback";
import { Field, Select } from "@/components/ui/form-controls";
import { FormMessage, fieldError, submitKeepingValues } from "@/components/shared";
import { previewBehaviorAction } from "../actions";

const LANGUAGE: Record<string, string> = {
  en: "English",
  si: "Sinhala",
  singlish: "Singlish",
  unknown: "Unclear",
};

/** Spec §12: try the active behaviour on a sample business. Nothing is sent or stored. */
export function BehaviorPreview({ version }: { version: number }) {
  const [state, action, pending] = useActionState(previewBehaviorAction, null);
  const [message, setMessage] = useState("");
  const [scenario, setScenario] = useState<PreviewScenario>("normal");
  const result = state?.ok ? state.data : null;

  return (
    <div className="space-y-4">
      <Alert>
        Safe test mode: replies come from the real assistant pipeline with the active behaviour
        (version {version}), on a built-in <strong>sample business</strong>. No customer is
        messaged, no order is created and nothing is saved.
      </Alert>
      <Card>
        <CardHeader>
          <CardTitle>Test a message</CardTitle>
          <CardDescription>Type a customer message or pick a sample.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2" aria-label="Sample messages">
            {PREVIEW_SAMPLES.map((s) => (
              <Button
                key={`${s.language}-${s.label}`}
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setMessage(s.text);
                  setScenario(s.scenario);
                }}
              >
                <span className="text-muted-foreground">{LANGUAGE[s.language]}:</span> {s.label}
              </Button>
            ))}
          </div>
          <form onSubmit={submitKeepingValues(action)} className="space-y-3">
            <Field id="pv-scenario" label="Situation">
              <Select
                id="pv-scenario"
                name="scenario"
                value={scenario}
                onChange={(e) => setScenario(e.target.value as PreviewScenario)}
              >
                {Object.entries(PREVIEW_SCENARIOS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field id="pv-message" label="Customer message" error={fieldError(state, "message")}>
              <textarea
                id="pv-message"
                name="message"
                rows={3}
                maxLength={1000}
                required
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-accent"
              />
            </Field>
            <Button type="submit" disabled={pending || !message.trim()} aria-busy={pending}>
              {pending ? "Running…" : "Run preview"}
            </Button>
          </form>
          {state && !state.ok ? <FormMessage state={state} /> : null}
        </CardContent>
      </Card>

      {result ? (
        <div className="grid gap-4 lg:grid-cols-2" data-testid="preview-result">
          <Card>
            <CardHeader>
              <CardTitle>Result</CardTitle>
              <CardDescription>
                {result.modelCalled ? `Model: ${result.model ?? "—"}` : "Decided without the model"}
                {result.mock ? " (mock)" : ""} · Language: {LANGUAGE[result.detected]} detected,
                reply in {LANGUAGE[result.language]}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <div className="flex flex-wrap gap-2">
                <Badge variant={result.decision === "send" ? "success" : "warning"}>
                  {result.decision === "send" ? "Would reply" : "Would hand over to the team"}
                </Badge>
                {result.handoverReason ? (
                  <Badge variant="neutral">Reason: {result.handoverReason}</Badge>
                ) : null}
                {result.consent ? (
                  <Badge variant="neutral">Photo offer: {result.consent}</Badge>
                ) : null}
              </div>
              {result.reply ? (
                <div
                  className="whitespace-pre-wrap rounded-lg bg-muted px-3 py-2"
                  data-testid="preview-reply"
                >
                  {result.reply}
                </div>
              ) : null}
              {result.photos.length ? <p>Would send photo of: {result.photos.join(", ")}</p> : null}
              {result.photoOffer.length ? (
                <p>
                  Would offer a photo of: {result.photoOffer.join(", ")} (sent only after a yes)
                </p>
              ) : null}
              <div>
                <h3 className="font-medium">What happened</h3>
                <ol className="list-inside list-decimal text-muted-foreground">
                  {result.steps.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ol>
              </div>
              {result.flags.length ? (
                <p className="text-xs text-muted-foreground">Flags: {result.flags.join(", ")}</p>
              ) : null}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Behaviour applied</CardTitle>
              <CardDescription>
                Version {result.applied.version}
                {result.applied.valid ? "" : " (invalid; defaults used)"}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <div>
                <h3 className="font-medium">
                  Custom instructions ({result.applied.instructions.length})
                </h3>
                {result.applied.instructions.length ? (
                  <ol className="list-inside list-decimal" data-testid="preview-instructions">
                    {result.applied.instructions.map((i) => (
                      <li key={i.title}>
                        {i.title}{" "}
                        <span className="text-muted-foreground">
                          · {PRIORITIES[i.priority as keyof typeof PRIORITIES]} · {i.category}
                        </span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="text-muted-foreground">None enabled.</p>
                )}
              </div>
              <details>
                <summary className="cursor-pointer font-medium">
                  Settings rules ({result.applied.settings.length})
                </summary>
                <ul className="mt-2 space-y-1">
                  {result.applied.settings.map((r, i) => (
                    <li key={i}>
                      <span className="text-muted-foreground">{r.section}:</span> {r.text}
                    </li>
                  ))}
                </ul>
              </details>
            </CardContent>
          </Card>
        </div>
      ) : null}
    </div>
  );
}
