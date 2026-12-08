-- Order management, part 10: correcting an order's details before it is sent.
--
-- A wrong house number, a different delivery area, a phone number typed
-- badly, a discount agreed on the phone. Staff correct these on the order
-- while it is pending, confirmed or being prepared and has no invoice.
--   * The name, phone and address are corrected ON THE ORDER only. The saved
--     customer record (and which customer the order belongs to) is not
--     touched: orders are grouped by the customer they were placed under.
--   * A different delivery area takes that area's fee as it is today; the
--     same area keeps the fee as it was when the order was placed.
--   * The total cannot fall below what has already been received.

alter table public.orders add column details_edited_at timestamptz;

-- p_data: {name, phone, line1, line2, city, instructions, zone_id, note, discount}
-- Every field is the new value (the screen sends the whole form). zone_id
-- empty keeps the delivery area the order has. Returns the new total.
create function public.update_order_details(p_tenant uuid, p_order uuid, p_data jsonb)
returns numeric
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.orders;
  z public.delivery_zones;
  v_name text := btrim(coalesce(p_data ->> 'name', ''));
  v_phone text := nullif(btrim(coalesce(p_data ->> 'phone', '')), '');
  v_line1 text := nullif(left(btrim(coalesce(p_data ->> 'line1', '')), 200), '');
  v_line2 text := nullif(left(btrim(coalesce(p_data ->> 'line2', '')), 200), '');
  v_city text := nullif(left(btrim(coalesce(p_data ->> 'city', '')), 100), '');
  v_instructions text := nullif(left(btrim(coalesce(p_data ->> 'instructions', '')), 300), '');
  v_note text := nullif(btrim(coalesce(p_data ->> 'note', '')), '');
  v_zone_text text := nullif(btrim(coalesce(p_data ->> 'zone_id', '')), '');
  v_zone uuid;
  v_snapshot jsonb;
  v_discount numeric(12, 2);
  v_fee numeric(12, 2) := 0;
  v_free_over numeric(12, 2);
  v_total numeric(12, 2);
begin
  perform app.commerce_require(p_tenant, 'orders');
  select * into o from public.orders where id = p_order and tenant_id = p_tenant for update;
  if o.id is null then raise exception using errcode = 'HX059', message = 'Not found.'; end if;
  if o.order_status not in ('pending', 'confirmed', 'processing') then
    raise exception using errcode = 'HX052', message = 'This order can no longer be changed.';
  end if;
  if exists (select 1 from public.sales_invoices s where s.order_id = o.id) then
    raise exception using errcode = 'HX064', message = 'This order has an invoice.';
  end if;

  if p_data is null or jsonb_typeof(p_data) <> 'object'
     or char_length(v_name) not between 1 and 120
     or (v_phone is not null and v_phone !~ '^\+[1-9][0-9]{7,14}$')
     or char_length(coalesce(v_note, '')) > 500
     or (v_zone_text is not null
         and v_zone_text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
     or coalesce(p_data ->> 'discount', '0') !~ '^[0-9]{1,10}(\.[0-9]{1,2})?$' then
    raise exception using errcode = '22023', message = 'Invalid order details.';
  end if;
  -- An order that had a phone number keeps one (it is how the customer is reached).
  if v_phone is null and o.customer_snapshot ->> 'phone' is not null then
    raise exception using errcode = 'HX069', message = 'A phone number is required.';
  end if;
  v_discount := app.money((coalesce(p_data ->> 'discount', '0'))::numeric);
  if v_discount > o.subtotal then
    raise exception using errcode = 'HX067', message = 'The discount is more than the items.';
  end if;

  -- Delivery area: unchanged keeps what was saved with the order.
  v_zone := o.delivery_zone_id;
  v_snapshot := o.delivery_snapshot;
  if v_zone_text is not null and v_zone_text::uuid is distinct from o.delivery_zone_id then
    select * into z from public.delivery_zones
     where id = v_zone_text::uuid and tenant_id = p_tenant and active;
    if z.id is null then
      raise exception using errcode = 'HX054', message = 'That delivery area is not available.';
    end if;
    v_zone := z.id;
    v_snapshot := jsonb_strip_nulls(jsonb_build_object(
      'name', z.name, 'method', z.method, 'fee', z.fee, 'free_over', z.free_over, 'eta', z.eta_text));
  end if;
  if v_snapshot ? 'fee' then
    v_free_over := (v_snapshot ->> 'free_over')::numeric;
    v_fee := case when v_free_over is not null and o.subtotal - v_discount >= v_free_over then 0
                  else (v_snapshot ->> 'fee')::numeric end;
  end if;
  if v_snapshot ->> 'method' = 'home_delivery' and v_line1 is null then
    raise exception using errcode = 'HX068', message = 'A delivery address is required.';
  end if;

  v_total := o.subtotal - v_discount + v_fee + o.tax_total;
  if v_total < o.amount_paid then
    raise exception using errcode = 'HX062', message = 'The new total is less than what was received.';
  end if;

  update public.orders set
    customer_snapshot = jsonb_strip_nulls(jsonb_build_object(
      'name', v_name, 'phone', v_phone, 'email', customer_snapshot ->> 'email')),
    delivery_zone_id = v_zone,
    delivery_snapshot = v_snapshot,
    delivery_address_snapshot = jsonb_strip_nulls(jsonb_build_object(
      'line1', v_line1, 'line2', v_line2, 'city', v_city, 'instructions', v_instructions)),
    customer_note = v_note,
    discount_total = v_discount,
    delivery_fee = v_fee,
    grand_total = v_total,
    payment_status = case when amount_refunded > 0 or payment_status not in ('pending', 'paid') then payment_status
                          when amount_paid > 0 and amount_paid >= v_total then 'paid'
                          else 'pending' end,
    details_edited_at = now()
  where id = o.id;
  perform app.audit(p_tenant, 'order.details_changed', 'order', o.id::text,
                    jsonb_build_object('total_before', o.grand_total, 'total_after', v_total));
  return v_total;
end;
$$;
revoke all on function public.update_order_details(uuid, uuid, jsonb) from public, anon;
grant execute on function public.update_order_details(uuid, uuid, jsonb) to authenticated;
