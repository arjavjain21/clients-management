-- Read-only checks for Supabase SQL Editor. Every money_readable result must
-- be false before granting ordinary users access to client information.
SELECT table_name, column_name,
  has_column_privilege('authenticated', format('public.%I', table_name), column_name, 'SELECT') AS money_readable
FROM (VALUES
  ('clients', 'recurring_cost_usd'),
  ('clients', 'avg_dollar_gen_pm'),
  ('clients_staging', 'recurring_cost_usd'),
  ('clients_staging', 'avg_dollar_gen_pm'),
  ('clients_audit_pricing', 'old_recurring_cost_usd'),
  ('clients_audit_pricing', 'new_recurring_cost_usd'),
  ('clients_audit_pricing', 'old_avg_dollar_gen_pm'),
  ('clients_audit_pricing', 'new_avg_dollar_gen_pm')
) AS protected_fields(table_name, column_name);

-- RLS must be enabled and both administrator-read policies must be present.
SELECT c.relrowsecurity AS activity_rls_enabled
FROM pg_class c
WHERE c.oid = 'public.dashboard_activity_log'::regclass;
SELECT policyname, permissive, roles, cmd, qual
FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'dashboard_activity_log';
