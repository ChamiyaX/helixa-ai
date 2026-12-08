/**
 * Holds the live Baileys links of this process and connects them to the rest
 * of Helixa: state → whatsapp_connections (app.baileys_set_state), QR → Redis
 * (short TTL, owner/admin only), customer messages → the same applyEvent and
 * automation pipeline the Cloud API uses.
 *
 * One process owns a link at a time (a Redis lock per connection). A periodic
 * reconcile follows the database: links disconnected by the owner, or replaced
 * by an Official Cloud API signup, are logged out here.
 */
import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";
import QRCode from "qrcode";
import type { WAMessage, WAMessageUpdate } from "baileys";
import type { Keyring } from "@helixa/crypto";
import type { Enqueuer } from "@helixa/jobs";
import { clearQr, QR_TTL_SECONDS, writeQr } from "@helixa/jobs/baileys-qr";
import { withTenant, type Sql } from "../db";
import { safeError } from "../deps";
import type { Logger } from "../logger";
import { applyEvent, type InboundTrigger } from "../processors/handlers";
import { pgSessionRepo, useEncryptedAuthState, type SessionRepo } from "./auth-state";
import { toEvent, toStatus, type BaileysState } from "./mapping";
import { ownerChannelMessages } from "./notify";
import { BaileysSession, type SocketFactory } from "./session";

export type ManagerDeps = {
  sql: Sql;
  redis: Redis;
  keyring: Keyring;
  enqueue: Enqueuer;
  log: Logger;
  maxLinks: number;
  maxReconnects: number;
  /** Tests inject a fake socket and an in-memory session store. */
  factory?: SocketFactory;
  repoFor?: (tenantId: string, connectionId: string) => SessionRepo;
};

type LiveRow = {
  tenant_id: string;
  connection_id: string;
  baileys_state: string;
  status: string;
  created_at: Date;
};

const LOCK_MS = 90_000;
/** An unscanned QR flow left behind by a restart is closed after this. */
const STALE_LINKING_MS = 5 * 60_000;

/** QR string → module matrix ("0"/"1"), so the web app needs no QR library. */
export function qrMatrix(qr: string): { size: number; modules: string } {
  const code = QRCode.create(qr, { errorCorrectionLevel: "M" });
  const { size, data } = code.modules;
  let modules = "";
  for (let i = 0; i < size * size; i++) modules += data[i] ? "1" : "0";
  return { size, modules };
}

export class BaileysManager {
  private readonly sessions = new Map<string, { tenantId: string; session: BaileysSession }>();
  private readonly instance = randomUUID();

  constructor(private readonly deps: ManagerDeps) {}

  get size(): number {
    return this.sessions.size;
  }

  session(connectionId: string): BaileysSession | undefined {
    return this.sessions.get(connectionId)?.session;
  }

  private lockKey = (connectionId: string) => `baileys:lock:${connectionId}`;

  private async acquire(connectionId: string): Promise<boolean> {
    const r = await this.deps.redis.set(
      this.lockKey(connectionId),
      this.instance,
      "PX",
      LOCK_MS,
      "NX",
    );
    if (r === "OK") return true;
    return (await this.deps.redis.get(this.lockKey(connectionId))) === this.instance;
  }

  private async release(connectionId: string): Promise<void> {
    await this.deps.redis
      .eval(
        "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end",
        1,
        this.lockKey(connectionId),
        this.instance,
      )
      .catch(() => undefined);
  }

  private async setState(
    tenantId: string,
    connectionId: string,
    state: BaileysState,
    reason: string | null,
    phone: string | null = null,
  ): Promise<boolean> {
    const [row] = await withTenant(
      this.deps.sql,
      tenantId,
      (tx) => tx<{ changed: boolean }[]>`
        select app.baileys_set_state(${connectionId}, ${state}, ${reason}, ${phone}) as changed`,
    );
    if (row?.changed)
      this.deps.log.info({ connectionId, linkState: state, reason }, "baileys state");
    return row?.changed ?? false;
  }

  private async isLive(tenantId: string, connectionId: string): Promise<boolean> {
    const [row] = await withTenant(
      this.deps.sql,
      tenantId,
      (tx) => tx<{ id: string }[]>`
        select id from public.whatsapp_connections
         where id = ${connectionId} and provider = 'baileys' and status <> 'disconnected'`,
    );
    return Boolean(row);
  }

  /** Open (or resume) a link. Idempotent. */
  async start(tenantId: string, connectionId: string): Promise<string> {
    if (this.sessions.has(connectionId)) return "already_running";
    if (!(await this.isLive(tenantId, connectionId))) return "not_live";
    if (this.sessions.size >= this.deps.maxLinks) {
      await this.setState(tenantId, connectionId, "failed", "PILOT_CAPACITY");
      return "capacity";
    }
    if (!(await this.acquire(connectionId))) return "locked_elsewhere";

    try {
      const repo = (this.deps.repoFor ?? ((t, c) => pgSessionRepo(this.deps.sql, t, c)))(
        tenantId,
        connectionId,
      );
      const auth = await useEncryptedAuthState(repo, this.deps.keyring, tenantId, connectionId);
      const { log, redis } = this.deps;
      const session = new BaileysSession(
        auth.state,
        {
          onState: async (state, reason, phone) => {
            await this.setState(tenantId, connectionId, state, reason, phone);
          },
          onQr: async (qr) => {
            // The QR string itself is never logged or stored in Postgres.
            await writeQr(redis, connectionId, {
              ...qrMatrix(qr),
              expiresAt: Date.now() + QR_TTL_SECONDS * 1000,
            });
          },
          onQrClear: () => clearQr(redis, connectionId),
          onMessages: (messages) => this.inbound(tenantId, connectionId, messages),
          onStatuses: (updates) => this.statuses(tenantId, connectionId, updates),
          saveCreds: auth.saveCreds,
          onEnded: () => {
            this.sessions.delete(connectionId);
            void this.release(connectionId);
          },
          warn: (o, m) => log.warn({ connectionId, ...o }, m),
        },
        { maxReconnects: this.deps.maxReconnects, factory: this.deps.factory },
      );
      this.sessions.set(connectionId, { tenantId, session });
      if (!auth.isNew) session.state = "connecting";
      await session.start();
      return auth.isNew ? "linking" : "resuming";
    } catch (e) {
      this.sessions.delete(connectionId);
      await this.release(connectionId);
      this.deps.log.warn({ connectionId, err: safeError(e) }, "baileys start failed");
      await this.setState(tenantId, connectionId, "failed", "START_FAILED").catch(() => undefined);
      return "failed";
    }
  }

  /** Log the device out (owner disconnected) or just drop the socket (shutdown). */
  async stop(tenantId: string, connectionId: string, opts: { logout: boolean }): Promise<string> {
    const entry = this.sessions.get(connectionId);
    if (entry) {
      await entry.session.stop({
        logout: opts.logout,
        reason: opts.logout ? "LOGGED_OUT_BY_OWNER" : "SHUTDOWN",
      });
    } else if (opts.logout) {
      // Not held here (e.g. after a restart): the secrets are already gone, so the
      // device cannot be logged out remotely. Record the end; the owner can remove
      // it from the phone's "Linked devices" list.
      await clearQr(this.deps.redis, connectionId).catch(() => undefined);
      await this.setState(tenantId, connectionId, "disconnected", "SESSION_NOT_HELD");
    }
    return entry ? "stopped" : "not_running";
  }

  /** Customer messages → the shared pipeline (contacts, conversations, automation). */
  async inbound(tenantId: string, connectionId: string, messages: WAMessage[]): Promise<void> {
    const events = messages.map(toEvent).filter((e) => e !== null);
    if (events.length === 0) return;
    const triggers: InboundTrigger[] = [];
    await withTenant(
      this.deps.sql,
      tenantId,
      async (tx) => {
        const [live] = await tx<{ id: string }[]>`
          select id from public.whatsapp_connections
           where id = ${connectionId} and provider = 'baileys' and status <> 'disconnected' for share`;
        if (!live) return;
        // The owner's notification channel is not a customer conversation.
        const chat = events.flatMap((e) =>
          e.kind === "echo" || e.kind === "inbound_message"
            ? [{ kind: e.kind, waMessageId: e.waMessageId, peer: e.peer }]
            : [],
        );
        const internal = await ownerChannelMessages(tx, chat);
        for (const event of events) {
          if ("waMessageId" in event && internal.has(event.waMessageId)) continue;
          await applyEvent(tx, { tenantId, connectionId }, event, triggers);
        }
      },
      { lock: true },
    );
    for (const t of triggers) {
      await this.deps.enqueue
        .add("automation.inbound", { tenantId, messageId: t.messageId })
        .catch((e: unknown) =>
          this.deps.log.warn({ err: safeError(e) }, "automation.inbound enqueue failed"),
        );
    }
  }

  async statuses(
    tenantId: string,
    connectionId: string,
    updates: WAMessageUpdate[],
  ): Promise<void> {
    const items = updates.map(toStatus).filter((s) => s !== null);
    if (items.length === 0) return;
    await withTenant(this.deps.sql, tenantId, async (tx) => {
      for (const s of items) {
        await applyEvent(
          tx,
          { tenantId, connectionId },
          {
            kind: "status",
            waMessageId: s.waMessageId,
            status: s.status,
            recipient: { bsuid: null, waId: null, name: null, username: null },
            timestamp: new Date(),
            error:
              s.status === "failed"
                ? { code: "WHATSAPP_WEB_ERROR", title: "WhatsApp reported the message as failed." }
                : null,
          },
        );
      }
    });
  }

  /** Follow the database: resume, close stale flows, log out disconnected links. */
  async reconcile(): Promise<void> {
    const rows = await this.deps.sql<LiveRow[]>`select * from app.baileys_live_connections()`;
    const seen = new Set<string>();
    for (const r of rows) {
      seen.add(r.connection_id);
      const held = this.sessions.has(r.connection_id);
      try {
        if (r.status === "disconnected") {
          // The owner disconnected (state 'disconnecting'): finish the logout.
          await this.stop(r.tenant_id, r.connection_id, { logout: true });
          continue;
        }
        if (held) {
          await this.acquire(r.connection_id); // renew the lock
          continue;
        }
        const age = Date.now() - new Date(r.created_at).getTime();
        if (["connected", "reconnecting", "connecting"].includes(r.baileys_state)) {
          await this.start(r.tenant_id, r.connection_id); // resume after a restart
        } else if (["initializing", "qr_ready"].includes(r.baileys_state)) {
          if (age > STALE_LINKING_MS) {
            await this.setState(r.tenant_id, r.connection_id, "failed", "QR_EXPIRED");
          } else if (r.baileys_state === "initializing") {
            await this.start(r.tenant_id, r.connection_id); // the start job was lost
          }
        }
      } catch (e) {
        this.deps.log.warn(
          { connectionId: r.connection_id, err: safeError(e) },
          "baileys reconcile failed",
        );
      }
    }
    // Held here but no longer live in the database (e.g. replaced by a Cloud API signup).
    for (const [connectionId, entry] of this.sessions) {
      if (!seen.has(connectionId)) {
        await entry.session.stop({ logout: true, reason: "REPLACED" }).catch(() => undefined);
      }
    }
  }

  async shutdown(): Promise<void> {
    await Promise.allSettled(
      [...this.sessions.entries()].map(([id, e]) => this.stop(e.tenantId, id, { logout: false })),
    );
  }
}
