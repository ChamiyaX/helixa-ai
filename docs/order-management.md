# Order management (OMS)

Status on 2026-12-08: **parts 1 to 11 are built and tested**. Part 11: search, category filter and product pages on the public store (section 16). Part 10: correcting an order's customer, delivery and discount before it is sent (section 15). Part 9: changing an order's items before it is sent (section 14). Part 8: returns and refunds recorded by staff (section 13). Part 7: the public store, guest checkout and order tracking (section 12). Part 1: catalog, stock, customers, delivery areas, the central order service, manual orders in the dashboard, cash-on-delivery payments, owner notifications for orders. Part 6: order updates to the customer on WhatsApp (section 11). Part 5: sales invoices as PDF (section 10). Part 4: customers screen and sales report (section 9). Part 3: product pictures and the store details screen (section 8). Part 2: orders taken by the WhatsApp assistant (section 7), tested with a scripted model only; its quality with the real model has not been measured. The parts listed under "Not built yet" do not exist; nothing in the product pretends they do.

Source specification: "Helixa AI OMS — final technical architecture". This document records what was found in the repository first, how the specification was adapted to it, what exists, and how to deploy and roll back.

## 1. What was already there (inspection)

| Area                 | Found                                                                                                                                           | Consequence                                                                                                         |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Tenancy              | `tenants`, `tenant_memberships`, roles owner/admin/supervisor/agent/viewer, `app.has_role`, `app.is_member`, `app.is_tenant_active`, RLS on all | The specification's `business_id` is `tenant_id`. No new tenancy model.                                             |
| Platform billing     | Tables `billing_invoices` and `payment_events` (Helixa's own subscription invoices)                                                             | Shop tables use other names: `order_payments` now; `sales_invoices` when invoices are built.                        |
| WhatsApp contacts    | `contacts` (per-tenant WhatsApp identities with consent and opt-out state)                                                                      | A separate `customers` table, optionally linked to a contact, so website/manual customers never affect inbox rules. |
| Owner notifications  | `app.owner_notify` already accepted `order_created` / `order_status`; `formatOrderNotification` existed and was tested; nothing emitted them    | Reused as is. No second notification path, no second WhatsApp session.                                              |
| Jobs                 | BullMQ worker, minute sweeper that enqueues queued notifications                                                                                | Order notifications ride the existing sweeper. No new queue.                                                        |
| Storage              | Private buckets `knowledge`, `exports`                                                                                                          | One new public bucket `product-images` (catalog pictures are public by nature).                                     |
| PDF                  | `pdf-lib` in `apps/web/src/lib/invoice-pdf.ts` (platform invoices)                                                                              | To be reused for sales invoices.                                                                                    |
| Service layer        | Business rules live in Postgres functions (SECURITY DEFINER, `search_path = ''`), called by server actions and the worker                       | The "central order service" is a Postgres function, callable identically from the dashboard, the store and the AI.  |
| Domain               | The app runs on the workspace domain (`/t/<slug>`); `helixa.ai` is not used anywhere                                                            | The public store will be `/store/<slug>` on the existing app domain.                                                |

## 2. Decisions

- **One order service.** `app.place_order` creates every order. `public.create_manual_order` (dashboard) is a thin, role-checked wrapper. The website checkout and the WhatsApp assistant will be two more thin wrappers around the same function. There is one `orders` table.
- **Nothing from the caller is trusted.** Callers send product IDs, option IDs and quantities. Prices, delivery fee, discount limits, totals, order number and stock are computed in the database from the workspace's own rows. A price sent by a browser or a model is ignored (tested).
- **Stock policy.** `available = on_hand − reserved`.
  - order created → reserve (`reserved += qty`);
  - cancelled → release (`reserved −= qty`);
  - shipped (or delivered straight from "ready to ship", e.g. pickup) → deduct once (`on_hand −= qty`, `reserved −= qty`).
  - `orders.stock_state` (`none | reserved | fulfilled | released`) makes each step happen at most once. Every change is a row in `inventory_movements`.
  - Reservations do not expire by time: there is no unpaid online checkout yet. When online payment is added, a pending online order must release after a timeout; that job is not written.
- **Concurrency.** `place_order` locks the workspace's `stores` row (serialises order numbering and makes a repeated idempotency key wait, then return the first order), then locks each stock row in a fixed order. `check (reserved <= on_hand)` is the last line of defence. Tested with simultaneous real sessions.
- **Idempotency.** `unique (tenant_id, idempotency_key)`; the dashboard form carries a key generated when the page is rendered.
- **Status steps** (`app.order_transition_allowed`, mirrored by `NEXT_ORDER_STATUSES` in `@helixa/core/commerce`):
  `pending → confirmed | cancelled`; `confirmed → processing | ready_to_ship | cancelled`; `processing → ready_to_ship | cancelled`; `ready_to_ship → shipped | delivered | cancelled`; `shipped → delivered`. `delivered` and `cancelled` are final. Cancelling needs a reason. Every step is a row in `order_status_history`.
- **Payment is separate from status.** `payment_status` (`pending | paid | failed | partially_refunded | refunded`) changes only when money is recorded (`record_order_payment`: cash on delivery, bank transfer, other). A delivered order can be unpaid.
- **Online payments are off.** `stores.online_payment_enabled` cannot be switched on (`HX053`) and `place_order` refuses `online`. No gateway is integrated and none is simulated.
- **Snapshots.** Orders keep the customer, address, delivery area and fee, and each line keeps the product name, option, SKU and unit price as they were.
- **Roles.** `commerce.manage` (owner, admin): products, stock, delivery areas, store settings. `orders.manage` (owner, admin, supervisor, agent): create and progress orders, record payments. Viewers read only. Enforced in SQL (`app.commerce_require`) and mirrored in `packages/core/src/rbac.ts`.

## 3. What exists

### Database (`supabase/migrations/20261216100000_commerce_foundation.sql`)

Tables (all with `tenant_id … on delete cascade`, RLS: members select, worker select for its tenant, no direct writes):
`stores`, `product_categories`, `products`, `product_variants`, `product_images`, `inventory`, `inventory_movements`, `customers`, `customer_addresses`, `delivery_zones`, `orders`, `order_items`, `order_status_history`, `order_payments`.

Composite foreign keys `(tenant_id, id)` make a cross-workspace reference impossible even for a faulty function.

RPCs (authenticated): `save_store_settings`, `save_product_category`, `delete_product_category`, `save_product`, `save_product_variant`, `add_product_image`, `remove_product_image`, `adjust_stock`, `save_delivery_zone`, `delete_delivery_zone`, `create_manual_order`, `set_order_status`, `set_order_internal_note`, `record_order_payment`, `save_owner_order_notification_settings`.

Internal: `app.place_order`, `app.change_order_status`, `app.order_stock`, `app.order_transition_allowed`, `app.commerce_require`, `app.ensure_store`, `app.can_manage_product_image`, `app.money`.

Storage: bucket `product-images` (public read, 5 MB, JPEG/PNG/WebP). Upload and delete only by an owner/admin of the workspace named in the path `<tenant>/<product>/<uuid>.<ext>`.

Error codes: `HX050`–`HX059` (`packages/core/src/errors.ts`).

### Dashboard

- **Products** (`/t/<slug>/products`, `/new`, `/<id>`): list with available/reserved and low-stock badges, categories, product form, options (variants) with their own price, stock changes with a reason, stock history.
- **Orders** (`/t/<slug>/orders`, `/new`, `/<id>`, `/delivery`): list with status filter, manual order form (estimate shown, final figures from the database), order page (items, totals, customer, delivery, next step, payments, history), delivery areas.
- **Settings → Personal WhatsApp notifications**: the two order switches now work.

### Worker

`apps/worker/src/baileys/notify.ts` builds the order message from the order's own rows (number, items, totals, payment, address when the owner allowed customer details). No new job type, queue or session. Delivery happens on the sweeper's next run (up to about a minute).

### Tests

- `supabase/tests/database/14_commerce.test.sql`: roles, isolation, totals, stock reserve/release/deduct, idempotency, transitions, payments, snapshots, cascade delete.
- `apps/web/tests/integration/commerce.test.ts`: 12 simultaneous orders for 5 items (exactly 5 succeed), the same request 6 times (one order), ship and cancel at once (stock moves once), cross-workspace access.
- `apps/web/tests/e2e/commerce.spec.ts`: the dashboard flow and role limits in a browser.
- `apps/worker/tests/notifications.test.ts`: order notification content, opt-in, idempotency.
- `packages/core/src/commerce.test.ts`, `core.test.ts`.

## 4. Not built yet

| Part of the specification                                    | State                                                                                                                         |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| Tax on orders and invoices; sending an invoice by WhatsApp | Not started. `orders.tax_total` is always 0 and invoices say they are not tax invoices. The assistant's `get_invoice` / `send_invoice` are not built. |
| Online payment gateway and webhooks, refunds through a provider               | Not started. The interface (`createPayment`, `verifyPayment`, `handleWebhook`, `refundPayment`, `getPaymentStatus`) is not written; `order_payments.provider` / `provider_reference` are reserved for it. |
| Order updates for orders entered by staff or placed on a website; updates outside the 24-hour window (templates) | Not started. Only orders placed in a WhatsApp conversation are messaged, and only inside the window (section 11). |
| Exchanges as one step, moving an order to another customer, changing a customer's phone number, deleting a customer | Not started. Items (section 14) and details (section 15) can be changed before shipping; returns and refunds are recorded (section 13). |
| Custom store domains                                         | Out of scope for now (as in the specification).                                                                               |

## 5. Deploying part 1

No new environment variables. No new containers. No Redis or queue changes.

1. Database (by the project owner): `npx supabase db push --remote`. This applies `20261216100000_commerce_foundation.sql` (and any earlier migration not yet applied). It only adds objects; no existing table is altered.
2. VPS: `git pull`, rebuild the **web** and **worker** images, update the tags in `deploy/stack.env`, `docker compose -f docker-compose.prod.yml --env-file stack.env --profile baileys up -d`. The worker image changed only in the notification sender.
3. Check: Products and Orders appear in the sidebar; add a product, add stock, create an order, cancel it and see the stock return.

Order: migrate first, then deploy. The new pages query the new tables; the old images do not touch them, so the migration is safe to apply before the images are replaced.

## 6. Rolling back

- Application: redeploy the previous image tags (see `docs/runbooks/rollback.md`). The old code ignores the new tables.
- Database: normally leave the migration in place (unused tables are harmless). To remove it completely, and **lose all products, stock and orders**, drop in this order: the 15 RPCs, the `app.*` functions listed above, the storage policies `product_images_upload` / `product_images_remove`, then the tables (`order_payments`, `order_status_history`, `order_items`, `orders`, `delivery_zones`, `customer_addresses`, `customers`, `inventory_movements`, `inventory`, `product_images`, `product_variants`, `products`, `product_categories`, `stores`), then empty and delete the `product-images` bucket. Export first if any real order exists.

## 7. Part 2: orders on WhatsApp

On by default since `20261227100000_store_settings_default_on.sql` (an existing store was switched on only where nobody had ever saved the setting). An owner or admin switches it under **Orders → Orders on WhatsApp** (`stores.assistant_orders_enabled`). It also needs cash on delivery to be on and the AI assistant to be replying in that conversation. It works the same on the Meta Cloud API and on Baileys, because it lives in the shared reply path; no connection code changed.

### Adaptation of the specification

The specification describes tools the model calls in a loop. The existing reply engine makes **one** model call with a strict structured output and then checks the answer against cited passages. Adding a tool loop would have meant a second engine. The smallest safe adaptation:

| Specification tool                                      | How it is done                                                                                                                      |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `search_products`, `get_product_details`, `check_stock` | The worker reads the live catalog (up to 60 products, ranked by the customer's words) and gives it to the model as citable passages. |
| `get_delivery_options`                                  | Delivery areas and fees are passages too.                                                                                           |
| `calculate_order_total`                                 | The model returns `order.intent = "quote"` with product/option IDs and quantities. `app.assistant_quote` computes everything.      |
| `create_order`                                          | `order.intent = "place"`. `app.assistant_place` calls `app.place_order` with the stored draft.                                    |
| `get_order_status`                                      | `order.intent = "status"`. `app.assistant_orders` returns only orders of this conversation's contact.                             |
| `request_order_cancellation`                            | `order.intent = "cancel"`. `app.assistant_cancel`: a pending order is cancelled; anything further goes to a person.               |
| `get_invoice`, `send_invoice`                           | Not available (no sales invoices yet).                                                                                              |

### Rules that hold regardless of what the model writes

- The model supplies only IDs, quantities, the delivery area, and the customer's name, address and note. Prices, fees, totals, stock and statuses come from the database.
- For every order step the customer's message is **written by the system** from the database result (English, Sinhala, Singlish templates in `packages/ai/src/orders.ts`). The model's own text is discarded for that turn, so it cannot announce an order that was not created or a total that was not computed.
- An order is created only from the stored draft (`order_drafts`, one per conversation, expires after 2 hours), only after the summary was sent, and only if the customer has written since. If a price, fee or stock changed in between, nothing is created and a new summary is sent.
- Idempotency key `wa:<draft_id>`: a retried job cannot create a second order.
- The order step and the outgoing message are one transaction. If a person took the conversation over meanwhile, both are rolled back.
- The phone number is the contact's WhatsApp number, never one typed into the chat.
- A customer can see and cancel only their own orders.
- Anything the functions cannot resolve (unknown product ID, order already confirmed, repeated failure) hands the conversation to the team.
- Catalog and delivery text is treated like knowledge-base text: passages that look like instructions are dropped before the model sees them.

### Objects

Migration `supabase/migrations/20261217100000_commerce_assistant.sql`: column `stores.assistant_orders_enabled`; table `order_drafts` (RLS, select only); `public.set_assistant_orders` (owner/admin, audited); `app.quote_order`; worker-only `app.assistant_conversation`, `app.assistant_quote`, `app.assistant_place`, `app.assistant_customer_orders`, `app.assistant_orders`, `app.assistant_cancel`. It also relaxes `app.place_order` in the part 1 migration: a WhatsApp order with a contact no longer needs a typed phone number.

Code: `packages/ai/src/orders.ts` (new), `prompt.ts`, `reply.ts`; `apps/worker/src/processors/ai-reply.ts`; `apps/web/src/app/t/[slug]/orders/{actions.ts,forms.tsx,page.tsx}`.

Usage records keep outcome `sent` or `handover`; the step is visible in the flags (`order_quote`, `order_placed`, `order_requote`, `order_status`, `order_cancelled`, `…_problem`, `…_handover`). An order reply counts as one AI reply like any other.

### Tests

- `supabase/tests/database/15_commerce_assistant.test.sql` (55): quoting, drafts, confirmation rule, changed prices, stock, own-orders-only, cancellation, grants.
- `packages/ai/src/orders.test.ts`: request validation, passages, message templates, engine behaviour.
- `apps/worker/tests/orders.test.ts` (11): whole conversations against the real database with a **scripted** model.

### Limits

- Not tested with the real model (no API key in the development environment). How reliably it picks the right product, asks for missing details and recognises a confirmation must be watched on a test workspace before relying on it.
- The dashboard test console does not take orders.
- Catalogs above 60 active products are narrowed by word overlap with the customer's message; a product described in very different words may be missed.
- Cash on delivery only.

### Deploying part 2

No new environment variables, containers or queues. `npx supabase db push --remote` (applies `20261217100000` after `20261216100000`), then rebuild and redeploy **web and worker** as in section 5. Until the switch is turned on in a workspace, replies behave exactly as before.

### Rolling back part 2

Turn the switch off (immediate, per workspace), or redeploy the previous worker image. To remove the objects: drop the six `app.assistant_*` functions, `app.quote_order`, `public.set_assistant_orders`, table `order_drafts`, column `stores.assistant_orders_enabled`. Orders already placed stay.

## 8. Part 3: product pictures and store details

Both had their database side since part 1 and no screen.

- **Pictures** (product page → Pictures): up to 8 per product, JPEG/PNG/WebP, 5 MB each. The type is read from the file's first bytes, not its name. Upload and delete go through the signed-in user's session, so the storage policies (owner/admin, own workspace's folder, existing product) decide. Removing a picture deletes the row and the file. The bucket is public: anyone with a picture's link can open it, which the screen says.
- **Store details** (`/t/<slug>/orders/settings`, owner/admin): business name, description, contact phone and email, currency (a label; nothing is converted), order number prefix, cash on delivery on/off. The store address and "published" were added to this screen in part 7 (section 12).
- The assistant does not send pictures to customers; they are shown in the dashboard and on the public store (section 12).

Migration `supabase/migrations/20261218100000_store_settings.sql`:

- `public.save_store_settings` is replaced: the store address, "published" and cash on delivery are kept when the caller leaves them out (before, a save without them reset them), and lengths, currency and prefix are checked with a clear error.
- Storage policy `product_images_read` (select for managers of that workspace's folder): the Storage API reads an object before deleting it.

Other changes: `apps/web/src/lib/csp.ts` allows images from the Supabase origin (`img-src`), which is where the bucket is served from. `packages/core/src/commerce.ts` gains `storeSettingsSchema` and `STORE_CURRENCIES`.

Tests: `supabase/tests/database/16_store_settings.test.sql` (16), three more browser tests in `apps/web/tests/e2e/commerce.spec.ts` (upload, a fake picture refused, the picture loads, removal deletes the file; store details; the WhatsApp orders switch; an agent is kept out).

Deploying: `npx supabase db push --remote`, then rebuild and redeploy **web** only (the worker did not change in part 3). No new environment variables. Rolling back: redeploy the previous web image; the migration can stay. To undo it, drop policy `product_images_read` and re-create `save_store_settings` from the part 1 migration.

## 9. Part 4: customers and sales report

- **Customers** (`/t/<slug>/customers`, in the sidebar): everyone who has an order, with order count, total and last order; search by name, phone or email. The customer page shows details, saved addresses, their orders and a link to the WhatsApp conversation when an order came from one. Staff who manage orders can correct the name and email and keep notes; the phone number is not editable (it identifies the customer). Orders already placed keep the name they had. All members can read; viewers cannot edit.
- **Sales report** (`/t/<slug>/orders/reports`, last 7 / 30 / 90 days): orders, sales, collected, still to collect, average order, cancelled orders, by day, best-selling products (top 10), where orders came from, and counts by status.

Definitions (also stated on the screen):

- An order is counted on the day it was **placed**, in the workspace's time zone.
- **Sales** = totals of orders that were not cancelled, paid or not; includes delivery fees, after discounts.
- **Collected** = payments recorded on those orders. **Still to collect** = the rest.
- Only orders in the store's current currency are added up; orders in another currency are counted separately and mentioned, never converted.
- **No profit figure.** The item cost is not saved with the order line, so any profit number would be a guess.

Migration `supabase/migrations/20261219100000_commerce_reports.sql`: `public.customer_list`, `public.save_customer` (audited), `public.sales_report`. No table changes. Each function checks membership of the workspace it is asked about and reads only that workspace's rows.

Code: `apps/web/src/app/t/[slug]/customers/` (new), `orders/reports/page.tsx` (new), links from the orders list and the order page, `nav.tsx`, `customerSchema` in `packages/core/src/commerce.ts`.

Tests: `supabase/tests/database/17_commerce_reports.test.sql` (figures, cancelled orders, date range, other currency, search, roles, isolation), two browser tests in `apps/web/tests/e2e/commerce.spec.ts`.

Limits: the lists stop at 200 customers / 100 orders per customer with no paging; no export to a file; no custom date range on the screen (the function accepts any range up to a year); a customer cannot be deleted or merged from the dashboard.

Deploying: `npx supabase db push --remote`, then rebuild and redeploy **web** only. No new environment variables. Rolling back: redeploy the previous web image; to remove the database side, drop the three functions.

## 10. Part 5: sales invoices

- On an order's page, staff who manage orders press **Create invoice**. The order gets the workspace's next number (`INV-00001`, …) and a **Download PDF** link that every member who can see the order can use.
- One invoice per order. Asking again returns the same number. A cancelled order cannot be invoiced; an order cancelled after its invoice keeps it, and the PDF then says "ORDER CANCELLED" with nothing payable.
- The invoice row stores the number, date, who created it and the **seller's name and contact at that moment**. Customer, address, items and prices come from the order, whose rows are already snapshots. Paid and balance are read from the order when the PDF is produced, so a later cash-on-delivery payment shows up.
- The PDF is built on request (`pdf-lib`, as for platform invoices) and not stored.

What it is not:

- **Not a tax invoice.** No tax is calculated anywhere; the PDF says so in its footer and the screen says so next to the button. Nothing in the product describes the document as legally compliant. A business that must issue tax invoices needs its own.
- **Not sent to the customer.** The owner downloads it and sends it themselves. Sending by WhatsApp and the assistant's `get_invoice` / `send_invoice` are not built.
- **Latin text only.** The standard PDF fonts cannot print Sinhala or Tamil; such text appears as question marks, and the order page warns when an order contains it. Proper support needs an embedded font and text shaping, which `pdf-lib` does not do.
- No credit notes, no editing or voiding, no custom prefix on a screen (`stores.invoice_prefix` exists, default `INV`), no logo.

Migration `supabase/migrations/20261220100000_sales_invoices.sql`: columns `stores.invoice_prefix`, `stores.next_invoice_no`; table `sales_invoices` (RLS: members and the worker select, no direct writes; `unique (order_id)`, `unique (tenant_id, invoice_number)`); `public.issue_order_invoice` (owner/admin/supervisor/agent, audited, numbering serialised on the store row).

Code: `apps/web/src/lib/sales-invoice-pdf.ts` (new), `apps/web/src/app/t/[slug]/orders/[orderId]/invoice/route.ts` (new; 404 unless signed in, a member, and the invoice exists), the Invoice card on the order page, `issueInvoiceAction`.

Tests: `supabase/tests/database/18_sales_invoices.test.sql` (roles, numbering, once per order, cancelled orders, seller snapshot, no direct writes, isolation), `apps/web/src/lib/sales-invoice-pdf.test.ts` (layout, many items over several pages, unprintable text, file name), one browser test (create, download, not available before creation or when signed out).

Deploying: `npx supabase db push --remote`, then rebuild and redeploy **web** only. No new environment variables. Rolling back: redeploy the previous web image. To remove the database side (this **loses issued invoice numbers**): drop `public.issue_order_invoice`, table `sales_invoices`, and the two `stores` columns.

## 11. Part 6: order updates to the customer

On by default since `20261227100000_store_settings_default_on.sql` (an existing store was switched on only where nobody had ever saved the setting). An owner or admin switches it under **Orders → Orders on WhatsApp → Tell customers when their order moves on** (`stores.customer_order_messages_enabled`).

When staff move an order to **confirmed, shipped, delivered or cancelled**, and the order was **placed in a WhatsApp conversation**, the customer gets one short fixed message in that conversation ("Your order *ORD-00012* is on its way."), in the language the assistant last used with them, else the workspace default.

Rules, all checked in the database at the moment of sending (`app.claim_order_message`):

- only inside the 24 hours after the customer's last message; no template is used to get around a closed window;
- never to a contact who opted out;
- only while the connection is connected and the workspace's service is active;
- over a Baileys connection only when its owner has switched automation on (the existing rule for automated texts);
- only if the order is still at that step (confirm and ship in one go → only "on its way" is sent);
- at most once per order and step (`unique (order_id, status)`), and not later than an hour after the step.

A message that fails a rule is **skipped for good**, with the reason kept and shown in the order's history ("customer not told: more than 24 hours since their last message"). A step the customer took themselves (cancelling through the assistant) is not announced back. "Ready to ship" and "processing" are not announced.

The wording is fixed in `packages/ai/src/orders.ts` (English, Sinhala, Singlish) and contains the order number only: no price, no delivery time, no cancellation reason. The model is not involved.

How it runs: a trigger on `order_status_history` queues a row in `order_customer_messages`; the worker's existing minute sweeper turns queued rows into `order.customer_message` jobs (automation queue); the job creates an ordinary pending row in `public.messages` (`purpose = 'order_update'`), which the existing sender delivers on either provider. No new queue, container, session or environment variable. Expect up to about a minute's delay.

Not covered:

- orders entered by staff, even if the customer also has a WhatsApp chat;
- anything after the 24-hour window (would need an approved template and consent);
- the dashboard says the update was *added to the chat*; whether WhatsApp delivered it is shown in the Inbox like any other message;
- Baileys: the rule is tested in the database only; no message was sent through a real Baileys session in testing. Baileys remains an unofficial connection with a risk of the number being restricted, and this feature adds automated messages to it only when the owner has already switched automation on.

Migration `supabase/migrations/20261221100000_order_customer_messages.sql`: column `stores.customer_order_messages_enabled`; `messages.purpose` gains `order_update`; table `order_customer_messages` (RLS: members and the worker select, no direct writes); `public.set_customer_order_messages` (owner/admin, audited); trigger function `app.queue_order_customer_message`; worker-only `app.order_messages_due`, `app.claim_order_message`.

Code: `apps/worker/src/processors/order-message.ts` (new), `sweep.ts`, `main.ts`; `packages/jobs/src/index.ts` (job `order.customer_message`); `formatOrderUpdate` in `packages/ai/src/orders.ts`; the switch and the history line in the dashboard.

Tests: `supabase/tests/database/19_order_customer_messages.test.sql` (every rule above, roles, isolation), `apps/worker/tests/order-messages.test.ts` (real database, mock Graph API: sent once, language, sweeper, opt-out), unit tests for the wording, one browser test for the switch.

Deploying: `npx supabase db push --remote`, then rebuild and redeploy **web and worker** (the worker must be the new image before the switch is turned on, otherwise queued updates are dropped after an hour unsent). Rolling back: turn the switch off, or redeploy the previous images (queued rows then expire unsent). To remove the database side: drop the trigger and its function, the two worker functions, `set_customer_order_messages`, table `order_customer_messages`, the column, and restore the previous `messages_purpose_check` (only possible while no message has `purpose = 'order_update'`).

## 12. Part 7: the public store

What an owner gets: on **Store details** there is now a store address and a switch "Open the store to the public". While it is on, `/store/<address>` on the app's own domain shows the workspace's active products (name, description, price, pictures, options, delivery areas) to anyone, and a visitor can put items in a cart and place a **cash-on-delivery** order without an account. After ordering they land on a tracking page with an unguessable link (`/store/<address>/order/<token>`). The order arrives in the dashboard as a "Website" order, pending, with stock reserved, and the owner is notified like for any order.

### How it is built

The web app has no service-role key, so the store goes through four database functions callable by `anon` (migration `supabase/migrations/20261222100000_public_store.sql`). They are the only access a visitor has; tables stay closed to `anon`.

| Function | Does |
| --- | --- |
| `public.store_catalog(slug)` | Store name and contact, up to 200 active products, options, delivery areas. Null unless the store is published and the workspace's service is active. |
| `public.store_quote(slug, items, zone)` | Totals for a cart, from `app.quote_order`. Prices sent by the browser are ignored. |
| `public.store_checkout(slug, customer, items, zone, address, note, key)` | Places the order through the same `app.place_order` as every other order (source `website`, COD). The same key again returns the same order. |
| `public.store_track(slug, token)` | Order number, status, items, totals, steps. Keeps working after the store is closed. |

Never returned to a visitor: cost prices, SKUs, drafts and archived products, exact stock above 20, other customers, and on the tracking page the address, phone number, email, notes and cancellation reason.

Pages: `apps/web/src/app/store/[slug]/` (`page.tsx`, `checkout/`, `order/[token]/`, `actions.ts`, `cart.ts`). The cart lives in the browser's local storage; nothing is stored on the server until checkout. A store that is not open answers 404. Every page of the app, the store included, is marked `noindex` today, so the store is reached by its link, not by search engines.

### Limits against abuse

Guest orders reserve stock, so a stranger could hold stock with fake orders. This is **bounded, not removed**:

- in the database (cannot be bypassed by calling Supabase directly): a cart is at most 20 lines of at most 20 each; one phone number can have at most 3 website orders waiting for confirmation; a store can have at most 30 website orders waiting for confirmation and takes at most 60 an hour (answer: "busy");
- in the web app: per IP address, 10 checkouts an hour and 120 price checks per 10 minutes (`packages/jobs/src/rate-limit.ts`, Redis). If Redis is unreachable this limiter lets requests through; the database limits still apply. A hidden form field catches simple bots. There is no CAPTCHA and no phone verification.
- a guest who types an existing customer's phone number cannot change that customer's saved name or email; the order shows the typed name.

Consequence for owners: check website orders regularly and cancel fake ones (cancelling releases the stock). A store with 30 unconfirmed website orders stops taking new ones until they are confirmed or cancelled.

### Not covered

- online payment (cash on delivery only; if the owner turned COD off, the store shows products but cannot take orders);
- customer accounts, order history for a shopper, editing or cancelling an order from the tracking page;
- order updates on WhatsApp for website orders (section 11 covers WhatsApp orders only), email or SMS confirmation;
- more than 200 products, custom domains, search-engine indexing (search, category filter and product pages were added in part 11, section 16);
- phone numbers are checked for format only, not that they belong to the shopper.

### Tests

`supabase/tests/database/20_public_store.test.sql` (60 checks: closed until published, what is hidden, catalog pricing, every refusal, idempotency, the three limits, saved customers untouched, tracking by token only, unpublish and suspension) and one browser test in `apps/web/tests/e2e/commerce.spec.ts` (owner publishes, a signed-out visitor orders and tracks, owner confirms, store closed again). The per-IP limiter was not exercised by a test.

### Deploying and rolling back

No new environment variables, containers, queues or storage. `npx supabase db push --remote`, then rebuild and redeploy **web** only. Nothing is public until an owner switches a store on. Rolling back: switch the store off (immediate), or redeploy the previous web image. To remove the database side: drop the four `public.store_*` functions, `app.store_items_ok` and `app.open_store`; website orders already placed stay as ordinary orders.

## 13. Part 8: returns and refunds

What staff get on an order's page:

- **Returns** (shown once the order is shipped or delivered): enter how many of each item came back, why, and whether to put them back in stock. Anyone who can manage orders (owner, admin, supervisor, agent) can record one.
- **Refund** (in the Payment card, shown when money was received): amount, how it was given back (cash, bank transfer, other) and a reason. Owners and admins only.

Both are **records of what staff did by hand**. Recording a refund does not send money anywhere; there is no payment provider. The dashboard says so next to the form.

Rules, enforced in the database:

- only an order that was sent can have returns, never more of an item than was sent, counting earlier returns (`order_items.returned_quantity`);
- "put back in stock" adds the quantity to the stock count with a `returned` movement linked to the order; items whose stock is not tracked have no movement; unticked, the count is untouched;
- a refund is never more than was received less earlier refunds; `orders.amount_paid` keeps what was received and `orders.amount_refunded` what went back;
- payment status becomes "Partly refunded" or "Refunded"; a later payment on a refunded order does not turn it back to "Paid";
- a cancelled order that had been paid can be refunded, but has nothing to return;
- a return and a refund are independent (goods can come back without money, and the other way round); a return does not change the order's status, total or invoice;
- a reason is required for both, and both are in the audit log.

Sales report: "Collected" is now what was received less what was refunded, across all orders in the period including cancelled ones (before, money received on an order that was later cancelled was left out). "Sales" is unchanged: a returned item still counts as sold, so sales are overstated by the value of returns.

Not covered: a refund through a payment provider; credit notes or changing an invoice already created (the PDF still shows the original items and total); exchanges as one step; undoing a return or refund entered by mistake (correct stock with a manual adjustment; a wrong refund cannot be reversed in the product today); telling the customer; return requests from the public store or the WhatsApp assistant.

Migration `supabase/migrations/20261223100000_order_returns.sql`: columns `orders.amount_refunded`, `order_items.returned_quantity`; tables `order_returns`, `order_return_items`, `order_refunds` (RLS: members and the worker select, no direct writes); `public.record_order_return`, `public.record_order_refund`; `public.record_order_payment` and `public.sales_report` replaced.

Code: `recordReturnAction`, `recordRefundAction` in `apps/web/src/app/t/[slug]/orders/actions.ts`; `ReturnForm`, `RefundForm` in `forms.tsx`; the order page and the report page; error messages HX060, HX061 in `packages/core/src/errors.ts`.

Tests: `supabase/tests/database/21_order_returns.test.sql` (43 checks: every rule above, roles, isolation, direct writes) and one browser test (ship, pay, return one item, stock back, refund, agent sees no refund form).

Deploying: `npx supabase db push --remote`, then rebuild and redeploy **web** only. No environment variables, containers or worker changes. Rolling back: redeploy the previous web image (the new columns default to 0 and are ignored by it). The database side can be removed only while no return or refund has been recorded: drop the two functions and three tables, restore `record_order_payment` and `sales_report` from their earlier migrations, then drop the two columns.

## 14. Part 9: changing an order's items

On an order that is **pending, confirmed or processing** and has **no invoice**, staff who can manage orders see "Change items" under the item list. On that screen they change quantities (0 takes an item off) and add products that are not on the order yet.

Rules, enforced in `public.update_order_items`:

- an item that stays keeps the price it was ordered at, even if the catalog price changed since; an item that is added takes today's catalog price; no price is ever accepted from the browser;
- stock reservations follow the change exactly (more is reserved only if it is in stock; less is released), with stock movements marked "Order changed";
- the delivery fee is worked out again from the delivery area as saved on the order (so free delivery over an amount switches on and off); the discount is kept and may not exceed the items;
- the new total may not be less than what was already received; a paid order that grows shows a balance again, and "Paid" returns if it shrinks back;
- at least one item must remain (cancel the order instead), at most 50;
- not possible once the order is ready to ship, sent or cancelled, or once an invoice was created for it (the PDF is produced from these items);
- the whole change is applied or none of it; it is recorded in the audit log with the total before and after, and the order shows "Items were changed on …".

Not covered: a history of what exactly changed (only the totals are kept); telling the customer or the owner about the change (no WhatsApp message is sent); editing by the customer from the public store or through the assistant; orders that already have an invoice.

Note for WhatsApp and website orders: the customer saw the original total when ordering. After a change the tracking page shows the new items and total, but nobody is told automatically.

Migration `supabase/migrations/20261224100000_order_item_edits.sql`: column `orders.items_edited_at`, function `public.update_order_items`.

Code: `apps/web/src/app/t/[slug]/orders/[orderId]/edit/page.tsx` (new), `EditItemsForm` in `forms.tsx`, `updateOrderItemsAction` in `actions.ts`, `sellables.ts` (the product list, now shared with the new-order screen), error messages HX062 to HX066.

Tests: `supabase/tests/database/22_order_item_edits.test.sql` (39 checks) and one browser test (increase, add, remove, stock after each, locked once ready to ship, viewer has no access).

Deploying: `npx supabase db push --remote`, then rebuild and redeploy **web** only. Rolling back: redeploy the previous web image; to remove the database side drop `public.update_order_items` and the column.

## 15. Part 10: correcting an order's details

On an order that is **pending, confirmed or processing** and has **no invoice**, staff who can manage orders see "Change customer, delivery or discount". The screen shows the order's current name, phone, delivery area, address, delivery instructions, customer note and discount, and saves them as a whole.

Rules, enforced in `public.update_order_details`:

- name, phone and address are corrected **on the order only**. The saved customer record keeps its own name and phone, and the order stays under the customer it was placed under (so a corrected phone number does not move the order to another customer or create one);
- an order that had a phone number must keep one; phone numbers are stored in full international form;
- leaving the delivery area as it is keeps the fee as it was when the order was placed; choosing a different area takes that area's fee and free-delivery rule as they are today; home delivery needs an address, pickup does not;
- staff may set or remove a discount on any order, including WhatsApp and website orders (the assistant and the public store still cannot give one); it may not exceed the items;
- the new total may not be less than what was already received; a paid order that becomes dearer shows a balance again;
- not possible once the order is ready to ship, sent or cancelled, or has an invoice;
- recorded in the audit log with the total before and after; the order shows "Details were changed on …".

Not covered: moving the order to a different customer; correcting the saved customer's phone number; a field-by-field history of what changed; telling the customer (for WhatsApp and website orders the customer saw the original total; the tracking page shows the new one but nobody is told automatically); the customer's email on the order.

Migration `supabase/migrations/20261225100000_order_detail_edits.sql`: column `orders.details_edited_at`, function `public.update_order_details`.

Code: `apps/web/src/app/t/[slug]/orders/[orderId]/details/page.tsx` (new), `EditDetailsForm` in `forms.tsx`, `updateOrderDetailsAction` in `actions.ts`, `orderDetailsSchema` in `packages/core/src/commerce.ts`, error messages HX067 to HX069.

Tests: `supabase/tests/database/23_order_detail_edits.test.sql` (32 checks) and one browser test (correct name, phone, address and discount; saved customer unchanged; locked once ready to ship).

Deploying: `npx supabase db push --remote`, then rebuild and redeploy **web** only. Rolling back: redeploy the previous web image; to remove the database side drop `public.update_order_details` and the column.

## 16. Part 11: search and product pages on the public store

- **Search and category filter** on `/store/<address>`: a search box and, when the shop uses categories, a category list. Every word typed must appear in the product's name, description, category or an option name. It is a plain link (`?q=…&category=…`), so a filtered view can be shared and works without JavaScript. Shown only when the store has more than one product.
- **Product page** `/store/<address>/p/<product id>`: all pictures, the full description, price, options and "Add to cart". Product names and pictures on the store page link to it. A product that is not for sale, or a store that is closed, answers 404.

No database change: both read the same `public.store_catalog` result as the store page (up to 200 products), and filtering happens on the server in the web app. Nothing new is exposed to visitors.

Limits: search is a simple "contains" match (no spelling correction, no ranking, Sinhala and Tamil text matches only as typed); with more than 200 active products the ones beyond 200 are neither listed nor searchable; no sorting, price filter or paging; product pages are `noindex` like the rest of the app.

Code: `filterProducts`, `catalogCategories` in `apps/web/src/app/store/[slug]/shared.ts`; the search form in `page.tsx`; `p/[productId]/page.tsx` (new); `BuyBox` in `storefront.tsx` (shared by the card and the product page).

Tests: `apps/web/src/app/store/[slug]/shared.test.ts` (unit: words, case, category, special characters) and one browser test (search by a word in the description, no match, product page, add to cart from it, 404 for an unknown product and after the store is closed).

Deploying: rebuild and redeploy **web** only; no migration. Rolling back: redeploy the previous web image.

## 17. Part 12: product photos and clearer questions on WhatsApp

### Product photos

When a customer asks to see a product (or asks for a photo of it), the assistant's reply is followed by the product's picture, with the product's details under it. It works on the Cloud API connection and on the optional WhatsApp Web (Baileys) link.

- **Who decides what.** The model only names catalog entries (`photos: ["P3"]`, a new field of the reply schema) and only for entries whose passage says `Photo: available.`. The database picks the picture (`app.ai_attach_photo`: the product's first JPEG or PNG picture, of the worker's own workspace, product active, at most three per reply). The caption is written by the system from the live catalog (`formatProductCaption`): name, price, stock and a short description; a product with options lists each option with its price and stock. The model never writes a link, a caption or a price for a photo.
- **When nothing is sent.** No JPEG/PNG picture (WhatsApp does not carry WebP as an image), an order step in the same reply, a hand-over, or a reply the grounding guard blocks: no photo. Ids the model was not shown are ignored.
- **Storage.** An image message is an outbound message of type `image`; `body` is the caption and `messages.media` holds `{bucket, path, product_id}`, never a URL. A constraint refuses anything that is not a JPEG/PNG path inside the message's own workspace folder of the `product-images` bucket; the worker checks the same again before sending.
- **Cloud API.** `GraphClient.sendImage` sends the picture by its public storage link (`SUPABASE_URL/storage/v1/object/public/product-images/<path>`); Meta fetches it. `SUPABASE_URL` must therefore be an address Meta can reach (it is for hosted Supabase).
- **WhatsApp Web (Baileys).** The service downloads the picture itself (15 s limit, 5 MB limit, checked to be JPEG/PNG by its bytes) and sends it with the caption. This is the only non-text message that link sends, and only for the assistant's own product photos; the 24-hour, automation, opt-out and per-link limits apply to it exactly as to text. Each photo counts as one message against the per-minute and per-day caps. The unofficial link remains unofficial: nothing here makes it safe from restriction by WhatsApp.
- **Take-over.** A photo carries the reply's conversation version, so it is not sent if a person took the conversation over in the meantime (`SUPERSEDED`).
- **Inbox.** The thread shows the picture above its caption; the conversation preview starts with `[Photo]`.
- **Order of delivery.** The text and the photos are separate messages queued one after the other; WhatsApp usually shows them in that order, but this is not guaranteed.

### Asking for order details

Before, the model wrote its own question when order details were missing. In a workspace set to hand unclear questions to the team (the default), that question was never sent: the conversation went to the team and the customer heard nothing about what was wrong.

Now the model reports what is missing (`order.intent = "details"`, `order.missing` from `items`, `quantity`, `name`, `address`, `city`, `delivery`) and the system sends a fixed numbered list (`formatOrderDetailsRequest`), in the customer's language:

- everything needed, when the customer asks how to order ("To place your order, please send these details: 1. … 2. …");
- only the unclear details, with "Sorry, some of the order details are not clear. Please send these again:" in front, when something was given but cannot be used.

A quantity the model cannot read as a plain count ("10k", "a few") is to be asked about, and a quantity outside 1–999 in an order request is turned into that question instead of being guessed, capped or handed over. After two such requests in a row a person takes the conversation (so a customer is never stuck in a loop). An item id the model was never shown is still blocked and handed over.

### Code

`packages/ai/src/orders.ts` (`readPhotoRequest`, `formatProductCaption`, `formatOrderDetailsRequest`, `isOrderDetailsRequest`, rule 13 b and h), `prompt.ts` (schema), `reply.ts`, `chat.ts` (the local mock answers a photo request); `apps/worker/src/media.ts` (new), `processors/ai-reply.ts`, `processors/send.ts`, `baileys/send.ts`, `baileys/session.ts`; `packages/meta/src/graph.ts` and its mock; the inbox thread page; migration `20261228100000_ai_product_photos.sql`.

### Tests

Unit (`packages/ai/src/orders.test.ts`, `apps/worker/src/media.test.ts`, `apps/worker/src/baileys/baileys.test.ts`), database (`25_ai_product_photos.test.sql`), worker integration with the mock Graph API and a fake Baileys link (`apps/worker/tests/orders.test.ts`, `baileys.test.ts`) and one browser test (`assistant.spec.ts`: a customer asks for a photo and the inbox shows it with the details).

### Not verified

- No message was sent through the real Cloud API or a real WhatsApp Web link in development: both paths were exercised against the local mock and a fake link. Send one photo on each connection after deploying.
- How a real model follows the new rules (when it offers a photo, when it reports unclear details) was not measured; the tests use a scripted model and the local mock.
- Baileys creates the small preview of a picture only when an image library (`jimp` or `sharp`) is installed in the image; without one the picture is still sent, possibly without a blurred preview while it loads.

### Deploying and rolling back

1. Apply migration `20261228100000_ai_product_photos.sql` (additive: one nullable column, one constraint, one function).
2. Rebuild and redeploy **web**, **worker** and, if used, **baileys**. No new setting: the Baileys service reads `SUPABASE_URL` from `worker.env`, which it already loads.

Rolling back: redeploy the previous images (image messages already queued then fail in the old worker's text path or are sent as plain text captions; mark them failed first if that matters), then optionally `drop function app.ai_attach_photo(uuid, uuid, text); alter table public.messages drop constraint messages_media_image; alter table public.messages drop column media;`. Dropping the column deletes which picture each past photo message showed; the captions stay.
