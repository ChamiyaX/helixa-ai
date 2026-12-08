-- Product photos sent by the assistant on WhatsApp.
--
-- When a customer asks to see a product, the assistant's reply can be followed
-- by that product's picture. The model only names catalog items; this function
-- decides which picture goes out (the product's first JPEG/PNG picture, of the
-- worker's own workspace) and the worker writes the caption from the live
-- catalog. An image message is an ordinary outbound message of type 'image':
-- `body` is the caption, `media` says which stored picture it is.
--
-- Additive only: one nullable column, one constraint, one function.
-- Rollback: drop function app.ai_attach_photo(uuid, uuid, text);
--           alter table public.messages drop constraint messages_media_image;
--           alter table public.messages drop column media;

alter table public.messages add column media jsonb;
comment on column public.messages.media is
  'For an image message we send: {"bucket","path","product_id"} of a stored product picture. Never a URL.';
alter table public.messages
  add constraint messages_media_image check (
    media is null
    or (type = 'image' and direction = 'outbound' and jsonb_typeof(media) = 'object'
        and media ->> 'bucket' = 'product-images'
        and (media ->> 'path') ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|jpeg|png)$'
        and split_part(media ->> 'path', '/', 1) = tenant_id::text)
  );

-- Follow the assistant's pending reply with one product picture. Returns the new
-- message, or null when there is nothing to send (reply not pending, product not
-- active or not this workspace's, no JPEG/PNG picture, three pictures already).
-- Security invoker: the worker's row-level security applies to every read and
-- to the insert.
create function app.ai_attach_photo(p_reply uuid, p_product uuid, p_caption text)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_reply public.messages;
  v_path text;
  v_caption text := left(btrim(coalesce(p_caption, '')), 1000);
  v_id uuid;
begin
  select * into v_reply from public.messages m
   where m.id = p_reply and m.tenant_id = app.worker_tenant()
     and m.direction = 'outbound' and m.source = 'ai' and m.type = 'text' and m.status = 'pending';
  if v_reply.id is null or v_caption = '' then
    return null;
  end if;
  -- At most three pictures per reply.
  if (select count(*) from public.messages m
       where m.conversation_id = v_reply.conversation_id and m.type = 'image' and m.source = 'ai'
         and m.status = 'pending' and m.created_at >= v_reply.created_at) >= 3 then
    return null;
  end if;
  -- WhatsApp image messages take JPEG and PNG (not WebP).
  select i.storage_path into v_path
    from public.products p
    join public.product_images i on i.product_id = p.id and i.tenant_id = p.tenant_id
   where p.id = p_product and p.tenant_id = v_reply.tenant_id and p.status = 'active'
     and i.storage_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|jpeg|png)$'
     and split_part(i.storage_path, '/', 1) = p.tenant_id::text
   order by i.position, i.created_at
   limit 1;
  if v_path is null then
    return null;
  end if;
  insert into public.messages
    (tenant_id, conversation_id, direction, source, type, body, status, conversation_version,
     ai_assist, media, occurred_at)
  values
    (v_reply.tenant_id, v_reply.conversation_id, 'outbound', 'ai', 'image', v_caption, 'pending',
     v_reply.conversation_version, v_reply.ai_assist,
     jsonb_build_object('bucket', 'product-images', 'path', v_path, 'product_id', p_product),
     -- After the reply it follows (both are created in one transaction).
     clock_timestamp())
  returning id into v_id;
  update public.conversations
     set last_message_at = now(), last_message_preview = left('[Photo] ' || v_caption, 200)
   where id = v_reply.conversation_id;
  return v_id;
end;
$$;
revoke all on function app.ai_attach_photo(uuid, uuid, text) from public, anon, authenticated;
grant execute on function app.ai_attach_photo(uuid, uuid, text) to helixa_worker;
