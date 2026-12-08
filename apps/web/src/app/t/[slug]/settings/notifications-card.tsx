import Link from "next/link";
import {
  maskPhone,
  NOTIFICATION_EVENT_LABELS,
  notificationErrorText,
  type NotificationEvent,
} from "@helixa/core/notifications";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, Badge } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatDateTime } from "@/lib/utils";
import {
  NotificationNumberForm,
  NotificationPrefsForm,
  RemoveNumberForm,
  RetryNotificationForm,
  TestNotificationForm,
  VerifyNumberForm,
} from "./notification-forms";

const STATUS: Record<string, { label: string; variant: "success" | "danger" | "neutral" }> = {
  sent: { label: "Sent", variant: "success" },
  failed: { label: "Not sent", variant: "danger" },
  queued: { label: "Waiting", variant: "neutral" },
  sending: { label: "Sending", variant: "neutral" },
};
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Personal WhatsApp notifications: the owner's own number (masked), its
 * verification, what to be told about, and the delivery history. Owners and
 * admins only (the database returns nothing to other roles).
 */
export async function NotificationsCard({
  tenantId,
  slug,
  active,
}: {
  tenantId: string;
  slug: string;
  active: boolean;
}) {
  const supabase = await createClient();
  const now = new Date().getTime();
  const [{ data: s }, { data: links }, { data: history }, { count: failed }] = await Promise.all([
    supabase
      .from("owner_notification_settings")
      .select(
        "phone_e164, verified_at, verify_expires_at, enabled, notify_human_handover, notify_customer_details, notify_conversation_summary, notify_last_customer_message, notify_urgent_messages, notify_new_orders, notify_order_status_changes",
      )
      .eq("tenant_id", tenantId)
      .maybeSingle(),
    supabase
      .from("whatsapp_connections")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("provider", "baileys")
      .eq("status", "connected")
      .limit(1),
    supabase
      .from("owner_notifications")
      .select("id, event_type, recipient, status, attempt_count, last_error, created_at, sent_at")
      .eq("tenant_id", tenantId)
      .order("created_at", { ascending: false })
      .limit(15),
    supabase
      .from("owner_notifications")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId)
      .eq("status", "failed")
      .gte("created_at", new Date(now - 7 * DAY_MS).toISOString()),
  ]);

  const linked = (links ?? []).length > 0;
  const phone = s?.phone_e164 ?? null;
  const verified = Boolean(phone && s?.verified_at);
  const latest = (history ?? []).find((h) => h.event_type !== "verification") ?? null;

  return (
    <Card data-testid="owner-notifications">
      <CardHeader>
        <CardTitle>Personal WhatsApp notifications</CardTitle>
        <CardDescription>
          Get a WhatsApp message on your own phone when a customer needs a person. It is sent from
          your business WhatsApp number to your personal number.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {!linked ? (
          <Alert variant="warning" data-testid="notify-no-link">
            These notifications are sent from a business number linked with a QR code, and none is
            connected right now.{" "}
            <Link href={`/t/${slug}/whatsapp`} className="underline">
              Open the WhatsApp page
            </Link>{" "}
            to link it. Until then nothing is sent.
          </Alert>
        ) : null}

        {!active ? (
          <p className="text-sm text-muted-foreground">
            Unavailable while the workspace is inactive.
          </p>
        ) : !phone ? (
          <NotificationNumberForm slug={slug} />
        ) : (
          <>
            <section className="space-y-3">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-sm text-muted-foreground">Personal number</span>
                <span className="text-sm font-medium tabular-nums" data-testid="notify-number">
                  {maskPhone(phone)}
                </span>
                <Badge variant={verified ? "success" : "warning"} data-testid="notify-verified">
                  {verified ? "Verified" : "Not verified"}
                </Badge>
                {verified ? (
                  <Badge variant={s?.enabled ? "success" : "neutral"} data-testid="notify-enabled">
                    {s?.enabled ? "Notifications on" : "Notifications off"}
                  </Badge>
                ) : null}
              </div>
              {!verified ? (
                <>
                  <p className="text-sm text-muted-foreground">
                    Nothing is sent to this number until it is verified.
                  </p>
                  <VerifyNumberForm slug={slug} />
                </>
              ) : null}
              <div className="flex flex-wrap items-start gap-3">
                <RemoveNumberForm slug={slug} />
              </div>
              <details className="rounded-lg border border-border p-4">
                <summary className="cursor-pointer text-sm font-medium">Change the number</summary>
                <div className="mt-4">
                  <NotificationNumberForm slug={slug} changing />
                </div>
              </details>
            </section>

            {verified ? (
              <>
                <NotificationPrefsForm
                  slug={slug}
                  prefs={{
                    enabled: s?.enabled ?? true,
                    humanHandover: s?.notify_human_handover ?? true,
                    customerDetails: s?.notify_customer_details ?? true,
                    conversationSummary: s?.notify_conversation_summary ?? true,
                    lastCustomerMessage: s?.notify_last_customer_message ?? true,
                    urgent: s?.notify_urgent_messages ?? false,
                    newOrders: s?.notify_new_orders ?? false,
                    orderStatus: s?.notify_order_status_changes ?? false,
                  }}
                />
                <section className="space-y-2">
                  <TestNotificationForm slug={slug} />
                  <p className="text-sm text-muted-foreground" data-testid="notify-latest">
                    {latest
                      ? `Last notification: ${STATUS[latest.status]?.label ?? latest.status}, ${formatDateTime(latest.sent_at ?? latest.created_at)}.`
                      : "No notifications sent yet."}
                    {failed ? ` ${failed} could not be sent in the last 7 days.` : ""}
                  </p>
                </section>
              </>
            ) : null}
          </>
        )}

        {(history ?? []).length > 0 ? (
          <section className="space-y-2">
            <h3 className="text-sm font-medium">Notification history</h3>
            <div className="overflow-x-auto">
              <Table data-testid="notify-history">
                <THead>
                  <TR>
                    <TH>Date</TH>
                    <TH>Event</TH>
                    <TH>To</TH>
                    <TH>Status</TH>
                    <TH>Tries</TH>
                    <TH />
                  </TR>
                </THead>
                <TBody>
                  {(history ?? []).map((h) => {
                    const st = STATUS[h.status] ?? { label: h.status, variant: "neutral" as const };
                    const canRetry =
                      active &&
                      verified &&
                      h.status === "failed" &&
                      h.event_type !== "verification" &&
                      now - new Date(h.created_at).getTime() < DAY_MS;
                    return (
                      <TR key={h.id}>
                        <TD className="whitespace-nowrap">{formatDateTime(h.created_at)}</TD>
                        <TD>
                          {NOTIFICATION_EVENT_LABELS[h.event_type as NotificationEvent] ??
                            h.event_type}
                        </TD>
                        <TD className="whitespace-nowrap tabular-nums">{maskPhone(h.recipient)}</TD>
                        <TD>
                          <Badge variant={st.variant}>{st.label}</Badge>
                          {h.status === "failed" ? (
                            <span className="mt-1 block text-xs text-muted-foreground">
                              {notificationErrorText(h.last_error)}
                            </span>
                          ) : null}
                        </TD>
                        <TD className="tabular-nums">{h.attempt_count}</TD>
                        <TD>{canRetry ? <RetryNotificationForm slug={slug} id={h.id} /> : null}</TD>
                      </TR>
                    );
                  })}
                </TBody>
              </Table>
            </div>
          </section>
        ) : null}
      </CardContent>
    </Card>
  );
}
