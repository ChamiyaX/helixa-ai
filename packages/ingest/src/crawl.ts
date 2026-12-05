/**
 * Polite, bounded website crawl for a business's own site: same host only,
 * robots.txt honoured, a page cap, sequential requests with a delay, HTML and
 * plain text only. All network access goes through the SSRF-safe fetcher.
 */
import { parse as parseHtml, type HTMLElement } from "node-html-parser";
import robotsParser from "robots-parser";
import { normalizeText } from "@helixa/ai/text";
import {
  BlockedUrlError,
  FetchLimitError,
  USER_AGENT,
  createSafeFetcher,
  validateUrl,
  type SafeFetchOptions,
} from "./safe-fetch";

export type CrawledPage = { url: string; title: string; text: string };
export type CrawlSkip = { url: string; reason: string };
export type CrawlResult = { pages: CrawledPage[]; skipped: CrawlSkip[] };

export type CrawlOptions = SafeFetchOptions & {
  maxPages: number;
  delayMs?: number;
  /** Total time budget for the whole crawl. */
  budgetMs?: number;
};

const SKIP_EXTENSIONS =
  /\.(pdf|docx?|xlsx?|pptx?|zip|rar|7z|gz|tar|png|jpe?g|gif|webp|svg|ico|mp[34]|mov|avi|webm|wav|css|js|json|xml|rss|woff2?|ttf|eot|exe|dmg|apk)$/i;
const REMOVE =
  "script, style, noscript, template, svg, iframe, object, embed, canvas, nav, footer, form, [aria-hidden=true]";

/** Main text of an HTML page (prefers <main>/<article>), with its title. */
export function htmlToText(html: string): {
  title: string;
  text: string;
  links: string[];
  noindex: boolean;
} {
  const root = parseHtml(html, {
    comment: false,
    blockTextElements: { script: false, style: false, noscript: false, pre: true },
  });
  const robots = root.querySelector('meta[name="robots" i]')?.getAttribute("content") ?? "";
  const noindex = /\bnoindex\b/i.test(robots);
  const title = normalizeText(root.querySelector("title")?.text ?? "").slice(0, 200);
  const links = root
    .querySelectorAll("a[href]")
    .map((a) => a.getAttribute("href") ?? "")
    .filter(Boolean);
  for (const el of root.querySelectorAll(REMOVE)) el.remove();
  const main: HTMLElement =
    root.querySelector("main") ??
    root.querySelector("article") ??
    root.querySelector("body") ??
    root;
  return { title, text: normalizeText(main.structuredText), links, noindex };
}

function sameSite(a: URL, b: URL): boolean {
  const strip = (h: string) => h.toLowerCase().replace(/^www\./, "");
  return strip(a.hostname) === strip(b.hostname);
}

function canonical(u: URL): string {
  const c = new URL(u);
  c.hash = "";
  // Common tracking parameters create duplicate pages.
  for (const p of [...c.searchParams.keys()])
    if (/^(utm_|fbclid|gclid)/i.test(p)) c.searchParams.delete(p);
  return c.toString();
}

export async function crawlSite(startUrl: string, opts: CrawlOptions): Promise<CrawlResult> {
  const start = validateUrl(startUrl, opts.policy, opts.allowedPorts);
  const fetcher = createSafeFetcher(opts);
  const robotsFetcher = createSafeFetcher({
    ...opts,
    accept: ["text/plain"],
    maxBytes: 256 * 1024,
  });
  const delayMs = opts.delayMs ?? 500;
  const deadline = Date.now() + (opts.budgetMs ?? 5 * 60_000);
  const pages: CrawledPage[] = [];
  const skipped: CrawlSkip[] = [];
  const seen = new Set<string>();
  const queue: string[] = [canonical(start)];
  seen.add(queue[0]!);

  let robots: ReturnType<typeof robotsParser> | null = null;
  const robotsUrl = new URL("/robots.txt", start).toString();
  try {
    const r = await robotsFetcher.get(robotsUrl);
    robots = robotsParser(robotsUrl, r.status === 200 ? r.body : "");
  } catch (e) {
    if (e instanceof BlockedUrlError) {
      await Promise.all([fetcher.close(), robotsFetcher.close()]);
      throw e;
    }
    robots = robotsParser(robotsUrl, ""); // No robots.txt: everything allowed.
  }
  const crawlDelay = Math.min((robots.getCrawlDelay(USER_AGENT) ?? 0) * 1000, 10_000);

  try {
    while (queue.length && pages.length < opts.maxPages) {
      if (Date.now() > deadline) {
        skipped.push({ url: queue[0]!, reason: "time budget reached" });
        break;
      }
      const url = queue.shift()!;
      if (robots.isDisallowed(url, USER_AGENT)) {
        skipped.push({ url, reason: "disallowed by robots.txt" });
        continue;
      }
      if (pages.length + skipped.length > 0) {
        await new Promise((r) => setTimeout(r, Math.max(delayMs, crawlDelay)));
      }
      let res;
      try {
        res = await fetcher.get(url);
      } catch (e) {
        // A blocked start URL fails the whole source with a clear reason.
        if (e instanceof BlockedUrlError && url === canonical(start)) throw e;
        skipped.push({
          url,
          reason:
            e instanceof BlockedUrlError || e instanceof FetchLimitError
              ? e.message
              : "fetch failed",
        });
        continue;
      }
      if (res.status !== 200) {
        skipped.push({ url, reason: `HTTP ${res.status}` });
        continue;
      }
      const finalUrl = new URL(res.url);
      if (!sameSite(finalUrl, start)) {
        skipped.push({ url, reason: "redirected to another site" });
        continue;
      }
      if (res.contentType === "text/plain") {
        const text = normalizeText(res.body);
        if (text) pages.push({ url: res.url, title: finalUrl.pathname, text });
        continue;
      }
      const page = htmlToText(res.body);
      if (page.noindex) skipped.push({ url, reason: "page asks not to be indexed" });
      else if (page.text.length >= 40)
        pages.push({ url: res.url, title: page.title || finalUrl.pathname, text: page.text });
      else skipped.push({ url, reason: "no readable text" });

      for (const href of page.links) {
        let next: URL;
        try {
          next = new URL(href, finalUrl);
        } catch {
          continue;
        }
        if ((next.protocol !== "http:" && next.protocol !== "https:") || !sameSite(next, start))
          continue;
        if (SKIP_EXTENSIONS.test(next.pathname)) continue;
        const key = canonical(next);
        if (!seen.has(key) && seen.size < opts.maxPages * 20) {
          seen.add(key);
          queue.push(key);
        }
      }
    }
  } finally {
    await Promise.all([fetcher.close(), robotsFetcher.close()]);
  }
  return { pages, skipped };
}
