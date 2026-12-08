-- Order management, part 5: sales invoices.
--
-- An invoice is a numbered document for one order. It is issued on request by
-- staff, at most once per order, and never changes: the order's own rows are
-- already snapshots (customer, address, items, prices), and the seller details
-- are copied here at the moment of issue. Whether it has been paid is read
-- from the order when the document is produced.
--
-- This is a business document generated from the order record. Nothing here
-- makes it a tax invoice; there is no tax calculation in the product.

alter table public.stores
  add column invoice_prefix text not null default 'INV' check (invoice_prefix ~ '^[A-Z0-9]{2,6}$'),
  add column next_invoice_no integer not null default 1 check (next_invoice_no >= 1);

create table public.sales_invoices (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  order_id uuid not null,
  invoice_number text not null check (char_length(invoice_number) between 3 and 24),
  -- Seller name and contact as they were when the invoice was issued.
  seller_snapshot jsonb not null default '{}'::jsonb,
  issued_at timestamptz not null default now(),
  issued_by uuid references auth.users (id) on delete set null,
  unique (tenant_id, invoice_number),
  -- One invoice per order.
  unique (order_id),
  foreign key (tenant_id, order_id) references public.orders (tenant_id, id) on delete cascade
);
create index sales_invoices_tenant_recent on public.sales_invoices (tenant_id, issued_at desc);

alter table public.sales_invoices enable row level security;
create policy sales_invoices_member_select on public.sales_invoices for select to authenticated
  using (app.is_member(tenant_id));
create policy sales_invoices_worker_select on public.sales_invoices for select to helixa_worker
  using (tenant_id = app.worker_tenant());
revoke all on public.sales_invoices from anon, authenticated;
grant select on public.sales_invoices to authenticated, helixa_worker;

-- Issue the invoice for an order (owner, admin, supervisor, agent). Asking
-- again returns the same invoice. A cancelled order cannot be invoiced.
create function public.issue_order_invoice(p_tenant uuid, p_order uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.stores;
  v_status text;
  v_number text;
begin
  perform app.commerce_require(p_tenant, 'orders');
  perform app.ensure_store(p_tenant);
  -- The store row serialises numbering (and a double click).
  select * into s from public.stores where tenant_id = p_tenant for update;
  select o.order_status into v_status from public.orders o where o.id = p_order and o.tenant_id = p_tenant;
  if v_status is null then
    raise exception using errcode = 'HX059', message = 'Order not found.';
  end if;
  select i.invoice_number into v_number from public.sales_invoices i where i.order_id = p_order;
  if v_number is not null then
    return v_number;
  end if;
  if v_status = 'cancelled' then
    raise exception using errcode = 'HX052', message = 'A cancelled order cannot be invoiced.';
  end if;
  v_number := s.invoice_prefix || '-' || lpad(s.next_invoice_no::text, 5, '0');
  update public.stores set next_invoice_no = next_invoice_no + 1 where tenant_id = p_tenant;
  insert into public.sales_invoices (tenant_id, order_id, invoice_number, seller_snapshot, issued_by)
  values (p_tenant, p_order, v_number,
          jsonb_strip_nulls(jsonb_build_object('name', s.name, 'phone', s.contact_phone, 'email', s.contact_email)),
          auth.uid());
  perform app.audit(p_tenant, 'order.invoice_issued', 'order', p_order::text,
                    jsonb_build_object('invoice_number', v_number));
  return v_number;
end;
$$;
revoke all on function public.issue_order_invoice(uuid, uuid) from public, anon;
grant execute on function public.issue_order_invoice(uuid, uuid) to authenticated;
