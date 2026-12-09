-- Rollback for 20261230200000_business_management_dashboard.sql (run manually,
-- then: delete from supabase_migrations.schema_migrations where version = '20261230200000';).
-- Dropping the profile columns discards category, address, website and social links.
begin;
drop function if exists public.admin_businesses(text, text, text, integer, integer);
drop function if exists public.admin_business_overview(uuid);
drop index if exists public.whatsapp_connections_tenant_created_idx;
alter table public.stores
  drop column if exists business_category,
  drop column if exists address,
  drop column if exists website,
  drop column if exists social_links;
commit;
