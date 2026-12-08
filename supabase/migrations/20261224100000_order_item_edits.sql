-- Order management, part 9: changing the items of an order before it is sent.
--
-- A customer who rings to add an item or take one off does not need a new
-- order. Staff change quantities, remove lines and add products while the
-- order is pending, confirmed or being prepared. The rules:
--   * a line that stays keeps the price it was ordered at; a line that is
--     added takes today's price from the catalog (never from the caller);
--   * stock reservations follow the change exactly, and more can only be
--     added if it is in stock;
--   * the delivery fee is worked out again from the delivery area as it was
--     saved on the order; the discount is kept;
--   * the new total cannot be less than what has already been received;
--   * an order with an invoice cannot be changed (the invoice shows these
--     items), nor one that is ready to ship, sent or cancelled.

alter table public.orders add column items_edited_at timestamptz;

-- p_changes: [{item_id, quantity}]  quantity 0 removes the line.
-- p_add:     [{product_id, variant_id, quantity}]
-- Lines that are not mentioned stay as they are. Returns the new total.
create function public.update_order_items(p_tenant uuid, p_order uuid, p_changes jsonb, p_add jsonb)
returns numeric
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.orders;
  p public.products;
  v public.product_variants;
  i public.inventory;
  r record;
  v_changes jsonb := coalesce(p_changes, '[]'::jsonb);
  v_add jsonb := coalesce(p_add, '[]'::jsonb);
  v_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_delta integer;
  v_price numeric(12, 2);
  v_pos integer;
  v_subtotal numeric(12, 2);
  v_fee numeric(12, 2) := 0;
  v_free_over numeric(12, 2);
  v_total numeric(12, 2);
  v_lines integer;
begin
  perform app.commerce_require(p_tenant, 'orders');
  -- Same first lock as placing an order, so the two never interleave.
  perform 1 from public.stores where tenant_id = p_tenant for update;
  select * into o from public.orders where id = p_order and tenant_id = p_tenant for update;
  if o.id is null then raise exception using errcode = 'HX059', message = 'Not found.'; end if;
  if o.order_status not in ('pending', 'confirmed', 'processing') then
    raise exception using errcode = 'HX052', message = 'This order can no longer be changed.';
  end if;
  if exists (select 1 from public.sales_invoices s where s.order_id = o.id) then
    raise exception using errcode = 'HX064', message = 'This order has an invoice.';
  end if;

  if jsonb_typeof(v_changes) <> 'array' or jsonb_typeof(v_add) <> 'array'
     or jsonb_array_length(v_changes) > 50 or jsonb_array_length(v_add) > 50
     or jsonb_array_length(v_changes) + jsonb_array_length(v_add) = 0
     or exists (
       select 1 from jsonb_array_elements(v_changes) e
        where jsonb_typeof(e) <> 'object'
           or coalesce(e ->> 'item_id', '') !~ v_uuid
           or coalesce(e ->> 'quantity', '') !~ '^[0-9]{1,3}$')
     or (select count(distinct e ->> 'item_id') from jsonb_array_elements(v_changes) e)
          <> jsonb_array_length(v_changes)
     or exists (
       select 1 from jsonb_array_elements(v_add) e
        where jsonb_typeof(e) <> 'object'
           or coalesce(e ->> 'product_id', '') !~ v_uuid
           or coalesce(nullif(e ->> 'variant_id', ''), '00000000-0000-0000-0000-000000000000') !~ v_uuid
           or coalesce(e ->> 'quantity', '') !~ '^[0-9]{1,3}$'
           or (e ->> 'quantity')::integer < 1)
     or (select count(distinct (e ->> 'product_id') || ':' || coalesce(nullif(e ->> 'variant_id', ''), ''))
           from jsonb_array_elements(v_add) e) <> jsonb_array_length(v_add) then
    raise exception using errcode = '22023', message = 'Invalid item changes.';
  end if;
  if (select count(*) from jsonb_array_elements(v_changes) e
       join public.order_items oi on oi.id = (e ->> 'item_id')::uuid and oi.order_id = o.id)
     <> jsonb_array_length(v_changes) then
    raise exception using errcode = 'HX059', message = 'Not found.';
  end if;

  -- Lines already on the order: quantity up, down, or off.
  for r in
    select oi.id, oi.inventory_id, oi.quantity as old_quantity, oi.unit_price, oi.product_name_snapshot,
           (e ->> 'quantity')::integer as quantity
      from jsonb_array_elements(v_changes) e
      join public.order_items oi on oi.id = (e ->> 'item_id')::uuid and oi.order_id = o.id
     order by oi.inventory_id nulls first, oi.id
  loop
    v_delta := r.quantity - r.old_quantity;
    continue when v_delta = 0;
    if r.inventory_id is not null then
      select * into i from public.inventory where id = r.inventory_id for update;
      if i.id is not null then
        if v_delta > 0 and i.on_hand - i.reserved < v_delta then
          raise exception using errcode = 'HX050',
            message = 'Not enough stock for ' || r.product_name_snapshot || '.',
            detail = greatest(i.on_hand - i.reserved, 0)::text;
        end if;
        update public.inventory set reserved = greatest(reserved + v_delta, 0) where id = i.id;
        insert into public.inventory_movements
          (tenant_id, inventory_id, kind, delta_reserved, reason, order_id, actor_user_id)
        values (p_tenant, i.id, case when v_delta > 0 then 'reserve' else 'release' end, v_delta,
                'Order changed', o.id, auth.uid());
      end if;
    end if;
    if r.quantity = 0 then
      delete from public.order_items where id = r.id;
    else
      update public.order_items set quantity = r.quantity, line_total = r.unit_price * r.quantity where id = r.id;
    end if;
  end loop;

  -- New lines, at today's catalog price.
  select coalesce(max(position), -1) into v_pos from public.order_items where order_id = o.id;
  for r in
    select (e ->> 'product_id')::uuid as product_id, nullif(e ->> 'variant_id', '')::uuid as variant_id,
           (e ->> 'quantity')::integer as quantity
      from jsonb_array_elements(v_add) e
     order by 1, 2 nulls first
  loop
    select * into p from public.products where id = r.product_id and tenant_id = p_tenant and status = 'active';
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
    if exists (select 1 from public.order_items oi
                where oi.order_id = o.id and oi.product_id = p.id and oi.variant_id is not distinct from v.id) then
      raise exception using errcode = 'HX063', message = 'That item is already on the order.';
    end if;
    v_price := coalesce(v.price_override, p.price);
    i := null;
    if p.track_inventory then
      select * into i from public.inventory
       where product_id = p.id and variant_id is not distinct from v.id for update;
      if i.id is null or i.on_hand - i.reserved < r.quantity then
        raise exception using errcode = 'HX050',
          message = 'Not enough stock for ' || p.name || coalesce(' (' || v.name || ')', '') || '.',
          detail = coalesce(greatest(i.on_hand - i.reserved, 0), 0)::text;
      end if;
      update public.inventory set reserved = reserved + r.quantity where id = i.id;
      insert into public.inventory_movements
        (tenant_id, inventory_id, kind, delta_reserved, reason, order_id, actor_user_id)
      values (p_tenant, i.id, 'reserve', r.quantity, 'Order changed', o.id, auth.uid());
    end if;
    v_pos := v_pos + 1;
    insert into public.order_items
      (tenant_id, order_id, product_id, variant_id, inventory_id, product_name_snapshot, sku_snapshot,
       variant_snapshot, unit_price, quantity, line_total, position)
    values (p_tenant, o.id, p.id, v.id, i.id, p.name, coalesce(v.sku, p.sku), v.name, v_price, r.quantity,
            v_price * r.quantity, v_pos);
  end loop;

  select count(*), coalesce(sum(line_total), 0) into v_lines, v_subtotal
    from public.order_items where order_id = o.id;
  if v_lines = 0 then
    raise exception using errcode = 'HX066', message = 'An order needs at least one item.';
  elsif v_lines > 50 then
    raise exception using errcode = 'HX055', message = 'An order needs between 1 and 50 items.';
  end if;
  if o.discount_total > v_subtotal then
    raise exception using errcode = 'HX065', message = 'The discount is more than the items.';
  end if;
  -- The delivery area as it was when the order was placed.
  if o.delivery_snapshot ? 'fee' then
    v_free_over := (o.delivery_snapshot ->> 'free_over')::numeric;
    v_fee := case when v_free_over is not null and v_subtotal - o.discount_total >= v_free_over then 0
                  else (o.delivery_snapshot ->> 'fee')::numeric end;
  end if;
  v_total := v_subtotal - o.discount_total + v_fee + o.tax_total;
  if v_total < o.amount_paid then
    raise exception using errcode = 'HX062', message = 'The new total is less than what was received.';
  end if;

  update public.orders set
    subtotal = v_subtotal,
    delivery_fee = v_fee,
    grand_total = v_total,
    stock_state = case when exists (select 1 from public.order_items oi
                                     where oi.order_id = o.id and oi.inventory_id is not null)
                       then 'reserved' else 'none' end,
    payment_status = case when amount_refunded > 0 or payment_status not in ('pending', 'paid') then payment_status
                          when amount_paid > 0 and amount_paid >= v_total then 'paid'
                          else 'pending' end,
    items_edited_at = now()
  where id = o.id;
  perform app.audit(p_tenant, 'order.items_changed', 'order', o.id::text,
                    jsonb_build_object('total_before', o.grand_total, 'total_after', v_total));
  return v_total;
end;
$$;
revoke all on function public.update_order_items(uuid, uuid, jsonb, jsonb) from public, anon;
grant execute on function public.update_order_items(uuid, uuid, jsonb, jsonb) to authenticated;
