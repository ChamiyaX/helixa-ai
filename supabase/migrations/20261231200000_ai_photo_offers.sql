-- Global AI Behavior, phase 3: image consent as conversation state.
--
-- When the platform's image setting is "ask first", the assistant offers a
-- product photo instead of sending it. The offer is kept here, per conversation,
-- so the NEXT customer message is read as the answer by code (yes / no in
-- Sinhala, Singlish or English), not by the model: a photo goes out only after
-- a clear yes (or an explicit request), and the same product is never offered
-- twice in a chat.
--
-- Rollback: supabase/rollbacks/20261231200000_ai_photo_offers.down.sql

create table public.conversation_photo_offers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  conversation_id uuid not null,
  -- The products offered (catalog products of this workspace), 1 to 3.
  product_ids uuid[] not null check (cardinality(product_ids) between 1 and 3),
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'declined', 'ignored', 'expired')),
  -- The reply that carried the offer.
  offer_message_id uuid references public.messages (id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  resolved_at timestamptz,
  check ((status = 'pending') = (resolved_at is null)),
  check (expires_at > created_at),
  foreign key (tenant_id, conversation_id) references public.conversations (tenant_id, id) on delete cascade
);
comment on table public.conversation_photo_offers is
  'Image consent: photos the assistant offered in a chat and the customer''s answer. One pending offer per conversation.';
-- At most one open offer per chat.
create unique index conversation_photo_offers_pending
  on public.conversation_photo_offers (conversation_id) where status = 'pending';
create index conversation_photo_offers_conversation
  on public.conversation_photo_offers (conversation_id, created_at desc);

alter table public.conversation_photo_offers enable row level security;
create policy conversation_photo_offers_member_select on public.conversation_photo_offers
  for select to authenticated using (app.is_member(tenant_id));
create policy conversation_photo_offers_worker_select on public.conversation_photo_offers
  for select to helixa_worker using (tenant_id = app.worker_tenant());
create policy conversation_photo_offers_worker_insert on public.conversation_photo_offers
  for insert to helixa_worker with check (tenant_id = app.worker_tenant());
create policy conversation_photo_offers_worker_update on public.conversation_photo_offers
  for update to helixa_worker using (tenant_id = app.worker_tenant())
  with check (tenant_id = app.worker_tenant());
revoke all on public.conversation_photo_offers from anon, authenticated, helixa_worker;
grant select on public.conversation_photo_offers to authenticated;
grant select, insert, update (status, resolved_at) on public.conversation_photo_offers to helixa_worker;
