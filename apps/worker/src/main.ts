/**
 * Helixa AI worker: consumes BullMQ queues and talks to Postgres (as an
 * RLS-bound role) and the Meta Graph API. Run one or more instances.
 */
import { createServer } from "node:http";
import { Queue, Worker, type Job } from "bullmq";
import { createKeyring } from "@helixa/crypto";
import { parseWorkerEnv } from "@helixa/config/env";
import {
  createEnqueuer,
  JOB_OPTIONS,
  QUEUES,
  queueCounts,
  redisConnection,
  type JobMap,
  type QueueName,
} from "@helixa/jobs";
import { GraphClient } from "@helixa/meta/graph";
import { createMockGraphFetch, MOCK_LABEL } from "@helixa/meta/mock";
import { MOCK_EMBEDDINGS_LABEL, MockEmbeddings, OpenAIEmbeddings } from "@helixa/ai/embeddings";
import { MOCK_CHAT_LABEL, MockChat, OpenAIChat } from "@helixa/ai/chat";
import { aiPreview } from "./processors/ai-preview";
import { aiReply, aiTest } from "./processors/ai-reply";
import { clamdScan } from "@helixa/ingest/clamav";
import { createKnowledgeStorage } from "./knowledge/storage";
import { cleanupKnowledgeObject, indexKnowledgeSource } from "./processors/knowledge";
import { createSql } from "./db";
import { createLogger } from "./logger";
import { safeError, type Deps } from "./deps";
import { createMockStatusLoop } from "./mock-loop";
import { ingestWebhook } from "./processors/ingest";
import { processEvent } from "./processors/process-event";
import { disconnectConnection, finalizeConnection, retrySyncs } from "./processors/connection";
import { sendMessage } from "./processors/send";
import { sweep } from "./processors/sweep";
import { sendOrderCustomerMessage } from "./processors/order-message";
import { automationInbound, sendFollowUp, syncTemplates } from "./processors/automation";
import {
  buildExport,
  evaluateAlerts,
  purgeTenant,
  retention,
  type LifecycleDeps,
} from "./lifecycle/processors";
import { createLifecycleStorage } from "./lifecycle/storage";

const env = parseWorkerEnv(process.env);
const log = createLogger(env.LOG_LEVEL);
const sql = createSql(env.WORKER_DATABASE_URL, env.WORKER_CONCURRENCY + 2);
const keyring = createKeyring(
  env.ENCRYPTION_KEK_BASE64,
  env.ENCRYPTION_KEK_VERSION,
  env.ENCRYPTION_KEK_PREVIOUS,
);
const enqueue = createEnqueuer(env.REDIS_URL);

const graph = new GraphClient({
  version: env.META_GRAPH_API_VERSION,
  appId: env.META_APP_ID ?? "0",
  appSecret: env.META_APP_SECRET,
  fetch: env.META_USE_MOCK
    ? createMockGraphFetch({
        onSend: createMockStatusLoop({ appUrl: env.APP_URL, appSecret: env.META_APP_SECRET, log }),
      })
    : undefined,
});

const embeddings = env.AI_USE_MOCK
  ? new MockEmbeddings()
  : new OpenAIEmbeddings({ apiKey: env.OPENAI_API_KEY!, model: env.AI_EMBEDDING_MODEL });
const chat = env.AI_USE_MOCK
  ? new MockChat()
  : new OpenAIChat({
      apiKey: env.OPENAI_API_KEY!,
      model: env.AI_CHAT_MODEL,
      reasoningEffort: env.AI_REASONING_EFFORT,
    });
const clamav = env.CLAMAV_HOST ? { host: env.CLAMAV_HOST, port: env.CLAMAV_PORT } : null;

const deps: Deps = {
  sql,
  graph,
  keyring,
  enqueue,
  log,
  mock: env.META_USE_MOCK,
  storageUrl: env.SUPABASE_URL,
  knowledge: {
    embeddings,
    storage: createKnowledgeStorage({
      url: env.SUPABASE_URL,
      serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
    }),
    scan: clamav ? (bytes) => clamdScan(clamav, bytes) : null,
  },
  ai: {
    chat,
    embeddings,
    minSimilarity: env.AI_MIN_SIMILARITY ?? (env.AI_USE_MOCK ? 0.05 : 0.25),
    topK: 6,
  },
};

const lifecycle: LifecycleDeps = {
  storage: createLifecycleStorage({
    url: env.SUPABASE_URL,
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
  }),
  queueCounts: () => queueCounts(env.REDIS_URL),
  alertWebhookUrl: env.ALERT_WEBHOOK_URL,
};

const isFinal = (job: Job) => job.attemptsMade + 1 >= (job.opts.attempts ?? 1);

async function handle(job: Job): Promise<unknown> {
  const name = job.name as keyof JobMap;
  switch (name) {
    case "webhook.ingest":
      return ingestWebhook(deps, (job.data as JobMap["webhook.ingest"]).body);
    case "webhook.process":
      return processEvent(deps, (job.data as JobMap["webhook.process"]).eventId);
    case "message.send":
      return sendMessage(deps, job.data as JobMap["message.send"], { final: isFinal(job) });
    case "connection.finalize":
      return finalizeConnection(deps, job.data as JobMap["connection.finalize"], {
        final: isFinal(job),
      });
    case "connection.sync":
      return retrySyncs(deps, job.data as JobMap["connection.sync"]);
    case "connection.disconnect":
      return disconnectConnection(deps, job.data as JobMap["connection.disconnect"]);
    case "knowledge.index":
      return indexKnowledgeSource(deps, job.data as JobMap["knowledge.index"], {
        final: isFinal(job),
      });
    case "knowledge.cleanup":
      return cleanupKnowledgeObject(deps, job.data as JobMap["knowledge.cleanup"]);
    case "ai.reply":
      return aiReply(deps, deps.ai, job.data as JobMap["ai.reply"], { final: isFinal(job) });
    case "ai.test":
      return aiTest(deps, deps.ai, job.data as JobMap["ai.test"]);
    case "ai.preview":
      return aiPreview(deps, deps.ai, job.data as JobMap["ai.preview"]);
    case "automation.inbound":
      return automationInbound(deps, job.data as JobMap["automation.inbound"]);
    case "automation.followup":
      return sendFollowUp(deps, job.data as JobMap["automation.followup"]);
    case "order.customer_message":
      return sendOrderCustomerMessage(deps, job.data as JobMap["order.customer_message"]);
    case "templates.sync":
      return syncTemplates(deps, job.data as JobMap["templates.sync"]);
    case "maintenance.sweep":
      return sweep(deps);
    case "maintenance.retention":
      return retention(deps, lifecycle);
    case "maintenance.alerts":
      return evaluateAlerts(deps, lifecycle);
    case "export.build":
      return buildExport(deps, lifecycle, job.data as JobMap["export.build"]);
    case "tenant.purge":
      return purgeTenant(deps, lifecycle, job.data as JobMap["tenant.purge"]);
    default:
      throw new Error(`Unknown job ${String(name)}`);
  }
}

const connection = redisConnection(env.REDIS_URL, true);
const workers = QUEUES.map(
  (queue: QueueName) =>
    new Worker(
      queue,
      async (job) => {
        const started = Date.now();
        try {
          const result = await handle(job);
          log.info(
            {
              queue,
              job: job.name,
              id: job.id,
              ms: Date.now() - started,
              // Time spent queued after the job was due (planned delays excluded).
              wait_ms: Math.max(0, started - job.timestamp - (job.opts.delay ?? 0)),
              result: typeof result === "string" ? result : undefined,
            },
            "job done",
          );
          // Only the test console's answer is returned to a waiting caller.
          if (job.name === "ai.test" || job.name === "ai.preview") return result;
          return typeof result === "string" ? result : undefined;
        } catch (e) {
          log.warn(
            { queue, job: job.name, id: job.id, attempt: job.attemptsMade + 1, err: safeError(e) },
            "job failed",
          );
          throw e;
        }
      },
      {
        connection,
        concurrency:
          queue === "outbound"
            ? Math.min(env.WORKER_CONCURRENCY, 4)
            : // Parsing and embedding are heavy: keep a small number in flight.
              queue === "knowledge"
              ? Math.min(env.WORKER_CONCURRENCY, 2)
              : // Exports stream whole workspaces to disk: one at a time.
                queue === "exports"
                ? 1
                : // Model calls wait on the network: bounded by AI_CONCURRENCY to stay
                  // inside the provider's rate limits (see docs/runbooks/load-test.md).
                  queue === "ai"
                  ? env.AI_CONCURRENCY
                  : env.WORKER_CONCURRENCY,
        // Coexistence numbers are limited to 20 msg/s (Meta). Global cap for now;
        // per-number limiting arrives with multi-number support.
        limiter: queue === "outbound" ? { max: 20, duration: 1000 } : undefined,
      },
    ),
);

const maintenance = new Queue("maintenance", { connection });
await maintenance.upsertJobScheduler(
  "sweep-every-minute",
  { every: 60_000 },
  { name: "maintenance.sweep", data: {}, opts: JOB_OPTIONS["maintenance.sweep"] },
);
await maintenance.upsertJobScheduler(
  "retention-hourly",
  { every: 60 * 60_000 },
  { name: "maintenance.retention", data: {}, opts: JOB_OPTIONS["maintenance.retention"] },
);
await maintenance.upsertJobScheduler(
  "alerts-every-5-minutes",
  { every: 5 * 60_000 },
  { name: "maintenance.alerts", data: {}, opts: JOB_OPTIONS["maintenance.alerts"] },
);

let healthy = true;
const health = createServer(async (_req, res) => {
  try {
    await sql`select 1`;
    res.writeHead(healthy ? 200 : 503, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: healthy ? "ok" : "stopping", mock: env.META_USE_MOCK }));
  } catch {
    res.writeHead(503, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "db_unavailable" }));
  }
});
health.listen(env.WORKER_HEALTH_PORT, env.WORKER_HEALTH_HOST);

log.info(
  {
    queues: QUEUES,
    mock: env.META_USE_MOCK,
    embeddings: env.AI_USE_MOCK ? MOCK_EMBEDDINGS_LABEL : embeddings.model,
    assistant: env.AI_USE_MOCK ? MOCK_CHAT_LABEL : chat.model,
    malwareScanner: clamav ? "clamav" : "NONE (development only: uploads are not scanned)",
    graphVersion: env.META_GRAPH_API_VERSION,
    healthPort: env.WORKER_HEALTH_PORT,
  },
  env.META_USE_MOCK ? `worker started (${MOCK_LABEL})` : "worker started",
);

async function shutdown(signal: string) {
  healthy = false;
  log.info({ signal }, "shutting down");
  await Promise.allSettled(workers.map((w) => w.close()));
  await Promise.allSettled([maintenance.close(), enqueue.close(), sql.end({ timeout: 5 })]);
  health.close();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
