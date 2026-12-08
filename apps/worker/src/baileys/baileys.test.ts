/**
 * Unit tests for the optional WhatsApp Web (Baileys) provider: mapping,
 * encrypted auth state, and the link lifecycle against a FAKE socket (no
 * network, no real WhatsApp).
 */
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { DisconnectReason, initAuthCreds, proto, type WAMessage } from "baileys";
import { createKeyring, generateKey } from "@helixa/crypto";
import { baileysServiceEnvSchema, baileysWebEnvSchema } from "@helixa/config/env";
import { memorySessionRepo, useEncryptedAuthState } from "./auth-state";
import { qrMatrix } from "./manager";
import {
  classifyJid,
  contentOf,
  decideOnClose,
  ownNumber,
  recipientJid,
  toEvent,
  toStatus,
} from "./mapping";
import { BaileysSession, type SessionHooks, type SocketLike } from "./session";

const T = "11111111-1111-4111-8111-111111111111";
const C = "22222222-2222-4222-8222-222222222222";

const msg = (over: Partial<WAMessage> & { key: WAMessage["key"] }): WAMessage =>
  ({
    messageTimestamp: 1_765_000_000,
    message: { conversation: "Hi, is this available?" },
    pushName: "Nimal",
    ...over,
  }) as WAMessage;

describe("baileys mapping", () => {
  it("accepts one-to-one phone and LID chats only", () => {
    expect(classifyJid("94771234567@s.whatsapp.net")).toEqual({
      kind: "pn",
      digits: "94771234567",
    });
    expect(classifyJid("94771234567:3@s.whatsapp.net")).toEqual({
      kind: "pn",
      digits: "94771234567",
    });
    expect(classifyJid("123456789012345@lid")).toEqual({ kind: "lid", digits: "123456789012345" });
    for (const j of [
      "1203630@g.us",
      "status@broadcast",
      "123@newsletter",
      "999@broadcast",
      "",
      null,
    ]) {
      expect(classifyJid(j).kind).toBe("ignored");
    }
  });

  it("maps a customer message to inbound_message with phone and LID", () => {
    const e = toEvent(
      msg({
        key: {
          id: "3EB0AAA",
          remoteJid: "123456789012345@lid",
          remoteJidAlt: "94771234567@s.whatsapp.net",
          fromMe: false,
        },
      }),
    );
    expect(e?.kind).toBe("inbound_message");
    expect(e?.peer).toEqual({
      bsuid: null,
      waId: "94771234567",
      waLid: "123456789012345",
      name: "Nimal",
      username: null,
    });
    if (e?.kind === "inbound_message") {
      expect(e.content).toEqual({ type: "text", text: "Hi, is this available?" });
      expect(e.timestamp.getTime()).toBe(1_765_000_000_000);
    }
  });

  it("maps a message typed on the business phone to echo (no push name kept)", () => {
    const e = toEvent(
      msg({ key: { id: "ABC", remoteJid: "94771234567@s.whatsapp.net", fromMe: true } }),
    );
    expect(e?.kind).toBe("echo");
    expect(e?.peer.name).toBeNull();
  });

  it("ignores groups, broadcasts, receipts and reactions", () => {
    expect(toEvent(msg({ key: { id: "1", remoteJid: "1203630@g.us", fromMe: false } }))).toBeNull();
    expect(
      toEvent(msg({ key: { id: "2", remoteJid: "status@broadcast", fromMe: false } })),
    ).toBeNull();
    expect(
      toEvent(
        msg({
          key: { id: "3", remoteJid: "94771234567@s.whatsapp.net", fromMe: false },
          message: { protocolMessage: { type: 0 } },
        }),
      ),
    ).toBeNull();
    expect(contentOf({ reactionMessage: { text: "👍" } } as proto.IMessage)).toBeNull();
    expect(contentOf({ imageMessage: { caption: "price?" } } as proto.IMessage)).toEqual({
      type: "image",
      text: "price?",
    });
  });

  it("maps delivery statuses of our own messages only", () => {
    const S = proto.WebMessageInfo.Status;
    const k = { id: "M1", remoteJid: "94771234567@s.whatsapp.net", fromMe: true };
    expect(toStatus({ key: k, update: { status: S.SERVER_ACK } })).toEqual({
      waMessageId: "M1",
      status: "sent",
    });
    expect(toStatus({ key: k, update: { status: S.DELIVERY_ACK } })?.status).toBe("delivered");
    expect(toStatus({ key: k, update: { status: S.READ } })?.status).toBe("read");
    expect(toStatus({ key: k, update: { status: S.ERROR } })?.status).toBe("failed");
    expect(toStatus({ key: { ...k, fromMe: false }, update: { status: S.READ } })).toBeNull();
  });

  it("addresses by phone number, else by LID", () => {
    expect(recipientJid({ wa_id: "94771234567", wa_lid: "1234567" })).toBe(
      "94771234567@s.whatsapp.net",
    );
    expect(recipientJid({ wa_id: null, wa_lid: "1234567" })).toBe("1234567@lid");
    expect(recipientJid({ wa_id: null, wa_lid: null })).toBeNull();
    expect(ownNumber("94770000123:12@s.whatsapp.net")).toBe("94770000123");
  });
});

describe("baileys close decisions (bounded, never working around WhatsApp)", () => {
  const base = { initiatedBy: "server" as const, attempt: 1, isLoggedIn: true, maxReconnects: 3 };
  it("stops for good when WhatsApp ends the link", () => {
    expect(decideOnClose({ ...base, statusCode: DisconnectReason.loggedOut })).toEqual({
      reconnect: false,
      state: "logged_out",
      reason: "LOGGED_OUT",
    });
    expect(decideOnClose({ ...base, statusCode: DisconnectReason.forbidden })).toMatchObject({
      reconnect: false,
      state: "logged_out",
    });
    expect(
      decideOnClose({ ...base, statusCode: DisconnectReason.connectionReplaced }),
    ).toMatchObject({
      reconnect: false,
      state: "connection_lost",
    });
  });
  it("does not loop on unscanned QR codes", () => {
    expect(decideOnClose({ ...base, isLoggedIn: false, statusCode: 408 })).toMatchObject({
      reconnect: false,
      reason: "QR_EXPIRED",
    });
  });
  it("restarts once right after pairing", () => {
    expect(decideOnClose({ ...base, statusCode: DisconnectReason.restartRequired })).toEqual({
      reconnect: true,
      delayMs: 0,
    });
  });
  it("backs off deterministically and gives up after the limit", () => {
    const delays = [1, 2, 3].map((attempt) => decideOnClose({ ...base, attempt, statusCode: 428 }));
    expect(delays).toEqual([
      { reconnect: true, delayMs: 1000 },
      { reconnect: true, delayMs: 2000 },
      { reconnect: true, delayMs: 4000 },
    ]);
    expect(decideOnClose({ ...base, attempt: 4, statusCode: 428 })).toMatchObject({
      reconnect: false,
      reason: "RECONNECT_LIMIT",
    });
  });
});

describe("encrypted auth state", () => {
  const keyring = createKeyring(generateKey(), 1);

  it("stores only ciphertext, bound to tenant and connection", async () => {
    const repo = memorySessionRepo();
    const a = await useEncryptedAuthState(repo, keyring, T, C);
    expect(a.isNew).toBe(true);
    await a.saveCreds();
    expect(repo.creds).toMatch(/^hx1\./);
    const secret = Buffer.from(a.state.creds.noiseKey.private).toString("base64");
    expect(repo.creds).not.toContain(secret);
    expect(repo.creds).not.toContain(a.state.creds.advSecretKey);

    await a.state.keys.set({
      "pre-key": { "1": { public: Buffer.from([1, 2]), private: Buffer.from([3, 4]) } },
    });
    const stored = repo.keys.get("pre-key/1")!;
    expect(stored).toMatch(/^hx1\./);

    // Reload: same creds and keys come back.
    const b = await useEncryptedAuthState(repo, keyring, T, C);
    expect(b.isNew).toBe(false);
    expect(b.state.creds.advSecretKey).toBe(a.state.creds.advSecretKey);
    const got = await b.state.keys.get("pre-key", ["1", "2"]);
    expect(Buffer.from(got["1"]!.private)).toEqual(Buffer.from([3, 4]));
    expect(got["2"]).toBeUndefined();

    // Another connection's context cannot decrypt it (no cross-connection reuse).
    await expect(
      useEncryptedAuthState(repo, keyring, T, "33333333-3333-4333-8333-333333333333"),
    ).rejects.toThrow();

    // Deleting a key removes it.
    await b.state.keys.set({ "pre-key": { "1": null } });
    expect(repo.keys.size).toBe(0);
  });

  it("writes nothing once the connection is no longer live", async () => {
    const repo = memorySessionRepo();
    const a = await useEncryptedAuthState(repo, keyring, T, C);
    repo.live = false;
    await a.saveCreds();
    await a.state.keys.set({ session: { x: Buffer.from([9]) } });
    expect(repo.creds).toBeNull();
    expect(repo.keys.size).toBe(0);
  });
});

/** A socket double: records calls and lets the test emit connection events. */
function fakeSocket() {
  const ev = new EventEmitter();
  const sock = {
    ev: { on: (e: string, h: (arg: never) => void) => ev.on(e, h as (arg: unknown) => void) },
    user: undefined as { id: string } | undefined,
    connect: vi.fn(async () => {}),
    logout: vi.fn(async () => {}),
    end: vi.fn(async () => {}),
    sendMessage: vi.fn(async () => ({})),
  };
  return { sock: sock as SocketLike & typeof sock, emit: (e: string, a: unknown) => ev.emit(e, a) };
}

function hooks() {
  const states: [string, string | null, string | null][] = [];
  const h: SessionHooks & { states: typeof states; qrs: string[]; ended: number } = {
    states,
    qrs: [],
    ended: 0,
    onState: async (s, r, p) => void states.push([s, r, p]),
    onQr: async (qr) => void h.qrs.push(qr),
    onQrClear: async () => {},
    onMessages: async () => {},
    onStatuses: async () => {},
    saveCreds: async () => {},
    onEnded: () => void (h.ended += 1),
    warn: vi.fn(),
  };
  return h;
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const boom = (statusCode: number) => ({ output: { statusCode } });

describe("baileys session lifecycle (fake socket)", () => {
  it("shows the QR, links, and reports the own number", async () => {
    const { sock, emit } = fakeSocket();
    const h = hooks();
    const s = new BaileysSession({ creds: initAuthCreds(), keys: {} as never }, h, {
      maxReconnects: 3,
      factory: () => sock,
    });
    await s.start();
    expect(sock.connect).toHaveBeenCalledTimes(1);
    emit("connection.update", { qr: "2@qr-one" });
    emit("connection.update", { qr: "2@qr-two" });
    await flush();
    expect(h.qrs).toEqual(["2@qr-one", "2@qr-two"]);
    expect(h.states.filter(([st]) => st === "qr_ready")).toHaveLength(1);

    sock.user = { id: "94770000123:5@s.whatsapp.net" };
    emit("connection.update", { connection: "open" });
    await flush();
    expect(h.states.at(-1)).toEqual(["connected", "LINKED", "94770000123"]);
    expect(s.open).toBe(true);
    // QR strings are never passed to the logger.
    expect(JSON.stringify((h.warn as ReturnType<typeof vi.fn>).mock.calls)).not.toContain("qr-one");
  });

  it("ends for good when WhatsApp logs the device out (no reconnect)", async () => {
    const { sock, emit } = fakeSocket();
    const h = hooks();
    const creds = initAuthCreds();
    creds.me = { id: "94770000123:5@s.whatsapp.net" };
    const timer = vi.fn(() => () => {});
    const s = new BaileysSession({ creds, keys: {} as never }, h, {
      maxReconnects: 3,
      factory: () => sock,
      timer,
    });
    await s.start();
    emit("connection.update", { connection: "open" });
    emit("connection.update", {
      connection: "close",
      lastDisconnect: { error: boom(DisconnectReason.loggedOut), initiatedBy: "server" },
    });
    await flush();
    expect(h.states.at(-1)).toEqual(["logged_out", "LOGGED_OUT", null]);
    expect(timer).not.toHaveBeenCalled();
    expect(h.ended).toBe(1);
  });

  it("reconnects a dropped link a bounded number of times", async () => {
    const { sock, emit } = fakeSocket();
    const h = hooks();
    const creds = initAuthCreds();
    creds.me = { id: "94770000123:5@s.whatsapp.net" };
    const scheduled: number[] = [];
    const s = new BaileysSession({ creds, keys: {} as never }, h, {
      maxReconnects: 2,
      factory: () => sock,
      timer: (fn, ms) => {
        scheduled.push(ms);
        fn();
        return () => {};
      },
    });
    await s.start();
    emit("connection.update", { connection: "open" });
    for (let i = 0; i < 3; i++) {
      emit("connection.update", {
        connection: "close",
        lastDisconnect: { error: boom(428), initiatedBy: "transport" },
      });
      await flush();
    }
    expect(scheduled).toEqual([1000, 2000]);
    expect(sock.connect).toHaveBeenCalledTimes(3); // start + 2 reconnects
    expect(h.states.map(([st]) => st)).toContain("reconnecting");
    expect(h.states.at(-1)).toEqual(["connection_lost", "RECONNECT_LIMIT", null]);
  });

  it("logs the device out when the owner disconnects; keeps state on shutdown", async () => {
    const a = fakeSocket();
    const h = hooks();
    const creds = initAuthCreds();
    creds.me = { id: "94770000123:5@s.whatsapp.net" };
    const s = new BaileysSession({ creds, keys: {} as never }, h, {
      maxReconnects: 2,
      factory: () => a.sock,
    });
    await s.start();
    await s.stop({ logout: true, reason: "LOGGED_OUT_BY_OWNER" });
    expect(a.sock.logout).toHaveBeenCalledTimes(1);
    expect(h.states.at(-1)?.[0]).toBe("disconnected");

    const b = fakeSocket();
    const h2 = hooks();
    const s2 = new BaileysSession({ creds, keys: {} as never }, h2, {
      maxReconnects: 2,
      factory: () => b.sock,
    });
    await s2.start();
    await s2.stop({ logout: false, reason: "SHUTDOWN" });
    expect(b.sock.logout).not.toHaveBeenCalled();
    expect(h2.states).toEqual([]);
  });

  it("sends only while open, with the pre-assigned message ID", async () => {
    const { sock, emit } = fakeSocket();
    const s = new BaileysSession({ creds: initAuthCreds(), keys: {} as never }, hooks(), {
      maxReconnects: 1,
      factory: () => sock,
    });
    await s.start();
    await expect(s.send("94771234567@s.whatsapp.net", "hi", "ID1")).rejects.toThrow("NOT_OPEN");
    emit("connection.update", { connection: "open" });
    await flush();
    await s.send("94771234567@s.whatsapp.net", "hi", "ID1");
    expect(sock.sendMessage).toHaveBeenCalledWith(
      "94771234567@s.whatsapp.net",
      { text: "hi" },
      { messageId: "ID1" },
    );
    const bytes = Buffer.from([0xff, 0xd8, 0xff]);
    await s.sendImage(
      "94771234567@s.whatsapp.net",
      { bytes, mimetype: "image/jpeg" },
      "Mug",
      "ID2",
    );
    expect(sock.sendMessage).toHaveBeenLastCalledWith(
      "94771234567@s.whatsapp.net",
      { image: bytes, mimetype: "image/jpeg", caption: "Mug" },
      { messageId: "ID2" },
    );
  });
});

describe("baileys configuration", () => {
  it("is off by default, with automation off", () => {
    const web = baileysWebEnvSchema.parse({});
    expect(web.WHATSAPP_BAILEYS_ENABLED).toBe(false);
    expect(web.WHATSAPP_BAILEYS_AUTOMATION_DEFAULT).toBe(false);
    const svc = baileysServiceEnvSchema.parse({
      WORKER_DATABASE_URL: "postgres://u:p@localhost/db",
      REDIS_URL: "redis://localhost:6379",
      ENCRYPTION_KEK_BASE64: generateKey(),
    });
    expect(svc.WHATSAPP_BAILEYS_ENABLED).toBe(false);
    expect(svc.WHATSAPP_BAILEYS_PILOT_LIMIT).toBe(3);
    expect(svc.BAILEYS_HEALTH_HOST).toBe("127.0.0.1");
  });

  it("renders a QR as a module matrix", () => {
    const m = qrMatrix("2@example-pairing-ref,abc,def,ghi");
    expect(m.size).toBeGreaterThanOrEqual(21);
    expect(m.modules).toMatch(/^[01]+$/);
    expect(m.modules.length).toBe(m.size * m.size);
  });
});
