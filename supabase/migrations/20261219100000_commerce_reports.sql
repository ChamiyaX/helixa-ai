-- Order management, part 4: customers screen and sales report.
--
-- Read functions for the dashboard. Both are limited to members of the
-- workspace and only ever read that workspace's rows. Figures are computed
-- here so every screen shows the same numbers.

-------------------------------------------------------------------------------
-- Customers with their order count and total
-------------------------------------------------------------------------------
-- Orders that were cancelled are not counted. Only orders in the store's
-- current currency are added up (amounts in different currencies cannot be
-- summed).
create function public.customer_list(p_tenant uuid, p_search text, p_limit integer)
returns table (
  id uuid,
  name text,
  phone_e164 text,
  email text,
  from_whatsapp boolean,
  orders bigint,
  spent numeric,
  last_order_at timestamptz,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_search text := btrim(coalesce(p_search, ''));
  v_like text;
  v_currency text;
begin
  if auth.uid() is null or not app.is_member(p_tenant) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  -- The search text is matched literally: % and _ have no special meaning.
  v_like := '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  select s.currency into v_currency from public.stores s where s.tenant_id = p_tenant;
  return query
    select c.id, c.name, c.phone_e164, c.email, c.contact_id is not null,
           coalesce(a.orders, 0), coalesce(a.spent, 0), c.last_order_at, c.created_at
    from public.customers c
    left join lateral (
      select count(*) as orders,
             sum(o.grand_total) filter (where o.currency = coalesce(v_currency, o.currency)) as spent
      from public.orders o
      where o.tenant_id = p_tenant and o.customer_id = c.id and o.order_status <> 'cancelled'
    ) a on true
    where c.tenant_id = p_tenant
      and (v_search = '' or c.name ilike v_like or c.phone_e164 like v_like or c.email ilike v_like)
    order by c.last_order_at desc nulls last, c.created_at desc
    limit least(greatest(coalesce(p_limit, 100), 1), 500);
end;
$$;
revoke all on function public.customer_list(uuid, text, integer) from public, anon;
grant execute on function public.customer_list(uuid, text, integer) to authenticated;

-- Name, email and notes can be corrected by anyone who can manage orders.
-- The phone number identifies the customer and is not changed here.
create function public.save_customer(p_tenant uuid, p_customer uuid, p_data jsonb)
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
revoke all on function public.save_customer(uuid, uuid, jsonb) from public, anon;
grant execute on function public.save_customer(uuid, uuid, jsonb) to authenticated;

-------------------------------------------------------------------------------
-- Sales report
-------------------------------------------------------------------------------
-- Orders are counted on the day they were placed, in the workspace's time
-- zone. "Sales" is the total of orders that were not cancelled, whether or not
-- they have been paid; "collected" is what has been recorded as paid on them.
-- Profit is not reported: the cost of an item is not stored with the order.
create function public.sales_report(p_tenant uuid, p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz text;
  v_currency text;
  v_start timestamptz;
  v_end timestamptz;
  v_result jsonb;
begin
  if auth.uid() is null or not app.is_member(p_tenant) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  if p_from is null or p_to is null or p_from > p_to or p_to - p_from > 366 then
    raise exception using errcode = '22023', message = 'Invalid date range.';
  end if;
  select coalesce((select s.timezone from public.tenant_settings s where s.tenant_id = p_tenant), 'UTC') into v_tz;
  select coalesce((select s.currency from public.stores s where s.tenant_id = p_tenant), 'LKR') into v_currency;
  v_start := p_from::timestamp at time zone v_tz;
  v_end := (p_to + 1)::timestamp at time zone v_tz;

  with o as (
    select o.id, o.order_status, o.source, o.grand_total, o.amount_paid, o.delivery_fee, o.discount_total,
           (o.created_at at time zone v_tz)::date as day
    from public.orders o
    where o.tenant_id = p_tenant and o.created_at >= v_start and o.created_at < v_end
      and o.currency = v_currency
  ),
  kept as (select * from o where order_status <> 'cancelled'),
  days as (select d::date as day from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') d)
  select jsonb_build_object(
    'currency', v_currency,
    'timezone', v_tz,
    'from', p_from,
    'to', p_to,
    'orders', (select count(*) from kept),
    'cancelled', (select count(*) from o where order_status = 'cancelled'),
    'sales', (select coalesce(sum(grand_total), 0) from kept),
    'delivery_fees', (select coalesce(sum(delivery_fee), 0) from kept),
    'discounts', (select coalesce(sum(discount_total), 0) from kept),
    'collected', (select coalesce(sum(amount_paid), 0) from kept),
    'outstanding', (select coalesce(sum(greatest(grand_total - amount_paid, 0)), 0) from kept),
    'average', (select coalesce(round(avg(grand_total), 2), 0) from kept),
    'other_currency_orders', (
      select count(*) from public.orders x
      where x.tenant_id = p_tenant and x.created_at >= v_start and x.created_at < v_end
        and x.currency <> v_currency),
    'by_day', (
      select coalesce(jsonb_agg(jsonb_build_object('day', d.day, 'orders', coalesce(k.n, 0),
                                                   'sales', coalesce(k.total, 0)) order by d.day), '[]'::jsonb)
      from days d
      left join (select day, count(*) as n, sum(grand_total) as total from kept group by day) k on k.day = d.day),
    'by_source', (
      select coalesce(jsonb_agg(jsonb_build_object('source', s.source, 'orders', s.n, 'sales', s.total)
                                order by s.total desc, s.source), '[]'::jsonb)
      from (select source, count(*) as n, sum(grand_total) as total from kept group by source) s),
    'by_status', (
      select coalesce(jsonb_agg(jsonb_build_object('status', s.order_status, 'orders', s.n)
                                order by s.order_status), '[]'::jsonb)
      from (select order_status, count(*) as n from o group by order_status) s),
    'top_products', (
      select coalesce(jsonb_agg(jsonb_build_object('name', p.name, 'quantity', p.quantity, 'sales', p.total)
                                order by p.total desc, p.name), '[]'::jsonb)
      from (
        select i.product_name_snapshot as name, sum(i.quantity) as quantity, sum(i.line_total) as total
        from public.order_items i
        join kept k on k.id = i.order_id
        where i.tenant_id = p_tenant
        group by i.product_name_snapshot
        order by sum(i.line_total) desc, i.product_name_snapshot
        limit 10
      ) p)
  ) into v_result;
  return v_result;
end;
$$;
revoke all on function public.sales_report(uuid, date, date) from public, anon;
grant execute on function public.sales_report(uuid, date, date) to authenticated;
