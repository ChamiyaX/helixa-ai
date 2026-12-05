import type { Metadata } from "next";
import Link from "next/link";
import type { LeadField } from "@helixa/core/automation";
import { can } from "@helixa/core/rbac";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/utils";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge, EmptyState } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { contactLabel } from "../inbox/shared";
import { LEAD_STATUS_LABELS, LeadStatusForm } from "./forms";

export const metadata: Metadata = { title: "Leads" };

const CAPTURE: Record<string, { label: string; badge: "success" | "neutral" | "warning" }> = {
  collecting: { label: "Answering", badge: "warning" },
  awaiting_consent: { label: "Answering", badge: "warning" },
  complete: { label: "Complete", badge: "success" },
  abandoned: { label: "Stopped", badge: "neutral" },
};

export default async function LeadsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { tenant, role } = await getTenantContext(slug);
  const canEdit = can(role, "conversations.reply") && tenant.status === "active";
  const supabase = await createClient();
  const { data: leads, error } = await supabase
    .from("leads")
    .select(
      "id, status, answers, fields, capture_status, conversation_id, created_at, contacts (profile_name, app_contact_name, wa_id, username, follow_up_consent_at)",
    )
    .eq("tenant_id", tenant.id)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw new Error("Failed to load leads.");

  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Leads</h1>
      <p className="text-sm text-muted-foreground">
        Answers customers gave to your lead questions on WhatsApp (newest first).
      </p>
      <Card className="mt-6">
        <CardHeader>
          <CardTitle>All leads</CardTitle>
          <CardDescription>Set up the questions under Automation.</CardDescription>
        </CardHeader>
        <CardContent>
          {(leads ?? []).length === 0 ? (
            <EmptyState
              title="No leads yet"
              description="Add lead questions and a keyword rule that starts them under Automation."
            />
          ) : (
            <Table data-testid="leads">
              <THead>
                <TR>
                  <TH>Customer</TH>
                  <TH>Answers</TH>
                  <TH>Progress</TH>
                  <TH>Follow-up consent</TH>
                  <TH>Status</TH>
                  <TH>Received</TH>
                </TR>
              </THead>
              <TBody>
                {(leads ?? []).map((l) => {
                  const fields = (Array.isArray(l.fields) ? l.fields : []) as LeadField[];
                  const answers = (l.answers ?? {}) as Record<string, string | null>;
                  const capture = CAPTURE[l.capture_status] ?? CAPTURE.collecting!;
                  return (
                    <TR key={l.id} data-testid="lead-row">
                      <TD>
                        {l.conversation_id ? (
                          <Link
                            href={`/t/${tenant.slug}/inbox/${l.conversation_id}`}
                            className="text-primary hover:underline"
                          >
                            {contactLabel(l.contacts)}
                          </Link>
                        ) : (
                          contactLabel(l.contacts)
                        )}
                      </TD>
                      <TD>
                        <dl className="space-y-0.5 text-xs">
                          {fields.map((f) => (
                            <div key={f.key} className="flex gap-1">
                              <dt className="text-muted-foreground">{f.label}:</dt>
                              <dd>{answers[f.key] ?? "—"}</dd>
                            </div>
                          ))}
                        </dl>
                      </TD>
                      <TD>
                        <Badge variant={capture.badge}>{capture.label}</Badge>
                      </TD>
                      <TD className="text-xs">{l.contacts?.follow_up_consent_at ? "Yes" : "No"}</TD>
                      <TD>
                        {canEdit ? (
                          <LeadStatusForm slug={tenant.slug} leadId={l.id} status={l.status} />
                        ) : (
                          (LEAD_STATUS_LABELS[l.status] ?? l.status)
                        )}
                      </TD>
                      <TD className="whitespace-nowrap">{formatDateTime(l.created_at)}</TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}
