import type { Metadata } from "next";
import Link from "next/link";
import { parseBehavior } from "@helixa/ai/behavior";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/utils";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/feedback";
import { loadGlobalBehavior } from "../data";
import { RestoreVersion } from "./restore";

export const metadata: Metadata = { title: "History · Global AI Behavior" };

const HISTORY_LIMIT = 100;

/** Flatten {section: {field: v}} to {"section.field": v} for a readable comparison. */
function flatten(config: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [section, fields] of Object.entries(parseBehavior(config).config)) {
    for (const [field, v] of Object.entries(fields as Record<string, unknown>)) {
      out[`${section}.${field}`] = JSON.stringify(v);
    }
  }
  return out;
}

type Snapshot = {
  id: string;
  title: string;
  enabled: boolean;
  priority: number;
  description: string;
};

/** Every saved version (spec §16); any of them can be restored as a new version. */
export default async function HistoryPage() {
  const b = await loadGlobalBehavior("/admin/ai-behavior/history");
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("ai_behavior_versions")
    .select("version, change, restored_from, created_at, created_by, config, instructions")
    .order("version", { ascending: false })
    .limit(HISTORY_LIMIT);
  if (error) throw new Error("Failed to load the history.");
  const ids = [...new Set(data.map((v) => v.created_by).filter((x): x is string => !!x))];
  const { data: people } = ids.length
    ? await supabase.from("profiles").select("id, email").in("id", ids)
    : { data: [] };
  const email = new Map((people ?? []).map((p) => [p.id, p.email]));
  const current = data.find((v) => v.version === b.version);
  const now = flatten(current?.config ?? b.config);
  const nowInstructions = JSON.stringify(current?.instructions ?? null);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Version history</CardTitle>
        <CardDescription>
          Every change is a version. Restoring one makes it active again as a new version; the
          history itself never changes. Field-by-field changes (previous and new value) are in the{" "}
          <Link href="/admin/audit?module=ai" className="text-accent hover:underline">
            audit log
          </Link>
          .
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ol className="divide-y divide-border" data-testid="behavior-history">
          {data.map((v) => {
            const then = flatten(v.config);
            const changed = Object.keys(now).filter((k) => now[k] !== then[k]);
            const list = (Array.isArray(v.instructions) ? v.instructions : []) as Snapshot[];
            const sameInstructions = JSON.stringify(v.instructions) === nowInstructions;
            const active = v.version === b.version;
            return (
              <li key={v.version} className="space-y-1 py-3" data-version={v.version}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">Version {v.version}</span>
                  {active ? <Badge variant="success">Active</Badge> : null}
                  {v.restored_from ? (
                    <Badge variant="neutral">Restored from version {v.restored_from}</Badge>
                  ) : null}
                  <span className="text-sm">{v.change}</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {formatDateTime(v.created_at)} ·{" "}
                  {v.created_by ? (email.get(v.created_by) ?? "a platform admin") : "system"} ·{" "}
                  {list.length} custom instruction{list.length === 1 ? "" : "s"} (
                  {list.filter((i) => i.enabled).length} enabled)
                </p>
                {!active ? (
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <p className="text-xs text-muted-foreground">
                      Compared with the active version:{" "}
                      {changed.length
                        ? `${changed.length} setting${changed.length === 1 ? "" : "s"} differ (${changed.slice(0, 4).join(", ")}${changed.length > 4 ? ", …" : ""})`
                        : "same settings"}
                      {sameInstructions ? ", same instructions." : ", different instructions."}
                    </p>
                    <RestoreVersion target={v.version} version={b.version} />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>
        {data.length === HISTORY_LIMIT ? (
          <p className="pt-3 text-xs text-muted-foreground">
            The latest {HISTORY_LIMIT} versions are shown.
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
