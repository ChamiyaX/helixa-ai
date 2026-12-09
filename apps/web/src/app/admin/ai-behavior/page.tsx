import type { Metadata } from "next";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/feedback";
import { loadGlobalBehavior } from "./data";
import { BehaviorSettingsForm } from "./forms";

export const metadata: Metadata = { title: "Global AI Behavior" };

export default async function GlobalAiBehaviorPage() {
  const b = await loadGlobalBehavior();
  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>How it is applied</CardTitle>
          <CardDescription>
            Each reply is built in this order, highest priority first:
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ol className="list-inside list-decimal space-y-1 text-sm">
            <li>Protected platform core rules (fixed; nobody can change them)</li>
            <li>
              <strong>Global settings</strong> (this page)
            </li>
            <li>
              <strong>Global custom instructions</strong> (by priority)
            </li>
            <li>The business&rsquo;s own knowledge and verified data</li>
            <li>The customer conversation</li>
          </ol>
          <p className="mt-3 text-sm text-muted-foreground">
            Do not put business-specific facts (prices, addresses, offers) here: they would reach
            every business&rsquo;s customers. Those belong in each business&rsquo;s knowledge.
          </p>
        </CardContent>
      </Card>
      {!b.valid ? (
        <Alert variant="warning">
          The stored configuration was not valid, so every assistant is using the platform defaults
          (shown below). Save to store a valid configuration.
        </Alert>
      ) : null}
      <BehaviorSettingsForm
        config={b.config}
        version={b.version}
        enabledInstructions={b.instructions.filter((i) => i.enabled).length}
      />
    </>
  );
}
