-- Store settings screen.
--
-- save_store_settings used to reset the store address and the "published"
-- flag whenever they were left out. The dashboard screen edits the business
-- details only (there is no public store yet), so both are now kept when the
-- caller does not send them. Nothing else changes.
create or replace function public.save_store_settings(p_tenant uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_slug text := nullif(lower(btrim(coalesce(p_data ->> 'slug', ''))), '');
begin
  perform app.commerce_require(p_tenant, 'manage');
  perform app.ensure_store(p_tenant);
  if coalesce((p_data ->> 'online_payment_enabled')::boolean, false) then
    -- No payment provider is connected yet; switching this on would promise
    -- customers something the platform cannot do.
    raise exception using errcode = 'HX053', message = 'Online payments are not available yet.';
  end if;
  if v_slug is not null then
    if v_slug !~ '^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$' then
      raise exception using errcode = '22023', message = 'Invalid store address.';
    end if;
    if exists (select 1 from public.stores s where s.slug = v_slug and s.tenant_id <> p_tenant) then
      raise exception using errcode = 'HX056', message = 'That store address is taken.';
    end if;
  end if;
  if char_length(btrim(coalesce(p_data ->> 'name', ''))) not between 2 and 80
     or char_length(coalesce(p_data ->> 'description', '')) > 1000
     or char_length(btrim(coalesce(p_data ->> 'contact_phone', ''))) > 32
     or char_length(btrim(coalesce(p_data ->> 'contact_email', ''))) > 254
     or upper(coalesce(nullif(btrim(p_data ->> 'currency'), ''), 'LKR')) !~ '^[A-Z]{3}$'
     or upper(coalesce(nullif(btrim(p_data ->> 'order_prefix'), ''), 'ORD')) !~ '^[A-Z0-9]{2,6}$' then
    raise exception using errcode = '22023', message = 'Invalid store details.';
  end if;
  update public.stores set
    slug = coalesce(v_slug, slug),
    name = btrim(p_data ->> 'name'),
    description = coalesce(p_data ->> 'description', ''),
    contact_phone = nullif(btrim(coalesce(p_data ->> 'contact_phone', '')), ''),
    contact_email = nullif(btrim(coalesce(p_data ->> 'contact_email', '')), ''),
    currency = upper(coalesce(nullif(btrim(p_data ->> 'currency'), ''), currency)),
    published = coalesce((p_data ->> 'published')::boolean, published),
    cod_enabled = coalesce((p_data ->> 'cod_enabled')::boolean, cod_enabled),
    order_prefix = upper(coalesce(nullif(btrim(p_data ->> 'order_prefix'), ''), order_prefix))
  where tenant_id = p_tenant;
  perform app.audit(p_tenant, 'store.updated', 'tenant', p_tenant::text, '{}'::jsonb);
end;
$$;

-- Removing a product picture through the Storage API reads the object row
-- before deleting it, so managers also need to see the objects they manage.
-- (Customers read pictures through the bucket's public URL, not this policy.)
create policy product_images_read on storage.objects for select to authenticated
  using (bucket_id = 'product-images' and app.can_manage_product_image(name));
