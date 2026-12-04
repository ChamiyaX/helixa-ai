/**
 * WhatsApp connection state machine. Pure and dependency-free so it can be
 * used by the worker (to decide transitions) and the web app (to explain them).
 * "not_connected" means there is no active connection row.
 */
export const CONNECTION_STATES = [
  "not_connected",
  "onboarding",
  "action_required",
  "connected",
  "disconnected",
  "permission_issue",
  "unsupported",
] as const;
export type ConnectionState = (typeof CONNECTION_STATES)[number];

export type ConnectionEvent =
  | { type: "signup_started" }
  | { type: "verified"; isOnBizApp: boolean; syncsRequested: boolean }
  | { type: "syncs_completed" }
  | { type: "sync_deadline_missed" }
  | { type: "signup_failed"; reason: string }
  | { type: "token_invalid" }
  | { type: "permission_denied" }
  | { type: "phone_in_use" }
  | { type: "partner_removed"; reason: string | null }
  | { type: "offboarded" }
  | { type: "reconnected" }
  | { type: "user_disconnected" };

export type Transition = { state: ConnectionState; reason: string | null };

/** Returns the next state, or null if the event does not apply in this state. */
export function transition(current: ConnectionState, event: ConnectionEvent): Transition | null {
  switch (event.type) {
    case "signup_started":
      return current === "connected" || current === "onboarding"
        ? null
        : { state: "onboarding", reason: null };
    case "verified":
      if (current !== "onboarding" && current !== "action_required") return null;
      if (!event.isOnBizApp) return { state: "unsupported", reason: "NOT_COEXISTENCE" };
      return event.syncsRequested
        ? { state: "connected", reason: null }
        : { state: "action_required", reason: "SYNC_PENDING" };
    case "syncs_completed":
      return current === "action_required" ? { state: "connected", reason: null } : null;
    case "sync_deadline_missed":
      return current === "action_required" || current === "onboarding"
        ? { state: "action_required", reason: "SYNC_DEADLINE_MISSED" }
        : null;
    case "signup_failed":
      return current === "onboarding" ? { state: "action_required", reason: event.reason } : null;
    case "token_invalid":
      return current === "connected" || current === "action_required" || current === "onboarding"
        ? { state: "permission_issue", reason: "TOKEN_INVALID" }
        : null;
    case "permission_denied":
      return current === "disconnected" || current === "not_connected"
        ? null
        : { state: "permission_issue", reason: "PERMISSION_DENIED" };
    case "phone_in_use":
      return current === "onboarding" ? { state: "unsupported", reason: "PHONE_IN_USE" } : null;
    case "partner_removed":
      return current === "disconnected" || current === "not_connected"
        ? null
        : { state: "disconnected", reason: event.reason ?? "PARTNER_REMOVED" };
    case "offboarded":
      return current === "disconnected" || current === "not_connected"
        ? null
        : { state: "disconnected", reason: "ACCOUNT_OFFBOARDED" };
    case "reconnected":
      // Meta says the business re-onboarded with us; it still needs a fresh signup
      // (new token) before we can send, so ask the tenant to reconnect.
      return current === "disconnected"
        ? { state: "action_required", reason: "RECONNECT_REQUIRED" }
        : null;
    case "user_disconnected":
      return current === "not_connected" || current === "disconnected"
        ? null
        : { state: "disconnected", reason: "DISCONNECTED_BY_USER" };
  }
}

export type StateInfo = {
  label: string;
  tone: "neutral" | "info" | "success" | "warning" | "error";
};

export const STATE_INFO: Record<ConnectionState, StateInfo> = {
  not_connected: { label: "Not connected", tone: "neutral" },
  onboarding: { label: "Connecting…", tone: "info" },
  action_required: { label: "Action required", tone: "warning" },
  connected: { label: "Connected", tone: "success" },
  disconnected: { label: "Disconnected", tone: "neutral" },
  permission_issue: { label: "Permission issue", tone: "error" },
  unsupported: { label: "Not supported", tone: "error" },
};

/** Plain-language explanation for a state + reason code. Never contains secrets. */
export function explainReason(reason: string | null): string | null {
  switch (reason) {
    case null:
      return null;
    case "SYNC_PENDING":
      return "We are still asking WhatsApp to share your contacts and chat history. This must finish within 24 hours of connecting.";
    case "SYNC_DEADLINE_MISSED":
      return "Contacts and chat history could not be synced within 24 hours. Disconnect in the WhatsApp Business App and connect again.";
    case "SIGNUP_FAILED":
      return "The connection could not be completed. Please try connecting again.";
    case "SIGNUP_INCOMPLETE":
      return "The connection was started but not finished. Please try connecting again.";
    case "ACCOUNT_MISMATCH":
      return "The phone number returned by Meta does not belong to the selected WhatsApp account. Please try again.";
    case "NOT_COEXISTENCE":
      return "This number is not using the WhatsApp Business App. Helixa AI only supports keeping your existing WhatsApp Business App number.";
    case "PHONE_IN_USE":
      return "This WhatsApp number is already connected to another Helixa AI workspace.";
    case "TOKEN_INVALID":
      return "Meta no longer accepts our access for this number (it may have been removed or expired). Reconnect WhatsApp to continue.";
    case "PERMISSION_DENIED":
      return "Helixa AI is missing permission for this WhatsApp account. Reconnect and approve all requested permissions.";
    case "MOCK_NOT_ALLOWED":
      return "A mock connection cannot be used in this environment.";
    case "RECONNECT_REQUIRED":
      return "Your number was reconnected in WhatsApp. Connect it again here to resume.";
    case "DISCONNECTED_BY_USER":
      return "Disconnected from Helixa AI.";
    case "ACCOUNT_OFFBOARDED":
      return "WhatsApp reports this number was removed (for example after re-registering or changing device).";
    case "PRIMARY_INACTIVITY":
      return "Disconnected by WhatsApp because the WhatsApp Business App on your phone was not opened for about 14 days.";
    case "COMPANION_INACTIVITY":
      return "Disconnected by WhatsApp because a linked device was inactive for about 30 days.";
    case "ACCOUNT_DISCONNECTED":
      return "Disconnected from inside the WhatsApp Business App.";
    case "BUSINESS_DOWNGRADE":
      return "Disconnected because the account was changed from WhatsApp Business to regular WhatsApp.";
    case "CHANGE_NUMBER":
      return "Disconnected because the business changed its phone number.";
    case "USER_RE_REGISTERED":
      return "Disconnected because the number was registered again on a phone.";
    default:
      return "WhatsApp reported a change to this connection. Check the WhatsApp Business App.";
  }
}
