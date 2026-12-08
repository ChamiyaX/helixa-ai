/**
 * Knowledge indexing against the local Supabase stack (database + Storage),
 * with LOCAL MOCK embeddings and a local test website. Covers: FAQ / file /
 * website indexing, malware-scan outcomes, SSRF refusal, tenant-filtered
 * retrieval, re-index superseding, and delete → chunks + Storage file removed.
 * Requires: Docker + `npm run setup`.
 */
import { createHash, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createKeyring, generateKey } from "@helixa/crypto";
import {
  EmbeddingError,
  MockEmbeddings,
  mockVector,
  type EmbeddingProvider,
} from "@helixa/ai/embeddings";
import { MockChat } from "@helixa/ai/chat";
import { clamdPing, clamdScan } from "@helixa/ingest/clamav";
import { isPublicAddress } from "@helixa/ingest/safe-fetch";
import type { Enqueuer } from "@helixa/jobs";
import { GraphClient } from "@helixa/meta/graph";
import { createSql, withTenant } from "../src/db";
import { createLogger } from "../src/logger";
import type { Deps } from "../src/deps";
import { createKnowledgeStorage } from "../src/knowledge/storage";
import {
  cleanupKnowledgeObject,
  indexKnowledgeSource,
  type KnowledgeDeps,
} from "../src/processors/knowledge";
import { freshOwner, localEnv, withRoomForAnotherWorkspace } from "./env";

const env = localEnv();
if (!env.serviceRoleKey) throw new Error("SUPABASE_SERVICE_ROLE_KEY missing. Run `npm run setup`.");
const sql = createSql(env.workerDatabaseUrl, 4);
const storage = createKnowledgeStorage({
  url: env.supabaseUrl,
  serviceRoleKey: env.serviceRoleKey,
});
const enqueue: Enqueuer = { add: async () => {}, close: async () => {} };

// Local test website: allow only the loopback test server and its random port.
let site: Server;
let sitePort = "";
const crawl = () => ({
  policy: (ip: string) => ip === "127.0.0.1" || isPublicAddress(ip),
  resolver: async () => [{ address: "127.0.0.1", family: 4 }],
  allowedPorts: ["80", "443", sitePort],
  delayMs: 0,
});

function depsWith(k: Partial<KnowledgeDeps> = {}): Deps {
  return {
    sql,
    graph: new GraphClient({ version: "v27.0", appId: "1", appSecret: "unused-in-this-test-file" }),
    keyring: createKeyring(generateKey(), 1),
    enqueue,
    log: createLogger("silent"),
    mock: true,
    knowledge: { embeddings: new MockEmbeddings(), storage, scan: null, crawl: crawl(), ...k },
    ai: { chat: new MockChat(), embeddings: new MockEmbeddings(), minSimilarity: 0.05, topK: 6 },
  };
}

let owner: SupabaseClient;
let tenantA: string;
let tenantB: string;

const made: string[] = [];
async function newTenant(label: string): Promise<string> {
  const { data, error } = await withRoomForAnotherWorkspace(made, () =>
    owner.rpc("create_tenant", {
      p_name: `Knowledge ${label}`,
      p_slug: `itest-kb-${label}-${Date.now()}`,
    }),
  );
  if (error) throw new Error(error.message);
  const id = (data as { id: string }).id;
  made.push(id);
  return id;
}

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await owner.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

async function source(tenant: string, id: string) {
  return withTenant(sql, tenant, async (tx) => {
    const [row] = await tx<
      {
        status: string;
        revision: number;
        scan_status: string | null;
        error_code: string | null;
        chunk_count: number;
        document_count: number;
        embedding_model: string | null;
        warnings: string[];
      }[]
    >`select status, revision, scan_status, error_code, chunk_count, document_count, embedding_model, warnings
      from public.knowledge_sources where id = ${id}`;
    return row;
  });
}

async function chunkCount(tenant: string, sourceId: string): Promise<number> {
  return withTenant(sql, tenant, async (tx) => {
    const [r] = await tx<{ n: number }[]>`
      select count(*)::int as n from public.knowledge_chunks where source_id = ${sourceId}`;
    return r!.n;
  });
}

async function search(tenant: string, text: string, limit = 5) {
  return withTenant(
    sql,
    tenant,
    (tx) =>
      tx<{ content: string; source_id: string; similarity: number }[]>`
      select content, source_id, similarity
      from app.match_knowledge_chunks(${JSON.stringify(mockVector(text))}::extensions.vector, ${limit})`,
  );
}

async function upload(tenant: string, name: string, bytes: Uint8Array, contentType: string) {
  const ext = name.split(".").pop()!;
  const path = `tenant/${tenant}/uploads/${randomUUID()}.${ext}`;
  const { error } = await owner.storage.from("knowledge").upload(path, bytes, { contentType });
  if (error) throw new Error(error.message);
  return rpc<string>("create_file_source", {
    p_tenant: tenant,
    p_title: name,
    p_object_path: path,
    p_file_name: name,
    p_file_kind: ext === "md" ? "txt" : ext,
    p_file_size: bytes.length,
    p_sha256: createHash("sha256").update(bytes).digest("hex"),
  }).then((id) => ({ id, path }));
}

const revisionOf = async (tenant: string, id: string) => (await source(tenant, id))!.revision;
const index = async (tenant: string, id: string, deps = depsWith(), final = true) =>
  indexKnowledgeSource(
    deps,
    { tenantId: tenant, sourceId: id, revision: await revisionOf(tenant, id) },
    { final },
  );

beforeAll(async () => {
  site = createServer((req, res) => {
    const html = (body: string) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(body);
    };
    if (req.url === "/robots.txt") {
      res.writeHead(404);
      res.end();
    } else if (req.url === "/") {
      html(`<title>Lanka Rice Cookers</title><main><p>We sell rice cookers and kettles across Sri Lanka.</p>
            <a href="/warranty">Warranty</a></main>`);
    } else if (req.url === "/warranty") {
      html(
        `<title>Warranty</title><main><p>Every rice cooker has a one year warranty. වගකීම අවුරුද්දයි.</p></main>`,
      );
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  sitePort = String((site.address() as AddressInfo).port);

  owner = await freshOwner("kb");
  tenantA = await newTenant("a");
  tenantB = await newTenant("b");
});

afterAll(async () => {
  site.close();
  await sql.end({ timeout: 5 });
});

describe("indexing", () => {
  it("indexes an FAQ with mock embeddings (labelled as mock)", async () => {
    const id = await rpc<string>("create_faq_source", {
      p_tenant: tenantA,
      p_question: "Do you deliver to Kandy?",
      p_answer: "Yes. Delivery to Kandy costs Rs. 350 and takes 2 working days.",
    });
    expect(await index(tenantA, id)).toBe("indexed:1");
    expect(await source(tenantA, id)).toMatchObject({
      status: "ready",
      chunk_count: 1,
      document_count: 1,
      embedding_model: "mock-hash-1536",
      scan_status: null,
    });
    // A job for a revision that is no longer queued does nothing.
    expect(await index(tenantA, id)).toBe("skipped");
  });

  it("indexes an uploaded text file and marks it 'not scanned' without a scanner", async () => {
    const text =
      "Opening hours\n\nWe are open 9am to 6pm, Monday to Saturday. Closed on Poya days.";
    const { id } = await upload(tenantA, "hours.txt", new TextEncoder().encode(text), "text/plain");
    expect(await index(tenantA, id)).toMatch(/^indexed:/);
    expect(await source(tenantA, id)).toMatchObject({
      status: "ready",
      scan_status: "not_scanned",
    });
  });

  it("scans with the malware scanner when configured, and never indexes a flagged file", async () => {
    const clean = await upload(
      tenantA,
      "clean.txt",
      new TextEncoder().encode("Kettles cost Rs. 4500."),
      "text/plain",
    );
    expect(
      await index(tenantA, clean.id, depsWith({ scan: async () => ({ clean: true }) })),
    ).toMatch(/^indexed:/);
    expect((await source(tenantA, clean.id))!.scan_status).toBe("clean");

    const bad = await upload(
      tenantA,
      "bad.txt",
      new TextEncoder().encode("pretend malware"),
      "text/plain",
    );
    const flagged = depsWith({ scan: async () => ({ clean: false, signature: "Test-Signature" }) });
    expect(await index(tenantA, bad.id, flagged)).toBe("failed:INFECTED");
    expect(await source(tenantA, bad.id)).toMatchObject({
      status: "failed",
      scan_status: "infected",
      chunk_count: 0,
    });
    expect(await chunkCount(tenantA, bad.id)).toBe(0);
    const { error } = await owner.rpc("reindex_knowledge_source", { p_source: bad.id });
    expect(error?.code).toBe("HX019");
  });

  it("a scanner outage is retried, then recorded as a failure — never treated as clean", async () => {
    const { id } = await upload(
      tenantA,
      "later.txt",
      new TextEncoder().encode("Scanned later."),
      "text/plain",
    );
    const { ScannerUnavailableError } = await import("@helixa/ingest/clamav");
    const down = depsWith({ scan: () => Promise.reject(new ScannerUnavailableError()) });
    await expect(index(tenantA, id, down, false)).rejects.toThrow(/scanner/i);
    expect(await index(tenantA, id, down, true)).toBe("failed:SCANNER_UNAVAILABLE");
    expect(await source(tenantA, id)).toMatchObject({ status: "failed", scan_status: "pending" });
  });

  it("rejects a file whose content does not match its type", async () => {
    const { id } = await upload(
      tenantA,
      "fake.pdf",
      new TextEncoder().encode("not really a pdf"),
      "application/pdf",
    );
    expect(await index(tenantA, id)).toBe("failed:UNSUPPORTED_FILE");
  });

  it("crawls a website into one document per page", async () => {
    const id = await rpc<string>("create_url_source", {
      p_tenant: tenantA,
      p_url: `http://shop.example:${sitePort}/`,
      p_max_pages: 5,
    });
    expect(await index(tenantA, id)).toMatch(/^indexed:/);
    expect(await source(tenantA, id)).toMatchObject({ status: "ready", document_count: 2 });
    const hits = await search(tenantA, "rice cooker warranty");
    expect(hits[0]!.content).toContain("one year warranty");
  });

  it("refuses to crawl private addresses with the production network policy", async () => {
    const id = await rpc<string>("create_url_source", {
      p_tenant: tenantA,
      p_url: "http://169.254.169.254/latest/meta-data/",
      p_max_pages: 1,
    });
    const prodPolicy = depsWith({ crawl: { delayMs: 0 } });
    expect(await index(tenantA, id, prodPolicy)).toBe("failed:URL_BLOCKED");
    expect(await chunkCount(tenantA, id)).toBe(0);
  });

  it("retries provider outages and records non-retryable provider errors without raw details", async () => {
    const id = await rpc<string>("create_faq_source", {
      p_tenant: tenantA,
      p_question: "Q1?",
      p_answer: "A1.",
    });
    const failing = (kind: "rate_limit" | "quota"): EmbeddingProvider => ({
      model: "test",
      mock: true,
      embed: () => Promise.reject(new EmbeddingError(kind, `${kind} happened`, 429)),
    });
    await expect(
      index(tenantA, id, depsWith({ embeddings: failing("rate_limit") }), false),
    ).rejects.toThrow();
    expect(await index(tenantA, id, depsWith({ embeddings: failing("quota") }), false)).toBe(
      "failed:AI_QUOTA",
    );
    expect((await source(tenantA, id))!.status).toBe("failed");
  });
});

// Real ClamAV (opt-in: `npm run setup -- --with-clamav`). Skipped when clamd is not reachable.
const clamd = {
  host: process.env.CLAMAV_HOST ?? "127.0.0.1",
  port: Number(process.env.CLAMAV_PORT ?? 3310),
};
const clamdUp = await clamdPing({ ...clamd, timeoutMs: 2000 });
describe.skipIf(!clamdUp)("real ClamAV", () => {
  // The standard, harmless EICAR antivirus test string (split so this file itself is not flagged).
  const eicar = ["X5O!P%@AP[4\\PZX54(P^)7CC)7}$", "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*"].join(
    "",
  );

  it("an EICAR upload is flagged and never indexed; a clean file passes", async () => {
    const scan = (bytes: Uint8Array) => clamdScan({ ...clamd, timeoutMs: 30_000 }, bytes);
    const bad = await upload(tenantA, "eicar.txt", new TextEncoder().encode(eicar), "text/plain");
    expect(await index(tenantA, bad.id, depsWith({ scan }))).toBe("failed:INFECTED");
    expect(await source(tenantA, bad.id)).toMatchObject({
      scan_status: "infected",
      chunk_count: 0,
    });

    const good = await upload(
      tenantA,
      "fine.txt",
      new TextEncoder().encode("Clean text " + Date.now()),
      "text/plain",
    );
    expect(await index(tenantA, good.id, depsWith({ scan }))).toMatch(/^indexed:/);
    expect((await source(tenantA, good.id))!.scan_status).toBe("clean");
  });
});

describe("re-index and edits", () => {
  it("results for an outdated revision are discarded (superseded)", async () => {
    const id = await rpc<string>("create_faq_source", {
      p_tenant: tenantA,
      p_question: "What is the warranty?",
      p_answer: "Six months.",
    });
    const revision = await revisionOf(tenantA, id);
    // The FAQ is edited while the first run is embedding.
    const slow: EmbeddingProvider = {
      model: "mock-hash-1536",
      mock: true,
      async embed(texts) {
        await rpc("update_faq_source", {
          p_source: id,
          p_question: "What is the warranty?",
          p_answer: "One year.",
        });
        return new MockEmbeddings().embed(texts);
      },
    };
    const first = await indexKnowledgeSource(
      depsWith({ embeddings: slow }),
      { tenantId: tenantA, sourceId: id, revision },
      { final: true },
    );
    expect(first).toBe("superseded");
    expect(await chunkCount(tenantA, id)).toBe(0);
    expect(await index(tenantA, id)).toBe("indexed:1");
    const hits = await search(tenantA, "What is the warranty?", 1);
    expect(hits[0]!.content).toContain("One year.");
  });

  it("re-indexing keeps the old chunks answering until the new ones replace them", async () => {
    const id = await rpc<string>("create_faq_source", {
      p_tenant: tenantA,
      p_question: "Parking?",
      p_answer: "Free parking.",
    });
    await index(tenantA, id);
    await rpc("reindex_knowledge_source", { p_source: id });
    expect(await chunkCount(tenantA, id)).toBe(1);
    expect(await index(tenantA, id)).toBe("indexed:1");
    expect((await source(tenantA, id))!.revision).toBe(2);
  });
});

describe("tenant isolation and delete", () => {
  it("retrieval only ever returns the bound tenant's chunks", async () => {
    const a = await rpc<string>("create_faq_source", {
      p_tenant: tenantA,
      p_question: "Do you have a showroom in Galle?",
      p_answer: "Tenant A: yes, on Main Street.",
    });
    const b = await rpc<string>("create_faq_source", {
      p_tenant: tenantB,
      p_question: "Do you have a showroom in Galle?",
      p_answer: "Tenant B: no showroom.",
    });
    await index(tenantA, a);
    await index(tenantB, b);
    const fromA = await search(tenantA, "showroom in Galle", 50);
    const fromB = await search(tenantB, "showroom in Galle", 50);
    expect(fromA.some((h) => h.content.includes("Tenant A"))).toBe(true);
    expect(fromA.some((h) => h.content.includes("Tenant B"))).toBe(false);
    expect(fromB.map((h) => h.source_id)).toEqual([b]);
    // A job carrying another tenant's source id finds nothing to do.
    expect(
      await indexKnowledgeSource(
        depsWith(),
        { tenantId: tenantB, sourceId: a, revision: 1 },
        { final: true },
      ),
    ).toBe("skipped");
  });

  it("deleting a source removes its chunks at once and its file from Storage", async () => {
    const { id, path } = await upload(
      tenantA,
      "prices.csv",
      new TextEncoder().encode("Item,Price\nRice cooker,12500\nKettle,4500\n"),
      "text/csv",
    );
    await index(tenantA, id);
    expect(await chunkCount(tenantA, id)).toBeGreaterThan(0);
    expect((await storage.download(path)).length).toBeGreaterThan(0);

    await rpc("delete_knowledge_source", { p_source: id });
    expect(await chunkCount(tenantA, id)).toBe(0);
    expect((await search(tenantA, "Rice cooker 12500", 50)).some((h) => h.source_id === id)).toBe(
      false,
    );

    const cleanupId = await withTenant(sql, tenantA, async (tx) => {
      const [r] = await tx<{ id: string }[]>`
        select id from public.knowledge_storage_cleanup where object_path = ${path}`;
      return r!.id;
    });
    // Another tenant's job cannot touch it.
    expect(await cleanupKnowledgeObject(depsWith(), { tenantId: tenantB, cleanupId })).toBe(
      "skipped",
    );
    expect(await cleanupKnowledgeObject(depsWith(), { tenantId: tenantA, cleanupId })).toBe(
      "removed",
    );
    await expect(storage.download(path)).rejects.toThrow(/missing/);
  });

  it("users cannot read uploads back from the bucket", async () => {
    const { path } = await upload(
      tenantA,
      "private.txt",
      new TextEncoder().encode("internal only"),
      "text/plain",
    );
    const { data } = await owner.storage.from("knowledge").download(path);
    expect(data).toBeNull();
  });
});
