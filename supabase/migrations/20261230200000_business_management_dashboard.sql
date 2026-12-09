-- Centralized Business Management, part 2: the business list and overview for
-- the platform admin dashboard. Read-only, platform staff with MFA only
-- (app.require_platform_staff), metadata and counts only: no message text, no
-- customer details. Changes happen through management sessions (part 1).
--
-- Rollback: supabase/rollbacks/20261230200000_business_management_dashboard.down.sql

-- Business profile (spec §3A). Name, description, phone and email already live
-- on stores; business hours live in automation_settings. These complete it.
alter table public.stores
  add column business_category text check (char_length(business_category) <= 60),
  add column address text check (char_length(address) <= 300),
  add column website text check (char_length(website) <= 300 and website ~* '^https?://[^\s]+$'),
  -- {"facebook": "https://…", "instagram": "https://…", …}: http(s) links only.
  add column social_links jsonb not null default '{}'::jsonb
    check (jsonb_typeof(social_links) = 'object' and pg_column_size(social_links) <= 4096);

-- Supports the WhatsApp column/filter (latest connection per workspace).
create index if not exists whatsapp_connections_tenant_created_idx
  on public.whatsapp_connections (tenant_id, created_at desc);

-- One page of businesses, searched and filtered on the server.
-- p_status: active | suspended | deleting (deletion scheduled) | null
-- p_whatsapp: connected | not_connected | problem | null
create function public.admin_businesses(
  p_search text default null,
  p_status text default null,
  p_whatsapp text default null,
  p_limit integer default 25,
  p_offset integer default 0
)
returns table (
  id uuid,
  slug text,
  name text,
  status text,
  created_at timestamptz,
  deletion_scheduled_for timestamptz,
  owner_name text,
  owner_email text,
  owner_count bigint,
  contact_phone text,
  contact_email text,
  business_category text,
  whatsapp_status text,
  whatsapp_provider text,
  whatsapp_number text,
  whatsapp_error text,
  products bigint,
  customers bigint,
  orders bigint,
  open_orders bigint,
  total_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_q text := nullif(btrim(coalesce(p_search, '')), '');
begin
  perform app.require_platform_staff();
  if p_status is not null and p_status not in ('active', 'suspended', 'deleting') then
    raise exception using errcode = '22023', message = 'Invalid status filter.';
  end if;
  if p_whatsapp is not null and p_whatsapp not in ('connected', 'not_connected', 'problem') then
    raise exception using errcode = '22023', message = 'Invalid WhatsApp filter.';
  end if;
  if v_q is not null then
    v_q := '%' || replace(replace(replace(left(v_q, 100), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;
  return query
  with base as (
    select t.id, t.slug, t.name, t.status::text as status, t.created_at, t.deletion_scheduled_for,
           o.display_name as owner_name, o.email as owner_email, o.owners as owner_count,
           s.contact_phone, s.contact_email, s.business_category,
           w.status::text as whatsapp_status, w.provider as whatsapp_provider,
           w.display_phone_number as whatsapp_number,
           coalesce(w.last_error_code, case when w.status in ('permission_issue', 'action_required', 'unsupported')
                                            then w.status_reason end) as whatsapp_error
      from public.tenants t
      left join public.stores s on s.tenant_id = t.id
      left join lateral (
        select pr.display_name, pr.email, count(*) over () as owners
          from public.tenant_memberships m join public.profiles pr on pr.id = m.user_id
         where m.tenant_id = t.id and m.role = 'owner'
         order by m.created_at limit 1
      ) o on true
      left join lateral (
        select c.status, c.provider, c.display_phone_number, c.last_error_code, c.status_reason
          from public.whatsapp_connections c where c.tenant_id = t.id
         order by (c.status = 'connected') desc, c.created_at desc limit 1
      ) w on true
     where (v_q is null or t.name ilike v_q or t.slug ilike v_q or t.id::text = btrim(p_search)
            or o.email ilike v_q or o.display_name ilike v_q
            or s.contact_phone ilike v_q or w.display_phone_number ilike v_q)
       and (p_status is null
            or (p_status = 'deleting' and t.deletion_scheduled_for is not null)
            or (p_status <> 'deleting' and t.status::text = p_status and t.deletion_scheduled_for is null))
       and (p_whatsapp is null
            or (p_whatsapp = 'connected' and w.status = 'connected')
            or (p_whatsapp = 'not_connected' and (w.status is null or w.status = 'disconnected'))
            or (p_whatsapp = 'problem' and w.status in ('permission_issue', 'action_required', 'unsupported')))
  ),
  page as (
    select b.*, count(*) over () as total_count
      from base b
     order by b.created_at desc, b.id
     limit least(greatest(coalesce(p_limit, 25), 1), 100)
    offset greatest(coalesce(p_offset, 0), 0)
  )
  select p.id, p.slug, p.name, p.status, p.created_at, p.deletion_scheduled_for,
         p.owner_name, p.owner_email, p.owner_count, p.contact_phone, p.contact_email, p.business_category,
         p.whatsapp_status, p.whatsapp_provider, p.whatsapp_number, p.whatsapp_error,
         (select count(*) from public.products x where x.tenant_id = p.id and x.status <> 'archived'),
         (select count(*) from public.customers x where x.tenant_id = p.id),
         (select count(*) from public.orders x where x.tenant_id = p.id),
         (select count(*) from public.orders x where x.tenant_id = p.id
            and x.order_status not in ('delivered', 'cancelled')),
         p.total_count
    from page p
   order by p.created_at desc, p.id;
end;
$$;

-- One business: profile, team, counts per module and WhatsApp state. Counts
-- only (no message text, no customer names), so support staff may read it.
create function public.admin_business_overview(p_tenant uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v jsonb;
begin
  perform app.require_platform_staff();
  select jsonb_build_object(
    'tenant', jsonb_build_object('id', t.id, 'slug', t.slug, 'name', t.name, 'status', t.status,
                                 'created_at', t.created_at, 'deletion_scheduled_for', t.deletion_scheduled_for),
    'profile', (select jsonb_build_object(
        'name', s.name, 'description', s.description, 'business_category', s.business_category,
        'contact_phone', s.contact_phone, 'contact_email', s.contact_email, 'address', s.address,
        'website', s.website, 'social_links', s.social_links, 'currency', s.currency,
        'published', s.published, 'store_slug', s.slug)
      from public.stores s where s.tenant_id = t.id),
    'settings', (select jsonb_build_object('timezone', ts.timezone, 'default_language', ts.default_language)
      from public.tenant_settings ts where ts.tenant_id = t.id),
    'team', coalesce((select jsonb_agg(jsonb_build_object('name', pr.display_name, 'email', pr.email,
                                                         'role', m.role) order by m.role, pr.email)
      from public.tenant_memberships m join public.profiles pr on pr.id = m.user_id
      where m.tenant_id = t.id), '[]'::jsonb),
    'counts', jsonb_build_object(
      'products', (select count(*) from public.products x where x.tenant_id = t.id and x.status <> 'archived'),
      'products_active', (select count(*) from public.products x where x.tenant_id = t.id and x.status = 'active'),
      'out_of_stock', (select count(*) from public.inventory i join public.products p on p.id = i.product_id
                        where i.tenant_id = t.id and p.track_inventory and p.status = 'active'
                          and i.on_hand - i.reserved <= 0),
      'low_stock', (select count(*) from public.inventory i join public.products p on p.id = i.product_id
                     where i.tenant_id = t.id and p.track_inventory and p.status = 'active'
                       and i.on_hand - i.reserved > 0 and i.on_hand - i.reserved <= p.low_stock_threshold),
      'customers', (select count(*) from public.customers x where x.tenant_id = t.id),
      'contacts', (select count(*) from public.contacts x where x.tenant_id = t.id),
      'conversations', (select count(*) from public.conversations x where x.tenant_id = t.id),
      'orders', (select count(*) from public.orders x where x.tenant_id = t.id),
      'open_orders', (select count(*) from public.orders x where x.tenant_id = t.id
                        and x.order_status not in ('delivered', 'cancelled')),
      'knowledge_sources', (select count(*) from public.knowledge_sources x where x.tenant_id = t.id),
      'knowledge_ready', (select count(*) from public.knowledge_sources x where x.tenant_id = t.id and x.status = 'ready'),
      'knowledge_failed', (select count(*) from public.knowledge_sources x where x.tenant_id = t.id and x.status = 'failed'),
      'knowledge_pending', (select count(*) from public.knowledge_sources x where x.tenant_id = t.id
                              and x.status in ('queued', 'processing'))),
    'whatsapp', coalesce((select jsonb_agg(jsonb_build_object(
        'id', c.id, 'provider', c.provider, 'status', c.status, 'status_reason', c.status_reason,
        'baileys_state', c.baileys_state, 'is_mock', c.is_mock,
        'display_phone_number', c.display_phone_number, 'verified_name', c.verified_name,
        'connected_at', c.connected_at, 'last_webhook_at', c.last_webhook_at,
        'last_error_code', c.last_error_code, 'last_error_message', c.last_error_message,
        'disconnected_at', c.disconnected_at) order by c.created_at desc)
      from (select * from public.whatsapp_connections c0 where c0.tenant_id = t.id
             order by c0.created_at desc limit 5) c), '[]'::jsonb),
    'my_session', (select jsonb_build_object('id', g.id, 'expires_at', g.expires_at, 'reason', g.reason)
      from public.support_access_grants g
      where g.tenant_id = t.id and g.admin_user_id = auth.uid() and g.access_level = 'manage'
        and g.revoked_at is null and g.expires_at > now()
      order by g.expires_at desc limit 1)
  ) into v
  from public.tenants t
  where t.id = p_tenant;
  return v;
end;
$$;

revoke all on function
  public.admin_businesses(text, text, text, integer, integer),
  public.admin_business_overview(uuid)
from public, anon;
grant execute on function
  public.admin_businesses(text, text, text, integer, integer),
  public.admin_business_overview(uuid)
to authenticated;
