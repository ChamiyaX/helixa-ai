/**
 * Helixa AI — optional WhatsApp Web (Baileys) service.
 *
 * EXPERIMENTAL and UNOFFICIAL: Baileys is not a Meta API. Meta may restrict or
 * ban numbers that use it. This process is separate from the main worker so the
 * Official Cloud API keeps working whatever happens here. It exposes no public
 * port (health only, on WORKER-internal networking), runs as one instance, and
 * consumes only the "baileys" queue.
 */
import { createServer } from "node:http";
import { Worker, type Job } from "bullmq";
import { Redis } from "ioredis";
import { createKeyring } from "@helixa/crypto";
import { parseBaileysServiceEnv } from "@helixa/config/env";
import { BAILEYS_QUEUE, createEnqueuer, redisConnection, type JobMap } from "@helixa/jobs";
import { createRateLimiter } from "@helixa/jobs/rate-limit";
import { createSql } from "../db";
import { safeError } from "../deps";
import { createLogger } from "../logger";
import { BaileysManager } from "./manager";
import { sendOwnerNotification } from "./notify";
import { RetryLater, sendBaileysMessage } from "./send";

const env = parseBaileysServiceEnv(process.env);
const log = createLogger(env.LOG_LEVEL).child({ component: "baileys" });

let healthy = true;
const health = createServer((_req, res) => {
  res.writeHead(healthy ? 200 : 503, { "Content-Type": "application/json" });
  res.end(
    JSON.stringify({
      status: healthy ? "ok" : "stopping",
      enabled: env.WHATSAPP_BAILEYS_ENABLED,
      links: manager?.size ?? 0,
    }),
  );
});
health.listen(env.BAILEYS_HEALTH_PORT, env.BAILEYS_HEALTH_HOST);

let manager: BaileysManager | null = null;

if (!env.WHATSAPP_BAILEYS_ENABLED) {
  // Stay idle (no restart loop under a container restart policy).
  log.info("WhatsApp Web (Baileys) is disabled (WHATSAPP_BAILEYS_ENABLED=false); idle");
} else {
  const sql = createSql(env.WORKER_DATABASE_URL, 6);
  const keyring = createKeyring(
    env.ENCRYPTION_KEK_BASE64,
    env.ENCRYPTION_KEK_VERSION,
    env.ENCRYPTION_KEK_PREVIOUS,
  );
  const redis = new Redis({ ...(redisConnection(env.REDIS_URL, true) as object) });
  redis.on("error", (e) => log.warn({ err: safeError(e) }, "redis error"));
  const enqueue = createEnqueuer(env.REDIS_URL);
  const limiter = createRateLimiter(env.REDIS_URL);
  const mgr = new BaileysManager({
    sql,
    redis,
    keyring,
    enqueue,
    log,
    maxLinks: env.WHATSAPP_BAILEYS_PILOT_LIMIT,
    maxReconnects: env.BAILEYS_MAX_RECONNECTS,
  });
  manager = mgr;

  const handle = async (job: Job): Promise<string> => {
    switch (job.name as keyof JobMap) {
      case "baileys.start": {
        const d = job.data as JobMap["baileys.start"];
        return mgr.start(d.tenantId, d.connectionId);
      }
      case "baileys.stop": {
        const d = job.data as JobMap["baileys.stop"];
        return mgr.stop(d.tenantId, d.connectionId, { logout: true });
      }
      case "baileys.send":
        return sendBaileysMessage(
          {
            sql,
            redis,
            log,
            limiter,
            manager: mgr,
            perMinute: env.BAILEYS_SEND_PER_MINUTE,
            perDay: env.BAILEYS_SEND_PER_DAY,
            errorSpike: env.BAILEYS_ERROR_SPIKE,
            storageUrl: env.SUPABASE_URL,
          },
          job.data as JobMap["baileys.send"],
        );
      case "baileys.notify":
        return sendOwnerNotification(
          {
            sql,
            log,
            limiter,
            manager: mgr,
            perMinute: env.BAILEYS_SEND_PER_MINUTE,
            perDay: env.BAILEYS_SEND_PER_DAY,
            appUrl: env.APP_URL ?? null,
          },
          job.data as JobMap["baileys.notify"],
        );
      default:
        throw new Error(`Unknown job ${job.name}`);
    }
  };

  const worker = new Worker(
    BAILEYS_QUEUE,
    async (job) => {
      const started = Date.now();
      try {
        const result = await handle(job);
        log.info({ job: job.name, id: job.id, ms: Date.now() - started, result }, "job done");
        return result;
      } catch (e) {
        const level = e instanceof RetryLater ? "info" : "warn";
        log[level]({ job: job.name, id: job.id, err: safeError(e) }, "job failed");
        throw e;
      }
    },
    { connection: redisConnection(env.REDIS_URL, true), concurrency: 4 },
  );

  // Follow the database every 30 s (and once at start: resume links after a restart).
  let reconciling = false;
  const reconcile = async () => {
    if (reconciling) return;
    reconciling = true;
    try {
      await mgr.reconcile();
    } catch (e) {
      log.warn({ err: safeError(e) }, "reconcile failed");
    } finally {
      reconciling = false;
    }
  };
  void reconcile();
  const timer = setInterval(() => void reconcile(), 30_000);

  log.info(
    { pilotLimit: env.WHATSAPP_BAILEYS_PILOT_LIMIT, healthPort: env.BAILEYS_HEALTH_PORT },
    "WhatsApp Web (Baileys) service started — EXPERIMENTAL, unofficial",
  );

  const shutdown = async (signal: string) => {
    healthy = false;
    log.info({ signal }, "shutting down");
    clearInterval(timer);
    await worker.close().catch(() => undefined);
    // Drop sockets without logging out: links resume on the next start.
    await mgr.shutdown();
    await Promise.allSettled([enqueue.close(), limiter.close(), sql.end({ timeout: 5 })]);
    redis.disconnect();
    health.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

if (!env.WHATSAPP_BAILEYS_ENABLED) {
  const stop = () => {
    health.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
