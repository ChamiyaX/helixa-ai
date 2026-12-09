-- Centralized Business Management, part 3: per-business modules and the
-- Global AI Behavior.
--
--   A. Business profile: save_business_profile (category, address, website,
--      social links; the columns were added in part 2).
--   B. Products: delete_product (safe: refused while stock is reserved or an
--      order is open; past orders keep their snapshots), and save_product now
--      records previous and new values in the audit log.
--   C. Inventory: adjust_stock is audited with the before/after count.
--   D. Customers: save_customer is audited with the changed field NAMES only
--      (customer details are personal data and the audit log outlives them).
--   E. Orders: every status change by a person is audited (from, to, reason).
--   F. Knowledge: a "text" source type (manual text), indexed by the worker
--      like an FAQ; editing it removes the old chunks at once.
--   G. Global AI Behavior: one platform-wide instruction text, edited only by
--      platform admins (aal2), read by the AI worker for every business, placed
--      after the protected platform rules and before the business's own data.
--
-- Rollback: supabase/rollbacks/20261230300000_business_management_modules.down.sql

-------------------------------------------------------------------------------
-- Shared: {field: {from, to}} for the fields that changed
-------------------------------------------------------------------------------
create function app.row_changes(p_old jsonb, p_new jsonb, p_fields text[])
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(f, jsonb_build_object('from', p_old -> f, 'to', p_new -> f)), '{}'::jsonb)
    from unnest(p_fields) f
   where (p_old -> f) is distinct from (p_new -> f);
$$;
revoke all on function app.row_changes(jsonb, jsonb, text[]) from public, anon, authenticated;

-------------------------------------------------------------------------------
-- A. Business profile
-------------------------------------------------------------------------------
-- p_data: business_category, address, website, social_links {network: url}.
-- Name, description, phone and email are saved by save_store_settings.
create function public.save_business_profile(p_tenant uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old jsonb;
  v_new jsonb;
  v_category text := nullif(btrim(coalesce(p_data ->> 'business_category', '')), '');
  v_address text := nullif(btrim(coalesce(p_data ->> 'address', '')), '');
  v_website text := nullif(btrim(coalesce(p_data ->> 'website', '')), '');
  v_links jsonb := coalesce(p_data -> 'social_links', '{}'::jsonb);
  k text;
  v jsonb;
  v_clean jsonb := '{}'::jsonb;
begin
  perform app.commerce_require(p_tenant, 'manage');
  perform app.ensure_store(p_tenant);
  if char_length(v_category) > 60 or char_length(v_address) > 300
     or (v_website is not null and (char_length(v_website) > 300 or v_website !~* '^https?://[^\s]+$')) then
    raise exception using errcode = '22023', message = 'Invalid business profile.';
  end if;
  if jsonb_typeof(v_links) <> 'object' then
    raise exception using errcode = '22023', message = 'Invalid social links.';
  end if;
  for k, v in select * from jsonb_each(v_links) loop
    if k not in ('facebook', 'instagram', 'tiktok', 'youtube', 'x', 'linkedin') then
      raise exception using errcode = '22023', message = 'Unknown social network.';
    end if;
    if jsonb_typeof(v) <> 'string' then
      raise exception using errcode = '22023', message = 'Invalid social link.';
    end if;
    if btrim(v #>> '{}') <> '' then
      if char_length(btrim(v #>> '{}')) > 300 or btrim(v #>> '{}') !~* '^https?://[^\s]+$' then
        raise exception using errcode = '22023', message = 'Social links must start with https://';
      end if;
      v_clean := v_clean || jsonb_build_object(k, btrim(v #>> '{}'));
    end if;
  end loop;

  select to_jsonb(s) into v_old from public.stores s where s.tenant_id = p_tenant for update;
  update public.stores
     set business_category = v_category, address = v_address, website = v_website, social_links = v_clean,
         updated_at = now()
   where tenant_id = p_tenant;
  select to_jsonb(s) into v_new from public.stores s where s.tenant_id = p_tenant;
  if v_old is distinct from v_new then
    perform app.audit(p_tenant, 'store.profile_updated', 'tenant', p_tenant::text,
      jsonb_build_object('changes', app.row_changes(v_old, v_new,
        array['business_category', 'address', 'website', 'social_links'])));
  end if;
end;
$$;
revoke all on function public.save_business_profile(uuid, jsonb) from public, anon;
grant execute on function public.save_business_profile(uuid, jsonb) to authenticated;

-------------------------------------------------------------------------------
-- B. Products
-------------------------------------------------------------------------------
-- Same as 20261216100000_commerce_foundation.sql, plus previous/new values.
create or replace function public.save_product(p_tenant uuid, p_product uuid, p_data jsonb)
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
  v_old jsonb;
  v_new jsonb;
  v_fields constant text[] := array['name', 'description', 'sku', 'price', 'cost_price', 'compare_at_price',
    'status', 'category_id', 'featured', 'track_inventory', 'low_stock_threshold'];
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
    select to_jsonb(p) into v_new from public.products p where p.id = v_id;
    perform app.audit(p_tenant, 'product.created', 'product', v_id::text,
      jsonb_build_object('name', v_new ->> 'name', 'price', v_new -> 'price', 'status', v_new ->> 'status'));
  else
    select to_jsonb(p) into v_old from public.products p
     where p.id = p_product and p.tenant_id = p_tenant for update;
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
    select to_jsonb(p) into v_new from public.products p where p.id = v_id;
    -- Descriptions can be long: record that it changed, not the text.
    v_old := v_old || jsonb_build_object('description', md5(coalesce(v_old ->> 'description', '')));
    v_new := v_new || jsonb_build_object('description', md5(coalesce(v_new ->> 'description', '')));
    perform app.audit(p_tenant, 'product.updated', 'product', v_id::text,
      jsonb_build_object('name', v_new ->> 'name', 'changes',
        app.row_changes(v_old, v_new, v_fields) - 'description'
        || case when v_old ->> 'description' is distinct from v_new ->> 'description'
                then jsonb_build_object('description', jsonb_build_object('from', 'previous text', 'to', 'new text'))
                else '{}'::jsonb end));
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

-- Delete a product permanently. Refused (HX071) while any of its stock is
-- reserved or an open order contains it: archive it instead. Past orders keep
-- their item snapshots (order_items.product_id becomes null). Returns the
-- picture paths so the caller can remove the files.
create function public.delete_product(p_tenant uuid, p_product uuid)
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  p public.products;
  v_paths text[];
begin
  perform app.commerce_require(p_tenant, 'manage');
  select * into p from public.products where id = p_product and tenant_id = p_tenant for update;
  if p.id is null then raise exception using errcode = 'HX059', message = 'Not found.'; end if;
  if exists (select 1 from public.inventory i where i.product_id = p.id and i.reserved > 0)
     or exists (select 1 from public.order_items oi join public.orders o on o.id = oi.order_id
                 where oi.product_id = p.id and o.order_status not in ('delivered', 'cancelled')) then
    raise exception using errcode = 'HX071',
      message = 'This product is in open orders. Archive it instead, or finish those orders first.';
  end if;
  select coalesce(array_agg(i.storage_path), '{}') into v_paths
    from public.product_images i where i.product_id = p.id;
  -- Variants, pictures, stock rows and their movements go with the product.
  delete from public.products where id = p.id;
  perform app.audit(p_tenant, 'product.deleted', 'product', p.id::text,
    jsonb_build_object('name', p.name, 'sku', p.sku, 'price', p.price, 'status', p.status));
  return v_paths;
end;
$$;
revoke all on function public.delete_product(uuid, uuid) from public, anon;
grant execute on function public.delete_product(uuid, uuid) to authenticated;

-------------------------------------------------------------------------------
-- C. Inventory: same as before, plus an audit entry with the before/after count.
-------------------------------------------------------------------------------
create or replace function public.adjust_stock(p_tenant uuid, p_inventory uuid, p_kind text, p_quantity integer, p_reason text)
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
  update public.inventory set on_hand = on_hand + v_delta, updated_at = now() where id = i.id;
  insert into public.inventory_movements (tenant_id, inventory_id, kind, delta_on_hand, reason, actor_user_id)
  values (p_tenant, i.id, p_kind, v_delta, nullif(left(btrim(coalesce(p_reason, '')), 300), ''), auth.uid());
  perform app.audit(p_tenant, 'inventory.adjusted', 'product', i.product_id::text,
    jsonb_build_object('inventory_id', i.id, 'variant_id', i.variant_id, 'kind', p_kind,
                       'changes', jsonb_build_object('on_hand', jsonb_build_object('from', i.on_hand, 'to', i.on_hand + v_delta)),
                       'reason', nullif(left(btrim(coalesce(p_reason, '')), 300), '')));
  return i.on_hand + v_delta;
end;
$$;

-------------------------------------------------------------------------------
-- D. Customers: same as before; the audit names the changed fields only.
-------------------------------------------------------------------------------
create or replace function public.save_customer(p_tenant uuid, p_customer uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := btrim(coalesce(p_data ->> 'name', ''));
  v_email text := nullif(btrim(coalesce(p_data ->> 'email', '')), '');
  v_notes text := coalesce(p_data ->> 'notes', '');
  c public.customers;
begin
  perform app.commerce_require(p_tenant, 'orders');
  if char_length(v_name) not between 1 and 120 or char_length(v_email) > 254 or char_length(v_notes) > 2000 then
    raise exception using errcode = '22023', message = 'Invalid customer details.';
  end if;
  select * into c from public.customers where id = p_customer and tenant_id = p_tenant for update;
  if c.id is null then
    raise exception using errcode = 'HX059', message = 'Not found.';
  end if;
  update public.customers set name = v_name, email = v_email, notes = v_notes, updated_at = now()
  where id = c.id;
  perform app.audit(p_tenant, 'customer.updated', 'customer', p_customer::text,
    jsonb_build_object('fields', to_jsonb(array_remove(array[
      case when c.name is distinct from v_name then 'name' end,
      case when c.email is distinct from v_email then 'email' end,
      case when c.notes is distinct from v_notes then 'notes' end], null))));
end;
$$;

-------------------------------------------------------------------------------
-- E. Orders: audit every status change made by a person.
-------------------------------------------------------------------------------
create function app.audit_order_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and new.from_status is distinct from new.to_status then
    perform app.audit(new.tenant_id,
      case when new.to_status = 'cancelled' then 'order.cancelled' else 'order.status_changed' end,
      'order', new.order_id::text,
      jsonb_build_object('changes', jsonb_build_object('status',
                           jsonb_build_object('from', new.from_status, 'to', new.to_status)),
                         'reason', new.reason));
  end if;
  return new;
end;
$$;
revoke all on function app.audit_order_status() from public, anon, authenticated;
create trigger order_status_history_audit after insert on public.order_status_history
  for each row execute function app.audit_order_status();

-------------------------------------------------------------------------------
-- F. Knowledge: manual text sources
-------------------------------------------------------------------------------
alter table public.knowledge_sources drop constraint knowledge_sources_type_check;
alter table public.knowledge_sources
  add constraint knowledge_sources_type_check check (type in ('file', 'url', 'faq', 'text')),
  add column text_body text check (char_length(text_body) between 1 and 20000),
  add constraint knowledge_sources_text_body check (type <> 'text' or text_body is not null);
grant select (text_body) on public.knowledge_sources to authenticated;

create function public.create_text_source(p_tenant uuid, p_title text, p_body text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_title text := btrim(coalesce(p_title, ''));
  v_body text := btrim(coalesce(p_body, ''));
  v_id uuid;
begin
  perform app.require_knowledge_manager(p_tenant);
  if char_length(v_title) not between 1 and 200 or char_length(v_body) not between 1 and 20000 then
    raise exception using errcode = '22023', message = 'Title must be 1–200 and text 1–20000 characters.';
  end if;
  perform app.check_knowledge_quota(p_tenant);
  insert into public.knowledge_sources (tenant_id, type, title, text_body, created_by)
  values (p_tenant, 'text', v_title, v_body, auth.uid())
  returning id into v_id;
  perform app.audit(p_tenant, 'knowledge.source_created', 'knowledge_source', v_id::text,
                    jsonb_build_object('type', 'text', 'title', v_title));
  return v_id;
end;
$$;

-- Editing removes the old text from search immediately (it is now wrong).
create function public.update_text_source(p_source uuid, p_title text, p_body text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_src public.knowledge_sources;
  v_title text := btrim(coalesce(p_title, ''));
  v_body text := btrim(coalesce(p_body, ''));
begin
  select * into v_src from public.knowledge_sources s where s.id = p_source for update;
  if v_src.id is null then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  perform app.require_knowledge_manager(v_src.tenant_id);
  if v_src.type <> 'text' then
    raise exception using errcode = '22023', message = 'Only text entries can be edited here.';
  end if;
  if char_length(v_title) not between 1 and 200 or char_length(v_body) not between 1 and 20000 then
    raise exception using errcode = '22023', message = 'Title must be 1–200 and text 1–20000 characters.';
  end if;
  delete from public.knowledge_documents d where d.source_id = v_src.id;
  update public.knowledge_sources
     set title = v_title, text_body = v_body,
         revision = revision + 1, indexed_revision = null, status = 'queued', queued_at = now(),
         processing_started_at = null, error_code = null, error_message = null, attempts = 0,
         document_count = 0, chunk_count = 0
   where id = v_src.id;
  perform app.audit(v_src.tenant_id, 'knowledge.source_updated', 'knowledge_source', v_src.id::text,
    jsonb_build_object('type', 'text',
      'changes', app.row_changes(jsonb_build_object('title', v_src.title), jsonb_build_object('title', v_title),
                                 array['title'])));
  return v_src.id;
end;
$$;
revoke all on function
  public.create_text_source(uuid, text, text),
  public.update_text_source(uuid, text, text)
from public, anon;
grant execute on function
  public.create_text_source(uuid, text, text),
  public.update_text_source(uuid, text, text)
to authenticated, service_role;

-------------------------------------------------------------------------------
-- G. Global AI Behavior (one row for the whole platform)
-------------------------------------------------------------------------------
create table public.platform_ai_settings (
  id boolean primary key default true check (id),
  instructions text not null default '' check (char_length(instructions) <= 4000),
  version integer not null default 1 check (version > 0),
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);
comment on table public.platform_ai_settings is
  'Global AI Behavior: shared instructions for every business assistant. Platform admins only.';
insert into public.platform_ai_settings (id) values (true);

alter table public.platform_ai_settings enable row level security;
revoke all on public.platform_ai_settings from anon, authenticated;
-- Staff read it in the admin area; business users never see or change it.
grant select on public.platform_ai_settings to authenticated;
create policy platform_ai_settings_staff on public.platform_ai_settings for select to authenticated
  using (app.is_platform_staff());
-- The AI worker reads it for every business (it holds no business data).
grant select on public.platform_ai_settings to helixa_worker;
create policy platform_ai_settings_worker on public.platform_ai_settings for select to helixa_worker
  using (true);

-- p_version: the version the editor loaded (optimistic lock, HX072 if stale).
create function public.admin_save_global_ai_behavior(p_instructions text, p_version integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.platform_ai_settings;
  v_text text := btrim(coalesce(p_instructions, ''));
begin
  perform app.require_platform_admin();
  if char_length(v_text) > 4000 then
    raise exception using errcode = '22023', message = 'At most 4000 characters.';
  end if;
  select * into s from public.platform_ai_settings where id for update;
  if s.version <> p_version then
    raise exception using errcode = 'HX072', message = 'Someone else changed it. Reload and try again.';
  end if;
  if s.instructions = v_text then return s.version; end if;
  update public.platform_ai_settings
     set instructions = v_text, version = version + 1, updated_by = auth.uid(), updated_at = now()
   where id;
  perform app.admin_audit(null, 'ai.global_behavior_updated', 'platform_ai_settings', 'global',
    jsonb_build_object('version', s.version + 1,
                       'changes', jsonb_build_object('instructions',
                         jsonb_build_object('from', s.instructions, 'to', v_text))));
  return s.version + 1;
end;
$$;
revoke all on function public.admin_save_global_ai_behavior(text, integer) from public, anon;
grant execute on function public.admin_save_global_ai_behavior(text, integer) to authenticated;
