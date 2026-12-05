/**
 * Background job contract shared by the web app (producer) and the worker.
 * Queues are split by concern so outbound sending can be rate-limited
 * independently of webhook processing.
 */
import { Queue, type ConnectionOptions, type JobsOptions } from "bullmq";

export const QUEUES = ["webhooks", "outbound", "connections", "knowledge", "maintenance"] as const;
export type QueueName = (typeof QUEUES)[number];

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
  "maintenance.sweep": Record<string, never>;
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
  "maintenance.sweep": "maintenance",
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
    default:
      return undefined;
  }
}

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
  "maintenance.sweep": { removeOnComplete: true, removeOnFail: { count: 100 }, attempts: 1 },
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
