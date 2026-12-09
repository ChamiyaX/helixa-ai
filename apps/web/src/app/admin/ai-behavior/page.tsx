import type { Metadata } from "next";
import Link from "next/link";
import { getPlatformContext } from "@/lib/platform";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/utils";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/feedback";
import { GlobalAiBehaviorForm } from "./forms";

export const metadata: Metadata = { title: "Global AI Behavior" };

/** Shared chatbot behaviour for every business. Platform admins edit; support staff read. */
export default async function GlobalAiBehaviorPage() {
  const { isAdmin } = await getPlatformContext("/admin/ai-behavior");
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("platform_ai_settings")
    .select("instructions, version, updated_at, updated_by")
    .maybeSingle();
  if (error || !data) throw new Error("Failed to load the Global AI Behavior.");
  const { data: editor } = data.updated_by
    ? await supabase.from("profiles").select("email").eq("id", data.updated_by).maybeSingle()
    : { data: null };

  return (
    <>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Global AI Behavior</h1>
        <p className="text-sm text-muted-foreground">
          One set of instructions shared by every business&rsquo;s WhatsApp assistant.
        </p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>How it is applied</CardTitle>
          <CardDescription>
            Each reply is built in this order, highest priority first:
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ol className="list-inside list-decimal space-y-1 text-sm">
            <li>Protected platform core rules (fixed in code; nobody can change them)</li>
            <li>
              <strong>Global AI Behavior</strong> (this page)
            </li>
            <li>
              The business&rsquo;s own knowledge and verified data (its profile, catalog,
              instructions)
            </li>
            <li>The customer conversation</li>
          </ol>
          <p className="mt-3 text-sm text-muted-foreground">
            Do not put business-specific facts (prices, addresses, offers) here: they would be shown
            to every business&rsquo;s customers. Those belong in each business&rsquo;s knowledge.
          </p>
        </CardContent>
      </Card>
      {!isAdmin ? (
        <Alert>Support staff can read this; only platform admins can change it.</Alert>
      ) : null}
      <Card>
        <CardHeader>
          <CardTitle>Instructions</CardTitle>
          <CardDescription>
            Version {data.version}
            {data.updated_by
              ? ` · last changed ${formatDateTime(data.updated_at)} by ${editor?.email ?? "a platform admin"}`
              : " · not changed yet"}
            {" · "}
            <Link href="/admin/audit?module=ai" className="text-accent hover:underline">
              History
            </Link>
          </CardDescription>
        </CardHeader>
        <CardContent>
          <GlobalAiBehaviorForm
            key={data.version}
            instructions={data.instructions}
            version={data.version}
            canEdit={isAdmin}
          />
        </CardContent>
      </Card>
    </>
  );
}
