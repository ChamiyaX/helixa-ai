# Meta WhatsApp Business App Coexistence — Research

**Date checked:** 2026-12-04
**Method:** official Meta developer documentation pages, read directly. Third-party sources (BSPs, blogs) were used only to find leads. Every fact below marked **Verified** comes from a Meta page listed in §1. Anything not confirmed on a Meta page is marked **Unverified**.

> Re-verify this document at the start of Phase 3 and before every Graph API or Embedded Signup version upgrade. Meta changes these flows often.

## 1. Sources
| Tag | URL |
|---|---|
| OV | https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/overview |
| OBA | https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users |
| IMPL | https://developers.facebook.com/docs/whatsapp/embedded-signup/implementation |
| TP | https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-customers-as-a-tech-provider |
| VER | https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/versions |
| AME | https://developers.facebook.com/documentation/business-messaging/whatsapp/account-model-evolution/onboarding/ |
| WH | https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview |
| GWH | https://developers.facebook.com/docs/graph-api/webhooks/getting-started |
| TOK | https://developers.facebook.com/documentation/business-messaging/whatsapp/access-tokens |
| PN | https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/phone-numbers |

## 2. Verified requirements

### 2.1 Partner status, permissions, limits
- Coexistence onboarding requires being a **Solution Partner or Tech Provider** [OBA]. **Helixa AI plans to become a Tech Provider.**
- Prerequisites: familiarity with Cloud API, a webhook endpoint that can handle the payloads, and Embedded Signup with session logging [OBA].
- Permissions: `whatsapp_business_management` and `whatsapp_business_messaging` [OV]. **Advanced Access (App Review) is needed before onboarding real customers** [OV]. In development mode only app admins, developers and testers can authorise [OV].
- `business_management` is needed only by Solution Partners sharing a credit line [OV]. Helixa does not need it as a Tech Provider.
- Onboarding cap: **10 new customers per rolling 7 days**, rising to **200** after Business Verification, App Review and Access Verification. Above that requires Meta Business Partner status [OV].
- Customer requirement: WhatsApp Business app **version 2.24.17 or higher** [OBA].

### 2.2 Embedded Signup versions
- v2 and v3, including their public previews, were **deprecated on 2026-10-15**; requests for them are served as v4 [VER].
- v4 was released 2025-10-08. **v5 was released 2026-10-20** and is the latest; its end date is "TBD" [VER].
- In v5, coexistence (`whatsapp_business_app_onboarding`) is **on by default**, so no `featureType` is needed. Opting out uses `features: [{name: "whatsapp_business_app_onboarding", enabled: false}]` [VER]. v5 does not take `sessionInfoVersion` [VER]. (For v4, the docs use `featureType: "whatsapp_business_app_onboarding"` and `sessionInfoVersion: "3"` [OBA].)
- **Decision:** implement **v5**, with the version held in env (`META_EMBEDDED_SIGNUP_VERSION`).

### 2.3 Launch & callback
- `FB.login` with a Facebook Login for Business **`config_id`**, `response_type: 'code'`, `override_default_response_type: true`, and `extras.version` [IMPL][VER].
- The spawning page's domain must be in **Allowed domains** and **Valid OAuth redirect URIs** [IMPL].
- The session message event for coexistence success has `type: "WA_EMBEDDED_SIGNUP"`, `event: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING"` and `data.waba_id` [OBA][IMPL]. Session info also carries `phone_number_id` and `business_id` [IMPL].
- For coexistence, `waba_id` is the **converted Messaging account** ID, the same numeric ID as before. The WhatsApp account (WAAC) ID is **not** returned [OBA][AME].
- `response.authResponse.code` has a **5-minute TTL** [IMPL].
- Graph API version: IMPL says "Set this to the latest API version: **v27.0**" [IMPL].

### 2.4 Post-signup steps (in this order) [OBA][TP]
1. Webhook fields must already be subscribed in App Dashboard → WhatsApp → Configuration (see §2.5).
2. Exchange the code server-side: `GET https://graph.facebook.com/<ver>/oauth/access_token?client_id&client_secret&code`, which returns `access_token` (bearer) [TP].
3. `POST /<ver>/<WABA_ID>/subscribed_apps` with the business token, which returns `{"success": true}` [TP].
4. **Skip phone number registration (`/register`).** The number is already registered for coexistence [OBA][OV].
5. Optional check: `GET /<ver>/<PHONE_NUMBER_ID>?fields=is_on_biz_app,platform_type`. Expected: `is_on_biz_app: true`, `platform_type: "CLOUD_API"` [OBA].
6. Contacts sync: `POST /<ver>/<PHONE_NUMBER_ID>/smb_app_data` with `{"messaging_product":"whatsapp","sync_type":"smb_app_state_sync"}`, which returns `request_id`. **Can be called once** [OBA].
7. History sync: same endpoint with `"sync_type":"history"`, **once**. Acceptance does not mean the business agreed to share [OBA].
8. **Both syncs must be done within 24 hours of onboarding**, otherwise the customer must be offboarded and onboard again [OBA].
- The customer must add a **payment method** to their Messaging account before API messaging [OV][TP].

### 2.5 Webhook fields to subscribe [OBA]
`messages`, `account_update`, `history`, `smb_app_state_sync`, `smb_message_echoes` (plus any standard partner fields).

- **account_update**
  - `PARTNER_REMOVED` (customer disconnected in the app, or by the system) with `disconnection_info.reason`. Reasons: `ACCOUNT_DISCONNECTED`, `BUSINESS_DOWNGRADE`, `CHANGE_NUMBER`, `COMPANION_INACTIVITY` (~30 days), `PRIMARY_INACTIVITY` (~14 days), `USER_RE_REGISTERED`. `initiated_by` is `USER` or `SYSTEM`.
  - `ACCOUNT_OFFBOARDED` (device change, re-registration or offboarding).
  - `ACCOUNT_RECONNECTED` (re-onboarded with the same partner).
- **history**
  - Up to **180 days** of 1:1 messages before onboarding; groups are excluded.
  - Phases: 0 = day 0–1, 1 = day 1–90, 2 = day 90–180. Order chunks by `chunk_order`; `progress: 100` means complete.
  - Media asset IDs are present only for media sent within 14 days of onboarding.
  - Declined sharing → error code `2593109`.
  - Payloads can be large: **store first, process asynchronously**.
- **smb_app_state_sync:** contact `add` / `remove` with `full_name`, `first_name`, `phone_number`, `user_id`, etc.
- **smb_message_echoes:** messages the business sent from the WhatsApp Business app or a companion device. **They must be shown in the thread history.**
- Users may be identified by **business-scoped user IDs (BSUIDs)**, and the phone number may be omitted [OBA]. The schema therefore keys contacts by BSUID.
- Error `131060` (unsupported message) can occur; tell the business to check the WhatsApp Business app [OBA].

### 2.6 Webhook security & delivery
- Verification: `GET` with `hub.mode=subscribe`, `hub.verify_token` (compare with the configured token), respond with `hub.challenge` [GWH].
- Payloads are signed: `X-Hub-Signature-256: sha256=<sig>`, a SHA256 signature generated from the payload with the **App Secret** [GWH]. Helixa implements HMAC-SHA256 on the raw body. The term "HMAC" is our reading; the page describes the method without using the word.
- HTTPS with a valid certificate is required; self-signed certificates are rejected [GWH]. mTLS is optional, using Meta's CA `meta-outbound-api-ca-2025-12.pem` [GWH].
- Non-200 responses are retried "with decreasing frequency until the request succeeds, for up to 7 days", and duplicates are possible [WH]. Payloads can be up to **3 MB** [WH]. Some webhooks require the app to be in **Live** mode [WH].

### 2.7 Coexistence limitations [OBA]
- **Throughput is fixed at 20 messages per second** per coexistence number.
- Group chats are not supported or synced. Disappearing messages, view-once and live location are off for 1:1 chats. Broadcast lists are disabled (existing ones become read-only).
- Not available via Cloud API: voice/video calls; catalog, orders and status; greeting, away messages, quick replies and labels; business profile; Channels.
- Message edit and revoke are supported.
- Up to 4 companion devices; all are unlinked at onboarding and can be re-linked, except WhatsApp for Windows and WearOS, which are unsupported.
- If the primary device is inactive for about 14 days, a `PARTNER_REMOVED` / `PRIMARY_INACTIVITY` disconnect follows. **Helixa must warn tenants about this.**

### 2.8 Pricing [OBA][OV]
- Messages sent from the WhatsApp Business app remain **free**. Messages sent via Cloud API are charged at **Cloud API rates**.
- App messages do not open or affect Cloud API 24-hour customer service windows.
- As a Tech Provider, the **business customer pays Meta directly** through the payment method on their Messaging account. Helixa's default `meta_billing_mode` is therefore `tenant_direct`. An operator-paid credit line would require Solution Partner status, so that mode stays disabled.

### 2.9 Account model evolution [AME]
- Phase 1 (H2 2026): coexistence converts the WABA into a backward-compatible **Messaging account**, and `waba_id` refers to it.
- Phase 2 (H1 2027): `primary_waac_ids` appears in v5 session info.
- Phase 3 (H1 2028): `messaging_account_id` becomes mandatory, and phone-number-path APIs move to WAAC IDs.
- Design response: nullable `waac_id` column; all Graph calls isolated in `packages/meta`.

### 2.10 Re-verification for the Phase 3 build (2026-12-04)
Re-read before coding the integration ([OBA], [VER], [WH], [TP]). Changes and details that affect the code:
- **v5 session info:** the coexistence success event carries `data.messaging_account_ids` (an array) instead of `waba_id`, plus `phone_number_id`, `business_id` and `is_on_biz_app`. The launcher accepts both shapes. The plain `FINISH` event means the number did **not** onboard through the Business App, so Helixa rejects it with guidance.
- **Business-scoped user IDs (BSUIDs):** `contacts[].user_id`, `messages[].from_user_id`, `statuses[].recipient_user_id` and echo `to_user_id`. The phone number (`wa_id` / `from`) may be missing, so contacts are keyed by BSUID first and phone second.
- **History declined:** error 2593109 arrives in `history` without the usual entry wrapper; it is recorded as `declined`, not as a failure.
- **`smb_app_data`:** one call per sync type, within 24 hours of onboarding. Calls are not retried after a definite success; a missed deadline moves the connection to `action_required` with `SYNC_DEADLINE_MISSED`.
- **`account_update`:** `ACCOUNT_OFFBOARDED` and `ACCOUNT_RECONNECTED` values carry only `event`; the account ID comes from `entry.id`.
- The browser-reported IDs are never trusted: the worker checks the exchanged token can see the reported phone number (`listPhoneNumberIds`) before anything is stored as connected.

## 3. Unverified / open questions
| # | Question | Why it matters | Plan |
|---|---|---|---|
| Q1 | **Is Sri Lanka (+94) eligible for coexistence?** No official Meta page lists supported or excluded countries (OBA and PN checked). Third-party blogs disagree and are not authoritative. | Core market | Confirm with a real Sri Lankan test number once the app is set up; open a Meta support/Direct Support ticket; UI handles `unsupported` with Meta's error text |
| Q2 | Lifetime of the business token from the code exchange | Reconnection and alerting | TOK says system user tokens are "long-lived" with an expiration preference; an IMPL template name mentions "60 Expiration Token". Store `expires_at` when known, call `debug_token` on a schedule, and treat error 190 as `permission_issue` |
| Q3 | Webhook retry window: 7 days [WH] vs 36 hours [GWH] | Idempotency window | Dedupe keys kept at least 7 days |
| Q4 | Exact v5 session-info message payload | Parsing | Validate with Zod during a live signup; log unknown shapes (redacted) |
| Q5 | Whether `smb_message_echoes` covers every companion device type | Handover accuracy | Test live |
| Q6 | Number age or usage rules (some BSPs mention "used for 7+ days") | Customer guidance | Not on Meta pages; do not enforce; surface Meta's errors |
| Q7 | App Review screencast requirements for the coexistence flow | Launch timeline | Follow App Review instructions at submission time |
| Q8 | Can the API send to a contact known only by BSUID (no phone number)? | Replies to privacy-mode users | Not attempted until Meta documents it; such sends fail with a clear `NO_PHONE` error |

## 4. Manual checklist — Meta accounts & production readiness
- [ ] Meta Business portfolio for the Helixa AI operator business created
- [ ] **Business Verification** completed (legal documents, domain, phone)
- [ ] Meta developer app created (type: Business) with the WhatsApp product added
- [ ] Separate apps or configurations for development, staging and production
- [ ] **Tech Provider** terms accepted and onboarding completed [TP]
- [ ] Facebook Login for Business configuration created for WhatsApp Embedded Signup; `config_id` recorded
- [ ] Allowed domains + Valid OAuth redirect URIs set for each environment's domain
- [ ] Webhook callback URL (HTTPS, valid certificate) + verify token configured; fields subscribed: `messages`, `account_update`, `history`, `smb_app_state_sync`, `smb_message_echoes`
- [ ] Privacy policy URL, terms URL, app icon and data deletion instructions published
- [ ] **App Review**: Advanced Access for `whatsapp_business_management` and `whatsapp_business_messaging` (with screencast)
- [ ] **Access Verification** completed (raises the onboarding cap to 200 a week)
- [ ] App switched to **Live** mode
- [ ] End-to-end test with a real WhatsApp Business App number (≥ 2.24.17), ideally +94
- [ ] Tenant-facing guidance written: payment method on the Messaging account, keep the primary phone active (14-day rule), what syncs and what doesn't
