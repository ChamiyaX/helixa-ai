import type { Metadata } from "next";
import { FileText, Globe, MessageSquareText, NotebookPen } from "lucide-react";
import { can } from "@helixa/core/rbac";
import { MOCK_EMBEDDINGS_LABEL } from "@helixa/ai/embeddings";
import { ACCEPT_ATTRIBUTE } from "@helixa/ingest/files";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/utils";
import { AutoRefresh } from "@/components/auto-refresh";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, Badge, EmptyState } from "@/components/ui/feedback";
import {
  DeleteSourceForm,
  EditFaqForm,
  EditTextForm,
  FaqForm,
  ReindexForm,
  TextForm,
  UploadForm,
  WebsiteForm,
} from "./forms";

export const metadata: Metadata = { title: "Knowledge" };

const MOCK_MODEL = "mock-hash-1536";

const STATUS: Record<
  string,
  { label: string; badge: "neutral" | "default" | "success" | "danger" }
> = {
  queued: { label: "Queued", badge: "neutral" },
  processing: { label: "Indexing…", badge: "default" },
  ready: { label: "Ready", badge: "success" },
  failed: { label: "Failed", badge: "danger" },
};

const SCAN: Record<string, { label: string; badge: "neutral" | "success" | "warning" | "danger" }> =
  {
    pending: { label: "Scan pending", badge: "neutral" },
    clean: { label: "Malware scan passed", badge: "success" },
    not_scanned: { label: "Not scanned (development)", badge: "warning" },
    infected: { label: "Malware found", badge: "danger" },
  };

const TYPE = {
  file: { label: "File", icon: FileText },
  url: { label: "Website", icon: Globe },
  faq: { label: "FAQ", icon: MessageSquareText },
  text: { label: "Text", icon: NotebookPen },
} as const;

function formatBytes(n: number | null) {
  if (!n) return "";
  return n < 1024 * 1024
    ? `${Math.max(1, Math.round(n / 1024))} KB`
    : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export default async function KnowledgePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { tenant, role } = await getTenantContext(slug);
  const canManage = can(role, "knowledge.manage") && tenant.status === "active";
  const supabase = await createClient();

  const { data: sources, error } = await supabase
    .from("knowledge_sources")
    .select(
      "id, type, title, status, file_name, file_size, scan_status, url, crawl_max_pages, faq_question, faq_answer, text_body, revision, indexed_revision, error_code, error_message, warnings, document_count, chunk_count, embedding_model, last_indexed_at, created_at",
    )
    .eq("tenant_id", tenant.id)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw new Error("Failed to load the knowledge base.");
  const list = sources ?? [];
  const pending = list.some((s) => s.status === "queued" || s.status === "processing");
  const usesMock = list.some((s) => s.embedding_model === MOCK_MODEL);
  const ready = list.filter((s) => s.status === "ready").length;

  return (
    <>
      {pending ? <AutoRefresh seconds={3} /> : null}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Knowledge</h1>
          <p className="text-sm text-muted-foreground">
            What your assistant may answer from: files, your website, FAQs and text you type in.
            Answers in Sinhala, English and Singlish all draw on the same sources.
          </p>
        </div>
        <div className="flex flex-wrap gap-2" data-testid="knowledge-summary">
          <Badge variant="neutral">
            {ready} of {list.length} ready
          </Badge>
          {usesMock ? (
            <Badge variant="warning" data-testid="mock-embeddings-badge">
              {MOCK_EMBEDDINGS_LABEL}
            </Badge>
          ) : null}
        </div>
      </div>

      {usesMock ? (
        <Alert variant="warning" className="mt-4">
          This environment indexes with <strong>local MOCK embeddings</strong> (keyword hashing),
          not an AI model, so search quality here is not representative. Add an OpenAI API key to
          the worker to use real embeddings, then re-index.
        </Alert>
      ) : null}

      {canManage ? (
        <div className="mt-6 grid gap-4 md:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Upload a file</CardTitle>
              <CardDescription>Price lists, policies, product sheets.</CardDescription>
            </CardHeader>
            <CardContent>
              <UploadForm slug={tenant.slug} accept={ACCEPT_ATTRIBUTE} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Add your website</CardTitle>
              <CardDescription>Public pages are read and kept as text.</CardDescription>
            </CardHeader>
            <CardContent>
              <WebsiteForm slug={tenant.slug} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Add an FAQ</CardTitle>
              <CardDescription>A question customers ask, with your answer.</CardDescription>
            </CardHeader>
            <CardContent>
              <FaqForm slug={tenant.slug} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Add text</CardTitle>
              <CardDescription>
                Anything else customers should know, typed in: policies, opening notes, offers.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <TextForm slug={tenant.slug} />
            </CardContent>
          </Card>
        </div>
      ) : (
        <Alert className="mt-6">
          You can view the knowledge base. Owners, admins and supervisors can change it.
        </Alert>
      )}

      <section className="mt-8" aria-labelledby="sources-heading">
        <h2 id="sources-heading" className="text-lg font-semibold">
          Sources
        </h2>
        {list.length === 0 ? (
          <div className="mt-3">
            <EmptyState
              title="No knowledge yet"
              description="Add a file, your website or a few FAQs so the assistant can answer from your own information."
            />
          </div>
        ) : (
          <ul className="mt-3 space-y-3" data-testid="knowledge-sources">
            {list.map((s) => {
              const type = TYPE[s.type as keyof typeof TYPE];
              const status = STATUS[s.status] ?? STATUS.queued!;
              const scan = s.scan_status ? SCAN[s.scan_status] : null;
              const warnings = Array.isArray(s.warnings) ? (s.warnings as string[]) : [];
              const busy = s.status === "queued" || s.status === "processing";
              return (
                <li key={s.id} data-testid="knowledge-source" data-source-id={s.id}>
                  <Card>
                    <CardContent className="space-y-3 pt-5">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="flex items-center gap-2 font-medium">
                            <type.icon
                              className="size-4 shrink-0 text-muted-foreground"
                              aria-hidden
                            />
                            <span className="truncate" data-testid="source-title">
                              {s.title}
                            </span>
                          </p>
                          <p className="mt-0.5 break-all text-xs text-muted-foreground">
                            {type.label}
                            {s.type === "file"
                              ? ` · ${s.file_name} · ${formatBytes(s.file_size)}`
                              : ""}
                            {s.type === "url"
                              ? ` · ${s.url} · up to ${s.crawl_max_pages} pages`
                              : ""}
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          <Badge variant={status.badge} data-testid="source-status">
                            {status.label}
                          </Badge>
                          {scan ? (
                            <Badge variant={scan.badge} data-testid="scan-status">
                              {scan.label}
                            </Badge>
                          ) : null}
                          {s.embedding_model === MOCK_MODEL ? (
                            <Badge variant="warning">MOCK</Badge>
                          ) : null}
                        </div>
                      </div>

                      {s.status === "failed" && s.error_message ? (
                        <Alert variant="error" data-testid="source-error">
                          {s.error_message}
                          {s.indexed_revision
                            ? " The previously indexed version is still in use."
                            : ""}
                        </Alert>
                      ) : null}

                      <p className="text-xs text-muted-foreground" data-testid="source-stats">
                        {s.indexed_revision
                          ? `${s.chunk_count} passages from ${s.document_count} ${s.document_count === 1 ? "document" : "documents"}`
                          : busy
                            ? "Not indexed yet"
                            : "Nothing indexed"}
                        {s.last_indexed_at ? ` · indexed ${formatDateTime(s.last_indexed_at)}` : ""}
                      </p>

                      {s.type === "faq" ? (
                        <p className="whitespace-pre-wrap text-sm text-muted-foreground">
                          {s.faq_answer}
                        </p>
                      ) : null}
                      {s.type === "text" ? (
                        <p className="line-clamp-4 whitespace-pre-wrap text-sm text-muted-foreground">
                          {s.text_body}
                        </p>
                      ) : null}

                      {warnings.length ? (
                        <details className="text-xs">
                          <summary className="cursor-pointer text-muted-foreground">
                            {warnings.length} {warnings.length === 1 ? "page" : "pages"} skipped
                          </summary>
                          <ul className="mt-2 list-disc space-y-1 pl-5 break-all">
                            {warnings.map((w, i) => (
                              <li key={i}>{w}</li>
                            ))}
                          </ul>
                        </details>
                      ) : null}

                      {canManage ? (
                        <div className="flex flex-wrap items-start gap-4 border-t border-border pt-3">
                          {!busy && s.scan_status !== "infected" ? (
                            <ReindexForm slug={tenant.slug} sourceId={s.id} />
                          ) : null}
                          {s.type === "faq" ? (
                            <details className="min-w-64 flex-1">
                              <summary className="cursor-pointer text-sm font-medium">
                                Edit FAQ
                              </summary>
                              <div className="mt-3">
                                <EditFaqForm
                                  slug={tenant.slug}
                                  sourceId={s.id}
                                  question={s.faq_question ?? ""}
                                  answer={s.faq_answer ?? ""}
                                />
                              </div>
                            </details>
                          ) : null}
                          {s.type === "text" ? (
                            <details className="min-w-64 flex-1">
                              <summary className="cursor-pointer text-sm font-medium">
                                Edit text
                              </summary>
                              <div className="mt-3">
                                <EditTextForm
                                  slug={tenant.slug}
                                  sourceId={s.id}
                                  title={s.title}
                                  body={s.text_body ?? ""}
                                />
                              </div>
                            </details>
                          ) : null}
                          <details className="min-w-64">
                            <summary className="cursor-pointer text-sm font-medium text-destructive">
                              Delete
                            </summary>
                            <div className="mt-3">
                              <DeleteSourceForm slug={tenant.slug} sourceId={s.id} />
                            </div>
                          </details>
                        </div>
                      ) : null}
                    </CardContent>
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
