-- Rollback for 20270101100000_plan_limits_update.sql (manual).
-- Restores the previous plan values and assistant defaults. Assistant rows are
-- moved back only where they still hold the new cap.
update public.plans
   set trial_days = 14, max_seats = 5, max_ai_replies_month = 200
 where id = 'trial';

update public.plans
   set max_ai_replies_month = 1000
 where id = 'starter';

update public.plans
   set max_ai_replies_month = 5000
 where id = 'growth';

alter table public.assistant_configurations
  alter column monthly_reply_limit set default 1000,
  alter column monthly_token_limit set default 5000000;

update public.assistant_configurations
   set monthly_reply_limit = 1000
 where monthly_reply_limit = 1000000;

update public.assistant_configurations
   set monthly_token_limit = 5000000
 where monthly_token_limit = 10000000000;

delete from supabase_migrations.schema_migrations where version = '20270101100000';
