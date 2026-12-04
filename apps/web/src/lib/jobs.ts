import "server-only";
import { createEnqueuer, type Enqueuer } from "@helixa/jobs";
import { metaEnv } from "./meta-env";

const globalForJobs = globalThis as unknown as { helixaEnqueuer?: Enqueuer };

/** Process-wide queue producer (reused across hot reloads in development). */
export function jobs(): Enqueuer {
  globalForJobs.helixaEnqueuer ??= createEnqueuer(metaEnv().REDIS_URL);
  return globalForJobs.helixaEnqueuer;
}
