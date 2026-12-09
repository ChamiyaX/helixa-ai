-- Rollback for 20261230300000_business_management_modules.sql (run manually,
-- then: delete from supabase_migrations.schema_migrations where version = '20261230300000';).
-- Restores the pre-audit save_product / adjust_stock / save_customer bodies.
-- Manual text knowledge sources are deleted (their chunks cascade) because the
-- original type check does not allow them. Global AI instructions are dropped.
begin;
drop function if exists public.admin_save_global_ai_behavior(text, integer);
drop table if exists public.platform_ai_settings;

drop function if exists public.create_text_source(uuid, text, text);
drop function if exists public.update_text_source(uuid, text, text);
delete from public.knowledge_sources where type = 'text';
alter table public.knowledge_sources
  drop constraint if exists knowledge_sources_text_body,
  drop column if exists text_body,
  drop constraint knowledge_sources_type_check,
  add constraint knowledge_sources_type_check check (type in ('file', 'url', 'faq'));

drop trigger if exists order_status_history_audit on public.order_status_history;
drop function if exists app.audit_order_status();
drop function if exists public.delete_product(uuid, uuid);
drop function if exists public.save_business_profile(uuid, jsonb);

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
  update public.inventory set on_hand = on_hand + v_delta where id = i.id;
  insert into public.inventory_movements (tenant_id, inventory_id, kind, delta_on_hand, reason, actor_user_id)
  values (p_tenant, i.id, p_kind, v_delta, nullif(left(btrim(coalesce(p_reason, '')), 300), ''), auth.uid());
  return i.on_hand + v_delta;
end;
$$;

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
begin
  perform app.commerce_require(p_tenant, 'orders');
  if char_length(v_name) not between 1 and 120 or char_length(v_email) > 254 or char_length(v_notes) > 2000 then
    raise exception using errcode = '22023', message = 'Invalid customer details.';
  end if;
  update public.customers set name = v_name, email = v_email, notes = v_notes
  where id = p_customer and tenant_id = p_tenant;
  if not found then
    raise exception using errcode = 'HX059', message = 'Not found.';
  end if;
  perform app.audit(p_tenant, 'customer.updated', 'customer', p_customer::text);
end;
$$;

drop function if exists app.row_changes(jsonb, jsonb, text[]);
commit;
