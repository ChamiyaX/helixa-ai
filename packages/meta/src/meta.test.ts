import { describe, expect, it } from "vitest";
import { signBody, verifySignature, verifySubscription } from "./signature";
import { normalizeItem, splitWebhook, statusAdvances, WebhookParseError } from "./webhook";
import { classifyGraphError, GraphApiError, GraphClient, parseTemplate } from "./graph";
import { CONNECTION_STATES, explainReason, transition, type ConnectionState } from "./state";
import {
  createMockGraphFetch,
  mockInboundWebhook,
  mockSignupIds,
  mockUserPreferencesWebhook,
  type MockSend,
} from "./mock";

const SECRET = "test-app-secret-not-real";

describe("webhook signature", () => {
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [] });

  it("accepts a valid signature", () => {
    expect(verifySignature(body, signBody(body, SECRET), SECRET)).toBe(true);
    expect(
      verifySignature(
        Buffer.from(body),
        signBody(body, SECRET).toUpperCase().replace("SHA256", "sha256"),
        SECRET,
      ),
    ).toBe(true);
  });

  it("rejects missing, malformed, wrong-secret and altered-body signatures", () => {
    expect(verifySignature(body, null, SECRET)).toBe(false);
    expect(verifySignature(body, "", SECRET)).toBe(false);
    expect(verifySignature(body, "sha1=abc", SECRET)).toBe(false);
    expect(verifySignature(body, "sha256=xyz", SECRET)).toBe(false);
    expect(verifySignature(body, signBody(body, "other-secret"), SECRET)).toBe(false);
    expect(verifySignature(`${body} `, signBody(body, SECRET), SECRET)).toBe(false);
    expect(verifySignature(body, signBody(body, SECRET), "")).toBe(false);
  });
});

describe("subscription handshake", () => {
  const q = (s: string) => new URLSearchParams(s);
  it("echoes the challenge only for the right token", () => {
    expect(
      verifySubscription(q("hub.mode=subscribe&hub.verify_token=tok&hub.challenge=123"), "tok"),
    ).toBe("123");
    expect(
      verifySubscription(q("hub.mode=subscribe&hub.verify_token=bad&hub.challenge=123"), "tok"),
    ).toBeNull();
    expect(
      verifySubscription(q("hub.mode=other&hub.verify_token=tok&hub.challenge=123"), "tok"),
    ).toBeNull();
    expect(verifySubscription(q("hub.mode=subscribe&hub.verify_token=tok"), "tok")).toBeNull();
    expect(
      verifySubscription(
        q("hub.mode=subscribe&hub.verify_token=tok&hub.challenge=<script>"),
        "tok",
      ),
    ).toBeNull();
    expect(
      verifySubscription(q("hub.mode=subscribe&hub.verify_token=&hub.challenge=1"), ""),
    ).toBeNull();
  });
});

const wrap = (field: string, value: object, accountId = "1234") =>
  JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: accountId,
        changes: [
          {
            field,
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "15550783881", phone_number_id: "555" },
              ...value,
            },
          },
        ],
      },
    ],
  });

describe("webhook parsing", () => {
  it("splits entries/changes and keeps routing ids", () => {
    const items = splitWebhook(wrap("messages", { messages: [] }));
    expect(items).toEqual([
      expect.objectContaining({ field: "messages", accountId: "1234", phoneNumberId: "555" }),
    ]);
    expect(() => splitWebhook("not json")).toThrow(WebhookParseError);
    expect(splitWebhook(JSON.stringify({ object: "page" }))).toEqual([]);
  });

  it("normalizes inbound text keyed by BSUID, tolerating a missing phone", () => {
    const [item] = splitWebhook(
      wrap("messages", {
        contacts: [{ profile: { name: "Pablo", username: "pablo" }, user_id: "US.1349" }],
        messages: [
          {
            from_user_id: "US.1349",
            id: "wamid.A",
            timestamp: "1749416383",
            type: "text",
            text: { body: "Does it come in another color?" },
          },
        ],
      }),
    );
    expect(normalizeItem(item!)).toEqual([
      {
        kind: "inbound_message",
        waMessageId: "wamid.A",
        from: { bsuid: "US.1349", waId: null, name: "Pablo", username: "pablo" },
        timestamp: new Date(1749416383 * 1000),
        content: { type: "text", text: "Does it come in another color?" },
      },
    ]);
  });

  it("summarizes non-text messages without inventing content", () => {
    const [item] = splitWebhook(
      wrap("messages", {
        contacts: [{ wa_id: "9477", user_id: "LK.1" }],
        messages: [
          {
            from: "9477",
            from_user_id: "LK.1",
            id: "wamid.I",
            timestamp: "1749416383",
            type: "image",
            image: { caption: "price?", id: "media1" },
          },
          { from: "9477", id: "wamid.S", timestamp: "1749416383", type: "sticker", sticker: {} },
        ],
      }),
    );
    const events = normalizeItem(item!);
    expect(events.map((e) => (e.kind === "inbound_message" ? e.content : null))).toEqual([
      { type: "image", text: "price?" },
      { type: "sticker", text: null },
    ]);
  });

  it("normalizes statuses including failures", () => {
    const [item] = splitWebhook(
      wrap("messages", {
        statuses: [
          {
            id: "wamid.B",
            status: "delivered",
            timestamp: "1749416400",
            recipient_id: "9477",
            recipient_user_id: "LK.1",
          },
          {
            id: "wamid.C",
            status: "failed",
            timestamp: "1749416401",
            recipient_user_id: "LK.2",
            errors: [{ code: 131047, title: "Re-engagement message" }],
          },
          { id: "wamid.D", status: "deleted", timestamp: "1749416401" },
        ],
      }),
    );
    const events = normalizeItem(item!);
    expect(events[0]).toMatchObject({
      kind: "status",
      status: "delivered",
      recipient: { bsuid: "LK.1", waId: "9477" },
      error: null,
    });
    expect(events[1]).toMatchObject({
      kind: "status",
      status: "failed",
      error: { code: "131047", title: "Re-engagement message" },
    });
    expect(events[2]).toMatchObject({ kind: "unsupported" });
  });

  it("normalizes business app echoes", () => {
    const [item] = splitWebhook(
      wrap("smb_message_echoes", {
        message_echoes: [
          {
            from: "15550783881",
            to: "16505551234",
            to_user_id: "US.1349",
            id: "wamid.E",
            timestamp: "1749416383",
            type: "text",
            text: { body: "Yes, in blue" },
          },
        ],
      }),
    );
    expect(normalizeItem(item!)).toEqual([
      expect.objectContaining({
        kind: "echo",
        waMessageId: "wamid.E",
        to: expect.objectContaining({ bsuid: "US.1349", waId: "16505551234" }),
        content: { type: "text", text: "Yes, in blue" },
      }),
    ]);
  });

  it("normalizes history chunks and tells customer from business messages", () => {
    const [item] = splitWebhook(
      wrap("history", {
        history: [
          {
            metadata: { phase: 1, chunk_order: 2, progress: 55 },
            threads: [
              {
                id: "16505551234",
                context: { wa_id: "16505551234", user_id: "US.1349" },
                messages: [
                  {
                    from: "16505551234",
                    from_user_id: "US.1349",
                    id: "wamid.H1",
                    timestamp: "1700000000",
                    type: "text",
                    text: { body: "hi" },
                    history_context: { status: "READ" },
                  },
                  {
                    from: "15550783881",
                    id: "wamid.H2",
                    timestamp: "1700000100",
                    type: "text",
                    text: { body: "hello!" },
                    history_context: { status: "DELIVERED" },
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
    const [chunk] = normalizeItem(item!);
    expect(chunk).toMatchObject({ kind: "history_chunk", phase: 1, chunkOrder: 2, progress: 55 });
    const msgs = chunk!.kind === "history_chunk" ? chunk!.messages : [];
    expect(msgs.map((m) => [m.waMessageId, m.fromBusiness, m.historyStatus])).toEqual([
      ["wamid.H1", false, "READ"],
      ["wamid.H2", true, "DELIVERED"],
    ]);
  });

  it("handles the history-declined error (no entry wrapper)", () => {
    const items = splitWebhook(
      JSON.stringify({
        messaging_product: "whatsapp",
        metadata: { display_phone_number: "15550783881", phone_number_id: "555" },
        history: [
          {
            errors: [
              {
                code: 2593109,
                title: "History sync is turned off by the business from the WhatsApp Business App",
              },
            ],
          },
        ],
      }),
    );
    expect(items).toHaveLength(1);
    expect(items[0]!.phoneNumberId).toBe("555");
    expect(normalizeItem(items[0]!)).toEqual([{ kind: "history_declined", code: "2593109" }]);
  });

  it("normalizes contact sync add/remove", () => {
    const [item] = splitWebhook(
      wrap("smb_app_state_sync", {
        state_sync: [
          {
            type: "contact",
            contact: {
              full_name: "Pablo Morales",
              first_name: "Pablo",
              phone_number: "16505551234",
              user_id: "US.1349",
            },
            action: "add",
            metadata: { timestamp: "1700000000" },
          },
          {
            type: "contact",
            contact: { phone_number: "16505551234", user_id: "US.1349" },
            action: "remove",
            metadata: { timestamp: "1700000001" },
          },
        ],
      }),
    );
    const events = normalizeItem(item!);
    expect(events[0]).toMatchObject({
      kind: "contact_sync",
      action: "add",
      contact: { bsuid: "US.1349", waId: "16505551234", name: "Pablo Morales" },
    });
    expect(events[1]).toMatchObject({ kind: "contact_sync", action: "remove" });
  });

  it("normalizes account updates", () => {
    const [removed] = splitWebhook(
      wrap("account_update", {
        event: "PARTNER_REMOVED",
        waba_info: { waba_id: "1234" },
        disconnection_info: { reason: "PRIMARY_INACTIVITY", initiated_by: "SYSTEM" },
      }),
    );
    expect(normalizeItem(removed!)).toEqual([
      {
        kind: "account_update",
        event: "PARTNER_REMOVED",
        reason: "PRIMARY_INACTIVITY",
        initiatedBy: "SYSTEM",
      },
    ]);
    const [off] = splitWebhook(
      JSON.stringify({
        object: "whatsapp_business_account",
        entry: [
          {
            id: "1234",
            changes: [{ field: "account_update", value: { event: "ACCOUNT_OFFBOARDED" } }],
          },
        ],
      }),
    );
    expect(off!.accountId).toBe("1234");
    expect(normalizeItem(off!)).toEqual([
      { kind: "account_update", event: "ACCOUNT_OFFBOARDED", reason: null, initiatedBy: null },
    ]);
  });

  it("reports unknown fields instead of failing", () => {
    expect(normalizeItem({ field: "phone_number_quality_update", value: {} })).toEqual([
      { kind: "unsupported", field: "phone_number_quality_update", detail: "field not handled" },
    ]);
  });
});

describe("status ordering", () => {
  it("never regresses and keeps failed terminal", () => {
    expect(statusAdvances("pending", "sent")).toBe(true);
    expect(statusAdvances("sent", "read")).toBe(true);
    expect(statusAdvances("read", "delivered")).toBe(false);
    expect(statusAdvances("delivered", "sent")).toBe(false);
    expect(statusAdvances("sent", "failed")).toBe(true);
    expect(statusAdvances("delivered", "failed")).toBe(false);
    expect(statusAdvances("failed", "read")).toBe(false);
    expect(statusAdvances("received", "read")).toBe(false);
  });
});

describe("graph client (against the local mock)", () => {
  const sends: MockSend[] = [];
  const client = new GraphClient({
    version: "v27.0",
    appId: "1",
    appSecret: SECRET,
    fetch: createMockGraphFetch({ onSend: (s) => sends.push(s) }),
  });

  it("runs the coexistence onboarding calls", async () => {
    const { accountId, phoneNumberId } = mockSignupIds();
    const { accessToken } = await client.exchangeCode("mock-code-1");
    expect(accessToken).toMatch(/^mock-token-/);
    expect(await client.listPhoneNumberIds(accessToken, accountId)).toEqual([phoneNumberId]);
    expect((await client.getPhoneNumber(accessToken, phoneNumberId)).isOnBizApp).toBe(true);
    await client.subscribeApp(accessToken, accountId);
    expect(await client.requestSmbSync(accessToken, phoneNumberId, "history")).toMatch(
      /^mock-req-/,
    );
    const sent = await client.sendText(accessToken, phoneNumberId, {
      to: "94771234567",
      body: "hello",
    });
    expect(sent.waMessageId).toMatch(/^wamid\.MOCK/);
    expect(sends.at(-1)).toMatchObject({ to: "94771234567", body: "hello" });
  });

  it("classifies errors", async () => {
    await expect(client.exchangeCode("mock-code-invalid")).rejects.toMatchObject({
      kind: "permanent",
      code: "100",
    });
    await expect(client.getPhoneNumber("revoked", "1")).rejects.toMatchObject({
      kind: "auth",
      code: "190",
    });
    await expect(
      client.sendText("mock-token-x", "1", { to: "94770009990", body: "x" }),
    ).rejects.toMatchObject({ kind: "permanent", code: "131047" });
    const transient = await client
      .sendText("mock-token-x", "1", { to: "94770009991", body: "x" })
      .catch((e: GraphApiError) => e);
    expect(transient).toBeInstanceOf(GraphApiError);
    expect((transient as GraphApiError).retryable).toBe(true);
    expect(classifyGraphError(400, "130429")).toBe("rate_limit");
    expect(classifyGraphError(403, "200")).toBe("permission");
    expect(classifyGraphError(503, null)).toBe("transient");
  });

  it("treats timeouts as ambiguous and never leaks the token", async () => {
    const hanging = new GraphClient({
      version: "v27.0",
      appId: "1",
      appSecret: SECRET,
      timeoutMs: 20,
      fetch: ((_u: unknown, init?: RequestInit) =>
        new Promise((_r, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("timeout", "TimeoutError")),
          ),
        )) as typeof fetch,
    });
    const err = (await hanging
      .sendText("EAAGsupersecrettoken123456", "1", { to: "1", body: "x" })
      .catch((e) => e)) as GraphApiError;
    expect(err.kind).toBe("ambiguous");
    expect(err.retryable).toBe(false);
    expect(`${err.message} ${err.stack}`).not.toContain("EAAGsupersecret");
  });

  it("rejects an invalid API version", () => {
    expect(() => new GraphClient({ version: "latest", appId: "1", appSecret: "s" })).toThrow();
  });
});

describe("connection state machine", () => {
  const cases: [
    ConnectionState,
    Parameters<typeof transition>[1],
    ConnectionState | null,
    string | null,
  ][] = [
    ["not_connected", { type: "signup_started" }, "onboarding", null],
    ["disconnected", { type: "signup_started" }, "onboarding", null],
    ["connected", { type: "signup_started" }, null, null],
    ["onboarding", { type: "verified", isOnBizApp: true, syncsRequested: true }, "connected", null],
    [
      "onboarding",
      { type: "verified", isOnBizApp: true, syncsRequested: false },
      "action_required",
      "SYNC_PENDING",
    ],
    [
      "onboarding",
      { type: "verified", isOnBizApp: false, syncsRequested: false },
      "unsupported",
      "NOT_COEXISTENCE",
    ],
    ["connected", { type: "verified", isOnBizApp: true, syncsRequested: true }, null, null],
    ["action_required", { type: "syncs_completed" }, "connected", null],
    [
      "action_required",
      { type: "sync_deadline_missed" },
      "action_required",
      "SYNC_DEADLINE_MISSED",
    ],
    [
      "onboarding",
      { type: "signup_failed", reason: "SIGNUP_FAILED" },
      "action_required",
      "SIGNUP_FAILED",
    ],
    ["connected", { type: "token_invalid" }, "permission_issue", "TOKEN_INVALID"],
    ["connected", { type: "permission_denied" }, "permission_issue", "PERMISSION_DENIED"],
    ["onboarding", { type: "phone_in_use" }, "unsupported", "PHONE_IN_USE"],
    [
      "connected",
      { type: "partner_removed", reason: "PRIMARY_INACTIVITY" },
      "disconnected",
      "PRIMARY_INACTIVITY",
    ],
    ["connected", { type: "offboarded" }, "disconnected", "ACCOUNT_OFFBOARDED"],
    ["disconnected", { type: "reconnected" }, "action_required", "RECONNECT_REQUIRED"],
    ["connected", { type: "user_disconnected" }, "disconnected", "DISCONNECTED_BY_USER"],
    ["disconnected", { type: "user_disconnected" }, null, null],
  ];
  it.each(cases)("%s + %o → %s", (from, event, to, reason) => {
    const next = transition(from, event);
    if (to === null) expect(next).toBeNull();
    else expect(next).toEqual({ state: to, reason });
  });

  it("explains every reason it produces, in plain language", () => {
    for (const [, , to, reason] of cases) {
      if (to && reason) expect(explainReason(reason)).toBeTruthy();
    }
    expect(CONNECTION_STATES).toContain("not_connected");
  });
});

describe("mock webhook builders", () => {
  it("produce payloads the real parser accepts", () => {
    const body = JSON.stringify(
      mockInboundWebhook({
        accountId: "1",
        phoneNumberId: "101",
        from: { waId: "94771", bsuid: "LK.9" },
        text: "hi",
      }),
    );
    const [item] = splitWebhook(body);
    expect(normalizeItem(item!)[0]).toMatchObject({
      kind: "inbound_message",
      content: { text: "hi" },
    });
  });
});

describe("phase 7: templates and marketing preferences", () => {
  const client = new GraphClient({
    version: "v27.0",
    appId: "1",
    appSecret: SECRET,
    fetch: createMockGraphFetch(),
  });

  it("parses templates leniently and flags ones we cannot fill", () => {
    expect(
      parseTemplate({
        id: "1",
        name: "order_update",
        language: "en_US",
        status: "APPROVED",
        category: "UTILITY",
        components: [{ type: "BODY", text: "Hi {{1}}, order {{2}} ships {{ 3 }}." }],
      }),
    ).toMatchObject({ name: "order_update", paramCount: 3, supported: true, category: "UTILITY" });
    const media = parseTemplate({
      name: "promo",
      language: "en",
      status: "APPROVED",
      category: "MARKETING",
      components: [
        { type: "HEADER", format: "IMAGE" },
        { type: "BODY", text: "Hello" },
      ],
    });
    expect(media?.supported).toBe(false);
    const named = parseTemplate({
      name: "named",
      language: "en",
      status: "APPROVED",
      category: "UTILITY",
      parameter_format: "NAMED",
      components: [{ type: "BODY", text: "Hi {{first_name}}" }],
    });
    expect(named?.supported).toBe(false);
    const button = parseTemplate({
      name: "track",
      language: "en",
      status: "APPROVED",
      category: "UTILITY",
      components: [
        { type: "BODY", text: "Track it" },
        { type: "BUTTONS", buttons: [{ type: "URL", url: "https://x.example/{{1}}" }] },
      ],
    });
    expect(button?.supported).toBe(false);
    expect(parseTemplate({ name: "Bad Name", language: "en" })).toBeNull();
    expect(parseTemplate({ name: "x", language: "en", category: "weird" })?.category).toBe(
      "UNKNOWN",
    );
  });

  it("lists and sends templates against the mock", async () => {
    const { accountId, phoneNumberId } = mockSignupIds();
    const { accessToken } = await client.exchangeCode("mock-code-2");
    const templates = await client.listTemplates(accessToken, accountId);
    expect(templates.map((t) => `${t.name}:${t.status}:${t.paramCount}`)).toEqual([
      "order_follow_up:APPROVED:2",
      "seasonal_offer:APPROVED:1",
      "pending_review:PENDING:0",
    ]);
    const sent = await client.sendTemplate(accessToken, phoneNumberId, {
      to: "94771234567",
      name: "order_follow_up",
      language: "en",
      params: ["Nimal", "rice cooker"],
    });
    expect(sent.waMessageId).toMatch(/^wamid\.MOCK/);
    await expect(
      client.sendTemplate(accessToken, phoneNumberId, {
        to: "94771234567",
        name: "pending_review",
        language: "si",
        params: [],
      }),
    ).rejects.toMatchObject({ kind: "permanent", code: "132001" });
  });

  it("normalizes user_preferences and template status webhooks", () => {
    const [stop] = normalizeItem({
      field: "user_preferences",
      value: {
        user_preferences: [
          {
            wa_id: "16505551234",
            category: "marketing_messages",
            value: "stop",
            timestamp: 1731705721,
          },
        ],
      },
    });
    expect(stop).toMatchObject({
      kind: "marketing_preference",
      stopped: true,
      user: { waId: "16505551234" },
    });
    const [other] = normalizeItem({
      field: "user_preferences",
      value: { user_preferences: [{ wa_id: "1", category: "something_else", value: "stop" }] },
    });
    expect(other?.kind).toBe("unsupported");
    const built = mockUserPreferencesWebhook({
      accountId: "1",
      phoneNumberId: "101",
      who: { waId: "94771234567", bsuid: "LK.1" },
      value: "resume",
    });
    const [item] = splitWebhook(JSON.stringify(built));
    expect(normalizeItem(item!)[0]).toMatchObject({ kind: "marketing_preference", stopped: false });

    expect(
      normalizeItem({
        field: "message_template_status_update",
        value: {
          event: "REJECTED",
          message_template_id: 123,
          message_template_name: "seasonal_offer",
          message_template_language: "en",
          reason: "INVALID_FORMAT",
        },
      })[0],
    ).toEqual({
      kind: "template_status",
      templateId: "123",
      name: "seasonal_offer",
      language: "en",
      status: "REJECTED",
      reason: "INVALID_FORMAT",
    });
  });
});
