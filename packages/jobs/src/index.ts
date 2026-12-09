/**
 * Background job contract shared by the web app (producer) and the worker.
 * Queues are split by concern so outbound sending can be rate-limited
 * independently of webhook processing.
 */
import { Queue, QueueEvents, type ConnectionOptions, type JobsOptions } from "bullmq";

export const QUEUES = [
  "webhooks",
  "outbound",
  "connections",
  "knowledge",
  "ai",
  "automation",
  "maintenance",
  "exports",
] as const;
/**
 * The optional, experimental WhatsApp Web (Baileys) provider has its own queue,
 * consumed only by the separate baileys service (never by the main worker, which
 * runs every queue in QUEUES). The live WhatsApp Web sockets exist only there.
 */
export const BAILEYS_QUEUE = "baileys" as const;
export type QueueName = (typeof QUEUES)[number] | typeof BAILEYS_QUEUE;

export type JobMap = {
  /** Raw, signature-verified webhook body. Stored and split by the worker. */
  "webhook.ingest": { body: string; receivedAt: string; bodySha256: string };
  "webhook.process": { eventId: string };
  "message.send": { tenantId: string; messageId: string };
  /** Contains the 5-minute OAuth code; removed from Redis as soon as the job ends. */
  "connection.finalize": { tenantId: string; connectionId: string; code: string };
  "connection.sync": { tenantId: string; connectionId: string };
  "connection.disconnect": { tenantId: string; connectionId: string };
  /**
   * Index one knowledge source revision. `attempt` (the source's attempt count when
   * queued) keeps job IDs unique, so a re-queue after a failed run is not ignored.
   */
  "knowledge.index": { tenantId: string; sourceId: string; revision: number; attempt?: number };
  /** Remove a deleted source's file from Storage. */
  "knowledge.cleanup": { tenantId: string; cleanupId: string; attempt?: number };
  /** Decide (and maybe send) the AI reply to a customer message. */
  "ai.reply": { tenantId: string; conversationId: string; messageId: string };
  /**
   * Test console question (owner/admin/supervisor). Contains typed text: never
   * kept in Redis after it finishes.
   */
  "ai.test": { tenantId: string; userId: string; question: string; requestId: string };
  /**
   * Global AI Behavior preview (platform admins). Runs the reply pipeline on a
   * sample business with the active (saved) behaviour and returns the
   * decision: nothing is stored or sent.
   */
  "ai.preview": {
    userId: string;
    message: string;
    scenario: "normal" | "photo_offer" | "after_answer";
    requestId: string;
  };
  /**
   * Phase 7: run automation for one customer message (opt-out/in, lead answers,
   * welcome, keywords, out-of-hours), then decide whether the AI may answer.
   */
  "automation.inbound": { tenantId: string; messageId: string };
  /** Send one due follow-up (re-checked under its row lock). */
  "automation.followup": { tenantId: string; followUpId: string };
  /** Tell a customer their order moved on (re-checked under its row lock). */
  "order.customer_message": { tenantId: string; id: string };
  /** Refresh the connection's message templates from Meta. */
  "templates.sync": { tenantId: string; connectionId: string; requestId?: string };
  "maintenance.sweep": Record<string, never>;
  /** Phase 9: hourly retention, export expiry and due workspace purges. */
  "maintenance.retention": Record<string, never>;
  /** Phase 9: evaluate alert conditions every few minutes. */
  "maintenance.alerts": Record<string, never>;
  /** Phase 9: build a workspace data export into private storage. */
  "export.build": { tenantId: string; exportId: string; attempt?: number };
  /** Phase 9: irreversibly delete a workspace whose grace period has ended. */
  "tenant.purge": { tenantId: string };
  /** Baileys: open the link for a connection the owner just started (QR flow). */
  "baileys.start": { tenantId: string; connectionId: string };
  /** Baileys: log the linked device out and drop the socket (secrets are already deleted). */
  "baileys.stop": { tenantId: string; connectionId: string };
  /** Baileys: send one queued text message over the linked device. */
  "baileys.send": { tenantId: string; messageId: string };
  /**
   * Baileys: deliver one owner notification (handover alert, code, test) from the
   * business link to the owner's verified personal number. `attempt` keeps job
   * IDs unique for re-queues.
   */
  "baileys.notify": { tenantId: string; notificationId: string; attempt?: number };
};
export type JobName = keyof JobMap;

export const QUEUE_FOR: Record<JobName, QueueName> = {
  "webhook.ingest": "webhooks",
  "webhook.process": "webhooks",
  "message.send": "outbound",
  "connection.finalize": "connections",
  "connection.sync": "connections",
  "connection.disconnect": "connections",
  "knowledge.index": "knowledge",
  "knowledge.cleanup": "knowledge",
  "ai.reply": "ai",
  "ai.test": "ai",
  "ai.preview": "ai",
  "automation.inbound": "automation",
  "automation.followup": "automation",
  "order.customer_message": "automation",
  "templates.sync": "automation",
  "maintenance.sweep": "maintenance",
  "maintenance.retention": "maintenance",
  "maintenance.alerts": "maintenance",
  "export.build": "exports",
  "tenant.purge": "maintenance",
  "baileys.start": BAILEYS_QUEUE,
  "baileys.stop": BAILEYS_QUEUE,
  "baileys.send": BAILEYS_QUEUE,
  "baileys.notify": BAILEYS_QUEUE,
};

/** Deterministic job IDs make enqueueing idempotent (duplicates are ignored while queued). */
export function jobIdFor<K extends JobName>(name: K, data: JobMap[K]): string | undefined {
  const d = data as Record<string, string | number | undefined>;
  switch (name) {
    case "webhook.ingest":
      return `ingest-${d.bodySha256}`;
    case "webhook.process":
      return `evt-${d.eventId}`;
    case "message.send":
      return `send-${d.messageId}`;
    case "connection.finalize":
      return `finalize-${d.connectionId}`;
    case "connection.sync":
      return `sync-${d.connectionId}`;
    case "connection.disconnect":
      return `disconnect-${d.connectionId}`;
    case "knowledge.index":
      return `knowledge-${d.sourceId}-r${d.revision}-a${d.attempt ?? 0}`;
    case "knowledge.cleanup":
      return `kcleanup-${d.cleanupId}-a${d.attempt ?? 0}`;
    case "ai.reply":
      return `ai-${d.messageId}`;
    case "ai.test":
      return `aitest-${d.requestId}`;
    case "ai.preview":
      return `aipreview-${d.requestId}`;
    case "automation.inbound":
      return `auto-${d.messageId}`;
    case "automation.followup":
      return `fu-${d.followUpId}`;
    case "order.customer_message":
      return `ocm-${d.id}`;
    case "templates.sync":
      return `tsync-${d.connectionId}-${d.requestId ?? "auto"}`;
    case "export.build":
      return `export-${d.exportId}-a${d.attempt ?? 0}`;
    case "tenant.purge":
      return `purge-${d.tenantId}`;
    case "baileys.start":
      return `bstart-${d.connectionId}`;
    case "baileys.stop":
      return `bstop-${d.connectionId}`;
    case "baileys.send":
      return `bsend-${d.messageId}`;
    case "baileys.notify":
      return `ntf-${d.notificationId}-a${d.attempt ?? 0}`;
    default:
      return undefined;
  }
}

/**
 * The wait between 0 and 5000 ms an operator asked for, or the default (1000)
 * when it is not set or not a whole number in that range.
 */
export function replyDelayMs(setting: string | undefined): number {
  if (setting === undefined || !/^[0-9]{1,4}$/.test(setting.trim())) return 1000;
  const ms = Number(setting.trim());
  return ms <= 5000 ? ms : 1000;
}

/**
 * How long an AI reply waits for more messages from the same customer, so a
 * burst ("hi" / "price?" / "for the red one") gets one answer. Every reply is
 * this much slower; a shorter wait answers sooner but splits more bursts into
 * several answers. Set AI_REPLY_DELAY_MS on the worker to change it.
 */
export const AI_REPLY_DELAY_MS = replyDelayMs(process.env.AI_REPLY_DELAY_MS);

const BASE: JobsOptions = {
  removeOnComplete: { age: 3600, count: 1000 },
  removeOnFail: { age: 7 * 24 * 3600 },
};

export const JOB_OPTIONS: Record<JobName, JobsOptions> = {
  "webhook.ingest": { ...BASE, attempts: 8, backoff: { type: "exponential", delay: 1000 } },
  "webhook.process": { ...BASE, attempts: 5, backoff: { type: "exponential", delay: 2000 } },
  "message.send": { ...BASE, attempts: 5, backoff: { type: "exponential", delay: 2000 } },
  // The OAuth code is a secret: never keep these jobs after they finish.
  "connection.finalize": {
    attempts: 3,
    backoff: { type: "exponential", delay: 1000 },
    removeOnComplete: true,
    removeOnFail: true,
  },
  "connection.sync": { ...BASE, attempts: 3, backoff: { type: "exponential", delay: 5000 } },
  "connection.disconnect": { ...BASE, attempts: 5, backoff: { type: "exponential", delay: 5000 } },
  // Parsing/embedding failures are recorded on the source; retries cover outages.
  "knowledge.index": { ...BASE, attempts: 3, backoff: { type: "exponential", delay: 10_000 } },
  "knowledge.cleanup": { ...BASE, attempts: 3, backoff: { type: "exponential", delay: 10_000 } },
  // Debounce: a burst of customer messages is answered once, by the job of the newest.
  "ai.reply": {
    ...BASE,
    delay: AI_REPLY_DELAY_MS,
    attempts: 3,
    backoff: { type: "exponential", delay: 5000 },
  },
  "ai.test": { attempts: 1, removeOnComplete: true, removeOnFail: true },
  "ai.preview": { attempts: 1, removeOnComplete: true, removeOnFail: true },
  // Failed jobs are dropped after 10 minutes so the sweeper can queue them again.
  "automation.inbound": {
    removeOnComplete: { age: 3600, count: 1000 },
    removeOnFail: { age: 600 },
    attempts: 3,
    backoff: { type: "exponential", delay: 2000 },
  },
  "automation.followup": {
    removeOnComplete: { age: 3600, count: 1000 },
    removeOnFail: { age: 600 },
    attempts: 3,
    backoff: { type: "exponential", delay: 5000 },
  },
  // Completed jobs are dropped quickly: the row itself records the outcome.
  "order.customer_message": {
    removeOnComplete: { age: 300, count: 1000 },
    removeOnFail: { age: 600 },
    attempts: 3,
    backoff: { type: "exponential", delay: 5000 },
  },
  "templates.sync": {
    removeOnComplete: { age: 300 },
    removeOnFail: { age: 600 },
    attempts: 2,
    backoff: { type: "exponential", delay: 10_000 },
  },
  "maintenance.sweep": { removeOnComplete: true, removeOnFail: { count: 100 }, attempts: 1 },
  "maintenance.retention": { removeOnComplete: true, removeOnFail: { count: 100 }, attempts: 1 },
  "maintenance.alerts": { removeOnComplete: true, removeOnFail: { count: 100 }, attempts: 1 },
  // Failed builds are dropped quickly so the sweeper can queue the export again.
  "export.build": {
    removeOnComplete: { age: 3600 },
    removeOnFail: { age: 600 },
    attempts: 1,
  },
  "tenant.purge": {
    removeOnComplete: { age: 24 * 3600 },
    removeOnFail: { age: 3600 },
    attempts: 3,
    backoff: { type: "exponential", delay: 60_000 },
  },
  // One attempt: a failed link is shown to the owner, who starts again (no retry loops).
  "baileys.start": { removeOnComplete: true, removeOnFail: { age: 600 }, attempts: 1 },
  "baileys.stop": {
    removeOnComplete: true,
    removeOnFail: { age: 3600 },
    attempts: 3,
    backoff: { type: "exponential", delay: 5000 },
  },
  // Dropped quickly on failure so the outbound sweeper can queue the message again.
  "baileys.send": {
    removeOnComplete: { age: 3600, count: 1000 },
    removeOnFail: { age: 600 },
    attempts: 3,
    backoff: { type: "exponential", delay: 5000 },
  },
  // Bounded retries while the link reconnects (about 4 minutes); the sweeper
  // re-queues until the notification's 30-minute window ends.
  "baileys.notify": {
    removeOnComplete: { age: 3600, count: 1000 },
    removeOnFail: { age: 60 },
    attempts: 5,
    backoff: { type: "exponential", delay: 15_000, jitter: 0.5 },
  },
};

export interface Enqueuer {
  add<K extends JobName>(name: K, data: JobMap[K]): Promise<void>;
  close(): Promise<void>;
}

export function redisConnection(url: string, forWorker = false): ConnectionOptions {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    username: u.username || undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    db: u.pathname.length > 1 ? Number(u.pathname.slice(1)) : undefined,
    tls: u.protocol === "rediss:" ? {} : undefined,
    // Workers wait for Redis; producers (web requests) must fail fast instead of hanging.
    maxRetriesPerRequest: forWorker ? null : 1,
    enableOfflineQueue: forWorker,
    connectTimeout: 5000,
  };
}

export function createEnqueuer(redisUrl: string): Enqueuer {
  const connection = redisConnection(redisUrl);
  const queues = new Map<QueueName, Queue>();
  const queue = (name: QueueName) => {
    let q = queues.get(name);
    if (!q) {
      q = new Queue(name, { connection });
      queues.set(name, q);
    }
    return q;
  };
  return {
    async add(name, data) {
      await queue(QUEUE_FOR[name]).add(name, data, {
        ...JOB_OPTIONS[name],
        jobId: jobIdFor(name, data),
      });
    },
    async close() {
      await Promise.all([...queues.values()].map((q) => q.close()));
    },
  };
}

/**
 * Run a job and wait for its result (the test console). Fails fast if Redis or
 * the worker is unavailable rather than hanging a web request.
 */
export async function runJobAndWait<K extends JobName>(
  redisUrl: string,
  name: K,
  data: JobMap[K],
  timeoutMs: number,
): Promise<unknown> {
  const connection = redisConnection(redisUrl);
  const queue = new Queue(QUEUE_FOR[name], { connection });
  const events = new QueueEvents(QUEUE_FOR[name], { connection });
  try {
    await events.waitUntilReady();
    const job = await queue.add(name, data, { ...JOB_OPTIONS[name], jobId: jobIdFor(name, data) });
    return await job.waitUntilFinished(events, timeoutMs);
  } finally {
    await Promise.allSettled([events.close(), queue.close()]);
  }
}

export type QueueCounts = Record<"waiting" | "active" | "delayed" | "failed" | "completed", number>;

/** Job counts per queue (platform admin health page). Fails fast if Redis is down. */
export async function queueCounts(redisUrl: string): Promise<Record<QueueName, QueueCounts>> {
  const connection = redisConnection(redisUrl);
  const queues = QUEUES.map((name) => new Queue(name, { connection }));
  try {
    const counts = await Promise.all(
      queues.map((q) => q.getJobCounts("waiting", "active", "delayed", "failed", "completed")),
    );
    return Object.fromEntries(
      QUEUES.map((name, i) => [
        name,
        {
          waiting: counts[i]!.waiting ?? 0,
          active: counts[i]!.active ?? 0,
          delayed: counts[i]!.delayed ?? 0,
          failed: counts[i]!.failed ?? 0,
          completed: counts[i]!.completed ?? 0,
        },
      ]),
    ) as Record<QueueName, QueueCounts>;
  } finally {
    await Promise.allSettled(queues.map((q) => q.close()));
  }
}
