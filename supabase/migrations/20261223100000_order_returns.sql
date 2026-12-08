-- Order management, part 8: returns and refunds.
--
-- A return records which items of a shipped or delivered order came back and,
-- if staff say so, puts them back on the stock count. A refund records money
-- given back to the customer. Both are records of what staff did by hand:
-- nothing here moves money, and no payment provider is involved.
--
-- A return and a refund are separate on purpose: goods can come back without
-- money going back (an exchange), and money can go back without goods (a
-- goodwill refund, or a paid order that was cancelled).

-- What was received in total stays in amount_paid; what was given back is
-- counted here. Net received = amount_paid - amount_refunded.
alter table public.orders
  add column amount_refunded numeric(12, 2) not null default 0
  check (amount_refunded >= 0 and amount_refunded <= amount_paid);

alter table public.order_items
  add column returned_quantity integer not null default 0
  check (returned_quantity between 0 and quantity);

create table public.order_returns (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  order_id uuid not null,
  reason text not null check (char_length(btrim(reason)) between 2 and 300),
  -- Whether the items were put back on the stock count.
  restocked boolean not null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, order_id) references public.orders (tenant_id, id) on delete cascade
);
create index order_returns_order on public.order_returns (order_id, created_at);

create table public.order_return_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  return_id uuid not null,
  order_item_id uuid not null references public.order_items (id) on delete cascade,
  quantity integer not null check (quantity between 1 and 999),
  unique (return_id, order_item_id),
  foreign key (tenant_id, return_id) references public.order_returns (tenant_id, id) on delete cascade
);

create table public.order_refunds (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  order_id uuid not null,
  amount numeric(12, 2) not null check (amount > 0),
  method text not null check (method in ('cash', 'bank_transfer', 'other')),
  reason text not null check (char_length(btrim(reason)) between 2 and 300),
  recorded_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (tenant_id, order_id) references public.orders (tenant_id, id) on delete cascade
);
create index order_refunds_order on public.order_refunds (order_id, created_at);

do $$
declare
  t text;
begin
  foreach t in array array['order_returns', 'order_return_items', 'order_refunds'] loop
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

-------------------------------------------------------------------------------
-- Returns
-------------------------------------------------------------------------------
-- p_items: [{order_item_id, quantity}]. Only what was sent and has not already
-- come back can be returned. With p_restock, items whose stock is tracked go
-- back on the count (movement "returned", linked to the order).
create function public.record_order_return(
  p_tenant uuid, p_order uuid, p_items jsonb, p_restock boolean, p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.orders;
  v_reason text := left(btrim(coalesce(p_reason, '')), 300);
  v_return uuid;
  r record;
  i public.order_items;
begin
  perform app.commerce_require(p_tenant, 'orders');
  select * into o from public.orders where id = p_order and tenant_id = p_tenant for update;
  if o.id is null then raise exception using errcode = 'HX059', message = 'Not found.'; end if;
  if o.order_status not in ('shipped', 'delivered') then
    raise exception using errcode = 'HX052', message = 'Only an order that was sent can have items returned.';
  end if;
  if char_length(v_reason) < 2 then
    raise exception using errcode = 'HX055', message = 'A reason is required for a return.';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 100
     or exists (
       select 1 from jsonb_array_elements(p_items) e
        where jsonb_typeof(e) <> 'object'
           or coalesce(e ->> 'order_item_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           or coalesce(e ->> 'quantity', '') !~ '^[0-9]{1,3}$'
           or (e ->> 'quantity')::integer < 1)
     or (select count(distinct e ->> 'order_item_id') from jsonb_array_elements(p_items) e)
          <> jsonb_array_length(p_items) then
    raise exception using errcode = '22023', message = 'Invalid return items.';
  end if;

  insert into public.order_returns (tenant_id, order_id, reason, restocked, created_by)
  values (p_tenant, o.id, v_reason, coalesce(p_restock, false), auth.uid())
  returning id into v_return;

  for r in
    select (e ->> 'order_item_id')::uuid as item_id, (e ->> 'quantity')::integer as quantity
      from jsonb_array_elements(p_items) e order by 1
  loop
    select * into i from public.order_items
     where id = r.item_id and order_id = o.id and tenant_id = p_tenant for update;
    if i.id is null then raise exception using errcode = 'HX059', message = 'Not found.'; end if;
    if i.returned_quantity + r.quantity > i.quantity then
      raise exception using errcode = 'HX060', message = 'More than was sent on this order.';
    end if;
    update public.order_items set returned_quantity = returned_quantity + r.quantity where id = i.id;
    insert into public.order_return_items (tenant_id, return_id, order_item_id, quantity)
    values (p_tenant, v_return, i.id, r.quantity);
    if coalesce(p_restock, false) and i.inventory_id is not null then
      update public.inventory set on_hand = on_hand + r.quantity
       where id = i.inventory_id and tenant_id = p_tenant;
      if found then
        insert into public.inventory_movements
          (tenant_id, inventory_id, kind, delta_on_hand, reason, order_id, actor_user_id)
        values (p_tenant, i.inventory_id, 'returned', r.quantity, 'Returned from ' || o.order_number, o.id, auth.uid());
      end if;
    end if;
  end loop;
  perform app.audit(p_tenant, 'order.return_recorded', 'order', o.id::text,
                    jsonb_build_object('return_id', v_return, 'restocked', coalesce(p_restock, false)));
  return v_return;
end;
$$;

-------------------------------------------------------------------------------
-- Refunds (a record of money handed back; owners and admins only)
-------------------------------------------------------------------------------
create function public.record_order_refund(
  p_tenant uuid, p_order uuid, p_amount numeric, p_method text, p_reason text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.orders;
  v_amount numeric(12, 2) := app.money(p_amount);
  v_reason text := left(btrim(coalesce(p_reason, '')), 300);
  v_refunded numeric(12, 2);
  v_status text;
begin
  perform app.commerce_require(p_tenant, 'manage');
  if p_method is null or p_method not in ('cash', 'bank_transfer', 'other') then
    raise exception using errcode = '22023', message = 'Unknown refund method.';
  end if;
  select * into o from public.orders where id = p_order and tenant_id = p_tenant for update;
  if o.id is null then raise exception using errcode = 'HX059', message = 'Not found.'; end if;
  if char_length(v_reason) < 2 then
    raise exception using errcode = 'HX055', message = 'A reason is required for a refund.';
  end if;
  if v_amount <= 0 or o.amount_refunded + v_amount > o.amount_paid then
    raise exception using errcode = 'HX061', message = 'The amount is more than was received.';
  end if;
  insert into public.order_refunds (tenant_id, order_id, amount, method, reason, recorded_by)
  values (p_tenant, o.id, v_amount, p_method, v_reason, auth.uid());
  v_refunded := o.amount_refunded + v_amount;
  v_status := case when v_refunded >= o.amount_paid then 'refunded' else 'partially_refunded' end;
  update public.orders set amount_refunded = v_refunded, payment_status = v_status where id = o.id;
  perform app.audit(p_tenant, 'order.refund_recorded', 'order', o.id::text,
                    jsonb_build_object('amount', v_amount, 'method', p_method));
  return v_status;
end;
$$;

revoke all on function
  public.record_order_return(uuid, uuid, jsonb, boolean, text),
  public.record_order_refund(uuid, uuid, numeric, text, text)
from public, anon;
grant execute on function
  public.record_order_return(uuid, uuid, jsonb, boolean, text),
  public.record_order_refund(uuid, uuid, numeric, text, text)
to authenticated;

-------------------------------------------------------------------------------
-- A payment recorded after a refund must not make the order look fully paid.
-------------------------------------------------------------------------------
create or replace function public.record_order_payment(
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
  v_status text;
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
  v_status := case when o.amount_refunded > 0 then 'partially_refunded'
                   when v_paid >= o.grand_total then 'paid'
                   else o.payment_status end;
  update public.orders set amount_paid = v_paid, payment_status = v_status where id = o.id;
  perform app.audit(p_tenant, 'order.payment_recorded', 'order', o.id::text,
                    jsonb_build_object('amount', v_amount, 'method', p_method));
  return v_status;
end;
$$;

-------------------------------------------------------------------------------
-- Sales report: "collected" is what was received less what was refunded.
-------------------------------------------------------------------------------
create or replace function public.sales_report(p_tenant uuid, p_from date, p_to date)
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
    select o.id, o.order_status, o.source, o.grand_total, o.amount_paid, o.amount_refunded, o.delivery_fee, o.discount_total,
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
    'collected', (select coalesce(sum(amount_paid - amount_refunded), 0) from o),
    'refunded', (select coalesce(sum(amount_refunded), 0) from o),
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
