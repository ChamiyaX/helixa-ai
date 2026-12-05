import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { crawlSite, htmlToText } from "./crawl";
import {
  BlockedUrlError,
  createSafeFetcher,
  guardedLookup,
  isPublicAddress,
  validateUrl,
} from "./safe-fetch";

describe("isPublicAddress", () => {
  it.each([
    "127.0.0.1",
    "127.255.255.254",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254", // cloud metadata
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "198.18.0.1",
    "::1",
    "::",
    "fe80::1",
    "fd00::1",
    "fc00::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:169.254.169.254",
    "64:ff9b::10.0.0.1",
    "64:ff9b::a00:1",
    "2001:db8::1",
    "not-an-ip",
  ])("blocks %s", (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });

  it.each([
    "8.8.8.8",
    "1.1.1.1",
    "172.32.0.1",
    "203.0.114.1",
    "2606:4700:4700::1111",
    "::ffff:8.8.8.8",
  ])("allows %s", (ip) => {
    expect(isPublicAddress(ip)).toBe(true);
  });
});

describe("validateUrl", () => {
  it.each([
    ["file:///etc/passwd", "only http"],
    ["ftp://example.com/", "only http"],
    ["javascript:alert(1)", "only http"],
    ["http://user:pass@example.com/", "credentials"],
    ["http://example.com:8080/", "ports"],
    ["http://127.0.0.1/", "private"],
    ["http://2130706433/", "private"], // decimal form of 127.0.0.1
    ["http://0x7f.1/", "private"],
    ["http://[::1]/", "private"],
    ["http://[::ffff:169.254.169.254]/", "private"],
    ["http://169.254.169.254/latest/meta-data/", "private"],
    ["http://localhost/", "single-label"],
    ["http://intranet/", "single-label"],
    ["http://printer.local/", "local hostnames"],
    ["http://db.internal/", "local hostnames"],
    ["not a url", "valid URL"],
  ])("rejects %s", (url, reason) => {
    expect(() => validateUrl(url)).toThrow(BlockedUrlError);
    expect(() => validateUrl(url)).toThrow(new RegExp(reason));
  });

  it("accepts a normal site and strips the fragment", () => {
    expect(validateUrl("https://www.example.com/about#team").toString()).toBe(
      "https://www.example.com/about",
    );
  });
});

describe("DNS checks at connect time (rebinding)", () => {
  const run = (addresses: { address: string; family: number }[], all = false) =>
    new Promise<unknown>((resolve) => {
      guardedLookup(isPublicAddress, async () => addresses)(
        "shop.example",
        { all },
        (err, address) => resolve(err ?? address),
      );
    });

  it("refuses a hostname that resolves to a private address", async () => {
    expect(await run([{ address: "10.0.0.5", family: 4 }])).toBeInstanceOf(BlockedUrlError);
  });

  it("refuses if ANY resolved address is private (mixed answer)", async () => {
    expect(
      await run([
        { address: "93.184.216.34", family: 4 },
        { address: "127.0.0.1", family: 4 },
      ]),
    ).toBeInstanceOf(BlockedUrlError);
  });

  it("returns the checked address itself, so the connection uses what was validated", async () => {
    expect(await run([{ address: "93.184.216.34", family: 4 }])).toBe("93.184.216.34");
    expect(await run([{ address: "93.184.216.34", family: 4 }], true)).toEqual([
      { address: "93.184.216.34", family: 4 },
    ]);
  });

  it("a real fetch to a hostname resolving to loopback is refused by the DNS guard", async () => {
    let hits = 0;
    const server = createServer((_req, res) => {
      hits++;
      res.end("secret");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = String((server.address() as AddressInfo).port);
    // The port is allowed and the hostname looks public; only the resolved
    // address (loopback) is wrong, so this isolates the connect-time check.
    const fetcher = createSafeFetcher({
      resolver: async () => [{ address: "127.0.0.1", family: 4 }],
      allowedPorts: ["80", "443", port],
    });
    await expect(fetcher.get(`http://rebind.example:${port}/`)).rejects.toBeInstanceOf(
      BlockedUrlError,
    );
    await fetcher.close();
    server.close();
    expect(hits).toBe(0);
  });
});

describe("fetching and crawling (local test server)", () => {
  // Tests only: allow the loopback test server and its random port. Everything
  // else keeps the production rules (private ranges still blocked).
  let server: Server;
  let port: string;
  let base: string;
  const hits: string[] = [];
  const testPolicy = (ip: string) => ip === "127.0.0.1" || isPublicAddress(ip);
  const resolver = async () => [{ address: "127.0.0.1", family: 4 }];
  const opts = () => ({ policy: testPolicy, resolver, allowedPorts: ["80", "443", port] });

  beforeAll(async () => {
    server = createServer((req, res) => {
      hits.push(req.url!);
      const html = (body: string) => {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(body);
      };
      switch (req.url) {
        case "/robots.txt":
          res.writeHead(200, { "Content-Type": "text/plain" });
          res.end("User-agent: *\nDisallow: /private\n");
          return;
        case "/":
          return html(`<html><head><title>Lanka Rice Cookers</title></head><body>
            <nav><a href="/menu">Menu</a></nav>
            <main><h1>Welcome</h1><p>We deliver rice cookers island-wide, including Kandy and Galle.</p>
            <a href="/delivery">Delivery</a> <a href="/private/admin">Admin</a>
            <a href="https://other-site.example/">Other</a> <a href="/brochure.pdf">PDF</a>
            <a href="/delivery#top">Again</a> <a href="/delivery?utm_source=x">Tracked</a>
            <a href="mailto:x@example.com">Mail</a> <a href="/redirect-out">Out</a>
            <a href="/noindex">Hidden</a> <a href="/big">Big</a></main>
            <script>var secret = "do not index";</script><footer>Footer links</footer></body></html>`);
        case "/delivery":
          return html(
            `<main><p>Delivery to Kandy costs Rs. 350 and takes 2 working days. ගෙදරටම ගෙනත් දෙනවා.</p></main>`,
          );
        case "/redirect-out":
          res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data/" });
          res.end();
          return;
        case "/noindex":
          return html(
            `<head><meta name="robots" content="noindex"></head><body><p>Hidden page text that is long enough to index.</p></body>`,
          );
        case "/big":
          res.writeHead(200, { "Content-Type": "text/html" });
          res.end("x".repeat(3_000_000));
          return;
        case "/image":
          res.writeHead(200, { "Content-Type": "image/png" });
          res.end("png");
          return;
        default:
          res.writeHead(404);
          res.end();
      }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = String((server.address() as AddressInfo).port);
    base = `http://shop.example:${port}`;
  });
  afterAll(() => server.close());

  it("the port rule applies unless explicitly widened", async () => {
    const f = createSafeFetcher({ policy: testPolicy, resolver });
    await expect(f.get(`${base}/`)).rejects.toThrow(/ports 80 and 443/);
    await f.close();
  });

  it("blocks a redirect to the cloud metadata address", async () => {
    const f = createSafeFetcher(opts());
    await expect(f.get(`${base}/redirect-out`)).rejects.toBeInstanceOf(BlockedUrlError);
    await f.close();
    expect(hits.filter((h) => h.includes("meta-data"))).toHaveLength(0);
  });

  it("enforces size and content-type limits", async () => {
    const f = createSafeFetcher(opts());
    await expect(f.get(`${base}/big`)).rejects.toThrow(/too large/);
    await expect(f.get(`${base}/image`)).rejects.toThrow(/unsupported content type/);
    await f.close();
  });

  it("crawls the same site only, honours robots.txt and noindex, and strips scripts", async () => {
    hits.length = 0;
    const result = await crawlSite(`${base}/`, { ...opts(), maxPages: 10, delayMs: 0 });
    const urls = result.pages.map((p) => new URL(p.url).pathname);
    expect(urls).toEqual(["/", "/delivery"]);
    expect(result.pages[0]!.title).toBe("Lanka Rice Cookers");
    expect(result.pages[0]!.text).toContain("island-wide");
    expect(result.pages[0]!.text).not.toMatch(/do not index|Footer links/);
    expect(result.pages[1]!.text).toContain("ගෙදරටම");
    const reasons = Object.fromEntries(
      result.skipped.map((s) => [new URL(s.url).pathname, s.reason]),
    );
    expect(reasons["/private/admin"]).toMatch(/robots/);
    expect(reasons["/noindex"]).toMatch(/not to be indexed/);
    expect(reasons["/redirect-out"]).toMatch(/Blocked/);
    expect(reasons["/big"]).toMatch(/too large/);
    expect(hits).not.toContain("/private/admin");
    expect(hits).not.toContain("/brochure.pdf");
    expect(hits.filter((h) => h.startsWith("/delivery"))).toHaveLength(1); // fragment/utm duplicates collapsed
  });

  it("stops at the page cap", async () => {
    const result = await crawlSite(`${base}/`, { ...opts(), maxPages: 1, delayMs: 0 });
    expect(result.pages).toHaveLength(1);
  });

  it("refuses a start URL on a private address", async () => {
    await expect(crawlSite("http://10.0.0.1/", { maxPages: 5, delayMs: 0 })).rejects.toBeInstanceOf(
      BlockedUrlError,
    );
  });

  it("htmlToText keeps main content and drops scripts, nav and footers", () => {
    const page = htmlToText(
      `<title>T</title><nav>Menu</nav><main><h1>Hi</h1><p>Body text</p><script>bad()</script></main><footer>F</footer>`,
    );
    expect(page.title).toBe("T");
    expect(page.text).toContain("Body text");
    expect(page.text).not.toMatch(/bad\(\)|Menu/);
  });
});
