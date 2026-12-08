/**
 * Minimal WhatsApp Cloud API / Graph API client for the coexistence flow.
 *
 * - The API version comes from configuration (META_GRAPH_API_VERSION), never hard-coded.
 * - Calls made with a business token include `appsecret_proof`.
 * - Errors are classified so callers can decide to retry, give up, or flag the
 *   connection. Error text never includes tokens or request URLs.
 * - No automatic retries here: a retry of a send must be a deliberate decision
 *   (an ambiguous failure could otherwise deliver a message twice).
 */
import { createHmac } from "node:crypto";

export type GraphConfig = {
  version: string;
  appId: string;
  appSecret: string;
  baseUrl?: string;
  timeoutMs?: number;
  /** Injected for tests and the local mock. */
  fetch?: typeof fetch;
};

export type GraphErrorKind =
  | "auth" // token invalid, expired or revoked → connection needs attention
  | "permission" // token lacks access to the asset
  | "rate_limit" // retry later
  | "transient" // Meta-side temporary failure, safe to retry
  | "ambiguous" // request may or may not have been applied (timeouts) → do not resend
  | "permanent"; // invalid request, policy, recipient problems

export class GraphApiError extends Error {
  override name = "GraphApiError";
  constructor(
    readonly kind: GraphErrorKind,
    readonly status: number | null,
    readonly code: string | null,
    readonly subcode: string | null,
    /** Short, user-safe description (Meta's error_user_title or title when present). */
    readonly title: string,
  ) {
    super(`Graph API ${kind} error${code ? ` ${code}` : ""}: ${title}`);
  }
  get retryable(): boolean {
    return this.kind === "rate_limit" || this.kind === "transient";
  }
}

const RATE_LIMIT_CODES = new Set(["4", "17", "32", "613", "80007", "130429", "131056"]);
const TRANSIENT_CODES = new Set(["1", "2", "131000", "131016", "133004"]);
const AUTH_CODES = new Set(["190", "102", "463", "467"]);

export function classifyGraphError(status: number, code: string | null): GraphErrorKind {
  if (code && AUTH_CODES.has(code)) return "auth";
  if (code && RATE_LIMIT_CODES.has(code)) return "rate_limit";
  if (code && (code === "10" || code === "3" || (Number(code) >= 200 && Number(code) <= 299))) {
    return "permission";
  }
  if (code && TRANSIENT_CODES.has(code)) return "transient";
  if (status === 429) return "rate_limit";
  if (status >= 500) return "transient";
  if (status === 401) return "auth";
  if (status === 403) return "permission";
  return "permanent";
}

function clean(text: unknown): string {
  return typeof text === "string"
    ? text
        .replace(/access_token=[^&\s]+/g, "access_token=[redacted]")
        .replace(/\s+/g, " ")
        .slice(0, 200)
    : "";
}

type Json = Record<string, unknown>;

export class GraphClient {
  private readonly base: string;
  private readonly doFetch: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly config: GraphConfig) {
    if (!/^v\d+\.\d+$/.test(config.version)) throw new Error("Invalid Graph API version.");
    this.base = `${config.baseUrl ?? "https://graph.facebook.com"}/${config.version}`;
    this.doFetch = config.fetch ?? fetch;
    this.timeoutMs = config.timeoutMs ?? 15_000;
  }

  private proof(token: string): string {
    return createHmac("sha256", this.config.appSecret).update(token).digest("hex");
  }

  private async request(
    method: "GET" | "POST" | "DELETE",
    path: string,
    opts: { token?: string; query?: Record<string, string>; body?: Json } = {},
  ): Promise<Json> {
    const url = new URL(`${this.base}/${path}`);
    for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);
    const headers: Record<string, string> = { Accept: "application/json" };
    if (opts.token) {
      headers.Authorization = `Bearer ${opts.token}`;
      url.searchParams.set("appsecret_proof", this.proof(opts.token));
    }
    if (opts.body) headers["Content-Type"] = "application/json";

    let res: Response;
    try {
      res = await this.doFetch(url, {
        method,
        headers,
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      // Connection refused before sending is safe to retry; anything else is ambiguous.
      const code = (e as { cause?: { code?: string } }).cause?.code;
      const refused = code === "ECONNREFUSED" || code === "ENOTFOUND" || code === "EAI_AGAIN";
      throw new GraphApiError(
        refused ? "transient" : "ambiguous",
        null,
        null,
        null,
        refused ? "Could not reach Meta." : "No response from Meta.",
      );
    }

    let json: Json = {};
    try {
      json = (await res.json()) as Json;
    } catch {
      json = {};
    }
    if (!res.ok || json.error) {
      const err = (json.error ?? {}) as Json;
      const code = err.code !== undefined ? String(err.code) : null;
      const subcode = err.error_subcode !== undefined ? String(err.error_subcode) : null;
      const title =
        clean(err.error_user_title) || clean(err.message) || `Request failed (${res.status})`;
      throw new GraphApiError(
        classifyGraphError(res.status, code),
        res.status,
        code,
        subcode,
        title,
      );
    }
    return json;
  }

  /** Embedded Signup: exchange the short-lived code (5-minute TTL) for a business token. */
  async exchangeCode(code: string): Promise<{ accessToken: string; expiresIn: number | null }> {
    const json = await this.request("GET", "oauth/access_token", {
      query: { client_id: this.config.appId, client_secret: this.config.appSecret, code },
    });
    const token = json.access_token;
    if (typeof token !== "string" || !token) {
      throw new GraphApiError("permanent", 200, null, null, "No access token returned.");
    }
    const expiresIn = typeof json.expires_in === "number" ? json.expires_in : null;
    return { accessToken: token, expiresIn };
  }

  async getPhoneNumber(token: string, phoneNumberId: string) {
    const json = await this.request("GET", encodeURIComponent(phoneNumberId), {
      token,
      query: { fields: "id,display_phone_number,verified_name,is_on_biz_app,platform_type" },
    });
    return {
      id: String(json.id ?? ""),
      displayPhoneNumber:
        typeof json.display_phone_number === "string" ? json.display_phone_number : null,
      verifiedName: typeof json.verified_name === "string" ? json.verified_name : null,
      isOnBizApp: json.is_on_biz_app === true,
      platformType: typeof json.platform_type === "string" ? json.platform_type : null,
    };
  }

  /** Phone number IDs under a Messaging account (used to cross-check signup data). */
  async listPhoneNumberIds(token: string, accountId: string): Promise<string[]> {
    const json = await this.request("GET", `${encodeURIComponent(accountId)}/phone_numbers`, {
      token,
      query: { fields: "id", limit: "100" },
    });
    return (Array.isArray(json.data) ? json.data : [])
      .map((d) => String((d as Json).id ?? ""))
      .filter(Boolean);
  }

  async subscribeApp(token: string, accountId: string): Promise<void> {
    await this.request("POST", `${encodeURIComponent(accountId)}/subscribed_apps`, { token });
  }

  async unsubscribeApp(token: string, accountId: string): Promise<void> {
    await this.request("DELETE", `${encodeURIComponent(accountId)}/subscribed_apps`, { token });
  }

  /** Coexistence sync. Each sync type may be requested ONCE, within 24 hours of onboarding. */
  async requestSmbSync(
    token: string,
    phoneNumberId: string,
    syncType: "smb_app_state_sync" | "history",
  ): Promise<string | null> {
    const json = await this.request("POST", `${encodeURIComponent(phoneNumberId)}/smb_app_data`, {
      token,
      body: { messaging_product: "whatsapp", sync_type: syncType },
    });
    return typeof json.request_id === "string" ? json.request_id : null;
  }

  /**
   * All message templates of a Messaging account (GET /<WABA_ID>/message_templates,
   * cursor-paged). Templates are created and approved in WhatsApp Manager.
   */
  async listTemplates(token: string, accountId: string, maxPages = 20): Promise<MetaTemplate[]> {
    const out: MetaTemplate[] = [];
    let after: string | null = null;
    for (let page = 0; page < maxPages; page++) {
      const query: Record<string, string> = {
        fields: "id,name,language,status,category,parameter_format,components",
        limit: "100",
      };
      if (after) query.after = after;
      const json = await this.request("GET", `${encodeURIComponent(accountId)}/message_templates`, {
        token,
        query,
      });
      for (const t of Array.isArray(json.data) ? json.data : []) {
        const parsed = parseTemplate(t as Json);
        if (parsed) out.push(parsed);
      }
      const paging = (json.paging ?? {}) as Json;
      const cursors = (paging.cursors ?? {}) as Json;
      after =
        typeof paging.next === "string" && typeof cursors.after === "string" ? cursors.after : null;
      if (!after) break;
    }
    return out;
  }

  /** Send an approved template with positional body parameters. */
  async sendTemplate(
    token: string,
    phoneNumberId: string,
    message: { to: string; name: string; language: string; params: string[] },
  ): Promise<{ waMessageId: string }> {
    const json = await this.request("POST", `${encodeURIComponent(phoneNumberId)}/messages`, {
      token,
      body: {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: message.to,
        type: "template",
        template: {
          name: message.name,
          language: { code: message.language },
          ...(message.params.length
            ? {
                components: [
                  {
                    type: "body",
                    parameters: message.params.map((text) => ({ type: "text", text })),
                  },
                ],
              }
            : {}),
        },
      },
    });
    return { waMessageId: messageIdOf(json) };
  }

  async sendText(
    token: string,
    phoneNumberId: string,
    message: { to: string; body: string; previewUrl?: boolean },
  ): Promise<{ waMessageId: string }> {
    const json = await this.request("POST", `${encodeURIComponent(phoneNumberId)}/messages`, {
      token,
      body: {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: message.to,
        type: "text",
        text: { body: message.body, preview_url: message.previewUrl ?? false },
      },
    });
    return { waMessageId: messageIdOf(json) };
  }

  /**
   * Send a picture by public link, with a caption. WhatsApp fetches the link
   * itself; it must be an https address it can reach, serving JPEG or PNG (5 MB at most).
   */
  async sendImage(
    token: string,
    phoneNumberId: string,
    message: { to: string; link: string; caption: string },
  ): Promise<{ waMessageId: string }> {
    const json = await this.request("POST", `${encodeURIComponent(phoneNumberId)}/messages`, {
      token,
      body: {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: message.to,
        type: "image",
        image: { link: message.link, caption: message.caption.slice(0, 1024) },
      },
    });
    return { waMessageId: messageIdOf(json) };
  }
}

function messageIdOf(json: Json): string {
  const first = (Array.isArray(json.messages) ? json.messages[0] : undefined) as Json | undefined;
  const id = first?.id;
  if (typeof id !== "string" || !id) {
    // Meta accepted the request but we cannot tell which message it created.
    throw new GraphApiError("ambiguous", 200, null, null, "No message ID returned.");
  }
  return id;
}

export type MetaTemplate = {
  id: string | null;
  name: string;
  language: string;
  category: "UTILITY" | "MARKETING" | "AUTHENTICATION" | "UNKNOWN";
  status: string;
  body: string;
  /** Number of positional {{n}} body parameters. */
  paramCount: number;
  /** False when it needs values we cannot fill (media header, header/button variables, named params). */
  supported: boolean;
};

const CATEGORIES = new Set(["UTILITY", "MARKETING", "AUTHENTICATION"]);

/** Lenient parse of one template object; null if it has no usable name/language. */
export function parseTemplate(t: Json): MetaTemplate | null {
  const name = typeof t.name === "string" ? t.name : "";
  const language = typeof t.language === "string" ? t.language : "";
  if (!/^[a-z0-9_]+$/.test(name) || name.length > 512) return null;
  if (!/^[A-Za-z]{2,3}(_[A-Za-z0-9]{2,8})?$/.test(language)) return null;
  const category = String(t.category ?? "").toUpperCase();
  const status = String(t.status ?? "UNKNOWN")
    .toUpperCase()
    .replace(/[^A-Z_]/g, "_")
    .slice(0, 32);
  const components = Array.isArray(t.components) ? (t.components as Json[]) : [];
  let body = "";
  let supported = String(t.parameter_format ?? "POSITIONAL").toUpperCase() !== "NAMED";
  for (const c of components) {
    const type = String(c.type ?? "").toUpperCase();
    const text = typeof c.text === "string" ? c.text : "";
    if (type === "BODY") body = text;
    else if (type === "HEADER") {
      const format = String(c.format ?? "TEXT").toUpperCase();
      if (format !== "TEXT" || /\{\{[^}]+\}\}/.test(text)) supported = false;
    } else if (type === "BUTTONS") {
      const buttons = Array.isArray(c.buttons) ? (c.buttons as Json[]) : [];
      if (buttons.some((b) => /\{\{[^}]+\}\}/.test(String(b.url ?? "")))) supported = false;
    }
  }
  const positions = [...body.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1]));
  if (/\{\{\s*[^\d\s}][^}]*\}\}/.test(body)) supported = false;
  const paramCount = positions.length ? Math.max(...positions) : 0;
  if (paramCount > 20) supported = false;
  return {
    id: typeof t.id === "string" ? t.id.slice(0, 64) : null,
    name,
    language,
    category: (CATEGORIES.has(category) ? category : "UNKNOWN") as MetaTemplate["category"],
    status: status || "UNKNOWN",
    body: body.slice(0, 1024),
    paramCount: Math.min(paramCount, 20),
    supported,
  };
}
