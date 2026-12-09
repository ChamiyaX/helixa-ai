-- Plan changes requested by the operator:
--   * Free trial: 3 days, 1 team member, 100 AI replies a month.
--   * Starter: 2,500 AI replies a month.
--   * Growth: 10,000 AI replies a month.
-- Only these fields change; prices and every other limit stay as they are.
-- New trial length applies to workspaces created from now on: a running trial
-- keeps the end date it already has. A lower seat limit blocks new members and
-- invitations only; people already in a workspace stay.

update public.plans
   set trial_days = 3, max_seats = 1, max_ai_replies_month = 100
 where id = 'trial';

update public.plans
   set max_ai_replies_month = 2500
 where id = 'starter';

update public.plans
   set max_ai_replies_month = 10000
 where id = 'growth';

-- The plan decides a workspace's AI allowance. The assistant's own monthly
-- limits (the lower of the two applies) defaulted to 1,000 replies and
-- 5,000,000 tokens, which silently capped every larger plan at those values.
-- They become a high platform safety cap instead. Rows that still hold the old
-- defaults move to the new cap; a value set on purpose is kept.
alter table public.assistant_configurations
  alter column monthly_reply_limit set default 1000000,
  alter column monthly_token_limit set default 10000000000;

update public.assistant_configurations
   set monthly_reply_limit = 1000000
 where monthly_reply_limit = 1000;

update public.assistant_configurations
   set monthly_token_limit = 10000000000
 where monthly_token_limit = 5000000;
