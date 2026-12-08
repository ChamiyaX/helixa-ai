-- Order management, part 2: orders taken by the WhatsApp assistant.
--
-- The assistant never decides a price, a fee, a total, stock or a status. It
-- only says WHAT the customer wants (catalog items and quantities, an area, a
-- name, an address). Everything else happens here:
--
--   1. app.assistant_quote   works out the order from the workspace's own
--      rows and stores it as a DRAFT for that conversation. The worker sends
--      the customer the exact summary and total and asks them to confirm.
--   2. app.assistant_place   turns that stored draft (never anything the model
--      sends a second time) into an order through app.place_order, the same
--      service the dashboard uses. It needs a customer message newer than the
--      summary.
--   3. app.assistant_orders / app.assistant_cancel: a customer can only see or
--      cancel orders that belong to their own WhatsApp contact.
--
-- These functions run for the worker (role helixa_worker) inside its tenant
-- (app.worker_tenant()); they return JSON and never raise for an expected
-- problem (no stock, missing address), so the worker can tell the customer.

alter table public.stores
  -- The owner must switch this on; until then the assistant cannot take orders.
  add column assistant_orders_enabled boolean not null default false;

create table public.order_drafts (
  conversation_id uuid primary key references public.conversations (id) on delete cascade,
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  -- Changes with every new summary; it is the order's idempotency key.
  draft_id uuid not null default gen_random_uuid(),
  items jsonb not null,
  zone_id uuid,
  customer_name text not null,
  address jsonb not null default '{}'::jsonb,
  note text,
  total numeric(12, 2) not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '2 hours'
);
alter table public.order_drafts enable row level security;
create policy order_drafts_member_select on public.order_drafts for select to authenticated
  using (app.is_member(tenant_id));
create policy order_drafts_worker_select on public.order_drafts for select to helixa_worker
  using (tenant_id = app.worker_tenant());
revoke all on public.order_drafts from anon, authenticated;
grant select on public.order_drafts to authenticated, helixa_worker;

create function public.set_assistant_orders(p_tenant uuid, p_enabled boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.commerce_require(p_tenant, 'manage');
  perform app.ensure_store(p_tenant);
  update public.stores set assistant_orders_enabled = coalesce(p_enabled, false) where tenant_id = p_tenant;
  perform app.audit(p_tenant, 'store.assistant_orders', 'tenant', p_tenant::text,
                    jsonb_build_object('enabled', coalesce(p_enabled, false)));
end;
$$;
revoke all on function public.set_assistant_orders(uuid, boolean) from public, anon;
grant execute on function public.set_assistant_orders(uuid, boolean) to authenticated;

-------------------------------------------------------------------------------
-- A quote: the same rules as app.place_order, without writing anything.
-- Returns {ok: true, currency, lines, subtotal, delivery, total} or
-- {ok: false, code, ...}. Codes: empty, unavailable, choose_option, quantity,
-- stock (product, available), zone_required / zone_unknown (zones),
-- address_required, cod_off.
-------------------------------------------------------------------------------
create function app.quote_order(p_tenant uuid, p_items jsonb, p_zone uuid, p_has_address boolean)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  s public.stores;
  z public.delivery_zones;
  p public.products;
  v public.product_variants;
  i public.inventory;
  r record;
  v_lines jsonb := '[]'::jsonb;
  v_subtotal numeric(12, 2) := 0;
  v_fee numeric(12, 2) := 0;
  v_price numeric(12, 2);
  v_zones jsonb;
begin
  select * into s from public.stores where tenant_id = p_tenant;
  if s.tenant_id is not null and not s.cod_enabled then
    return jsonb_build_object('ok', false, 'code', 'cod_off');
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 50 then
    return jsonb_build_object('ok', false, 'code', 'empty');
  end if;
  -- The same product asked for twice is one line.
  for r in
    select (e ->> 'product_id')::uuid as product_id, nullif(e ->> 'variant_id', '')::uuid as variant_id,
           sum((e ->> 'quantity')::integer)::integer as quantity
      from jsonb_array_elements(p_items) e
     group by 1, 2 order by 1, 2 nulls first
  loop
    if r.quantity is null or r.quantity not between 1 and 999 then
      return jsonb_build_object('ok', false, 'code', 'quantity');
    end if;
    select * into p from public.products where id = r.product_id and tenant_id = p_tenant and status = 'active';
    if p.id is null then return jsonb_build_object('ok', false, 'code', 'unavailable'); end if;
    v := null;
    if r.variant_id is not null then
      select * into v from public.product_variants
       where id = r.variant_id and product_id = p.id and tenant_id = p_tenant and active;
      if v.id is null then
        return jsonb_build_object('ok', false, 'code', 'unavailable', 'product', p.name);
      end if;
    elsif exists (select 1 from public.product_variants x where x.product_id = p.id and x.active) then
      return jsonb_build_object('ok', false, 'code', 'choose_option', 'product', p.name,
        'options', (select jsonb_agg(x.name order by x.position) from public.product_variants x
                     where x.product_id = p.id and x.active));
    end if;
    if p.track_inventory then
      select * into i from public.inventory where product_id = p.id and variant_id is not distinct from v.id;
      if i.id is null or i.on_hand - i.reserved < r.quantity then
        return jsonb_build_object('ok', false, 'code', 'stock',
          'product', p.name || coalesce(' (' || v.name || ')', ''),
          'available', greatest(coalesce(i.on_hand - i.reserved, 0), 0));
      end if;
    end if;
    v_price := coalesce(v.price_override, p.price);
    v_subtotal := v_subtotal + v_price * r.quantity;
    v_lines := v_lines || jsonb_build_object(
      'product_id', p.id, 'variant_id', v.id, 'name', p.name, 'variant', v.name,
      'unit_price', v_price, 'quantity', r.quantity, 'line_total', v_price * r.quantity);
  end loop;

  select jsonb_agg(jsonb_build_object('name', x.name, 'method', x.method, 'fee', x.fee) order by x.name)
    into v_zones from public.delivery_zones x where x.tenant_id = p_tenant and x.active;
  if p_zone is not null then
    select * into z from public.delivery_zones where id = p_zone and tenant_id = p_tenant and active;
    if z.id is null then
      return jsonb_build_object('ok', false, 'code', 'zone_unknown', 'zones', coalesce(v_zones, '[]'::jsonb));
    end if;
  elsif v_zones is not null then
    select * into z from public.delivery_zones where tenant_id = p_tenant and active and is_default;
    if z.id is null then
      return jsonb_build_object('ok', false, 'code', 'zone_required', 'zones', v_zones);
    end if;
  end if;
  if z.id is not null then
    v_fee := case when z.free_over is not null and v_subtotal >= z.free_over then 0 else z.fee end;
    if z.method = 'home_delivery' and not coalesce(p_has_address, false) then
      return jsonb_build_object('ok', false, 'code', 'address_required');
    end if;
  end if;
  return jsonb_build_object(
    'ok', true, 'currency', coalesce(s.currency, 'LKR'), 'lines', v_lines, 'subtotal', v_subtotal,
    'zone_id', z.id,
    'delivery', case when z.id is null then null else
      jsonb_build_object('name', z.name, 'method', z.method, 'fee', v_fee, 'eta', z.eta_text) end,
    'total', v_subtotal + v_fee);
end;
$$;
revoke all on function app.quote_order(uuid, jsonb, uuid, boolean) from public, anon, authenticated;

-- The conversation, if it belongs to the worker's tenant and that tenant takes
-- orders through the assistant.
create function app.assistant_conversation(p_conversation uuid)
returns public.conversations
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  c public.conversations;
begin
  select * into c from public.conversations
   where id = p_conversation and tenant_id = app.worker_tenant();
  if c.id is null or not app.is_tenant_active(c.tenant_id) or not exists
       (select 1 from public.stores s where s.tenant_id = c.tenant_id and s.assistant_orders_enabled) then
    return null;
  end if;
  return c;
end;
$$;
revoke all on function app.assistant_conversation(uuid) from public, anon, authenticated;

-------------------------------------------------------------------------------
-- 1. Quote and remember it as the conversation's draft
-------------------------------------------------------------------------------
create function app.assistant_quote(
  p_conversation uuid, p_items jsonb, p_zone uuid, p_name text, p_address jsonb, p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c public.conversations := app.assistant_conversation(p_conversation);
  q jsonb;
  v_name text := left(btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), 120);
  v_line1 text := left(btrim(regexp_replace(coalesce(p_address ->> 'line1', ''), '\s+', ' ', 'g')), 200);
  v_city text := left(btrim(regexp_replace(coalesce(p_address ->> 'city', ''), '\s+', ' ', 'g')), 100);
  v_draft uuid;
begin
  if c.id is null then return jsonb_build_object('ok', false, 'code', 'not_enabled'); end if;
  q := app.quote_order(c.tenant_id, p_items, p_zone, v_line1 <> '');
  if not (q ->> 'ok')::boolean then return q; end if;
  if v_name = '' then return jsonb_build_object('ok', false, 'code', 'name_required'); end if;
  insert into public.order_drafts
    (conversation_id, tenant_id, items, zone_id, customer_name, address, note, total)
  values (c.id, c.tenant_id,
          (select jsonb_agg(jsonb_build_object('product_id', l -> 'product_id', 'variant_id', l -> 'variant_id',
                                               'quantity', l -> 'quantity'))
             from jsonb_array_elements(q -> 'lines') l),
          (q ->> 'zone_id')::uuid, v_name,
          jsonb_strip_nulls(jsonb_build_object('line1', nullif(v_line1, ''), 'city', nullif(v_city, ''))),
          nullif(left(btrim(coalesce(p_note, '')), 500), ''), (q ->> 'total')::numeric)
  on conflict (conversation_id) do update set
    draft_id = gen_random_uuid(), items = excluded.items, zone_id = excluded.zone_id,
    customer_name = excluded.customer_name, address = excluded.address, note = excluded.note,
    total = excluded.total, created_at = now(), expires_at = now() + interval '2 hours'
  returning draft_id into v_draft;
  return q || jsonb_build_object('draft_id', v_draft, 'name', v_name,
                                 'address', nullif(concat_ws(', ', nullif(v_line1, ''), nullif(v_city, '')), ''));
end;
$$;

-------------------------------------------------------------------------------
-- 2. Place the stored draft
-------------------------------------------------------------------------------
-- Codes when not ok: not_enabled, no_draft, not_confirmed, stock, changed
-- (the catalog changed since the summary), failed.
create function app.assistant_place(p_conversation uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c public.conversations := app.assistant_conversation(p_conversation);
  d public.order_drafts;
  ct public.contacts;
  q jsonb;
  o public.orders;
  v_order uuid;
begin
  if c.id is null then return jsonb_build_object('ok', false, 'code', 'not_enabled'); end if;
  select * into d from public.order_drafts where conversation_id = c.id for update;
  if d.conversation_id is null or d.expires_at < now() then
    return jsonb_build_object('ok', false, 'code', 'no_draft');
  end if;
  -- The customer must have written after they were shown the summary.
  if not exists (select 1 from public.messages m
                  where m.conversation_id = c.id and m.direction = 'inbound' and m.created_at > d.created_at) then
    return jsonb_build_object('ok', false, 'code', 'not_confirmed');
  end if;
  -- Still the same price and still in stock? If not, the customer sees a new summary first.
  q := app.quote_order(c.tenant_id, d.items, d.zone_id, (d.address ->> 'line1') is not null);
  if not (q ->> 'ok')::boolean then return q; end if;
  if (q ->> 'total')::numeric <> d.total then return jsonb_build_object('ok', false, 'code', 'changed'); end if;

  select * into ct from public.contacts where id = c.contact_id;
  begin
    v_order := app.place_order(
      c.tenant_id, 'whatsapp',
      jsonb_build_object('name', d.customer_name, 'contact_id', ct.id,
                         'phone', case when ct.wa_id ~ '^[1-9][0-9]{7,14}$' then '+' || ct.wa_id end),
      d.items, d.zone_id, d.address, 'cod', d.note, 0, 'wa:' || d.draft_id::text, c.id, null);
  exception
    when sqlstate 'HX050' then return jsonb_build_object('ok', false, 'code', 'stock');
    when sqlstate 'HX051' or sqlstate 'HX053' or sqlstate 'HX054' or sqlstate 'HX055' then
      return jsonb_build_object('ok', false, 'code', 'failed', 'reason', sqlstate);
  end;
  delete from public.order_drafts where conversation_id = c.id;
  select * into o from public.orders where id = v_order;
  return jsonb_build_object('ok', true, 'order_id', o.id, 'order_number', o.order_number,
                            'currency', o.currency, 'total', o.grand_total, 'lines', q -> 'lines',
                            'delivery', q -> 'delivery');
end;
$$;

-------------------------------------------------------------------------------
-- 3. The customer's own orders
-------------------------------------------------------------------------------
create function app.assistant_customer_orders(p_conversation uuid)
returns setof public.orders
language sql
stable
security definer
set search_path = ''
as $$
  select o.* from public.orders o
    join public.conversations c on c.id = p_conversation and c.tenant_id = app.worker_tenant()
   where o.tenant_id = c.tenant_id
     and (o.conversation_id = c.id
          or exists (select 1 from public.customers cu
                      where cu.id = o.customer_id and cu.contact_id = c.contact_id));
$$;
revoke all on function app.assistant_customer_orders(uuid) from public, anon, authenticated;

-- The named order, or the three most recent.
create function app.assistant_orders(p_conversation uuid, p_order_number text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  c public.conversations := app.assistant_conversation(p_conversation);
  v_number text := upper(btrim(coalesce(p_order_number, '')));
begin
  if c.id is null then return jsonb_build_object('ok', false, 'code', 'not_enabled'); end if;
  return jsonb_build_object('ok', true, 'orders', coalesce((
    select jsonb_agg(jsonb_build_object(
             'order_number', x.order_number, 'status', x.order_status, 'payment_status', x.payment_status,
             'currency', x.currency, 'total', x.grand_total, 'created_at', x.created_at))
      from (select * from app.assistant_customer_orders(c.id) o
             where v_number = '' or o.order_number = v_number
             order by o.created_at desc limit 3) x), '[]'::jsonb));
end;
$$;

-- A customer may cancel their own order while it is still pending. After the
-- business confirmed it, the request goes to the team (code needs_team).
create function app.assistant_cancel(p_conversation uuid, p_order_number text, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c public.conversations := app.assistant_conversation(p_conversation);
  o public.orders;
  v_number text := upper(btrim(coalesce(p_order_number, '')));
  v_open integer;
begin
  if c.id is null then return jsonb_build_object('ok', false, 'code', 'not_enabled'); end if;
  select count(*) into v_open from app.assistant_customer_orders(c.id) x
   where x.order_status not in ('delivered', 'cancelled') and (v_number = '' or x.order_number = v_number);
  if v_open = 0 then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  -- Without an order number there must be exactly one open order to mean.
  if v_open > 1 then return jsonb_build_object('ok', false, 'code', 'which_order'); end if;
  select x.* into o from app.assistant_customer_orders(c.id) x
   where x.order_status not in ('delivered', 'cancelled') and (v_number = '' or x.order_number = v_number);
  if o.order_status <> 'pending' then
    return jsonb_build_object('ok', false, 'code', 'needs_team', 'order_number', o.order_number);
  end if;
  perform app.change_order_status(o.tenant_id, o.id, 'cancelled',
    'Cancelled by the customer on WhatsApp' ||
      coalesce(': ' || nullif(left(btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g')), 200), ''), ''),
    null, 'customer');
  return jsonb_build_object('ok', true, 'order_number', o.order_number);
end;
$$;

revoke all on function
  app.assistant_quote(uuid, jsonb, uuid, text, jsonb, text),
  app.assistant_place(uuid),
  app.assistant_orders(uuid, text),
  app.assistant_cancel(uuid, text, text)
from public, anon, authenticated;
grant execute on function
  app.assistant_quote(uuid, jsonb, uuid, text, jsonb, text),
  app.assistant_place(uuid),
  app.assistant_orders(uuid, text),
  app.assistant_cancel(uuid, text, text)
to helixa_worker;
