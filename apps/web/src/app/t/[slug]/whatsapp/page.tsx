import type { Metadata } from "next";
import Link from "next/link";
import { can } from "@helixa/core/rbac";
import { MOCK_LABEL } from "@helixa/meta/mock";
import { STATE_INFO, explainReason, type ConnectionState } from "@helixa/meta/state";
import { getTenantContext } from "@/lib/auth";
import { baileysEnv } from "@/lib/baileys-env";
import { metaEnv } from "@/lib/meta-env";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/utils";
import { AutoRefresh } from "@/components/auto-refresh";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, Badge } from "@/components/ui/feedback";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { buttonVariants } from "@/components/ui/button";
import { BaileysCard } from "./baileys-card";
import { EmbeddedSignupButton } from "./embedded-signup";
import { DisconnectForm, MockConnectForm, SimulateForm } from "./forms";

export const metadata: Metadata = { title: "WhatsApp" };

const TONE_TO_BADGE = {
  neutral: "neutral",
  info: "default",
  success: "success",
  warning: "warning",
  error: "danger",
} as const;

const SYNC_LABELS: Record<string, string> = {
  pending: "Not requested yet",
  requested: "Requested",
  in_progress: "In progress",
  complete: "Complete",
  declined: "Not shared by the business",
  failed: "Failed",
};

export default async function WhatsAppPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { tenant, role } = await getTenantContext(slug);
  const canManage = can(role, "whatsapp.manage");
  const env = metaEnv();
  const supabase = await createClient();

  const { data: rows, error } = await supabase
    .from("whatsapp_connections")
    .select(
      "id, provider, baileys_state, baileys_phone, automation_enabled, status, status_reason, is_mock, messaging_account_id, phone_number_id, business_id, display_phone_number, verified_name, is_on_biz_app, contacts_sync_status, history_sync_status, history_progress, sync_deadline_at, connected_at, last_webhook_at, last_error_code, last_error_message, created_at",
    )
    .eq("tenant_id", tenant.id)
    .order("created_at", { ascending: false })
    .limit(5);
  if (error) throw new Error("Failed to load WhatsApp connection.");
  // The Official Cloud API card shows Cloud API rows only; the optional
  // WhatsApp Web (Baileys) link has its own card below.
  const cloudRows = rows?.filter((r) => r.provider === "cloud_api") ?? [];
  const baileysLive =
    rows?.find((r) => r.provider === "baileys" && r.status !== "disconnected") ?? null;
  const benv = baileysEnv();
  const conn = cloudRows.find((r) => r.status !== "disconnected") ?? cloudRows[0] ?? null;
  const live = conn && conn.status !== "disconnected" ? conn : null;
  const state: ConnectionState = conn ? (conn.status as ConnectionState) : "not_connected";
  const info = STATE_INFO[state];
  const reason = explainReason(conn?.status_reason ?? null);

  const { data: events } = canManage
    ? await supabase
        .from("webhook_events")
        .select("id, received_at, field, status, last_error")
        .eq("tenant_id", tenant.id)
        .order("received_at", { ascending: false })
        .limit(15)
    : { data: [] };

  const canStartSignup =
    canManage &&
    tenant.status === "active" &&
    state !== "connected" &&
    state !== "onboarding" &&
    !baileysLive;
  const waiting = state === "onboarding" || conn?.status_reason === "SYNC_PENDING";

  const baileysOption = benv.WHATSAPP_BAILEYS_ENABLED || Boolean(baileysLive);
  // The QR link comes first unless an Official API connection is live or being set up.
  const cloudFirst = !baileysOption || Boolean(live);
  const baileysCard =
    baileysOption && (!live || baileysLive) ? (
      <>
        {baileysLive?.baileys_state === "reconnecting" ? <AutoRefresh seconds={5} /> : null}
        <BaileysCard
          slug={tenant.slug}
          canManage={canManage}
          enabled={benv.WHATSAPP_BAILEYS_ENABLED}
          version={benv.WHATSAPP_BAILEYS_DISCLOSURE_VERSION}
          row={baileysLive}
          otherLive={Boolean(live)}
          workspaceActive={tenant.status === "active"}
        />
      </>
    ) : null;
  const cloud = (
    <>
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>Connection</CardTitle>
            <Badge variant={TONE_TO_BADGE[info.tone]} data-testid="whatsapp-status">
              {info.label}
            </Badge>
            {conn?.is_mock ? <Badge variant="warning">MOCK</Badge> : null}
          </div>
          {reason ? <CardDescription>{reason}</CardDescription> : null}
        </CardHeader>
        <CardContent className="space-y-5">
          {conn && state !== "not_connected" ? (
            <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
              <Detail label="Number" value={conn.display_phone_number ?? "Waiting for WhatsApp…"} />
              <Detail label="Business name" value={conn.verified_name ?? "—"} />
              <Detail
                label="WhatsApp Business App"
                value={
                  conn.is_on_biz_app === null
                    ? "Checking…"
                    : conn.is_on_biz_app
                      ? "Yes (coexistence)"
                      : "No"
                }
              />
              <Detail
                label="Connected"
                value={conn.connected_at ? formatDateTime(conn.connected_at) : "—"}
              />
              <Detail
                label="Contacts sync"
                value={SYNC_LABELS[conn.contacts_sync_status] ?? conn.contacts_sync_status}
              />
              <Detail
                label="Chat history sync"
                value={`${SYNC_LABELS[conn.history_sync_status] ?? conn.history_sync_status}${
                  conn.history_progress !== null && conn.history_sync_status === "in_progress"
                    ? ` (${conn.history_progress}%)`
                    : ""
                }`}
              />
              {conn.sync_deadline_at && state !== "connected" ? (
                <Detail label="Sync deadline" value={formatDateTime(conn.sync_deadline_at)} />
              ) : null}
              <Detail
                label="Last message from WhatsApp"
                value={conn.last_webhook_at ? formatDateTime(conn.last_webhook_at) : "—"}
              />
            </dl>
          ) : (
            <p className="text-sm text-muted-foreground">No WhatsApp number is connected yet.</p>
          )}

          {conn?.last_error_message && state !== "connected" ? (
            <Alert variant="warning">
              Last error from Meta{conn.last_error_code ? ` (${conn.last_error_code})` : ""}:{" "}
              {conn.last_error_message}
            </Alert>
          ) : null}

          {baileysLive && !live ? (
            <p className="text-sm text-muted-foreground">
              A WhatsApp Web link is active or being set up. Disconnect it first to connect with the
              Official WhatsApp Cloud API; connections are never switched automatically.
            </p>
          ) : null}
          {canStartSignup ? (
            env.META_USE_MOCK ? (
              <MockConnectForm slug={tenant.slug} />
            ) : (
              <EmbeddedSignupButton slug={tenant.slug} />
            )
          ) : null}
          {!canManage ? (
            <p className="text-sm text-muted-foreground">
              Only owners and admins can connect or disconnect WhatsApp.
            </p>
          ) : null}
          {state === "connected" ? (
            <Link
              href={`/t/${tenant.slug}/inbox`}
              className={buttonVariants({ variant: "outline" })}
            >
              Open inbox
            </Link>
          ) : null}
        </CardContent>
      </Card>

      {state !== "connected" ? (
        <Card>
          <CardHeader>
            <CardTitle>Before you connect</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="list-disc space-y-2 pl-5 text-sm">
              <li>
                Use the WhatsApp Business App, version 2.24.17 or newer, on the phone that holds
                your number.
              </li>
              <li>
                You will log in with Facebook and choose your business. Meta then asks you to scan a
                QR code with the app.
              </li>
              <li>
                Choose whether to share your chat history (up to 180 days). Contacts and history
                must sync within 24 hours.
              </li>
              <li>
                Add a payment method to your WhatsApp Business account in Meta Business Suite. Meta
                charges you directly for messages sent through Helixa AI; messages you send from the
                app stay free.
              </li>
              <li>
                Linked devices (except WhatsApp Web and desktop on Mac) are unlinked and can be
                linked again afterwards.
              </li>
            </ul>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Keep your connection healthy</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="list-disc space-y-2 pl-5 text-sm">
              <li>
                <strong>
                  Open the WhatsApp Business App on your phone at least every 14 days.
                </strong>{" "}
                WhatsApp disconnects the number if the phone app is inactive for about 14 days.
              </li>
              <li>
                Replies you send from the app appear in the Helixa inbox and pause the AI for that
                customer.
              </li>
              <li>
                Group chats, broadcast lists, calls, disappearing and view-once messages are not
                available through Helixa AI.
              </li>
            </ul>
          </CardContent>
        </Card>
      )}

      {env.META_USE_MOCK && canManage && live?.is_mock && state !== "onboarding" ? (
        <Card className="border-warning/40">
          <CardHeader>
            <CardTitle>Simulate WhatsApp (mock)</CardTitle>
            <CardDescription>
              Sends a signed test webhook to this app as if WhatsApp delivered it. Development only.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <SimulateForm slug={tenant.slug} />
          </CardContent>
        </Card>
      ) : null}

      {canManage && conn ? (
        <Card>
          <CardHeader>
            <CardTitle>Diagnostics</CardTitle>
            <CardDescription>For support. No tokens or message contents are shown.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <dl className="grid gap-x-6 gap-y-2 text-xs sm:grid-cols-3">
              <Detail label="Messaging account ID" value={conn.messaging_account_id ?? "—"} mono />
              <Detail label="Phone number ID" value={conn.phone_number_id ?? "—"} mono />
              <Detail label="Business ID" value={conn.business_id ?? "—"} mono />
            </dl>
            {events && events.length > 0 ? (
              <Table>
                <THead>
                  <TR>
                    <TH>Received</TH>
                    <TH>Type</TH>
                    <TH>Result</TH>
                  </TR>
                </THead>
                <TBody>
                  {events.map((e) => (
                    <TR key={e.id}>
                      <TD className="whitespace-nowrap text-muted-foreground">
                        {formatDateTime(e.received_at)}
                      </TD>
                      <TD className="font-mono text-xs">{e.field}</TD>
                      <TD>
                        <Badge
                          variant={
                            e.status === "processed"
                              ? "success"
                              : e.status === "failed"
                                ? "danger"
                                : "neutral"
                          }
                        >
                          {e.status}
                        </Badge>
                        {e.last_error ? (
                          <span className="ml-2 text-xs text-muted-foreground">{e.last_error}</span>
                        ) : null}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            ) : (
              <p className="text-sm text-muted-foreground">No webhooks received yet.</p>
            )}
            {live ? (
              <div className="border-t border-border pt-4">
                <DisconnectForm slug={tenant.slug} />
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}
    </>
  );

  return (
    <>
      {waiting ? <AutoRefresh seconds={3} /> : null}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">WhatsApp</h1>
          <p className="text-sm text-muted-foreground">
            Connect your WhatsApp number to reply to customers from Helixa.
          </p>
        </div>
        {env.META_USE_MOCK ? (
          <Badge variant="warning" className="text-sm">
            {MOCK_LABEL}
          </Badge>
        ) : null}
      </div>

      {cloudFirst ? (
        <>
          {cloud}
          {baileysCard}
        </>
      ) : (
        <>
          {baileysCard}
          {baileysLive ? null : (
            <details className="group rounded-lg border border-border" data-testid="cloud-option">
              <summary className="cursor-pointer px-4 py-3 text-sm font-medium">
                Other option: Official WhatsApp Business API
                <span className="block text-xs font-normal text-muted-foreground">
                  Meta&apos;s business service. Needs a Facebook login and a Meta Business account.
                </span>
              </summary>
              <div className="space-y-6 border-t border-border p-3 sm:p-4">{cloud}</div>
            </details>
          )}
        </>
      )}
    </>
  );
}

function Detail({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={mono ? "font-mono" : undefined}>{value}</dd>
    </div>
  );
}
