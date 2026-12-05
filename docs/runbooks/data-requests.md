# Data requests: export, deletion, customer erasure, retention

What the product does, and what staff do when asked. This is not legal advice or a compliance claim; the legal review (B10) decides the obligations.

| Request | Who | Where | What happens |
|---|---|---|---|
| **Workspace export** | Owner | Settings → Data and privacy → Prepare an export | The worker writes one gzip JSON file (members, contacts, consents, conversations, messages, notes, leads, follow-ups, rules, templates, connection metadata, knowledge source list, AI usage, invoices, audit log). It leaves out tokens, token hashes, file paths and IP hashes. The file is private, owner-only, downloaded through a 60-second link, and kept 7 days. Limits: 3 per day, one at a time. Every request and download is audited. |
| **Workspace deletion** | Owner (types the workspace address) | Settings → Data and privacy → Delete workspace | Suspended at once. Scheduled messages are canceled. The purge runs after **14 days**. Until then the owner, or a platform admin on `/admin`, can cancel and the earlier status returns. The purge disconnects WhatsApp (revokes the token), deletes files, deletes every row, and deletes raw webhook payloads. **Invoices and payment records are kept** (unlinked, with the billing name) for accounting, and so is the audit trail. |
| **Customer erasure** | Owner or admin | Inbox → conversation → "Customer asked for their data to be deleted?" (type ERASE) | Deletes the contact, their conversations, messages, notes, leads, follow-ups, consent records and the raw webhook payloads that name them. The audit row records only that an erasure happened. It does not delete what the business has in the WhatsApp Business App on its phone. Tell the business that. |
| **Message retention** | Owner | Settings → Data and privacy → retention | Hourly: conversations inactive longer than the setting (3–120 months) are deleted. The default keeps everything. |

## Fixed retention (all workspaces, hourly job)
| Data | Kept for |
|---|---|
| Raw webhook payloads | 30 days |
| Audit logs, AI usage records | 2 years |
| Finished invitations | 90 days |
| Expired signup sessions | 7 days after expiry |
| Automation runs, finished follow-ups | 180 days |
| Expired support grants | 2 years |
| Failed or expired export records | 90 days (files deleted at 7 days) |
| Resolved alerts | 90 days |

## Staff procedures
- **A customer of a workspace writes to Helixa directly:** Helixa processes data on behalf of the business. Forward the request to the workspace owner, and only act on the owner's instruction. Never search one workspace's data for another.
- **The owner cannot sign in but wants deletion:** verify identity outside the product, using the signup email and billing details. Then a platform admin can suspend the workspace. Deletion itself must be requested by an owner, so first restore their access (password reset or a new owner by SQL with an audit note).
- **Undo a deletion after the purge:** not possible from the product. Only a PITR restore (`restore-drill.md`) could recover it, and that rolls back everyone's data. Don't.
- **Backups:** deleted data stays in PITR and logical backups until they age out (30 days). Mention this when confirming a deletion.
