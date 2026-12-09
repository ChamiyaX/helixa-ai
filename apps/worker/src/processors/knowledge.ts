/**
 * Knowledge indexing: fetch content (Storage download + malware scan + parse,
 * safe website crawl, or FAQ text), chunk it, embed it, and replace the
 * source's chunks in one transaction — only if the source is still at the
 * revision this job claimed. Failures are recorded on the source with a short,
 * user-facing message; nothing from the file or provider is logged.
 */
import { createHash, randomUUID } from "node:crypto";
import { batchTexts, EmbeddingError, type EmbeddingProvider } from "@helixa/ai/embeddings";
import { chunkSections, type Chunk } from "@helixa/ingest/chunk";
import { ScannerUnavailableError, type ScanResult } from "@helixa/ingest/clamav";
import { crawlSite, type CrawlOptions } from "@helixa/ingest/crawl";
import { detectFileKind, UnsupportedFileError } from "@helixa/ingest/files";
import { ParseError, parseFile, type Section } from "@helixa/ingest/parse";
import { BlockedUrlError } from "@helixa/ingest/safe-fetch";
import { auditWorker, withTenant, type Tx } from "../db";
import type { Deps } from "../deps";
import { assertKnowledgePath, StorageError, type KnowledgeStorage } from "../knowledge/storage";

export type KnowledgeDeps = {
  embeddings: EmbeddingProvider;
  storage: KnowledgeStorage;
  /** null = no scanner configured (development/test only; files are marked "not scanned"). */
  scan: ((bytes: Uint8Array) => Promise<ScanResult>) | null;
  /** Tests only: crawler overrides (address policy, DNS, ports, delays). */
  crawl?: Partial<CrawlOptions>;
};

/** Hard caps per source, on top of the parser limits. */
export const KNOWLEDGE_LIMITS = { maxChunks: 2000, maxAttempts: 5, maxWarnings: 20 };

export class KnowledgeFailure extends Error {
  override name = "KnowledgeFailure";
  constructor(
    readonly code: string,
    message: string,
    readonly retryable = false,
  ) {
    super(message);
  }
}

type SourceRow = {
  id: string;
  tenant_id: string;
  type: "file" | "url" | "faq" | "text";
  title: string;
  revision: number;
  attempts: number;
  file_path: string | null;
  file_name: string | null;
  file_kind: string | null;
  file_sha256: string | null;
  url: string | null;
  crawl_max_pages: number | null;
  faq_question: string | null;
  faq_answer: string | null;
  text_body: string | null;
};

type Doc = { title: string; url: string | null; sections: Section[] };
type Extracted = { docs: Doc[]; warnings: string[]; scanStatus: "clean" | "not_scanned" | null };

/** Map any error to a stored code + safe message (never raw provider/file text). */
export function toFailure(e: unknown): KnowledgeFailure {
  if (e instanceof KnowledgeFailure) return e;
  if (e instanceof UnsupportedFileError) return new KnowledgeFailure("UNSUPPORTED_FILE", e.message);
  if (e instanceof ParseError) return new KnowledgeFailure("PARSE_FAILED", e.message);
  if (e instanceof BlockedUrlError) {
    return new KnowledgeFailure(
      "URL_BLOCKED",
      `This address can't be read: ${e.reason}.`.replace(/\.\.$/, "."),
    );
  }
  if (e instanceof ScannerUnavailableError) {
    return new KnowledgeFailure("SCANNER_UNAVAILABLE", e.message, true);
  }
  if (e instanceof StorageError) {
    return e.status === 404
      ? new KnowledgeFailure("FILE_MISSING", e.message)
      : new KnowledgeFailure("STORAGE_UNAVAILABLE", e.message, e.retryable);
  }
  if (e instanceof EmbeddingError) {
    return new KnowledgeFailure(`AI_${e.kind.toUpperCase()}`, e.message, e.retryable);
  }
  return new KnowledgeFailure("INDEX_FAILED", "Indexing failed. Try re-indexing later.", true);
}

async function extract(deps: Deps, kd: KnowledgeDeps, src: SourceRow): Promise<Extracted> {
  switch (src.type) {
    case "faq": {
      const text = `Q: ${src.faq_question}\n\nA: ${src.faq_answer}`;
      return {
        docs: [
          { title: src.title, url: null, sections: [{ title: src.title, location: null, text }] },
        ],
        warnings: [],
        scanStatus: null,
      };
    }
    case "text": {
      // Manual text typed by the business (or a managing platform admin).
      return {
        docs: [
          {
            title: src.title,
            url: null,
            sections: [{ title: src.title, location: null, text: src.text_body ?? "" }],
          },
        ],
        warnings: [],
        scanStatus: null,
      };
    }
    case "file": {
      assertKnowledgePath(src.file_path!, src.tenant_id);
      const bytes = await kd.storage.download(src.file_path!);
      const sha = createHash("sha256").update(bytes).digest("hex");
      if (sha !== src.file_sha256) {
        throw new KnowledgeFailure("FILE_CHANGED", "The stored file does not match the upload.");
      }
      // Re-check type on the stored bytes (never trust the earlier check alone).
      const kind = detectFileKind(src.file_name!, bytes);
      if (kind !== src.file_kind) throw new UnsupportedFileError("The file type does not match.");
      let scanStatus: "clean" | "not_scanned" = "not_scanned";
      if (kd.scan) {
        const result = await kd.scan(bytes);
        if (!result.clean) {
          throw new KnowledgeFailure(
            "INFECTED",
            "The malware scanner flagged this file. It was not indexed.",
          );
        }
        scanStatus = "clean";
      } else {
        deps.log.warn(
          { source: src.id },
          "no malware scanner configured: file NOT scanned (development only)",
        );
      }
      const sections = await parseFile(kind, bytes, src.title);
      return { docs: [{ title: src.title, url: null, sections }], warnings: [], scanStatus };
    }
    case "url": {
      const result = await crawlSite(src.url!, {
        maxPages: src.crawl_max_pages ?? 10,
        ...kd.crawl,
      });
      const docs = result.pages
        .filter((p) => p.text.trim())
        .map((p) => ({
          title: p.title || p.url,
          url: p.url,
          sections: [{ title: p.title || src.title, location: p.url, text: p.text }],
        }));
      if (docs.length === 0) {
        const first = result.skipped[0];
        throw new KnowledgeFailure(
          "NO_PAGES",
          first
            ? `No pages could be read (${first.reason}).`.slice(0, 300)
            : "No readable pages were found at this address.",
        );
      }
      const warnings = result.skipped
        .slice(0, KNOWLEDGE_LIMITS.maxWarnings)
        .map((s) => `${s.url} — ${s.reason}`.slice(0, 300));
      return { docs, warnings, scanStatus: null };
    }
  }
}

async function markFailed(tx: Tx, src: SourceRow, f: KnowledgeFailure): Promise<void> {
  await tx`
    update public.knowledge_sources
       set status = 'failed', error_code = ${f.code}, error_message = ${f.message.slice(0, 300)},
           processing_started_at = null,
           scan_status = case when ${f.code} = 'INFECTED' then 'infected' else scan_status end
     where id = ${src.id} and revision = ${src.revision}
  `;
  await auditWorker(
    tx,
    src.tenant_id,
    "knowledge.index_failed",
    {
      type: "knowledge_source",
      id: src.id,
    },
    { code: f.code },
  );
}

export async function indexKnowledgeSource(
  deps: Deps,
  job: { tenantId: string; sourceId: string; revision: number },
  opts: { final: boolean },
): Promise<string> {
  const kd = deps.knowledge;
  // Claim this revision (a newer revision or a deleted source makes the job moot).
  const src = await withTenant(deps.sql, job.tenantId, async (tx) => {
    const [row] = await tx<SourceRow[]>`
      update public.knowledge_sources
         set status = 'processing', processing_started_at = now(), attempts = attempts + 1
       where id = ${job.sourceId} and revision = ${job.revision}
         and status in ('queued', 'processing')
      returning id, tenant_id, type, title, revision, attempts, file_path, file_name, file_kind,
                file_sha256, url, crawl_max_pages, faq_question, faq_answer, text_body
    `;
    if (row && row.attempts > KNOWLEDGE_LIMITS.maxAttempts) {
      await markFailed(
        tx,
        row,
        new KnowledgeFailure("TOO_MANY_ATTEMPTS", "Indexing kept failing. Try re-indexing later."),
      );
      return null;
    }
    return row ?? null;
  });
  if (!src) return "skipped";

  try {
    const { docs, warnings, scanStatus } = await extract(deps, kd, src);

    const perDoc: { id: string; doc: Doc; chunks: Chunk[] }[] = docs.map((doc) => ({
      id: randomUUID(),
      doc,
      chunks: chunkSections(doc.sections),
    }));
    const all = perDoc.flatMap((d) => d.chunks.map((c) => ({ docId: d.id, chunk: c })));
    if (all.length === 0) throw new ParseError("No readable text was found.");
    if (all.length > KNOWLEDGE_LIMITS.maxChunks) {
      throw new KnowledgeFailure(
        "TOO_LARGE",
        "This source is too large to index. Split it into smaller parts.",
      );
    }

    // Embed in provider-sized batches; order is preserved.
    const vectors: number[][] = [];
    let tokens = 0;
    let model = kd.embeddings.model;
    for (const batch of batchTexts(all.map((a) => a.chunk.content))) {
      const result = await kd.embeddings.embed(batch);
      if (result.vectors.length !== batch.length) {
        throw new KnowledgeFailure(
          "INDEX_FAILED",
          "The AI provider returned an unexpected result.",
          true,
        );
      }
      vectors.push(...result.vectors);
      tokens += result.tokens;
      model = result.model;
    }

    return await withTenant(deps.sql, job.tenantId, async (tx) => {
      const [current] = await tx<{ revision: number; status: string }[]>`
        select revision, status from public.knowledge_sources where id = ${src.id} for update
      `;
      if (!current || current.revision !== src.revision || current.status !== "processing") {
        return "superseded";
      }
      // Replace the previous revision's content atomically (chunks cascade).
      await tx`delete from public.knowledge_documents where source_id = ${src.id}`;
      for (const [i, d] of perDoc.entries()) {
        await tx`
          insert into public.knowledge_documents (id, tenant_id, source_id, revision, ordinal, title, url, char_count)
          values (${d.id}, ${src.tenant_id}, ${src.id}, ${src.revision}, ${i}, ${d.doc.title.slice(0, 300)},
                  ${d.doc.url}, ${d.doc.sections.reduce((n, s) => n + s.text.length, 0)})
        `;
      }
      for (let start = 0; start < all.length; start += 200) {
        const slice = all.slice(start, start + 200);
        await tx`
          insert into public.knowledge_chunks
            (tenant_id, source_id, document_id, ordinal, content, tokens, title, location, embedding)
          select ${src.tenant_id}, ${src.id}, d, o, c, t, ti, l, e::extensions.vector
          from unnest(
            ${slice.map((a) => a.docId)}::uuid[],
            ${slice.map((a) => a.chunk.ordinal)}::int[],
            ${slice.map((a) => a.chunk.content)}::text[],
            ${slice.map((a) => a.chunk.tokens)}::int[],
            ${slice.map((a) => a.chunk.title.slice(0, 300))}::text[],
            ${slice.map((a) => a.chunk.location ?? "")}::text[],
            ${slice.map((_, i) => JSON.stringify(vectors[start + i]))}::text[]
          ) as x(d, o, c, t, ti, l, e)
        `;
      }
      await tx`
        update public.knowledge_chunks set location = null where source_id = ${src.id} and location = ''
      `;
      await tx`
        update public.knowledge_sources
           set status = 'ready', indexed_revision = revision, error_code = null, error_message = null,
               warnings = ${tx.json(warnings)}, document_count = ${perDoc.length},
               chunk_count = ${all.length}, embedding_tokens = ${tokens}, embedding_model = ${model},
               last_indexed_at = now(), processing_started_at = null,
               scan_status = coalesce(${scanStatus}, scan_status)
         where id = ${src.id}
      `;
      await auditWorker(
        tx,
        src.tenant_id,
        "knowledge.source_indexed",
        { type: "knowledge_source", id: src.id },
        {
          revision: src.revision,
          documents: perDoc.length,
          chunks: all.length,
          model,
          mock: kd.embeddings.mock,
        },
      );
      return `indexed:${all.length}`;
    });
  } catch (e) {
    const f = toFailure(e);
    if (f.retryable && !opts.final) throw f; // BullMQ retries with backoff
    await withTenant(deps.sql, job.tenantId, (tx) => markFailed(tx, src, f));
    return `failed:${f.code}`;
  }
}

/** Remove a deleted source's uploaded file from Storage. */
export async function cleanupKnowledgeObject(
  deps: Deps,
  job: { tenantId: string; cleanupId: string },
): Promise<string> {
  const row = await withTenant(deps.sql, job.tenantId, async (tx) => {
    const [r] = await tx<{ object_path: string }[]>`
      update public.knowledge_storage_cleanup set attempts = attempts + 1
       where id = ${job.cleanupId} returning object_path
    `;
    return r;
  });
  if (!row) return "skipped";
  assertKnowledgePath(row.object_path, job.tenantId);
  await deps.knowledge.storage.remove(row.object_path);
  await withTenant(
    deps.sql,
    job.tenantId,
    (tx) => tx`delete from public.knowledge_storage_cleanup where id = ${job.cleanupId}`,
  );
  return "removed";
}
