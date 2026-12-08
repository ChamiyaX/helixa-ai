-- Order management, part 1: store settings, catalog, stock, customers,
-- delivery and the central order service.
--
-- One order service for every channel: app.place_order creates every order
-- (dashboard today; website checkout and WhatsApp call the same function).
-- Prices, stock, delivery fees and totals are always computed here from the
-- workspace's own rows; nothing a browser or an AI model sends is trusted.
--
-- Stock policy (documented in docs/architecture.md):
--   * an order RESERVES stock when it is created (reserved += qty);
--   * cancelling RELEASES the reservation (reserved -= qty);
--   * shipping (or delivering a pickup order) DEDUCTS it once
--     (on_hand -= qty, reserved -= qty). orders.stock_state makes each step
--     happen at most once.
--   available = on_hand - reserved.
--
-- Tenancy: every table carries tenant_id; RLS limits reads to members; all
-- writes go through the functions below, which check the caller's role.
-- Composite foreign keys (tenant_id, id) make cross-workspace references
-- impossible even for a buggy function.

-------------------------------------------------------------------------------
-- Access helper
-------------------------------------------------------------------------------
-- 'manage': catalog, stock, delivery and store settings (owner, admin).
-- 'orders': create and progress orders (owner, admin, supervisor, agent).
create function app.commerce_require(p_tenant uuid, p_level text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not app.has_role(p_tenant,
       case when p_level = 'manage' then array['owner', 'admin']::public.tenant_role[]
            else array['owner', 'admin', 'supervisor', 'agent']::public.tenant_role[] end) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  if not app.is_tenant_active(p_tenant) then
    raise exception using errcode = 'HX011', message = 'Workspace is not active.';
  end if;
end;
$$;
revoke all on function app.commerce_require(uuid, text) from public, anon;

create function app.money(p numeric) returns numeric language sql immutable set search_path = ''
as $$ select round(coalesce(p, 0), 2) $$;

-------------------------------------------------------------------------------
-- Store settings (one per workspace)
-------------------------------------------------------------------------------
create table public.stores (
  tenant_id uuid primary key references public.tenants (id) on delete cascade,
  -- Public address: /store/<slug>. Unique across the platform.
  slug text not null unique check (slug ~ '^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$'),
  name text not null check (char_length(btrim(name)) between 2 and 80),
  description text not null default '' check (char_length(description) <= 1000),
  contact_phone text check (char_length(contact_phone) <= 32),
  contact_email text check (char_length(contact_email) <= 254),
  currency text not null default 'LKR' check (currency ~ '^[A-Z]{3}$'),
  -- Nothing is public until the owner publishes the store.
  published boolean not null default false,
  cod_enabled boolean not null default true,
  -- Stays false until a payment provider adapter exists (see save_store_settings).
  online_payment_enabled boolean not null default false,
  order_prefix text not null default 'ORD' check (order_prefix ~ '^[A-Z0-9]{2,6}$'),
  next_order_no integer not null default 1 check (next_order_no >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create function app.ensure_store(p_tenant uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.tenants;
  v_slug text;
begin
  if exists (select 1 from public.stores where tenant_id = p_tenant) then return; end if;
  select * into t from public.tenants where id = p_tenant;
  if t.id is null then return; end if;
  v_slug := t.slug;
  if exists (select 1 from public.stores where slug = v_slug) then
    v_slug := left(t.slug, 30) || '-' || substr(replace(p_tenant::text, '-', ''), 1, 6);
  end if;
  insert into public.stores (tenant_id, slug, name) values (p_tenant, v_slug, t.name)
  on conflict (tenant_id) do nothing;
end;
$$;
revoke all on function app.ensure_store(uuid) from public, anon, authenticated;

-------------------------------------------------------------------------------
-- Catalog
-------------------------------------------------------------------------------
create table public.product_categories (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  position integer not null default 0,
  created_at timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index product_categories_name on public.product_categories (tenant_id, lower(btrim(name)));

create table public.products (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  category_id uuid,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  description text not null default '' check (char_length(description) <= 4000),
  sku text check (char_length(sku) between 1 and 64),
  price numeric(12, 2) not null check (price >= 0),
  -- Internal only: never returned by the public store.
  cost_price numeric(12, 2) check (cost_price >= 0),
  compare_at_price numeric(12, 2) check (compare_at_price >= 0),
  -- draft: being prepared; active: can be ordered; archived: kept for history.
  status text not null default 'draft' check (status in ('draft', 'active', 'archived')),
  featured boolean not null default false,
  track_inventory boolean not null default true,
  low_stock_threshold integer not null default 0 check (low_stock_threshold between 0 and 100000),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, category_id) references public.product_categories (tenant_id, id)
    on delete set null (category_id)
);
create unique index products_sku on public.products (tenant_id, lower(sku)) where sku is not null;
create index products_tenant_status on public.products (tenant_id, status, created_at desc);

create table public.product_variants (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  product_id uuid not null,
  -- Shown to customers, e.g. "M / Blue".
  name text not null check (char_length(btrim(name)) between 1 and 80),
  -- Business-defined options, e.g. {"Size": "M", "Colour": "Blue"}.
  options jsonb not null default '{}'::jsonb check (jsonb_typeof(options) = 'object' and pg_column_size(options) <= 2048),
  sku text check (char_length(sku) between 1 and 64),
  price_override numeric(12, 2) check (price_override >= 0),
  active boolean not null default true,
  position integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, product_id) references public.products (tenant_id, id) on delete cascade
);
create unique index product_variants_name on public.product_variants (product_id, lower(btrim(name)));
create unique index product_variants_sku on public.product_variants (tenant_id, lower(sku)) where sku is not null;

create table public.product_images (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  product_id uuid not null,
  variant_id uuid,
  -- Object path in the "product-images" bucket: <tenant>/<product>/<file>.
  storage_path text not null unique check (char_length(storage_path) between 10 and 300),
  alt text not null default '' check (char_length(alt) <= 200),
  position integer not null default 0,
  created_at timestamptz not null default now(),
  foreign key (tenant_id, product_id) references public.products (tenant_id, id) on delete cascade,
  foreign key (tenant_id, variant_id) references public.product_variants (tenant_id, id)
    on delete set null (variant_id)
);
create index product_images_product on public.product_images (product_id, position);

-------------------------------------------------------------------------------
-- Stock
-------------------------------------------------------------------------------
create table public.inventory (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  product_id uuid not null,
  variant_id uuid,
  on_hand integer not null default 0 check (on_hand >= 0),
  reserved integer not null default 0 check (reserved >= 0),
  updated_at timestamptz not null default now(),
  -- Never promise more than is on the shelf.
  check (reserved <= on_hand),
  unique (tenant_id, id),
  foreign key (tenant_id, product_id) references public.products (tenant_id, id) on delete cascade,
  foreign key (tenant_id, variant_id) references public.product_variants (tenant_id, id) on delete cascade
);
-- One stock row per product (no variant) or per variant.
create unique index inventory_item on public.inventory
  (product_id, coalesce(variant_id, '00000000-0000-0000-0000-000000000000'::uuid));

create table public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  inventory_id uuid not null,
  kind text not null check (kind in (
    'stock_in', 'stock_out', 'correction', 'damaged', 'lost', 'returned',  -- by a person
    'reserve', 'release', 'fulfil'                                         -- by an order
  )),
  delta_on_hand integer not null default 0,
  delta_reserved integer not null default 0,
  reason text check (char_length(reason) <= 300),
  order_id uuid,
  actor_user_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (tenant_id, inventory_id) references public.inventory (tenant_id, id) on delete cascade
);
create index inventory_movements_item on public.inventory_movements (inventory_id, created_at desc);

-------------------------------------------------------------------------------
-- Customers (per workspace; never merged across workspaces)
-------------------------------------------------------------------------------
create table public.customers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  phone_e164 text check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  email text check (char_length(email) <= 254),
  notes text not null default '' check (char_length(notes) <= 2000),
  -- The WhatsApp contact, when the customer came from a conversation.
  contact_id uuid references public.contacts (id) on delete set null,
  first_order_at timestamptz,
  last_order_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index customers_phone on public.customers (tenant_id, phone_e164) where phone_e164 is not null;

create table public.customer_addresses (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  customer_id uuid not null,
  line1 text not null check (char_length(btrim(line1)) between 1 and 200),
  line2 text check (char_length(line2) <= 200),
  city text check (char_length(city) <= 100),
  instructions text check (char_length(instructions) <= 300),
  last_used_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  foreign key (tenant_id, customer_id) references public.customers (tenant_id, id) on delete cascade
);
create unique index customer_addresses_same on public.customer_addresses
  (customer_id, lower(btrim(line1)), lower(coalesce(btrim(city), '')));

-------------------------------------------------------------------------------
-- Delivery (each workspace sets its own areas and fees)
-------------------------------------------------------------------------------
create table public.delivery_zones (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  method text not null default 'home_delivery' check (method in ('home_delivery', 'pickup')),
  fee numeric(12, 2) not null default 0 check (fee >= 0),
  -- Orders at or above this amount (after discount) are delivered free.
  free_over numeric(12, 2) check (free_over > 0),
  eta_text text check (char_length(eta_text) <= 80),
  active boolean not null default true,
  -- Used when an order does not name an area.
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index delivery_zones_name on public.delivery_zones (tenant_id, lower(btrim(name)));
create unique index delivery_zones_one_default on public.delivery_zones (tenant_id) where is_default;

-------------------------------------------------------------------------------
-- Orders
-------------------------------------------------------------------------------
create table public.orders (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  order_number text not null check (char_length(order_number) between 3 and 24),
  customer_id uuid,
  source text not null check (source in ('whatsapp', 'website', 'manual')),
  order_status text not null default 'pending' check (order_status in (
    'pending', 'confirmed', 'processing', 'ready_to_ship', 'shipped', 'delivered', 'cancelled'
  )),
  -- Separate from the order status: a delivered COD order can still be unpaid.
  payment_status text not null default 'pending' check (payment_status in (
    'pending', 'paid', 'failed', 'partially_refunded', 'refunded'
  )),
  payment_method text not null check (payment_method in ('cod', 'online')),
  fulfillment_status text not null default 'unfulfilled' check (fulfillment_status in ('unfulfilled', 'fulfilled')),
  -- What has happened to this order's stock (each step happens at most once).
  stock_state text not null default 'none' check (stock_state in ('none', 'reserved', 'fulfilled', 'released')),
  subtotal numeric(12, 2) not null check (subtotal >= 0),
  discount_total numeric(12, 2) not null default 0 check (discount_total >= 0),
  delivery_fee numeric(12, 2) not null default 0 check (delivery_fee >= 0),
  tax_total numeric(12, 2) not null default 0 check (tax_total >= 0),
  grand_total numeric(12, 2) not null check (grand_total >= 0),
  amount_paid numeric(12, 2) not null default 0 check (amount_paid >= 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  -- Snapshots: later edits to the customer, address or area never change an order.
  customer_snapshot jsonb not null default '{}'::jsonb,
  delivery_zone_id uuid references public.delivery_zones (id) on delete set null,
  delivery_snapshot jsonb not null default '{}'::jsonb,
  delivery_address_snapshot jsonb not null default '{}'::jsonb,
  customer_note text check (char_length(customer_note) <= 500),
  internal_note text check (char_length(internal_note) <= 1000),
  cancel_reason text check (char_length(cancel_reason) <= 300),
  -- The same request sent twice creates one order.
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 100),
  -- Unguessable token for the customer's tracking link.
  tracking_token text not null unique check (char_length(tracking_token) >= 32),
  conversation_id uuid references public.conversations (id) on delete set null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  confirmed_at timestamptz,
  cancelled_at timestamptz,
  check (grand_total = subtotal - discount_total + delivery_fee + tax_total),
  check (discount_total <= subtotal),
  unique (tenant_id, id),
  unique (tenant_id, order_number),
  unique (tenant_id, idempotency_key),
  foreign key (tenant_id, customer_id) references public.customers (tenant_id, id)
    on delete set null (customer_id)
);
create index orders_tenant_recent on public.orders (tenant_id, created_at desc);
create index orders_tenant_status on public.orders (tenant_id, order_status, created_at desc);
create index orders_customer on public.orders (customer_id, created_at desc);

create table public.order_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  order_id uuid not null,
  -- Kept for reports; the snapshots below are what the order shows.
  product_id uuid references public.products (id) on delete set null,
  variant_id uuid references public.product_variants (id) on delete set null,
  inventory_id uuid references public.inventory (id) on delete set null,
  product_name_snapshot text not null check (char_length(product_name_snapshot) between 1 and 120),
  sku_snapshot text,
  variant_snapshot text,
  unit_price numeric(12, 2) not null check (unit_price >= 0),
  quantity integer not null check (quantity between 1 and 999),
  discount_amount numeric(12, 2) not null default 0 check (discount_amount >= 0),
  line_total numeric(12, 2) not null check (line_total >= 0),
  position integer not null default 0,
  foreign key (tenant_id, order_id) references public.orders (tenant_id, id) on delete cascade
);
create index order_items_order on public.order_items (order_id, position);
create index order_items_product on public.order_items (tenant_id, product_id);

create table public.order_status_history (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  order_id uuid not null,
  from_status text,
  to_status text not null,
  reason text check (char_length(reason) <= 300),
  actor_type text not null default 'user' check (actor_type in ('user', 'customer', 'assistant', 'system')),
  actor_user_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (tenant_id, order_id) references public.orders (tenant_id, id) on delete cascade
);
create index order_status_history_order on public.order_status_history (order_id, created_at);

-- Money received for an order (cash on delivery today; a gateway adapter later
-- writes the same rows with its own provider reference).
create table public.order_payments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  order_id uuid not null,
  method text not null check (method in ('cod', 'online', 'bank_transfer', 'other')),
  amount numeric(12, 2) not null check (amount > 0),
  provider text check (char_length(provider) <= 40),
  provider_reference text check (char_length(provider_reference) <= 120),
  note text check (char_length(note) <= 300),
  recorded_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (tenant_id, order_id) references public.orders (tenant_id, id) on delete cascade
);
create index order_payments_order on public.order_payments (order_id, created_at);
create unique index order_payments_provider_ref on public.order_payments (tenant_id, provider, provider_reference)
  where provider_reference is not null;

-------------------------------------------------------------------------------
-- RLS: members read their own workspace; nobody writes directly
-------------------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array[
    'stores', 'product_categories', 'products', 'product_variants', 'product_images', 'inventory',
    'inventory_movements', 'customers', 'customer_addresses', 'delivery_zones', 'orders',
    'order_items', 'order_status_history', 'order_payments'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (app.is_member(tenant_id))',
                   t || '_member_select', t);
    execute format('create policy %I on public.%I for select to helixa_worker using (tenant_id = app.worker_tenant())',
                   t || '_worker_select', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated, helixa_worker', t);
  end loop;
end;
$$;

create trigger stores_touch before update on public.stores for each row execute function app.set_updated_at();
create trigger products_touch before update on public.products for each row execute function app.set_updated_at();
create trigger product_variants_touch before update on public.product_variants for each row execute function app.set_updated_at();
create trigger inventory_touch before update on public.inventory for each row execute function app.set_updated_at();
create trigger customers_touch before update on public.customers for each row execute function app.set_updated_at();
create trigger delivery_zones_touch before update on public.delivery_zones for each row execute function app.set_updated_at();
create trigger orders_touch before update on public.orders for each row execute function app.set_updated_at();

-------------------------------------------------------------------------------
-- Product images: public bucket (a published store shows them to anyone);
-- only owners and admins of the workspace named in the path may upload.
-------------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-images', 'product-images', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = true, file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create function app.can_manage_product_image(p_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_parts text[] := string_to_array(p_name, '/');
  v_tenant uuid;
begin
  if array_length(v_parts, 1) <> 3
     or v_parts[3] !~ '^[a-f0-9-]{36}\.(jpg|png|webp)$' then
    return false;
  end if;
  begin
    v_tenant := v_parts[1]::uuid;
    perform v_parts[2]::uuid;
  exception when others then
    return false;
  end;
  return app.has_role(v_tenant, array['owner', 'admin']::public.tenant_role[])
     and app.is_tenant_active(v_tenant)
     and exists (select 1 from public.products p where p.id = v_parts[2]::uuid and p.tenant_id = v_tenant);
end;
$$;
revoke all on function app.can_manage_product_image(text) from public, anon;
grant execute on function app.can_manage_product_image(text) to authenticated;

create policy product_images_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'product-images' and app.can_manage_product_image(name));
create policy product_images_remove on storage.objects for delete to authenticated
  using (bucket_id = 'product-images' and app.can_manage_product_image(name));

-------------------------------------------------------------------------------
-- Store settings and catalog RPCs (owner, admin)
-------------------------------------------------------------------------------
create function public.save_store_settings(p_tenant uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_slug text := lower(btrim(coalesce(p_data ->> 'slug', '')));
begin
  perform app.commerce_require(p_tenant, 'manage');
  perform app.ensure_store(p_tenant);
  if coalesce((p_data ->> 'online_payment_enabled')::boolean, false) then
    -- No payment provider is connected yet; switching this on would promise
    -- customers something the platform cannot do.
    raise exception using errcode = 'HX053', message = 'Online payments are not available yet.';
  end if;
  if v_slug !~ '^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$' then
    raise exception using errcode = '22023', message = 'Invalid store address.';
  end if;
  if exists (select 1 from public.stores s where s.slug = v_slug and s.tenant_id <> p_tenant) then
    raise exception using errcode = 'HX056', message = 'That store address is taken.';
  end if;
  update public.stores set
    slug = v_slug,
    name = btrim(p_data ->> 'name'),
    description = coalesce(p_data ->> 'description', ''),
    contact_phone = nullif(btrim(coalesce(p_data ->> 'contact_phone', '')), ''),
    contact_email = nullif(btrim(coalesce(p_data ->> 'contact_email', '')), ''),
    currency = upper(coalesce(nullif(btrim(p_data ->> 'currency'), ''), currency)),
    published = coalesce((p_data ->> 'published')::boolean, false),
    cod_enabled = coalesce((p_data ->> 'cod_enabled')::boolean, true),
    order_prefix = upper(coalesce(nullif(btrim(p_data ->> 'order_prefix'), ''), order_prefix))
  where tenant_id = p_tenant;
  perform app.audit(p_tenant, 'store.updated', 'tenant', p_tenant::text,
                    jsonb_build_object('published', coalesce((p_data ->> 'published')::boolean, false)));
end;
$$;

create function public.save_product_category(p_tenant uuid, p_category uuid, p_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform app.commerce_require(p_tenant, 'manage');
  if p_category is null then
    insert into public.product_categories (tenant_id, name) values (p_tenant, btrim(p_name)) returning id into v_id;
  else
    update public.product_categories set name = btrim(p_name)
     where id = p_category and tenant_id = p_tenant returning id into v_id;
    if v_id is null then raise exception using errcode = 'HX059', message = 'Not found.'; end if;
  end if;
  return v_id;
exception when unique_violation then
  raise exception using errcode = 'HX057', message = 'That name is already used.';
end;
$$;

create function public.delete_product_category(p_tenant uuid, p_category uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.commerce_require(p_tenant, 'manage');
  delete from public.product_categories where id = p_category and tenant_id = p_tenant;
end;
$$;

-- Create or update a product. p_data: name, description, sku, price,
-- cost_price, compare_at_price, category_id, status, featured,
-- track_inventory, low_stock_threshold.
create function public.save_product(p_tenant uuid, p_product uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_status text := coalesce(p_data ->> 'status', 'draft');
  v_category uuid := nullif(p_data ->> 'category_id', '')::uuid;
  v_price numeric := (p_data ->> 'price')::numeric;
begin
  perform app.commerce_require(p_tenant, 'manage');
  if v_price is null or v_price < 0 or v_price > 9999999999 then
    raise exception using errcode = '22023', message = 'Invalid price.';
  end if;
  if v_status not in ('draft', 'active', 'archived') then
    raise exception using errcode = '22023', message = 'Invalid status.';
  end if;
  if v_category is not null and not exists
       (select 1 from public.product_categories c where c.id = v_category and c.tenant_id = p_tenant) then
    raise exception using errcode = 'HX059', message = 'Category not found.';
  end if;
  if p_product is null then
    insert into public.products
      (tenant_id, category_id, name, description, sku, price, cost_price, compare_at_price, status,
       featured, track_inventory, low_stock_threshold, created_by)
    values (p_tenant, v_category, btrim(p_data ->> 'name'), coalesce(p_data ->> 'description', ''),
            nullif(btrim(coalesce(p_data ->> 'sku', '')), ''), app.money(v_price),
            nullif(p_data ->> 'cost_price', '')::numeric, nullif(p_data ->> 'compare_at_price', '')::numeric,
            v_status, coalesce((p_data ->> 'featured')::boolean, false),
            coalesce((p_data ->> 'track_inventory')::boolean, true),
            coalesce((p_data ->> 'low_stock_threshold')::integer, 0), auth.uid())
    returning id into v_id;
    perform app.audit(p_tenant, 'product.created', 'product', v_id::text);
  else
    update public.products set
      category_id = v_category, name = btrim(p_data ->> 'name'),
      description = coalesce(p_data ->> 'description', ''),
      sku = nullif(btrim(coalesce(p_data ->> 'sku', '')), ''), price = app.money(v_price),
      cost_price = nullif(p_data ->> 'cost_price', '')::numeric,
      compare_at_price = nullif(p_data ->> 'compare_at_price', '')::numeric, status = v_status,
      featured = coalesce((p_data ->> 'featured')::boolean, false),
      track_inventory = coalesce((p_data ->> 'track_inventory')::boolean, true),
      low_stock_threshold = coalesce((p_data ->> 'low_stock_threshold')::integer, 0)
    where id = p_product and tenant_id = p_tenant returning id into v_id;
    if v_id is null then raise exception using errcode = 'HX059', message = 'Not found.'; end if;
    perform app.audit(p_tenant, 'product.updated', 'product', v_id::text);
  end if;
  -- A product without variants has one stock row of its own.
  if not exists (select 1 from public.product_variants v where v.product_id = v_id) then
    insert into public.inventory (tenant_id, product_id) values (p_tenant, v_id) on conflict do nothing;
  end if;
  return v_id;
exception when unique_violation then
  raise exception using errcode = 'HX057', message = 'That SKU is already used.';
end;
$$;

-- Create or update a variant. p_data: name, options, sku, price_override, active.
create function public.save_product_variant(p_tenant uuid, p_product uuid, p_variant uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_stock public.inventory;
begin
  perform app.commerce_require(p_tenant, 'manage');
  if not exists (select 1 from public.products p where p.id = p_product and p.tenant_id = p_tenant) then
    raise exception using errcode = 'HX059', message = 'Not found.';
  end if;
  if p_variant is null then
    if (select count(*) from public.product_variants v where v.product_id = p_product) >= 100 then
      raise exception using errcode = '22023', message = 'Too many variants.';
    end if;
    insert into public.product_variants (tenant_id, product_id, name, options, sku, price_override, active, position)
    values (p_tenant, p_product, btrim(p_data ->> 'name'), coalesce(p_data -> 'options', '{}'::jsonb),
            nullif(btrim(coalesce(p_data ->> 'sku', '')), ''), nullif(p_data ->> 'price_override', '')::numeric,
            coalesce((p_data ->> 'active')::boolean, true),
            (select count(*) from public.product_variants v where v.product_id = p_product))
    returning id into v_id;
    -- The first variant takes over the product's own stock row (and its history).
    select * into v_stock from public.inventory i
     where i.product_id = p_product and i.variant_id is null for update;
    if v_stock.id is not null then
      update public.inventory set variant_id = v_id where id = v_stock.id;
    else
      insert into public.inventory (tenant_id, product_id, variant_id) values (p_tenant, p_product, v_id);
    end if;
  else
    update public.product_variants set
      name = btrim(p_data ->> 'name'), options = coalesce(p_data -> 'options', '{}'::jsonb),
      sku = nullif(btrim(coalesce(p_data ->> 'sku', '')), ''),
      price_override = nullif(p_data ->> 'price_override', '')::numeric,
      active = coalesce((p_data ->> 'active')::boolean, true)
    where id = p_variant and product_id = p_product and tenant_id = p_tenant returning id into v_id;
    if v_id is null then raise exception using errcode = 'HX059', message = 'Not found.'; end if;
  end if;
  perform app.audit(p_tenant, 'product.variant_saved', 'product', p_product::text);
  return v_id;
exception when unique_violation then
  raise exception using errcode = 'HX057', message = 'That variant name or SKU is already used.';
end;
$$;

create function public.add_product_image(p_tenant uuid, p_product uuid, p_path text, p_alt text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform app.commerce_require(p_tenant, 'manage');
  if p_path not like p_tenant::text || '/' || p_product::text || '/%' or not app.can_manage_product_image(p_path) then
    raise exception using errcode = '22023', message = 'Invalid image path.';
  end if;
  if (select count(*) from public.product_images i where i.product_id = p_product) >= 8 then
    raise exception using errcode = '22023', message = 'Too many images.';
  end if;
  insert into public.product_images (tenant_id, product_id, storage_path, alt, position)
  values (p_tenant, p_product, p_path, left(coalesce(p_alt, ''), 200),
          (select count(*) from public.product_images i where i.product_id = p_product))
  returning id into v_id;
  return v_id;
end;
$$;

create function public.remove_product_image(p_tenant uuid, p_image uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_path text;
begin
  perform app.commerce_require(p_tenant, 'manage');
  delete from public.product_images where id = p_image and tenant_id = p_tenant returning storage_path into v_path;
  return v_path;
end;
$$;

-------------------------------------------------------------------------------
-- Manual stock changes (owner, admin). Every change is recorded.
-------------------------------------------------------------------------------
-- p_kind: stock_in / returned (+p_quantity), stock_out / damaged / lost
-- (-p_quantity), correction (set the count to p_quantity).
create function public.adjust_stock(p_tenant uuid, p_inventory uuid, p_kind text, p_quantity integer, p_reason text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  i public.inventory;
  v_delta integer;
begin
  perform app.commerce_require(p_tenant, 'manage');
  if p_kind not in ('stock_in', 'stock_out', 'correction', 'damaged', 'lost', 'returned') then
    raise exception using errcode = '22023', message = 'Invalid adjustment.';
  end if;
  if p_quantity is null or p_quantity < 0 or p_quantity > 1000000 or (p_kind <> 'correction' and p_quantity = 0) then
    raise exception using errcode = '22023', message = 'Invalid quantity.';
  end if;
  select * into i from public.inventory where id = p_inventory and tenant_id = p_tenant for update;
  if i.id is null then raise exception using errcode = 'HX059', message = 'Not found.'; end if;
  v_delta := case when p_kind in ('stock_in', 'returned') then p_quantity
                  when p_kind = 'correction' then p_quantity - i.on_hand
                  else -p_quantity end;
  -- Stock already promised to open orders cannot be removed.
  if i.on_hand + v_delta < i.reserved then
    raise exception using errcode = 'HX058',
      message = 'That would leave less stock than is reserved for open orders.';
  end if;
  update public.inventory set on_hand = on_hand + v_delta where id = i.id;
  insert into public.inventory_movements (tenant_id, inventory_id, kind, delta_on_hand, reason, actor_user_id)
  values (p_tenant, i.id, p_kind, v_delta, nullif(left(btrim(coalesce(p_reason, '')), 300), ''), auth.uid());
  return i.on_hand + v_delta;
end;
$$;

-------------------------------------------------------------------------------
-- Delivery areas (owner, admin)
-------------------------------------------------------------------------------
-- p_data: name, method, fee, free_over, eta_text, active, is_default.
create function public.save_delivery_zone(p_tenant uuid, p_zone uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_default boolean := coalesce((p_data ->> 'is_default')::boolean, false);
  v_active boolean := coalesce((p_data ->> 'active')::boolean, true);
begin
  perform app.commerce_require(p_tenant, 'manage');
  if v_default then
    update public.delivery_zones set is_default = false
     where tenant_id = p_tenant and is_default and id is distinct from p_zone;
  end if;
  if p_zone is null then
    if (select count(*) from public.delivery_zones z where z.tenant_id = p_tenant) >= 200 then
      raise exception using errcode = '22023', message = 'Too many delivery areas.';
    end if;
    insert into public.delivery_zones (tenant_id, name, method, fee, free_over, eta_text, active, is_default)
    values (p_tenant, btrim(p_data ->> 'name'), coalesce(p_data ->> 'method', 'home_delivery'),
            app.money((p_data ->> 'fee')::numeric), nullif(p_data ->> 'free_over', '')::numeric,
            nullif(btrim(coalesce(p_data ->> 'eta_text', '')), ''), v_active, v_default and v_active)
    returning id into v_id;
  else
    update public.delivery_zones set
      name = btrim(p_data ->> 'name'), method = coalesce(p_data ->> 'method', 'home_delivery'),
      fee = app.money((p_data ->> 'fee')::numeric), free_over = nullif(p_data ->> 'free_over', '')::numeric,
      eta_text = nullif(btrim(coalesce(p_data ->> 'eta_text', '')), ''), active = v_active,
      is_default = v_default and v_active
    where id = p_zone and tenant_id = p_tenant returning id into v_id;
    if v_id is null then raise exception using errcode = 'HX059', message = 'Not found.'; end if;
  end if;
  perform app.audit(p_tenant, 'delivery.zone_saved', 'tenant', p_tenant::text);
  return v_id;
exception when unique_violation then
  raise exception using errcode = 'HX057', message = 'That area name is already used.';
end;
$$;

create function public.delete_delivery_zone(p_tenant uuid, p_zone uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.commerce_require(p_tenant, 'manage');
  -- Orders keep their own snapshot of the area and fee.
  delete from public.delivery_zones where id = p_zone and tenant_id = p_tenant;
  perform app.audit(p_tenant, 'delivery.zone_deleted', 'tenant', p_tenant::text);
end;
$$;

-------------------------------------------------------------------------------
-- THE order service: every channel creates orders here
-------------------------------------------------------------------------------
-- p_customer: {name, phone (E.164), email, contact_id}
-- p_items:    [{product_id, variant_id, quantity}]   (prices are never accepted)
-- p_address:  {line1, line2, city, instructions}
-- Returns the order ID. The same p_idempotency_key returns the same order.
create function app.place_order(
  p_tenant uuid, p_source text, p_customer jsonb, p_items jsonb, p_zone uuid, p_address jsonb,
  p_payment_method text, p_note text, p_discount numeric, p_idempotency_key text,
  p_conversation uuid, p_actor uuid
)
returns uuid
language plpgsql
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
  v_id uuid := gen_random_uuid();
  v_existing uuid;
  v_lines jsonb := '[]'::jsonb;
  v_subtotal numeric(12, 2) := 0;
  v_discount numeric(12, 2) := app.money(p_discount);
  v_fee numeric(12, 2) := 0;
  v_price numeric(12, 2);
  v_qty integer;
  v_pos integer := 0;
  v_reserved boolean := false;
  v_customer uuid;
  v_name text := btrim(coalesce(p_customer ->> 'name', ''));
  v_phone text := nullif(btrim(coalesce(p_customer ->> 'phone', '')), '');
  v_email text := nullif(btrim(coalesce(p_customer ->> 'email', '')), '');
  v_contact uuid := nullif(p_customer ->> 'contact_id', '')::uuid;
  v_line1 text := nullif(left(btrim(coalesce(p_address ->> 'line1', '')), 200), '');
  v_line2 text := nullif(left(btrim(coalesce(p_address ->> 'line2', '')), 200), '');
  v_city text := nullif(left(btrim(coalesce(p_address ->> 'city', '')), 100), '');
  v_instructions text := nullif(left(btrim(coalesce(p_address ->> 'instructions', '')), 300), '');
  v_number integer;
begin
  if p_source not in ('whatsapp', 'website', 'manual') then
    raise exception using errcode = '22023', message = 'Unknown order source.';
  end if;
  if p_idempotency_key is null or char_length(p_idempotency_key) not between 8 and 100 then
    raise exception using errcode = '22023', message = 'An idempotency key is required.';
  end if;
  if not app.is_tenant_active(p_tenant) then
    raise exception using errcode = 'HX011', message = 'Workspace is not active.';
  end if;

  perform app.ensure_store(p_tenant);
  -- One order at a time per workspace: order numbers have no gaps or duplicates,
  -- and a repeated request waits here and then finds the first one's order.
  select * into s from public.stores where tenant_id = p_tenant for update;
  select o.id into v_existing from public.orders o
   where o.tenant_id = p_tenant and o.idempotency_key = p_idempotency_key;
  if v_existing is not null then return v_existing; end if;

  if p_payment_method = 'cod' and not s.cod_enabled then
    raise exception using errcode = 'HX053', message = 'Cash on delivery is not available.';
  elsif p_payment_method = 'online' and not s.online_payment_enabled then
    raise exception using errcode = 'HX053', message = 'Online payment is not available.';
  elsif p_payment_method is null or p_payment_method not in ('cod', 'online') then
    raise exception using errcode = '22023', message = 'Unknown payment method.';
  end if;

  if v_name = '' or char_length(v_name) > 120 then
    raise exception using errcode = 'HX055', message = 'The customer''s name is required.';
  end if;
  if v_phone is not null and v_phone !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception using errcode = 'HX055', message = 'The phone number is not valid.';
  end if;
  -- A website order must carry a phone number. A WhatsApp order may come from a
  -- contact WhatsApp gives no number for; it is then tied to that contact.
  if v_phone is null and (p_source = 'website' or (p_source = 'whatsapp' and v_contact is null)) then
    raise exception using errcode = 'HX055', message = 'A phone number is required.';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) not between 1 and 50 then
    raise exception using errcode = 'HX055', message = 'An order needs between 1 and 50 items.';
  end if;

  -- Items, in a fixed order so two orders for the same products never deadlock.
  for r in
    select (e ->> 'product_id')::uuid as product_id, nullif(e ->> 'variant_id', '')::uuid as variant_id,
           (e ->> 'quantity')::integer as quantity
      from jsonb_array_elements(p_items) e
     order by 1, 2 nulls first
  loop
    v_qty := r.quantity;
    if v_qty is null or v_qty not between 1 and 999 then
      raise exception using errcode = 'HX055', message = 'Quantities must be between 1 and 999.';
    end if;
    select * into p from public.products
     where id = r.product_id and tenant_id = p_tenant and status = 'active';
    if p.id is null then
      raise exception using errcode = 'HX051', message = 'A product is not available.';
    end if;
    v := null;
    if r.variant_id is not null then
      select * into v from public.product_variants
       where id = r.variant_id and product_id = p.id and tenant_id = p_tenant and active;
      if v.id is null then
        raise exception using errcode = 'HX051', message = 'A product option is not available.';
      end if;
    elsif exists (select 1 from public.product_variants x where x.product_id = p.id and x.active) then
      raise exception using errcode = 'HX055', message = 'Choose an option for ' || p.name || '.';
    end if;
    v_price := coalesce(v.price_override, p.price);

    i := null;
    if p.track_inventory then
      select * into i from public.inventory
       where product_id = p.id and variant_id is not distinct from v.id for update;
      if i.id is null or i.on_hand - i.reserved < v_qty then
        raise exception using errcode = 'HX050',
          message = 'Not enough stock for ' || p.name || coalesce(' (' || v.name || ')', '') || '.',
          detail = coalesce(greatest(i.on_hand - i.reserved, 0), 0)::text;
      end if;
      update public.inventory set reserved = reserved + v_qty where id = i.id;
      v_reserved := true;
    end if;

    v_subtotal := v_subtotal + v_price * v_qty;
    v_lines := v_lines || jsonb_build_object(
      'product_id', p.id, 'variant_id', v.id, 'inventory_id', i.id, 'name', p.name,
      'sku', coalesce(v.sku, p.sku), 'variant', v.name, 'unit_price', v_price, 'quantity', v_qty,
      'line_total', v_price * v_qty, 'position', v_pos);
    v_pos := v_pos + 1;
  end loop;

  -- Only staff entering an order by hand may give a discount.
  if v_discount < 0 or v_discount > v_subtotal or (v_discount > 0 and p_source <> 'manual') then
    raise exception using errcode = 'HX055', message = 'The discount is not valid.';
  end if;

  -- Delivery: the fee comes from the workspace's own area, never from the caller.
  if p_zone is not null then
    select * into z from public.delivery_zones where id = p_zone and tenant_id = p_tenant and active;
    if z.id is null then
      raise exception using errcode = 'HX054', message = 'That delivery area is not available.';
    end if;
  elsif exists (select 1 from public.delivery_zones x where x.tenant_id = p_tenant and x.active) then
    select * into z from public.delivery_zones where tenant_id = p_tenant and active and is_default;
    if z.id is null then
      raise exception using errcode = 'HX054', message = 'Choose a delivery area.';
    end if;
  end if;
  if z.id is not null then
    v_fee := case when z.free_over is not null and v_subtotal - v_discount >= z.free_over then 0 else z.fee end;
    if z.method = 'home_delivery' and v_line1 is null then
      raise exception using errcode = 'HX055', message = 'A delivery address is required.';
    end if;
  end if;

  -- Customer: matched by phone inside this workspace only.
  if v_contact is not null and not exists
       (select 1 from public.contacts c where c.id = v_contact and c.tenant_id = p_tenant) then
    v_contact := null;
  end if;
  if v_phone is not null then
    insert into public.customers (tenant_id, name, phone_e164, email, contact_id)
    values (p_tenant, v_name, v_phone, v_email, v_contact)
    on conflict (tenant_id, phone_e164) where phone_e164 is not null do update
      set name = excluded.name, email = coalesce(excluded.email, public.customers.email),
          contact_id = coalesce(excluded.contact_id, public.customers.contact_id)
    returning id into v_customer;
  else
    if v_contact is not null then
      select c.id into v_customer from public.customers c
       where c.tenant_id = p_tenant and c.contact_id = v_contact
       order by c.created_at limit 1 for update;
    end if;
    if v_customer is null then
      insert into public.customers (tenant_id, name, email, contact_id)
      values (p_tenant, v_name, v_email, v_contact)
      returning id into v_customer;
    else
      update public.customers set name = v_name where id = v_customer;
    end if;
  end if;
  update public.customers
     set first_order_at = coalesce(first_order_at, now()), last_order_at = now()
   where id = v_customer;
  if v_line1 is not null then
    insert into public.customer_addresses (tenant_id, customer_id, line1, line2, city, instructions)
    values (p_tenant, v_customer, v_line1, v_line2, v_city, v_instructions)
    on conflict (customer_id, lower(btrim(line1)), lower(coalesce(btrim(city), ''))) do update
      set line2 = excluded.line2, instructions = excluded.instructions, last_used_at = now();
  end if;

  update public.stores set next_order_no = next_order_no + 1 where tenant_id = p_tenant
  returning next_order_no - 1 into v_number;

  insert into public.orders
    (id, tenant_id, order_number, customer_id, source, payment_method, stock_state, subtotal,
     discount_total, delivery_fee, tax_total, grand_total, currency, customer_snapshot,
     delivery_zone_id, delivery_snapshot, delivery_address_snapshot, customer_note,
     idempotency_key, tracking_token, conversation_id, created_by)
  values
    (v_id, p_tenant, s.order_prefix || '-' || lpad(v_number::text, 5, '0'), v_customer, p_source,
     p_payment_method, case when v_reserved then 'reserved' else 'none' end, v_subtotal, v_discount,
     v_fee, 0, v_subtotal - v_discount + v_fee, s.currency,
     jsonb_strip_nulls(jsonb_build_object('name', v_name, 'phone', v_phone, 'email', v_email)),
     z.id,
     case when z.id is null then '{}'::jsonb else jsonb_strip_nulls(jsonb_build_object(
       'name', z.name, 'method', z.method, 'fee', z.fee, 'free_over', z.free_over, 'eta', z.eta_text)) end,
     jsonb_strip_nulls(jsonb_build_object('line1', v_line1, 'line2', v_line2, 'city', v_city,
                                          'instructions', v_instructions)),
     nullif(left(btrim(coalesce(p_note, '')), 500), ''), p_idempotency_key,
     encode(extensions.gen_random_bytes(24), 'hex'),
     (select c.id from public.conversations c where c.id = p_conversation and c.tenant_id = p_tenant),
     p_actor);

  insert into public.order_items
    (tenant_id, order_id, product_id, variant_id, inventory_id, product_name_snapshot, sku_snapshot,
     variant_snapshot, unit_price, quantity, line_total, position)
  select p_tenant, v_id, l.product_id, l.variant_id, l.inventory_id, l.name, l.sku, l.variant,
         l.unit_price, l.quantity, l.line_total, l.position
    from jsonb_to_recordset(v_lines) as l(product_id uuid, variant_id uuid, inventory_id uuid, name text,
           sku text, variant text, unit_price numeric, quantity integer, line_total numeric, position integer);
  insert into public.inventory_movements (tenant_id, inventory_id, kind, delta_reserved, order_id, actor_user_id)
  select p_tenant, l.inventory_id, 'reserve', l.quantity, v_id, p_actor
    from jsonb_to_recordset(v_lines) as l(inventory_id uuid, quantity integer)
   where l.inventory_id is not null;
  insert into public.order_status_history (tenant_id, order_id, from_status, to_status, actor_type, actor_user_id)
  values (p_tenant, v_id, null, 'pending',
          case p_source when 'manual' then 'user' when 'whatsapp' then 'assistant' else 'customer' end, p_actor);

  -- Tell the owner, if they asked for it. Never allowed to fail the order.
  begin
    perform app.owner_notify(p_tenant, 'order_created', 'order:' || v_id::text || ':created',
                             p_conversation, jsonb_build_object('order_id', v_id));
  exception when others then
    raise warning 'order notification not created: %', sqlstate;
  end;
  return v_id;
end;
$$;
revoke all on function app.place_order(uuid, text, jsonb, jsonb, uuid, jsonb, text, text, numeric, text, uuid, uuid)
  from public, anon, authenticated;

-- Dashboard: an order entered by hand.
create function public.create_manual_order(
  p_tenant uuid, p_customer jsonb, p_items jsonb, p_zone uuid, p_address jsonb,
  p_payment_method text, p_note text, p_discount numeric, p_idempotency_key text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.commerce_require(p_tenant, 'orders');
  return app.place_order(p_tenant, 'manual', p_customer, p_items, p_zone, p_address,
                         p_payment_method, p_note, p_discount, p_idempotency_key, null, auth.uid());
end;
$$;

-------------------------------------------------------------------------------
-- Stock steps of an order (each at most once; see orders.stock_state)
-------------------------------------------------------------------------------
create function app.order_stock(p_order uuid, p_step text, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.orders;
  r record;
begin
  select * into o from public.orders where id = p_order for update;
  if o.id is null or o.stock_state <> 'reserved' then return; end if;
  for r in
    select oi.inventory_id, sum(oi.quantity)::integer as quantity from public.order_items oi
     where oi.order_id = p_order and oi.inventory_id is not null
     group by oi.inventory_id order by oi.inventory_id
  loop
    perform 1 from public.inventory where id = r.inventory_id for update;
    if p_step = 'release' then
      update public.inventory set reserved = greatest(reserved - r.quantity, 0) where id = r.inventory_id;
      insert into public.inventory_movements (tenant_id, inventory_id, kind, delta_reserved, order_id, actor_user_id)
      values (o.tenant_id, r.inventory_id, 'release', -r.quantity, p_order, p_actor);
    else
      update public.inventory
         set on_hand = greatest(on_hand - r.quantity, 0), reserved = greatest(reserved - r.quantity, 0)
       where id = r.inventory_id;
      insert into public.inventory_movements
        (tenant_id, inventory_id, kind, delta_on_hand, delta_reserved, order_id, actor_user_id)
      values (o.tenant_id, r.inventory_id, 'fulfil', -r.quantity, -r.quantity, p_order, p_actor);
    end if;
  end loop;
  update public.orders
     set stock_state = case when p_step = 'release' then 'released' else 'fulfilled' end
   where id = p_order;
end;
$$;
revoke all on function app.order_stock(uuid, text, uuid) from public, anon, authenticated;

-------------------------------------------------------------------------------
-- Order status: only the allowed steps
-------------------------------------------------------------------------------
create function app.order_transition_allowed(p_from text, p_to text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select (p_from, p_to) in (
    ('pending', 'confirmed'), ('pending', 'cancelled'),
    ('confirmed', 'processing'), ('confirmed', 'ready_to_ship'), ('confirmed', 'cancelled'),
    ('processing', 'ready_to_ship'), ('processing', 'cancelled'),
    ('ready_to_ship', 'shipped'), ('ready_to_ship', 'delivered'), ('ready_to_ship', 'cancelled'),
    ('shipped', 'delivered')
  );
$$;

create function app.change_order_status(
  p_tenant uuid, p_order uuid, p_status text, p_reason text, p_actor uuid, p_actor_type text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.orders;
  v_reason text := nullif(left(btrim(coalesce(p_reason, '')), 300), '');
begin
  select * into o from public.orders where id = p_order and tenant_id = p_tenant for update;
  if o.id is null then raise exception using errcode = 'HX059', message = 'Not found.'; end if;
  if o.order_status = p_status then return o.order_status; end if;
  if not app.order_transition_allowed(o.order_status, p_status) then
    raise exception using errcode = 'HX052',
      message = 'An order cannot go from ' || o.order_status || ' to ' || coalesce(p_status, '?') || '.';
  end if;
  if p_status = 'cancelled' and v_reason is null then
    raise exception using errcode = 'HX055', message = 'A reason is required to cancel an order.';
  end if;

  if p_status = 'cancelled' then
    perform app.order_stock(o.id, 'release', p_actor);
  elsif p_status in ('shipped', 'delivered') then
    perform app.order_stock(o.id, 'fulfil', p_actor);
  end if;
  update public.orders set
    order_status = p_status,
    confirmed_at = case when p_status = 'confirmed' then now() else confirmed_at end,
    cancelled_at = case when p_status = 'cancelled' then now() else cancelled_at end,
    cancel_reason = case when p_status = 'cancelled' then v_reason else cancel_reason end,
    fulfillment_status = case when p_status in ('shipped', 'delivered') then 'fulfilled' else fulfillment_status end
  where id = o.id;
  insert into public.order_status_history
    (tenant_id, order_id, from_status, to_status, reason, actor_type, actor_user_id)
  values (p_tenant, o.id, o.order_status, p_status, v_reason, p_actor_type, p_actor);
  begin
    perform app.owner_notify(p_tenant, 'order_status', 'order:' || o.id::text || ':' || p_status,
                             o.conversation_id, jsonb_build_object('order_id', o.id, 'status', p_status));
  exception when others then
    raise warning 'order notification not created: %', sqlstate;
  end;
  return p_status;
end;
$$;
revoke all on function app.change_order_status(uuid, uuid, text, text, uuid, text) from public, anon, authenticated;

create function public.set_order_status(p_tenant uuid, p_order uuid, p_status text, p_reason text default null)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.commerce_require(p_tenant, 'orders');
  return app.change_order_status(p_tenant, p_order, p_status, p_reason, auth.uid(), 'user');
end;
$$;

create function public.set_order_internal_note(p_tenant uuid, p_order uuid, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.commerce_require(p_tenant, 'orders');
  update public.orders set internal_note = nullif(left(btrim(coalesce(p_note, '')), 1000), '')
   where id = p_order and tenant_id = p_tenant;
  if not found then raise exception using errcode = 'HX059', message = 'Not found.'; end if;
end;
$$;

-------------------------------------------------------------------------------
-- Payments received (cash on delivery, bank transfer…). Separate from status.
-------------------------------------------------------------------------------
create function public.record_order_payment(
  p_tenant uuid, p_order uuid, p_amount numeric, p_method text, p_note text default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.orders;
  v_amount numeric(12, 2) := app.money(p_amount);
  v_paid numeric(12, 2);
begin
  perform app.commerce_require(p_tenant, 'orders');
  if p_method not in ('cod', 'bank_transfer', 'other') then
    raise exception using errcode = '22023', message = 'Unknown payment method.';
  end if;
  select * into o from public.orders where id = p_order and tenant_id = p_tenant for update;
  if o.id is null then raise exception using errcode = 'HX059', message = 'Not found.'; end if;
  if o.order_status = 'cancelled' then
    raise exception using errcode = 'HX052', message = 'This order was cancelled.';
  end if;
  if v_amount <= 0 or o.amount_paid + v_amount > o.grand_total then
    raise exception using errcode = 'HX055', message = 'The amount is more than the balance due.';
  end if;
  insert into public.order_payments (tenant_id, order_id, method, amount, note, recorded_by)
  values (p_tenant, o.id, p_method, v_amount, nullif(left(btrim(coalesce(p_note, '')), 300), ''), auth.uid());
  v_paid := o.amount_paid + v_amount;
  update public.orders
     set amount_paid = v_paid,
         payment_status = case when v_paid >= grand_total then 'paid' else payment_status end
   where id = o.id;
  perform app.audit(p_tenant, 'order.payment_recorded', 'order', o.id::text,
                    jsonb_build_object('amount', v_amount, 'method', p_method));
  return case when v_paid >= o.grand_total then 'paid' else o.payment_status end;
end;
$$;

revoke all on function
  public.save_store_settings(uuid, jsonb),
  public.save_product_category(uuid, uuid, text),
  public.delete_product_category(uuid, uuid),
  public.save_product(uuid, uuid, jsonb),
  public.save_product_variant(uuid, uuid, uuid, jsonb),
  public.add_product_image(uuid, uuid, text, text),
  public.remove_product_image(uuid, uuid),
  public.adjust_stock(uuid, uuid, text, integer, text),
  public.save_delivery_zone(uuid, uuid, jsonb),
  public.delete_delivery_zone(uuid, uuid),
  public.create_manual_order(uuid, jsonb, jsonb, uuid, jsonb, text, text, numeric, text),
  public.set_order_status(uuid, uuid, text, text),
  public.set_order_internal_note(uuid, uuid, text),
  public.record_order_payment(uuid, uuid, numeric, text, text)
from public, anon;
grant execute on function
  public.save_store_settings(uuid, jsonb),
  public.save_product_category(uuid, uuid, text),
  public.delete_product_category(uuid, uuid),
  public.save_product(uuid, uuid, jsonb),
  public.save_product_variant(uuid, uuid, uuid, jsonb),
  public.add_product_image(uuid, uuid, text, text),
  public.remove_product_image(uuid, uuid),
  public.adjust_stock(uuid, uuid, text, integer, text),
  public.save_delivery_zone(uuid, uuid, jsonb),
  public.delete_delivery_zone(uuid, uuid),
  public.create_manual_order(uuid, jsonb, jsonb, uuid, jsonb, text, text, numeric, text),
  public.set_order_status(uuid, uuid, text, text),
  public.set_order_internal_note(uuid, uuid, text),
  public.record_order_payment(uuid, uuid, numeric, text, text)
to authenticated;

-------------------------------------------------------------------------------
-- Owner notifications for orders (the columns and app.owner_notify already
-- exist; this is the switch for them, next to the existing preferences).
-------------------------------------------------------------------------------
create function public.save_owner_order_notification_settings(
  p_tenant uuid, p_new_orders boolean, p_status_changes boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.require_notification_manager(p_tenant);
  insert into public.owner_notification_settings
    (tenant_id, notify_new_orders, notify_order_status_changes, updated_by)
  values (p_tenant, coalesce(p_new_orders, false), coalesce(p_status_changes, false), auth.uid())
  on conflict (tenant_id) do update set
    notify_new_orders = excluded.notify_new_orders,
    notify_order_status_changes = excluded.notify_order_status_changes,
    updated_by = excluded.updated_by;
end;
$$;
revoke all on function public.save_owner_order_notification_settings(uuid, boolean, boolean) from public, anon;
grant execute on function public.save_owner_order_notification_settings(uuid, boolean, boolean) to authenticated;
