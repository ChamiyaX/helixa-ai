-- "Let the assistant take orders on WhatsApp" and "Tell customers when their
-- order moves on" now start switched on.
--
-- New stores get both on. An existing store is switched on only where nobody
-- has ever saved that setting (no audit entry for it): a store whose owner
-- chose "off" keeps "off". Neither setting does anything by itself: orders on
-- WhatsApp still need the assistant to be on and an active product, and order
-- messages still go only to customers who ordered on WhatsApp, within 24
-- hours of their last message, and never to someone who opted out.
--
-- To undo: set both defaults back to false (rows keep their values).
alter table public.stores
  alter column assistant_orders_enabled set default true,
  alter column customer_order_messages_enabled set default true;

update public.stores s
   set assistant_orders_enabled = true
 where not s.assistant_orders_enabled
   and not exists (select 1 from public.audit_logs a
                    where a.tenant_id = s.tenant_id and a.action = 'store.assistant_orders');

update public.stores s
   set customer_order_messages_enabled = true
 where not s.customer_order_messages_enabled
   and not exists (select 1 from public.audit_logs a
                    where a.tenant_id = s.tenant_id and a.action = 'store.customer_order_messages');
