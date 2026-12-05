/**
 * Operator command: re-encrypt stored tokens with the active KEK.
 *   node dist/reencrypt.js            (in the worker container, same environment)
 * Exits 0 when nothing is left on an older key version, 1 otherwise.
 */
import { createKeyring } from "@helixa/crypto";
import { parseWorkerEnv } from "@helixa/config/env";
import { createSql } from "./db";
import { createLogger } from "./logger";
import { reencryptCredentials } from "./lifecycle/reencrypt";

const env = parseWorkerEnv(process.env);
const log = createLogger(env.LOG_LEVEL);
const sql = createSql(env.WORKER_DATABASE_URL, 2);
const keyring = createKeyring(
  env.ENCRYPTION_KEK_BASE64,
  env.ENCRYPTION_KEK_VERSION,
  env.ENCRYPTION_KEK_PREVIOUS,
);

try {
  const result = await reencryptCredentials(sql, keyring, log);
  log.info({ ...result, activeVersion: keyring.activeVersion }, "re-encryption finished");
  process.exitCode = result.remaining === 0 ? 0 : 1;
} finally {
  await sql.end({ timeout: 5 });
}
