/**
 * ⚠️ LOCAL MOCK of the Meta Graph API — for development and automated tests ONLY.
 *
 * Enabled only when META_USE_MOCK=true, which configuration refuses in
 * production. Connections created through it are flagged `is_mock` and shown
 * with a "MOCK" badge; nothing here talks to Meta.
 *
 * Conventions (so tests can trigger specific behaviour):
 * - OAuth code "mock-code-invalid" fails; any other "mock-code-…" succeeds.
 * - A phone number ID ending in "00001" is NOT on the WhatsApp Business App
 *   (i.e. the phone of an account ID ending in "000").
 * - Phone numbers of account X are exactly [X + "01"].
 * - Sending to a number ending "9990" fails with 131047 (outside 24h window);
 *   ending "9991" fails with a transient 500.
 */
import { randomBytes } from "node:crypto";

export const MOCK_LABEL = "MOCK — not connected to Meta";

export type MockSend = {
  phoneNumberId: string;
  to: string;
  body: string;
  waMessageId: string;
  /** The picture's link, for an image message (body is then its caption). */
  image?: string;
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function graphError(status: number, code: number, message: string): Response {
  return json(status, { error: { message, type: "OAuthException", code, fbtrace_id: "MOCK" } });
}

export function mockId(digits = 15): string {
  const bytes = randomBytes(digits);
  let out = String((bytes[0]! % 9) + 1);
  for (let i = 1; i < digits; i++) out += String(bytes[i]! % 10);
  return out;
}

/** A mock signup's IDs: a Messaging account and its single phone number. */
export function mockSignupIds() {
  // Never end in "000" (that pattern is reserved for the not-on-Business-App case).
  const accountId = mockId(14) + "7";
  return { accountId, phoneNumberId: `${accountId}01`, businessId: mockId(15) };
}

/** The mock account's templates (as if created and reviewed in WhatsApp Manager). */
export const MOCK_TEMPLATES = [
  {
    id: "900000000000001",
    name: "order_follow_up",
    language: "en",
    status: "APPROVED",
    category: "UTILITY",
    parameter_format: "POSITIONAL",
    components: [{ type: "BODY", text: "Hi {{1}}, just checking in about your enquiry: {{2}}." }],
  },
  {
    id: "900000000000002",
    name: "seasonal_offer",
    language: "en",
    status: "APPROVED",
    category: "MARKETING",
    parameter_format: "POSITIONAL",
    components: [
      { type: "BODY", text: "Hello {{1}}! Our seasonal offer is on this week." },
      { type: "FOOTER", text: "Reply STOP to opt out" },
    ],
  },
  {
    id: "900000000000003",
    name: "pending_review",
    language: "si",
    status: "PENDING",
    category: "UTILITY",
    parameter_format: "POSITIONAL",
    components: [{ type: "BODY", text: "Pending template (mock)." }],
  },
];

export function createMockGraphFetch(options: { onSend?: (send: MockSend) => void } = {}) {
  const mockFetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = (init?.method ?? "GET").toUpperCase();
    const parts = url.pathname.split("/").filter(Boolean).slice(1); // drop version
    const auth = new Headers(init?.headers).get("Authorization") ?? "";
    const token = auth.replace(/^Bearer\s+/, "");
    const body =
      typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};

    if (parts[0] === "oauth" && parts[1] === "access_token") {
      const code = url.searchParams.get("code") ?? "";
      if (!url.searchParams.get("client_secret"))
        return graphError(400, 100, "Missing client_secret");
      if (!code.startsWith("mock-code") || code === "mock-code-invalid") {
        return graphError(400, 100, "Invalid verification code format.");
      }
      return json(200, {
        access_token: `mock-token-${randomBytes(12).toString("hex")}`,
        token_type: "bearer",
      });
    }

    if (!token.startsWith("mock-token-"))
      return graphError(401, 190, "Invalid OAuth access token.");
    if (!url.searchParams.get("appsecret_proof")) {
      return graphError(400, 100, "appsecret_proof required");
    }

    const [id, edge] = parts;
    if (!id) return graphError(400, 100, "Unknown path");

    if (method === "GET" && !edge) {
      return json(200, {
        id,
        display_phone_number: `+94 77 ${id.slice(-7, -4)} ${id.slice(-4)}`,
        verified_name: "Mock Business (Helixa local)",
        is_on_biz_app: !id.endsWith("00001"),
        platform_type: "CLOUD_API",
      });
    }
    if (method === "GET" && edge === "phone_numbers") {
      return json(200, { data: [{ id: `${id}01` }] });
    }
    if (edge === "subscribed_apps") return json(200, { success: true });
    if (method === "GET" && edge === "message_templates")
      return json(200, { data: MOCK_TEMPLATES });
    if (method === "POST" && edge === "smb_app_data") {
      return json(200, { messaging_product: "whatsapp", request_id: `mock-req-${mockId(8)}` });
    }
    if (method === "POST" && edge === "messages") {
      const to = String(body.to ?? "");
      if (to.endsWith("9990")) {
        return graphError(400, 131047, "Re-engagement message: more than 24 hours have passed.");
      }
      if (to.endsWith("9991")) return graphError(500, 131000, "Something went wrong (mock).");
      const waMessageId = `wamid.MOCK${randomBytes(12).toString("hex").toUpperCase()}`;
      const template = body.template as { name?: string } | undefined;
      if (
        template &&
        !MOCK_TEMPLATES.some((t) => t.name === template.name && t.status === "APPROVED")
      ) {
        return graphError(400, 132001, "Template name does not exist in the translation (mock).");
      }
      const image =
        body.type === "image" ? (body.image as { link?: string; caption?: string }) : null;
      if (image && !/^https?:\/\/\S+\.(jpe?g|png)$/.test(image.link ?? "")) {
        return graphError(400, 131053, "Media upload error (mock): not a JPEG or PNG link.");
      }
      const text = template
        ? `[template ${template.name}]`
        : image
          ? (image.caption ?? "")
          : ((body.text as { body?: string } | undefined)?.body ?? "");
      options.onSend?.({
        phoneNumberId: id,
        to,
        body: text,
        waMessageId,
        ...(image ? { image: image.link } : {}),
      });
      return json(200, {
        messaging_product: "whatsapp",
        contacts: [{ input: to, wa_id: to }],
        messages: [{ id: waMessageId }],
      });
    }
    return graphError(400, 100, `Unsupported mock request ${method} ${url.pathname}`);
  };
  return mockFetch as typeof fetch;
}

type Who = { waId: string; bsuid: string; name?: string };

function envelope(accountId: string, phoneNumberId: string, field: string, value: object) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: accountId,
        changes: [
          {
            field,
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "94770000000", phone_number_id: phoneNumberId },
              ...value,
            },
          },
        ],
      },
    ],
  };
}

const now = () => String(Math.floor(Date.now() / 1000));

export function mockInboundWebhook(a: {
  accountId: string;
  phoneNumberId: string;
  from: Who;
  text: string;
  waMessageId?: string;
}) {
  return envelope(a.accountId, a.phoneNumberId, "messages", {
    contacts: [
      {
        profile: { name: a.from.name ?? "Mock Customer" },
        wa_id: a.from.waId,
        user_id: a.from.bsuid,
      },
    ],
    messages: [
      {
        from: a.from.waId,
        from_user_id: a.from.bsuid,
        id: a.waMessageId ?? `wamid.MOCKIN${randomBytes(10).toString("hex").toUpperCase()}`,
        timestamp: now(),
        type: "text",
        text: { body: a.text },
      },
    ],
  });
}

export function mockStatusWebhook(a: {
  accountId: string;
  phoneNumberId: string;
  waMessageId: string;
  status: "sent" | "delivered" | "read" | "failed";
  recipientWaId: string;
}) {
  return envelope(a.accountId, a.phoneNumberId, "messages", {
    statuses: [
      {
        id: a.waMessageId,
        status: a.status,
        timestamp: now(),
        recipient_id: a.recipientWaId,
        ...(a.status === "failed"
          ? { errors: [{ code: 131026, title: "Message undeliverable (mock)" }] }
          : {}),
      },
    ],
  });
}

export function mockEchoWebhook(a: {
  accountId: string;
  phoneNumberId: string;
  to: Who;
  text: string;
}) {
  return envelope(a.accountId, a.phoneNumberId, "smb_message_echoes", {
    message_echoes: [
      {
        from: "94770000000",
        to: a.to.waId,
        to_user_id: a.to.bsuid,
        id: `wamid.MOCKECHO${randomBytes(10).toString("hex").toUpperCase()}`,
        timestamp: now(),
        type: "text",
        text: { body: a.text },
      },
    ],
  });
}

export function mockAccountUpdateWebhook(a: { accountId: string; event: string; reason?: string }) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: a.accountId,
        time: Math.floor(Date.now() / 1000),
        changes: [
          {
            field: "account_update",
            value: {
              event: a.event,
              ...(a.reason
                ? { disconnection_info: { reason: a.reason, initiated_by: "SYSTEM" } }
                : {}),
            },
          },
        ],
      },
    ],
  };
}

export function mockUserPreferencesWebhook(a: {
  accountId: string;
  phoneNumberId: string;
  who: Who;
  value: "stop" | "resume";
}) {
  return envelope(a.accountId, a.phoneNumberId, "user_preferences", {
    user_preferences: [
      {
        wa_id: a.who.waId,
        user_id: a.who.bsuid,
        detail: `User requested to ${a.value} marketing messages`,
        category: "marketing_messages",
        value: a.value,
        timestamp: Number(now()),
      },
    ],
  });
}
