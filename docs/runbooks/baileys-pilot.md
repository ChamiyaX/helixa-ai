# WhatsApp Web (Baileys) pilot runbook

> **Unofficial and experimental.** Baileys is an open-source WhatsApp Web
> client. It is not a Meta API, and Meta has not approved it. WhatsApp's terms
> do not allow unofficial clients, so any linked number may be restricted or
> banned at any time. Nothing in Helixa makes it safe or "ban-proof", and
> Helixa does not try to avoid detection: no proxies or IP rotation, no
> fingerprint changes, no random "human-like" delays, no warm-up, no bulk
> sending, and no reconnect loops after WhatsApp ends a link.
>
> The **Official WhatsApp Cloud API** stays the supported path. The Baileys
> option is separate and off by default, and turning it on or off never changes
> a Cloud API connection.

## 1. What the pilot allows

| Rule | Where it is enforced |
| --- | --- |
| Off unless the operator turns it on | `app.baileys_settings.enabled` (database), `WHATSAPP_BAILEYS_ENABLED` (web + service) |
| At most N live links across all workspaces | `app.baileys_settings.pilot_limit` (database) and `WHATSAPP_BAILEYS_PILOT_LIMIT` (service) |
| Owner/admin only, after agreeing to the notice (one combined statement since notice 2026-12-2; current notice 2026-12-3) | `start_baileys_connection` RPC + `whatsapp_connection_consents` (versioned, append-only) |
| No switch away from a Cloud API connection | RPC refuses (HX040) while any Cloud API connection is live |
| Replies only, within 24 h of the customer's last message | Baileys send processor (`WINDOW_CLOSED`) |
| Text only, plus the assistant's own product photos (a catalog picture with a system-written caption, sent as a reply under the same limits); no templates, follow-ups, bulk or broadcast | trigger on `scheduled_messages` (HX042) + send processor |
| Automated replies start **on** for a new link (since 2026-12-06); the owner can turn them off | `automation_enabled` (set on by `app.baileys_automation_default`): `app.automation_message`, AI reply job, send processor |
| STOP/START respected | the shared opt-out flow; confirmations are the only automated texts allowed while automation is off |
| Per-link caps (default 20/min, 300/day) | Redis counters; over a cap the message fails with `RATE_LIMITED` |
| Burst of failures pauses automation | 5 failed sends in 10 min → `app.baileys_pause_automation` (event `auto_paused`) |
| Bounded reconnects | 5 attempts with 1, 2, 4 … 60 s backoff, then `connection_lost`; never after logout/refusal |

## 2. Turn the pilot on

1. Get legal/product sign-off for the pilot (who, which numbers, how long).
   This runbook does not make the option compliant with WhatsApp's terms.
2. Database switch (Supabase SQL editor, as the project owner):
   ```sql
   update app.baileys_settings set enabled = true, pilot_limit = 3, updated_at = now();
   ```
3. Service settings: copy `deploy/baileys.env.example` to `deploy/baileys.env`
   and set `WHATSAPP_BAILEYS_ENABLED=true`. Existing files are not changed.
4. Web app: add to `deploy/web.env` (append; do not replace the file):
   ```
   WHATSAPP_BAILEYS_ENABLED=true
   WHATSAPP_BAILEYS_AUTOMATION_DEFAULT=false
   WHATSAPP_BAILEYS_DISCLOSURE_VERSION=2026-12-3
   ```
5. Deploy the migration `20261211100000_baileys_provider.sql`
   (`npx supabase db push --remote`), then recreate web and start the service:
   ```
   docker compose -f docker-compose.prod.yml --env-file stack.env up -d web
   docker compose -f docker-compose.prod.yml --env-file stack.env --profile baileys up -d baileys
   docker compose -f docker-compose.prod.yml --env-file stack.env logs -f baileys
   ```
   Expect `WhatsApp Web (Baileys) service started — EXPERIMENTAL, unofficial`.

Run **one** `baileys` container. Do not scale it: it holds the live sockets.

## 3. Pilot test (a spare number you can afford to lose)

Do this with a test number, never a customer's main business number.

- [ ] Workspace with no Cloud API connection → WhatsApp page shows the
      "WhatsApp Web link · Unofficial · experimental" card.
- [ ] Submit without ticking the box → refused. Tick it → QR appears.
- [ ] As an agent or supervisor: the card shows no QR and no controls.
- [ ] Scan with WhatsApp → Linked devices → Link a device. Status becomes
      **Linked** and shows the number. The phone lists the device as "Helixa AI".
- [ ] From another phone, message the number → it appears in the inbox,
      labelled "WhatsApp Web · unofficial". The AI replies (automated replies start on); turn them off → no reply.
- [ ] Reply from the inbox → delivered once, then "delivered"/"read".
      The conversation is **not** handed over by our own reply.
- [ ] Reply from the phone itself → appears in the inbox and hands over.
- [ ] Customer sends STOP → opted out; the confirmation is sent; later replies are refused.
- [ ] Turn automated replies on → AI answers within 24 h; turn off → it stops.
- [ ] Try a follow-up/template on that conversation → refused (HX042).
- [ ] `docker compose restart baileys` → the link resumes without a new QR.
- [ ] Disconnect in Helixa → device disappears from the phone's Linked devices;
      `select count(*) from baileys_auth_keys where connection_id = '<id>'` is 0 and
      the `baileys_session` credential has `ciphertext is null`.
- [ ] Logs (`docker compose logs baileys`) contain no QR codes, phone numbers,
      message text or `hx1.` values.

Record the result (date, number used, any WhatsApp warnings) in the pilot notes.

## 4. Monitoring

- `whatsapp_connection_events` (owners/admins see their own): every state
  change, automation change and auto-pause, with a reason code.
- `docker compose logs baileys`: metadata only.
- Health: `docker compose exec baileys node -e "fetch('http://127.0.0.1:8082/').then(r=>r.text()).then(console.log)"`.
- If WhatsApp ends a link (`REFUSED_BY_WHATSAPP`, `LOGGED_OUT`), the session is
  deleted and nothing is retried. Tell the owner; do not try to "get around" it.

### Owner notifications

- Settings → "Personal WhatsApp notifications" shows the history per workspace
  (status, tries, a short reason). In the database: `owner_notifications`.
- Common reasons: `NO_LINK` / `EXPIRED` (no open link for 30 minutes),
  `RATE_LIMITED` (the link's caps), `THROTTLED` (over 30 an hour),
  `DELIVERY_UNKNOWN` (WhatsApp did not confirm; not resent automatically).
- Logs: `docker compose logs baileys | grep notify` (IDs and codes only).
- Turning the pilot off stops notifications too; handovers still work and
  show in the inbox as before.

## 5. Turn the pilot off (rollback)

Any step on its own stops new links; do all three to remove the option.

1. Stop new links: `update app.baileys_settings set enabled = false;`
2. Hide the option: set `WHATSAPP_BAILEYS_ENABLED=false` in `deploy/web.env`
   and recreate `web`. Owners with a live link still see its card so they can
   disconnect.
3. Stop the service: `docker compose --profile baileys stop baileys`.
   Links stop at once. Live rows stay "linked" in the database until the owner
   disconnects (secrets are destroyed then), or run, per workspace:
   ```sql
   -- as the project owner; destroys the session secrets via trigger
   update public.whatsapp_connections
      set status = 'disconnected', baileys_state = 'disconnected', automation_enabled = false,
          status_reason = 'PILOT_ENDED', disconnected_at = now()
    where provider = 'baileys' and status <> 'disconnected';
   ```
   Ask owners to remove "Helixa AI" from their phone's Linked devices.

The Cloud API path keeps running throughout; no Cloud API data or settings are touched.

**Schema rollback.** The migration is additive (new tables/columns, a provider
default of `cloud_api`). Leave it in place after turning the pilot off. If it
must be reverted, first run step 3's SQL, then delete Baileys rows
(`delete from public.whatsapp_connections where provider = 'baileys'`) before
restoring the old `not null` constraints on `messaging_account_id` and
`phone_number_id`.

## 6. Key rotation

`node dist/reencrypt.js` (worker container) re-encrypts Baileys session
secrets as well as Cloud API tokens. Keep the previous key in
`ENCRYPTION_KEK_PREVIOUS` until it reports 0 remaining; restart `baileys` after
changing the key.
