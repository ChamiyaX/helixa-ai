-- Order management, part 7: the public store.
--
-- /store/<slug> shows a workspace's active products to anyone and takes
-- cash-on-delivery orders from guests. The web app has no service-role key, so
-- these four functions are the only door: they are callable by `anon`, read
-- and write only what a shopper may see or do, and work only while the owner
-- has published the store and the workspace's service is active.
--
-- Anyone on the internet can call them directly, so the limits that matter
-- are enforced HERE, not only in the web app:
--   * a cart is at most 20 lines of at most 20 each;
--   * one phone number can have at most 3 website orders waiting for
--     confirmation;
--   * a store can have at most 30 website orders waiting for confirmation and
--     takes at most 60 website orders an hour.
-- Guest orders reserve stock like any order. These limits bound how much a
-- prankster can reserve before staff confirm or cancel; they do not remove
-- that risk.

-- The store behind a public address, or nothing when it is not open.
create function app.open_store(p_slug text)
returns public.stores
language sql
stable
security definer
set search_path = ''
as $$
  select s.* from public.stores s
   where s.slug = lower(btrim(coalesce(p_slug, '')))
     and s.published
     and app.service_state(s.tenant_id) = 'active';
$$;
revoke all on function app.open_store(text) from public, anon, authenticated;

-------------------------------------------------------------------------------
-- What a shopper sees
-------------------------------------------------------------------------------
-- Never included: cost prices, exact stock above 20, SKUs, drafts, archived
-- products, anything about orders or customers.
create function public.store_catalog(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  s public.stores := app.open_store(p_slug);
begin
  if s.tenant_id is null then return null; end if;
  return jsonb_build_object(
    'store', jsonb_build_object(
      'slug', s.slug, 'name', s.name, 'description', s.description, 'currency', s.currency,
      'contact_phone', s.contact_phone, 'contact_email', s.contact_email, 'cod_enabled', s.cod_enabled),
    'products', coalesce((
      select jsonb_agg(x.j order by x.featured desc, x.name)
      from (
        select p.featured, p.name, jsonb_build_object(
          'id', p.id, 'name', p.name, 'description', p.description, 'price', p.price,
          'compare_at_price', p.compare_at_price, 'featured', p.featured,
          'category', (select c.name from public.product_categories c where c.id = p.category_id),
          'images', coalesce((select jsonb_agg(jsonb_build_object('path', i.storage_path, 'alt', i.alt) order by i.position)
                                from public.product_images i where i.product_id = p.id), '[]'::jsonb),
          -- null = stock is not tracked (always available).
          'available', case when not p.track_inventory then null else (
            select least(greatest(i.on_hand - i.reserved, 0), 20) from public.inventory i
             where i.product_id = p.id and i.variant_id is null) end,
          'options', coalesce((
            select jsonb_agg(jsonb_build_object(
                     'id', v.id, 'name', v.name, 'price', coalesce(v.price_override, p.price),
                     'available', case when not p.track_inventory then null else (
                       select least(greatest(i.on_hand - i.reserved, 0), 20) from public.inventory i
                        where i.variant_id = v.id) end) order by v.position)
              from public.product_variants v where v.product_id = p.id and v.active), '[]'::jsonb)
        ) as j
        from public.products p
        where p.tenant_id = s.tenant_id and p.status = 'active'
        order by p.featured desc, p.name
        limit 200
      ) x), '[]'::jsonb),
    'zones', coalesce((
      select jsonb_agg(jsonb_build_object('id', z.id, 'name', z.name, 'method', z.method, 'fee', z.fee,
                                          'free_over', z.free_over, 'eta', z.eta_text, 'is_default', z.is_default)
                       order by z.is_default desc, z.name)
        from public.delivery_zones z where z.tenant_id = s.tenant_id and z.active), '[]'::jsonb));
end;
$$;

-- Items as sent by a browser: a short array of {product_id, variant_id, quantity}.
create function app.store_items_ok(p_items jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_items is not null
     and jsonb_typeof(p_items) = 'array'
     and jsonb_array_length(p_items) between 1 and 20
     and not exists (
       select 1 from jsonb_array_elements(p_items) e
        where jsonb_typeof(e) <> 'object'
           or coalesce(e ->> 'product_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           or coalesce(nullif(e ->> 'variant_id', ''), '00000000-0000-0000-0000-000000000000')
                !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           or coalesce(e ->> 'quantity', '') !~ '^[0-9]{1,2}$'
           or (e ->> 'quantity')::integer not between 1 and 20);
$$;
revoke all on function app.store_items_ok(jsonb) from public, anon, authenticated;

-- The cart's totals, computed from the catalog (the browser's prices are never used).
create function public.store_quote(p_slug text, p_items jsonb, p_zone uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  s public.stores := app.open_store(p_slug);
begin
  if s.tenant_id is null then return jsonb_build_object('ok', false, 'code', 'closed'); end if;
  if not app.store_items_ok(p_items) then return jsonb_build_object('ok', false, 'code', 'quantity'); end if;
  return app.quote_order(s.tenant_id, p_items, p_zone, true);
end;
$$;

-------------------------------------------------------------------------------
-- Guest checkout (cash on delivery)
-------------------------------------------------------------------------------
-- Returns {ok: true, order_number, tracking_token, total, currency} or
-- {ok: false, code, …}. Codes: closed, quantity, details, too_many_open, busy,
-- and those of app.quote_order. The same key sent again returns the same order.
create function public.store_checkout(
  p_slug text, p_customer jsonb, p_items jsonb, p_zone uuid, p_address jsonb, p_note text, p_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.stores := app.open_store(p_slug);
  v_key text := 'web:' || coalesce(p_key, '');
  v_phone text := btrim(coalesce(p_customer ->> 'phone', ''));
  v_name text := btrim(coalesce(p_customer ->> 'name', ''));
  v_quote jsonb;
  v_order uuid;
  v_known public.customers;
  o public.orders;
begin
  if s.tenant_id is null then return jsonb_build_object('ok', false, 'code', 'closed'); end if;
  if coalesce(p_key, '') !~ '^[A-Za-z0-9-]{16,80}$'
     or v_phone !~ '^\+[1-9][0-9]{7,14}$'
     or char_length(v_name) not between 2 and 120
     or char_length(coalesce(p_note, '')) > 500 then
    return jsonb_build_object('ok', false, 'code', 'details');
  end if;
  if not app.store_items_ok(p_items) then return jsonb_build_object('ok', false, 'code', 'quantity'); end if;

  -- One checkout at a time per store: the limits below are then exact.
  perform 1 from public.stores where tenant_id = s.tenant_id for update;
  select * into o from public.orders where tenant_id = s.tenant_id and idempotency_key = v_key;
  if o.id is null then
    if (select count(*) from public.orders x
         where x.tenant_id = s.tenant_id and x.source = 'website' and x.order_status = 'pending'
           and x.customer_snapshot ->> 'phone' = v_phone) >= 3 then
      return jsonb_build_object('ok', false, 'code', 'too_many_open');
    end if;
    if (select count(*) from public.orders x
         where x.tenant_id = s.tenant_id and x.source = 'website' and x.order_status = 'pending') >= 30
       or (select count(*) from public.orders x
            where x.tenant_id = s.tenant_id and x.source = 'website'
              and x.created_at > now() - interval '1 hour') >= 60 then
      return jsonb_build_object('ok', false, 'code', 'busy');
    end if;
    v_quote := app.quote_order(s.tenant_id, p_items, p_zone,
                               char_length(btrim(coalesce(p_address ->> 'line1', ''))) > 0);
    if not (v_quote ->> 'ok')::boolean then return v_quote; end if;
    -- A guest is not signed in: typing someone's phone number must not let them
    -- rewrite that customer's saved name or email. The order itself keeps the
    -- name that was typed.
    select * into v_known from public.customers c where c.tenant_id = s.tenant_id and c.phone_e164 = v_phone;
    v_order := app.place_order(
      s.tenant_id, 'website',
      jsonb_strip_nulls(jsonb_build_object('name', v_name, 'phone', v_phone,
                                           'email', nullif(btrim(coalesce(p_customer ->> 'email', '')), ''))),
      p_items, (v_quote ->> 'zone_id')::uuid, coalesce(p_address, '{}'::jsonb), 'cod',
      nullif(btrim(coalesce(p_note, '')), ''), 0, v_key, null, null);
    if v_known.id is not null then
      update public.customers set name = v_known.name, email = v_known.email where id = v_known.id;
    end if;
    select * into o from public.orders where id = v_order;
  end if;
  return jsonb_build_object('ok', true, 'order_number', o.order_number, 'tracking_token', o.tracking_token,
                            'total', o.grand_total, 'currency', o.currency);
end;
$$;

-------------------------------------------------------------------------------
-- Order tracking by the unguessable link the shopper was given
-------------------------------------------------------------------------------
-- Shows what was ordered and where it stands. The address, the full phone
-- number, staff notes and the cancellation reason are not returned.
create function public.store_track(p_slug text, p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  s public.stores;
  o public.orders;
begin
  if p_token is null or char_length(p_token) not between 32 and 128 then return null; end if;
  -- A tracking link keeps working if the store is unpublished later.
  select * into s from public.stores where slug = lower(btrim(coalesce(p_slug, '')));
  if s.tenant_id is null then return null; end if;
  select * into o from public.orders where tenant_id = s.tenant_id and tracking_token = p_token;
  if o.id is null then return null; end if;
  return jsonb_build_object(
    'store', jsonb_build_object('slug', s.slug, 'name', s.name, 'contact_phone', s.contact_phone,
                                'contact_email', s.contact_email, 'published', s.published),
    'order_number', o.order_number, 'status', o.order_status, 'payment_status', o.payment_status,
    'placed_at', o.created_at, 'currency', o.currency,
    'subtotal', o.subtotal, 'discount', o.discount_total, 'delivery_fee', o.delivery_fee, 'total', o.grand_total,
    'paid', o.amount_paid,
    'customer_name', o.customer_snapshot ->> 'name',
    'delivery', jsonb_build_object('name', o.delivery_snapshot ->> 'name', 'method', o.delivery_snapshot ->> 'method',
                                   'eta', o.delivery_snapshot ->> 'eta'),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('name', i.product_name_snapshot, 'option', i.variant_snapshot,
                                          'quantity', i.quantity, 'unit_price', i.unit_price, 'total', i.line_total)
                       order by i.position)
        from public.order_items i where i.order_id = o.id), '[]'::jsonb),
    'steps', coalesce((
      select jsonb_agg(jsonb_build_object('status', h.to_status, 'at', h.created_at) order by h.created_at)
        from public.order_status_history h where h.order_id = o.id), '[]'::jsonb));
end;
$$;

revoke all on function
  public.store_catalog(text),
  public.store_quote(text, jsonb, uuid),
  public.store_checkout(text, jsonb, jsonb, uuid, jsonb, text, text),
  public.store_track(text, text)
from public;
grant execute on function
  public.store_catalog(text),
  public.store_quote(text, jsonb, uuid),
  public.store_checkout(text, jsonb, jsonb, uuid, jsonb, text, text),
  public.store_track(text, text)
to anon, authenticated;
