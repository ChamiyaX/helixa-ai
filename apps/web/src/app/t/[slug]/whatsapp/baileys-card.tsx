import { formatDateTime } from "@/lib/utils";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, Badge } from "@/components/ui/feedback";
import { BAILEYS_DISCLOSURES } from "./baileys-disclosure";
import {
  BaileysAutomationForm,
  BaileysConsentForm,
  BaileysDisconnectForm,
  BaileysLinking,
  BaileysReconnectForm,
} from "./baileys-panel";

export type BaileysRow = {
  id: string;
  status: string;
  baileys_state: string | null;
  status_reason: string | null;
  baileys_phone: string | null;
  automation_enabled: boolean;
  connected_at: string | null;
  created_at: string;
};

const STATE_LABEL: Record<
  string,
  { label: string; tone: "neutral" | "default" | "success" | "warning" | "danger" }
> = {
  initializing: { label: "Preparing", tone: "default" },
  qr_ready: { label: "Waiting for QR scan", tone: "default" },
  connecting: { label: "Linking", tone: "default" },
  connected: { label: "Linked", tone: "success" },
  reconnecting: { label: "Reconnecting", tone: "warning" },
  connection_lost: { label: "Connection lost", tone: "warning" },
  failed: { label: "Failed", tone: "danger" },
  logged_out: { label: "Logged out", tone: "neutral" },
  disconnecting: { label: "Disconnecting", tone: "neutral" },
  disconnected: { label: "Not linked", tone: "neutral" },
};

/** Neutral explanations (never blame, never promise safety). */
const REASONS: Record<string, string> = {
  LOGGED_OUT: "The device was logged out from WhatsApp. Start a new link to continue.",
  REFUSED_BY_WHATSAPP:
    "WhatsApp ended this link. Check the WhatsApp app on the phone for details. The session was deleted.",
  OPENED_ELSEWHERE: "This WhatsApp Web session was opened somewhere else.",
  DEVICE_MISMATCH: "WhatsApp reported a device mismatch. Start a new link.",
  BAD_SESSION: "The saved session could not be used. Start a new link.",
  QR_EXPIRED: "The QR code expired before it was scanned. Start again.",
  RECONNECT_LIMIT: "The link dropped and could not reconnect. Reconnect, or start a new link.",
  PILOT_CAPACITY: "The pilot is at capacity. Try again later.",
  START_FAILED: "The link could not be started. Try again.",
  LINK_DROPPED: "The link dropped. Reconnecting…",
};

export function BaileysCard({
  slug,
  canManage,
  enabled,
  version,
  row,
  otherLive,
  workspaceActive,
}: {
  slug: string;
  canManage: boolean;
  enabled: boolean;
  version: string;
  /** The live Baileys row, if any. */
  row: BaileysRow | null;
  /** True when an Official Cloud API connection is live (or being set up). */
  otherLive: boolean;
  workspaceActive: boolean;
}) {
  const state = row?.baileys_state ?? "disconnected";
  const label = STATE_LABEL[state] ?? STATE_LABEL.disconnected!;
  const reason = row?.status_reason ? REASONS[row.status_reason] : null;
  const disclosure = BAILEYS_DISCLOSURES[version];
  const linking = state === "initializing" || state === "qr_ready" || state === "connecting";

  return (
    <Card className="border-warning/40" data-testid="baileys-card">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>WhatsApp Web link</CardTitle>
          <Badge variant="warning">Unofficial · experimental</Badge>
          {row ? (
            <Badge variant={label.tone} data-testid="baileys-status">
              {label.label}
            </Badge>
          ) : null}
        </div>
        <CardDescription>
          An optional alternative for numbers that cannot use the Official WhatsApp Cloud API yet.
          It is not a Meta product and is not approved by Meta.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {reason ? <Alert variant="warning">{reason}</Alert> : null}

        {row && !linking ? (
          <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-muted-foreground">Number</dt>
              <dd>{row.baileys_phone ? `+${row.baileys_phone}` : "—"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Linked</dt>
              <dd>{row.connected_at ? formatDateTime(row.connected_at) : "—"}</dd>
            </div>
          </dl>
        ) : null}

        {!canManage ? (
          <p className="text-sm text-muted-foreground">
            Only owners and admins can link or unlink WhatsApp Web.
          </p>
        ) : row ? (
          linking ? (
            <BaileysLinking slug={slug} initialState={state} />
          ) : (
            <div className="space-y-4">
              {state === "connected" || state === "reconnecting" ? (
                <BaileysAutomationForm slug={slug} enabled={row.automation_enabled} />
              ) : null}
              {state === "connection_lost" && enabled ? <BaileysReconnectForm slug={slug} /> : null}
              <div className="border-t border-border pt-4">
                <BaileysDisconnectForm slug={slug} />
              </div>
            </div>
          )
        ) : !enabled ? null : otherLive ? (
          <p className="text-sm text-muted-foreground">
            An Official WhatsApp Cloud API connection is active or being set up. Disconnect it first
            to use a WhatsApp Web link instead; connections are never switched automatically.
          </p>
        ) : !workspaceActive ? (
          <p className="text-sm text-muted-foreground">This workspace is not active.</p>
        ) : disclosure ? (
          <BaileysConsentForm slug={slug} version={version} disclosure={disclosure} />
        ) : (
          <Alert variant="error">This option is not configured correctly.</Alert>
        )}
      </CardContent>
    </Card>
  );
}
