/**
 * One WhatsApp Web (Baileys) link. Owns the socket and turns its events into
 * normalized state changes. Reconnects are decided here (decideOnClose): a
 * bounded backoff after network drops, never after WhatsApp ends the link.
 *
 * Never logs QR codes, keys, message text or phone numbers.
 */
import { Browsers, generateMessageIDV2, makeCacheableSignalKeyStore, makeWASocket } from "baileys";
import type { AuthenticationState, WAMessage, WAMessageUpdate } from "baileys";
import pino from "pino";
import { decideOnClose, ownNumber, type BaileysState } from "./mapping";

/** The part of the Baileys socket this module uses (a fake one in unit tests). */
export type SocketLike = {
  ev: { on(event: string, handler: (arg: never) => void): void };
  readonly user?: { id: string } | undefined;
  connect(): Promise<void>;
  logout(msg?: string): Promise<void>;
  end(error: Error | undefined): Promise<void>;
  sendMessage(
    jid: string,
    content: { text: string } | { image: Buffer; mimetype: string; caption: string },
    options?: { messageId?: string },
  ): Promise<unknown>;
  /** Whether numbers are registered on WhatsApp (used before an owner notification). */
  onWhatsApp?(...jids: string[]): Promise<{ jid: string; exists: unknown }[] | undefined>;
};

export type SocketFactory = (auth: AuthenticationState) => SocketLike;

/** Baileys' own logger stays silent: its debug output can contain message data. */
const silent = pino({ level: "silent" });

export const defaultSocketFactory: SocketFactory = (auth) =>
  makeWASocket({
    auth: {
      creds: auth.creds,
      // In-memory cache in front of the encrypted store (process memory only).
      keys: makeCacheableSignalKeyStore(auth.keys, silent),
    },
    autoConnect: false,
    // Reconnects are decided by decideOnClose, not by the library.
    reconnect: false,
    logger: silent,
    // Identify honestly in the phone's "Linked devices" list.
    browser: Browsers.appropriate("Helixa AI"),
    // Do not import chat history, and do not mark the account online
    // (the phone keeps receiving notifications as usual).
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
    markOnlineOnConnect: false,
  }) as unknown as SocketLike;

export type SessionHooks = {
  onState(state: BaileysState, reason: string | null, phone: string | null): Promise<void>;
  onQr(qr: string): Promise<void>;
  onQrClear(): Promise<void>;
  onMessages(messages: WAMessage[]): Promise<void>;
  onStatuses(updates: WAMessageUpdate[]): Promise<void>;
  saveCreds(): Promise<void>;
  /** Called once when the link has ended for good (the manager forgets it). */
  onEnded(): void;
  warn(o: object, msg: string): void;
};

export type Timer = (fn: () => void, ms: number) => () => void;
const realTimer: Timer = (fn, ms) => {
  const t = setTimeout(fn, ms);
  return () => clearTimeout(t);
};

const statusCodeOf = (e: unknown): number | undefined => {
  const out = (e as { output?: { statusCode?: unknown } } | undefined)?.output;
  return typeof out?.statusCode === "number" ? out.statusCode : undefined;
};

export class BaileysSession {
  state: BaileysState = "initializing";
  private sock: SocketLike | null = null;
  private attempt = 0;
  private stopping = false;
  private ended = false;
  private cancelTimer: (() => void) | null = null;
  private qrShown = false;

  constructor(
    private readonly auth: AuthenticationState,
    private readonly hooks: SessionHooks,
    private readonly opts: {
      maxReconnects: number;
      factory?: SocketFactory;
      timer?: Timer;
    },
  ) {}

  get open(): boolean {
    return this.state === "connected" && this.sock !== null && !this.stopping;
  }

  get linked(): boolean {
    return Boolean(this.auth.creds.me?.id);
  }

  /** The linked business number (digits), when the link is up. */
  get ownNumber(): string | null {
    return ownNumber(this.sock?.user?.id);
  }

  /**
   * Is this number registered on WhatsApp? null when the link cannot say
   * (not open, lookup unavailable or failed): the caller then just tries.
   */
  async isOnWhatsApp(digits: string): Promise<boolean | null> {
    if (!this.open || !this.sock?.onWhatsApp) return null;
    try {
      const found = await this.sock.onWhatsApp(`${digits}@s.whatsapp.net`);
      if (!found) return null;
      return found.some((r) => Boolean(r.exists));
    } catch {
      return null;
    }
  }

  async start(): Promise<void> {
    const sock = (this.opts.factory ?? defaultSocketFactory)(this.auth);
    this.sock = sock;
    const on = <T>(event: string, fn: (arg: T) => Promise<void>) =>
      sock.ev.on(event, ((arg: T) => {
        fn(arg).catch((e: unknown) =>
          this.hooks.warn(
            { event, err: e instanceof Error ? e.name : "error" },
            "baileys handler failed",
          ),
        );
      }) as (arg: never) => void);

    on<unknown>("creds.update", () => this.hooks.saveCreds());
    on<{ messages: WAMessage[]; type: string }>("messages.upsert", async (u) => {
      // Live messages only; "append" is history/own-device catch-up.
      if (u.type === "notify" && !this.stopping) await this.hooks.onMessages(u.messages);
    });
    on<WAMessageUpdate[]>("messages.update", async (u) => {
      if (!this.stopping) await this.hooks.onStatuses(u);
    });
    on<{
      connection?: string;
      qr?: string;
      lastDisconnect?: { error?: unknown; initiatedBy?: "local" | "server" | "transport" };
    }>("connection.update", (u) => this.onConnectionUpdate(u));

    // Not awaited: connecting lasts through the whole QR phase. Failures arrive
    // as a "close" connection.update and are handled there.
    sock
      .connect()
      .catch((e: unknown) =>
        this.hooks.warn({ err: e instanceof Error ? e.name : "error" }, "baileys connect failed"),
      );
  }

  private async setState(state: BaileysState, reason: string | null, phone: string | null = null) {
    this.state = state;
    await this.hooks.onState(state, reason, phone);
  }

  private async onConnectionUpdate(u: {
    connection?: string;
    qr?: string;
    lastDisconnect?: { error?: unknown; initiatedBy?: "local" | "server" | "transport" };
  }) {
    if (this.ended) return;
    if (u.qr && !this.linked && !this.stopping) {
      await this.hooks.onQr(u.qr);
      if (!this.qrShown) {
        this.qrShown = true;
        await this.setState("qr_ready", null);
      }
    }
    if (u.connection === "open") {
      this.attempt = 0;
      await this.hooks.onQrClear();
      await this.setState("connected", "LINKED", ownNumber(this.sock?.user?.id));
      return;
    }
    if (u.connection !== "close") return;
    if (this.stopping) return; // stop() records its own outcome

    this.attempt += 1;
    const decision = decideOnClose({
      statusCode: statusCodeOf(u.lastDisconnect?.error),
      initiatedBy: u.lastDisconnect?.initiatedBy,
      attempt: this.attempt,
      isLoggedIn: this.linked,
      maxReconnects: this.opts.maxReconnects,
    });
    if (decision.reconnect) {
      if (this.state === "connected") await this.setState("reconnecting", "LINK_DROPPED");
      else if (this.state === "qr_ready") await this.setState("connecting", "QR_SCANNED");
      const timer = this.opts.timer ?? realTimer;
      this.cancelTimer = timer(() => {
        this.cancelTimer = null;
        if (this.stopping || this.ended) return;
        this.sock?.connect().catch(() => {
          /* the close event that follows is handled above */
        });
      }, decision.delayMs);
      return;
    }
    await this.finish(decision.state, decision.reason);
  }

  /** state null: leave the recorded state as it is (service shutdown; resumed on restart). */
  private async finish(state: BaileysState | null, reason: string) {
    if (this.ended) return;
    this.ended = true;
    this.cancelTimer?.();
    await this.hooks.onQrClear().catch(() => undefined);
    if (state) await this.setState(state, reason).catch(() => undefined);
    await this.sock?.end(undefined).catch(() => undefined);
    this.sock = null;
    this.hooks.onEnded();
  }

  /**
   * Stop this link. With logout, the device is removed from the phone's
   * "Linked devices" (used when the owner disconnects).
   */
  async stop(opts: { logout: boolean; reason: string }): Promise<void> {
    if (this.ended) return;
    this.stopping = true;
    this.cancelTimer?.();
    if (opts.logout && this.sock && this.linked) {
      await this.sock.logout("Disconnected in Helixa AI").catch(() => undefined);
    }
    await this.finish(opts.logout ? "disconnected" : null, opts.reason);
  }

  /** A message ID for an outbound message, stored before sending (loop prevention). */
  newMessageId(): string {
    return generateMessageIDV2(this.sock?.user?.id);
  }

  async send(jid: string, text: string, messageId: string): Promise<void> {
    if (!this.open || !this.sock) throw new Error("NOT_OPEN");
    await this.sock.sendMessage(jid, { text }, { messageId });
  }

  /** A picture with its caption. The bytes were fetched and checked by the caller. */
  async sendImage(
    jid: string,
    image: { bytes: Buffer; mimetype: string },
    caption: string,
    messageId: string,
  ): Promise<void> {
    if (!this.open || !this.sock) throw new Error("NOT_OPEN");
    await this.sock.sendMessage(
      jid,
      { image: image.bytes, mimetype: image.mimetype, caption },
      { messageId },
    );
  }
}
