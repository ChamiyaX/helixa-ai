/**
 * SSRF-safe HTTP fetching for the website crawler.
 *
 * - Only http/https, default ports (80/443), no credentials in the URL.
 * - Every address a hostname resolves to must be public. The check runs inside
 *   the connection's DNS lookup, so the address that is checked is the address
 *   that is connected to: a DNS-rebinding answer cannot slip in between.
 * - IP-literal hosts (which skip DNS) are checked before connecting; the WHATWG
 *   URL parser already normalises forms like http://2130706433/ to 127.0.0.1.
 * - Redirects are followed manually (max 5) and every hop is re-validated.
 * - Response size, time and content type are capped. Proxy env vars are not used.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { Agent, fetch as undiciFetch } from "undici";

export class BlockedUrlError extends Error {
  constructor(readonly reason: string) {
    super(`Blocked URL: ${reason}`);
    this.name = "BlockedUrlError";
  }
}
export class FetchLimitError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "FetchLimitError";
  }
}

const blocked = new BlockList();
// IPv4: "this network", private, CGNAT, loopback, link-local (incl. cloud metadata),
// IETF/TEST-NETs, benchmarking, multicast, reserved, broadcast.
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blocked.addSubnet(net, prefix, "ipv4");
}
// IPv6: unspecified, loopback, IPv4-mapped/translated (checked separately below),
// discard, documentation, unique-local, link-local, multicast, 6to4, Teredo.
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["100::", 64],
  ["2001::", 32],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const) {
  blocked.addSubnet(net, prefix, "ipv6");
}

/** Embedded IPv4 in ::ffff:a.b.c.d, ::a.b.c.d or the NAT64 prefix 64:ff9b::/96. */
function embeddedIpv4(ip: string): string | null {
  const lower = ip.toLowerCase();
  const dotted = lower.match(/^(?:::ffff:|::|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return dotted[1]!;
  const hex = lower.match(/^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = parseInt(hex[1]!, 16);
    const lo = parseInt(hex[2]!, 16);
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  return null;
}

/** True only for globally routable unicast addresses. */
export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !blocked.check(ip, "ipv4");
  if (family === 6) {
    const v4 = embeddedIpv4(ip);
    if (v4) return isPublicAddress(v4);
    if (/^(::ffff:|64:ff9b::)/i.test(ip)) return false;
    return !blocked.check(ip, "ipv6");
  }
  return false;
}

const DEFAULT_PORTS = ["80", "443"] as const;

export type AddressPolicy = (ip: string) => boolean;
export type Resolver = (hostname: string) => Promise<{ address: string; family: number }[]>;

const defaultResolver: Resolver = (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

/** Parse and validate a URL before any network access. */
export function validateUrl(
  raw: string,
  policy: AddressPolicy = isPublicAddress,
  ports: readonly string[] = DEFAULT_PORTS,
): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BlockedUrlError("not a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new BlockedUrlError("only http and https are allowed");
  if (url.username || url.password)
    throw new BlockedUrlError("credentials in URLs are not allowed");
  if (url.port && !ports.includes(url.port))
    throw new BlockedUrlError("only ports 80 and 443 are allowed");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host) throw new BlockedUrlError("missing host");
  if (isIP(host) && !policy(host)) throw new BlockedUrlError("private or reserved address");
  if (!isIP(host) && !host.includes("."))
    throw new BlockedUrlError("single-label hostnames are not allowed");
  if (/\.(localhost|local|internal|lan|home\.arpa)$/i.test(host) || /^localhost$/i.test(host)) {
    throw new BlockedUrlError("local hostnames are not allowed");
  }
  url.hash = "";
  return url;
}

/** A DNS lookup for net.connect that refuses if ANY resolved address is not allowed. */
export function guardedLookup(
  policy: AddressPolicy,
  resolver: Resolver = defaultResolver,
): LookupFunction {
  return (hostname, options, callback) => {
    resolver(hostname).then(
      (addresses) => {
        if (addresses.length === 0) {
          callback(Object.assign(new Error(`ENOTFOUND ${hostname}`), { code: "ENOTFOUND" }), "", 4);
          return;
        }
        if (addresses.some((a) => !policy(a.address))) {
          callback(new BlockedUrlError("resolves to a private or reserved address"), "", 4);
          return;
        }
        const wanted = options.family === 4 || options.family === 6 ? options.family : 0;
        const usable = wanted ? addresses.filter((a) => a.family === wanted) : addresses;
        if (usable.length === 0) {
          callback(Object.assign(new Error(`ENOTFOUND ${hostname}`), { code: "ENOTFOUND" }), "", 4);
        } else if (options.all) {
          (callback as unknown as (e: null, a: { address: string; family: number }[]) => void)(
            null,
            usable,
          );
        } else {
          callback(null, usable[0]!.address, usable[0]!.family);
        }
      },
      (err: unknown) => callback(err as NodeJS.ErrnoException, "", 4),
    );
  };
}

export type SafeFetchOptions = {
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  accept?: readonly string[];
  userAgent?: string;
  /** Tests only: override the address policy / DNS. Production uses the defaults. */
  policy?: AddressPolicy;
  resolver?: Resolver;
  allowedPorts?: readonly string[];
};

export type SafeResponse = { url: string; status: number; contentType: string; body: string };

export const USER_AGENT =
  "HelixaBot/1.0 (+knowledge base indexing for a business that owns this site)";

export function createSafeFetcher(opts: SafeFetchOptions = {}) {
  const policy = opts.policy ?? isPublicAddress;
  const maxBytes = opts.maxBytes ?? 2 * 1024 * 1024;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const maxRedirects = opts.maxRedirects ?? 5;
  const accept = opts.accept ?? ["text/html", "application/xhtml+xml", "text/plain"];
  const agent = new Agent({
    connect: { lookup: guardedLookup(policy, opts.resolver), timeout: timeoutMs },
    headersTimeout: timeoutMs,
    bodyTimeout: timeoutMs,
    connections: 4,
  });

  async function get(raw: string): Promise<SafeResponse> {
    const ports = opts.allowedPorts ?? DEFAULT_PORTS;
    let url = validateUrl(raw, policy, ports);
    const deadline = AbortSignal.timeout(timeoutMs * 2);
    for (let hop = 0; ; hop++) {
      let res;
      try {
        res = await undiciFetch(url, {
          dispatcher: agent,
          redirect: "manual",
          signal: deadline,
          headers: { "User-Agent": opts.userAgent ?? USER_AGENT, Accept: accept.join(", ") },
        });
      } catch (e) {
        const cause = (e as { cause?: unknown }).cause;
        if (cause instanceof BlockedUrlError) throw cause;
        if (e instanceof BlockedUrlError) throw e;
        throw new FetchLimitError("could not connect or timed out");
      }
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        await res.body?.cancel();
        if (hop >= maxRedirects) throw new FetchLimitError("too many redirects");
        url = validateUrl(new URL(res.headers.get("location")!, url).toString(), policy, ports);
        continue;
      }
      const contentType = (res.headers.get("content-type") ?? "")
        .split(";")[0]!
        .trim()
        .toLowerCase();
      if (res.ok && !accept.includes(contentType)) {
        await res.body?.cancel();
        throw new FetchLimitError(`unsupported content type ${contentType || "(none)"}`);
      }
      const declared = Number(res.headers.get("content-length") ?? "0");
      if (declared > maxBytes) {
        await res.body?.cancel();
        throw new FetchLimitError("response too large");
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      if (res.body) {
        for await (const chunk of res.body) {
          size += chunk.byteLength;
          if (size > maxBytes) throw new FetchLimitError("response too large");
          chunks.push(chunk);
        }
      }
      const body = new TextDecoder("utf-8").decode(Buffer.concat(chunks));
      return { url: url.toString(), status: res.status, contentType, body };
    }
  }

  return { get, close: () => agent.close() };
}
