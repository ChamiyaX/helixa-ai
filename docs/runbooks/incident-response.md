# Incident response

Detect → contain → assess → recover → notify → learn. Keep an incident log: times in Asia/Colombo, actions and who took them. This document describes intended practice; it is not a statement of legal compliance. Notification duties under Sri Lanka's PDPA or customer contracts need the legal review (B10).

## Where alerts come from
| Source | What | Where |
|---|---|---|
| Worker alert job (every 5 min) | Rows in `system_alerts`; opened/resolved notifications to `ALERT_WEBHOOK_URL` | `/admin` overview "Open alerts" |
| External uptime check | `GET /api/health` not 200 | Your uptime service |
| Container health | `docker compose ps` unhealthy; restarts | VPS |
| Supabase | Database CPU, disk, connection limits | Supabase dashboard / emails |

## Alert playbook
| Alert key | Meaning | First actions |
|---|---|---|
| `redis.unreachable` (critical) | Queues stopped; webhooks are still stored but not processed | `docker compose ps redis`; `docker compose logs redis`; disk full? Restart Redis. After recovery the sweeper re-queues stored work. |
| `webhooks.backlog` (critical) | Events waiting more than 10 min | Worker running? `docker compose logs worker`. Scale workers. Check the queue table on `/admin`. |
| `webhooks.failed` | Events failed in the last hour | `/admin/webhooks` (metadata only). Look at `last_error`. A code bug means fix and redeploy; failed events are retried by the sweeper. |
| `outbound.stuck` | Messages pending more than 5 min | Meta reachable? Token problems (`connections.permission_issue`)? Worker logs for `META_` errors. |
| `connections.permission_issue` | A workspace's Meta token is revoked or expired | The workspace owner must reconnect. Tell them. |
| `connections.sync_deadline` (critical) | The 24-hour contacts/history sync window is closing | Look at the connection's sync status on the admin workspace page. Retry from the WhatsApp page. After the deadline, the customer must onboard again. |
| `ai.errors` | 20% or more of AI calls failed (5 or more) | OpenAI status page, quota and key. AI hands conversations to humans while this lasts. |
| `queue.<name>.backlog` (critical) | 1000 or more waiting jobs | Scale workers; check what floods the queue. |
| `queue.<name>.failed` | 25 or more failed jobs kept | Worker logs by job name. Fix, then re-run or let them age out (7 days). |
| `exports.stuck` / `deletions.overdue` | Lifecycle jobs not finishing | Worker logs (`export failed`, `purge`). Storage reachable? Is the service role key valid? |

## Security incidents
**Contain first, then investigate.**
| Situation | Containment |
|---|---|
| Suspected cross-tenant access, or a compromised workspace account | Suspend the workspace (`/admin` → workspace → Suspend, with a reason). Ask the user to reset their password. Review `audit_logs` for that tenant. |
| Leaked Meta app secret / verify token | Rotate them now (`secret-rotation.md`). Forged webhooks are rejected once the new secret is live. |
| Leaked KEK or database credentials | Rotate (`secret-rotation.md`). Assume stored WhatsApp tokens are exposed: disconnect the affected connections and ask owners to reconnect. |
| Leaked Supabase service role key | Rotate it in Supabase (this invalidates the old key), then update `worker.env`. |
| Platform admin account compromised | Remove the row from `platform_admins` (SQL). Revoke their support grants. Review admin audit log entries (`actor_type = 'platform_admin'`). |
| Abuse or credential stuffing | Rate limits already apply (`security.md` §8h). Check Redis is up, because limits fail open without it. Block offending IPs at Caddy or the firewall. |

**Assess:** which workspaces and data were involved, from when to when. Sources are the audit logs, webhook metadata, Caddy access logs (JSON on stdout) and the Supabase logs.

**Notify:** affected workspace owners with facts (what, when, which data, what we did, what they should do). Before the legal review, decide wording and timing with the business owner. Do not promise compliance outcomes.

**Learn:** post-mortem with a timeline, root cause, the new test or alert that would have caught it, and runbook updates.
