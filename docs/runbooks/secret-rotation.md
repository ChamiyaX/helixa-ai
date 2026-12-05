# Secret rotation

Rotate on schedule (yearly), whenever someone with access leaves, and immediately on suspected exposure. Keep every secret in the secret manager, and only there. The env files on the VPS are copies (`chmod 600`).

| Secret | Where used | How to rotate | Downtime |
|---|---|---|---|
| **KEK** (`ENCRYPTION_KEK_BASE64`) | Worker only | Below (two-step, with re-encryption) | None |
| Meta app secret | Web (webhook signatures), worker (Graph proofs) | Meta App Dashboard → Settings → Basic → reset. Then update `web.env` and `worker.env` and `up -d` both together. | Webhooks fail signature checks between the reset and the deploy, and Meta retries them. Deploy right after resetting. |
| Meta webhook verify token | Web only | Change it in `web.env`, deploy, then re-save the webhook config in the App Dashboard with the same value. | None (only used for the subscription handshake) |
| Supabase service role key / JWT secret | Worker (Storage) | Supabase dashboard → API keys → rotate. Update `worker.env`; `up -d worker`. Rotating the JWT secret signs every user out. | Brief |
| Supabase anon key | Web (compiled in) | Rotate in Supabase, then **rebuild the web image** with the new build arg and deploy | Brief |
| Worker database login | Worker | `alter role helixa_worker_login password '<new>'`; update `WORKER_DATABASE_URL`; `up -d worker` | Brief (jobs wait in Redis) |
| Redis password | Web, worker, Redis | Set the new `REDIS_PASSWORD` in `stack.env`; `up -d` (Redis restarts with the new password; AOF keeps the queues) | A few seconds |
| OpenAI API key | Worker | Create a new key in the OpenAI project, update `worker.env`, `up -d worker`, then delete the old key | None |
| `ALERT_WEBHOOK_URL` | Worker | Regenerate in Slack (or similar), update, `up -d worker` | None |

## KEK rotation (WhatsApp tokens)
Tokens are envelope-encrypted. Each record carries its key version (`hx1.<version>.…`), so old and new keys can coexist.
1. Generate the new key with `openssl rand -base64 32` and store it in the secret manager.
2. In `worker.env`:
   - `ENCRYPTION_KEK_BASE64=<new>`
   - `ENCRYPTION_KEK_VERSION=<old version + 1>`
   - `ENCRYPTION_KEK_PREVIOUS=<old version>:<old key>`
3. Run `docker compose … up -d worker`. New tokens use the new key, and old ones still decrypt.
4. Re-encrypt the stored tokens: `docker compose -f docker-compose.prod.yml --env-file stack.env exec worker node dist/reencrypt.js`.
   - It prints `reencrypted`, `failed` and `remaining`, and exits 0 only when `remaining` is 0.
   - `failed` means a record's key is missing from `ENCRYPTION_KEK_PREVIOUS`; the record is left unchanged. Values are never logged.
5. When it exits 0, remove `ENCRYPTION_KEK_PREVIOUS` and redeploy the worker. Destroy the old key in the secret manager after the next successful backup cycle. Backups taken before the rotation still need the old key, so keep it as long as those backups exist (30 days).

**If the KEK leaked:** do steps 1–5 at once. Then treat stored tokens as exposed: disconnect each WhatsApp connection (this revokes the token) and ask owners to reconnect. Re-encryption alone does not help when the old key and the database were both exposed.
