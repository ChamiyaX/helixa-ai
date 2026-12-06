/**
 * Pure mapping between Baileys (WhatsApp Web) data and Helixa's normalized
 * events/states. No I/O, so it is unit-tested without a socket.
 *
 * Scope (pilot): one-to-one chats only. Groups, broadcast lists, status
 * updates and channels are ignored. Only live messages (`notify`) are taken;
 * history sync is not imported.
 */
import { DisconnectReason, getContentType, normalizeMessageContent, proto } from "baileys";
import type { WAMessage, WAMessageUpdate } from "baileys";
import type { MessageContent, NormalizedEvent, UserRef } from "@helixa/meta/webhook";

export type BaileysState =
  | "disconnected"
  | "awaiting_consent"
  | "initializing"
  | "qr_ready"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "logged_out"
  | "connection_lost"
  | "failed"
  | "disconnecting";

/** A contact reference that may carry a WhatsApp LID (Baileys only). */
export type BaileysUserRef = UserRef & { waLid: string | null };

type Addr = { kind: "pn"; digits: string } | { kind: "lid"; digits: string } | { kind: "ignored" };

/** Classify a JID. Only one-to-one phone-number and LID chats are accepted. */
export function classifyJid(jid: string | null | undefined): Addr {
  if (!jid) return { kind: "ignored" };
  const m = /^([0-9]{5,24})(?::[0-9]+)?@(s\.whatsapp\.net|lid)$/.exec(jid);
  if (!m) return { kind: "ignored" }; // groups (@g.us), broadcast, status, newsletter, bots…
  return m[2] === "lid" ? { kind: "lid", digits: m[1]! } : { kind: "pn", digits: m[1]! };
}

/** The other party of a one-to-one message, using the alternate JID when present. */
export function peerOf(msg: Pick<WAMessage, "key" | "pushName">): BaileysUserRef | null {
  const main = classifyJid(msg.key.remoteJid);
  if (main.kind === "ignored") return null;
  const alt = classifyJid(msg.key.remoteJidAlt);
  const pn = main.kind === "pn" ? main.digits : alt.kind === "pn" ? alt.digits : null;
  const lid = main.kind === "lid" ? main.digits : alt.kind === "lid" ? alt.digits : null;
  return {
    bsuid: null,
    waId: pn && pn.length <= 20 ? pn : null,
    waLid: lid,
    // A customer's own display name only for messages they sent.
    name: !msg.key.fromMe && msg.pushName ? msg.pushName.slice(0, 200) : null,
    username: null,
  };
}

/** Message types that are not conversation content (receipts, edits, reactions, keys…). */
const SKIP = new Set([
  "protocolMessage",
  "senderKeyDistributionMessage",
  "reactionMessage",
  "pollUpdateMessage",
  "keepInChatMessage",
  "encReactionMessage",
  "messageContextInfo",
]);

const TYPE_MAP: Record<string, string> = {
  conversation: "text",
  extendedTextMessage: "text",
  imageMessage: "image",
  videoMessage: "video",
  audioMessage: "audio",
  documentMessage: "document",
  documentWithCaptionMessage: "document",
  stickerMessage: "sticker",
  locationMessage: "location",
  liveLocationMessage: "location",
  contactMessage: "contacts",
  contactsArrayMessage: "contacts",
};

/** Text and media captions only; media itself is never downloaded. */
export function contentOf(message: proto.IMessage | null | undefined): MessageContent | null {
  const m = normalizeMessageContent(message);
  if (!m) return null;
  const kind = getContentType(m);
  if (!kind || SKIP.has(kind)) return null;
  const type = TYPE_MAP[kind] ?? "unsupported";
  const text =
    m.conversation ??
    m.extendedTextMessage?.text ??
    m.imageMessage?.caption ??
    m.videoMessage?.caption ??
    m.documentMessage?.caption ??
    m.documentWithCaptionMessage?.message?.documentMessage?.caption ??
    null;
  return { type, text: text ? text.slice(0, 4096) : null };
}

const toDate = (ts: WAMessage["messageTimestamp"]): Date => {
  const n = typeof ts === "number" ? ts : ts ? Number(ts.toString()) : NaN;
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000) : new Date();
};

/**
 * One live message → inbound_message (from the customer) or echo (typed by the
 * business on its own phone). Our own API sends are stored with their message
 * ID before sending, so their echo is a duplicate and never triggers a handover.
 */
export function toEvent(msg: WAMessage): (NormalizedEvent & { peer: BaileysUserRef }) | null {
  if (!msg.key.id || !msg.message) return null;
  const peer = peerOf(msg);
  if (!peer) return null;
  const content = contentOf(msg.message);
  if (!content) return null;
  const waMessageId = msg.key.id.slice(0, 128);
  const timestamp = toDate(msg.messageTimestamp);
  return msg.key.fromMe
    ? { kind: "echo", waMessageId, to: peer, timestamp, content, peer }
    : { kind: "inbound_message", waMessageId, from: peer, timestamp, content, peer };
}

const S = proto.WebMessageInfo.Status;

/** Delivery status of a message we sent. */
export function toStatus(
  u: WAMessageUpdate,
): { waMessageId: string; status: "sent" | "delivered" | "read" | "failed" } | null {
  const code = u.update.status;
  if (!u.key.fromMe || !u.key.id || code === null || code === undefined) return null;
  const status =
    code === S.SERVER_ACK
      ? "sent"
      : code === S.DELIVERY_ACK
        ? "delivered"
        : code === S.READ || code === S.PLAYED
          ? "read"
          : code === S.ERROR
            ? "failed"
            : null;
  return status ? { waMessageId: u.key.id.slice(0, 128), status } : null;
}

/** The phone JID to send to: the phone number when known, else the LID. */
export function recipientJid(c: { wa_id: string | null; wa_lid: string | null }): string | null {
  if (c.wa_id && /^[0-9]{5,20}$/.test(c.wa_id)) return `${c.wa_id}@s.whatsapp.net`;
  if (c.wa_lid && /^[0-9]{5,24}$/.test(c.wa_lid)) return `${c.wa_lid}@lid`;
  return null;
}

/** Own number from the socket's user JID ("94771234567:12@s.whatsapp.net"). */
export function ownNumber(jid: string | null | undefined): string | null {
  const a = classifyJid(jid);
  return a.kind === "pn" && a.digits.length <= 20 ? a.digits : null;
}

export type CloseDecision =
  { reconnect: true; delayMs: number } | { reconnect: false; state: BaileysState; reason: string };

/**
 * What to do when the link closes. Bounded: no reconnect loops. Statuses that
 * mean WhatsApp ended the link (logged out, refused, replaced, mismatch) are
 * final and never retried; that is the account owner's signal, not something
 * to work around.
 */
export function decideOnClose(ctx: {
  statusCode: number | undefined;
  initiatedBy: "local" | "server" | "transport" | undefined;
  attempt: number;
  isLoggedIn: boolean;
  maxReconnects: number;
}): CloseDecision {
  const code = ctx.statusCode;
  if (ctx.initiatedBy === "local")
    return { reconnect: false, state: "disconnected", reason: "STOPPED" };
  if (code === DisconnectReason.loggedOut)
    return { reconnect: false, state: "logged_out", reason: "LOGGED_OUT" };
  if (code === DisconnectReason.forbidden)
    return { reconnect: false, state: "logged_out", reason: "REFUSED_BY_WHATSAPP" };
  if (code === DisconnectReason.connectionReplaced)
    return { reconnect: false, state: "connection_lost", reason: "OPENED_ELSEWHERE" };
  if (code === DisconnectReason.multideviceMismatch)
    return { reconnect: false, state: "failed", reason: "DEVICE_MISMATCH" };
  if (code === DisconnectReason.badSession)
    return { reconnect: false, state: "failed", reason: "BAD_SESSION" };
  // Right after the QR is scanned WhatsApp asks for one immediate restart.
  if (code === DisconnectReason.restartRequired && ctx.attempt <= 1)
    return { reconnect: true, delayMs: 0 };
  // Not linked yet: the QR codes ran out. The owner starts again by hand.
  if (!ctx.isLoggedIn) return { reconnect: false, state: "failed", reason: "QR_EXPIRED" };
  if (ctx.attempt > ctx.maxReconnects)
    return { reconnect: false, state: "connection_lost", reason: "RECONNECT_LIMIT" };
  // Plain exponential backoff (1 s, 2 s, 4 s … 60 s). No randomised timing.
  return { reconnect: true, delayMs: Math.min(60_000, 1000 * 2 ** Math.max(0, ctx.attempt - 1)) };
}

/** Owner-facing wording for a state reason. Neutral: never claims safety or blame. */
export const REASON_TEXT: Record<string, string> = {
  LOGGED_OUT: "The device was logged out from WhatsApp. Link it again to continue.",
  REFUSED_BY_WHATSAPP:
    "WhatsApp ended this link. Check the WhatsApp app on the phone for details. The session was deleted.",
  OPENED_ELSEWHERE: "This WhatsApp Web session was opened somewhere else.",
  DEVICE_MISMATCH: "WhatsApp reported a device mismatch. Start a new link.",
  BAD_SESSION: "The saved session could not be used. Start a new link.",
  QR_EXPIRED: "The QR code expired before it was scanned. Start again.",
  RECONNECT_LIMIT: "The link dropped and could not reconnect. Reconnect or start a new link.",
  PILOT_CAPACITY: "The service is at its pilot capacity. Try again later.",
  START_FAILED: "The link could not be started. Try again.",
};
