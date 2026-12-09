-- Rollback for 20261231200000_ai_photo_offers.sql (run manually,
-- then: delete from supabase_migrations.schema_migrations where version = '20261231200000';).
-- Pending photo offers are lost; the assistant then behaves as if none were open.
begin;
drop table if exists public.conversation_photo_offers;
commit;
