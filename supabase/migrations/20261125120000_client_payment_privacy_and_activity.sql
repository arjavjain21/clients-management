-- Deploy the frontend's explicit column lists with this migration.
BEGIN;

-- RLS limits rows, not columns. Remove table-wide grants before granting safe
-- columns. Existing row policies remain authoritative for permitted operations.
DO $block$
DECLARE
  relation_name text;
  safe_columns text;
  protected_column text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY['clients', 'clients_staging'] LOOP
    EXECUTE format('REVOKE SELECT, INSERT, UPDATE ON public.%I FROM PUBLIC, anon, authenticated', relation_name);
    -- Remove existing per-column grants as well, including the legacy finance fields.
    FOR protected_column IN
      SELECT attname FROM pg_attribute
      WHERE attrelid = format('public.%I', relation_name)::regclass
        AND attnum > 0 AND NOT attisdropped
    LOOP
      EXECUTE format('REVOKE SELECT (%I), INSERT (%I), UPDATE (%I) ON public.%I FROM PUBLIC, anon, authenticated',
        protected_column, protected_column, protected_column, relation_name);
    END LOOP;
    SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO safe_columns
    FROM pg_attribute
    WHERE attrelid = format('public.%I', relation_name)::regclass
      AND attnum > 0 AND NOT attisdropped
      AND attname NOT IN ('recurring_cost_usd', 'avg_dollar_gen_pm', 'client_feedback_permalink_token');
    EXECUTE format('GRANT SELECT (%s) ON public.%I TO authenticated', safe_columns, relation_name);
    SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO safe_columns
    FROM pg_attribute
    WHERE attrelid = format('public.%I', relation_name)::regclass
      AND attnum > 0 AND NOT attisdropped AND attgenerated = '' AND attidentity = ''
      AND attname NOT IN ('recurring_cost_usd', 'avg_dollar_gen_pm', 'client_feedback_permalink_token');
    EXECUTE format('GRANT INSERT (%s), UPDATE (%s) ON public.%I TO authenticated', safe_columns, safe_columns, relation_name);
  END LOOP;
END;
$block$;

REVOKE ALL ON public.clients_audit_pricing FROM PUBLIC, anon, authenticated;
-- An owner-executed view could otherwise bypass column privileges.
DO $block$
DECLARE exposed_view record; column_name text;
BEGIN
  FOR column_name IN SELECT attname FROM pg_attribute
    WHERE attrelid = 'public.clients_audit_pricing'::regclass AND attnum > 0 AND NOT attisdropped
  LOOP
    EXECUTE format('REVOKE SELECT (%I), INSERT (%I), UPDATE (%I) ON public.clients_audit_pricing FROM PUBLIC, anon, authenticated', column_name, column_name, column_name);
  END LOOP;
  FOR exposed_view IN
    SELECT DISTINCT c.relname FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid
    WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm')
      AND a.attnum > 0 AND NOT a.attisdropped
      AND a.attname IN ('recurring_cost_usd', 'avg_dollar_gen_pm',
        'old_recurring_cost_usd', 'new_recurring_cost_usd',
        'old_avg_dollar_gen_pm', 'new_avg_dollar_gen_pm')
  LOOP
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', exposed_view.relname);
    FOR column_name IN SELECT attname FROM pg_attribute
      WHERE attrelid = format('public.%I', exposed_view.relname)::regclass AND attnum > 0 AND NOT attisdropped
    LOOP
      EXECUTE format('REVOKE SELECT (%I), INSERT (%I), UPDATE (%I) ON public.%I FROM PUBLIC, anon, authenticated', column_name, column_name, column_name, exposed_view.relname);
    END LOOP;
  END LOOP;
END;
$block$;

CREATE TABLE public.dashboard_activity_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_id uuid,
  actor_email text,
  actor_role text NOT NULL,
  event text NOT NULL,
  entity_type text NOT NULL,
  entity_id text,
  changed_fields text[] NOT NULL DEFAULT '{}',
  details jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX dashboard_activity_log_time_idx ON public.dashboard_activity_log (occurred_at DESC, id DESC);
ALTER TABLE public.dashboard_activity_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.dashboard_activity_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.dashboard_activity_log TO authenticated;
CREATE POLICY authenticated_read_dashboard_activity ON public.dashboard_activity_log
  FOR SELECT TO authenticated USING (true);
-- Only database triggers and the constrained RPC may append records.

CREATE FUNCTION public.audit_dashboard_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE
  old_row jsonb := CASE WHEN TG_OP = 'INSERT' THEN '{}'::jsonb ELSE to_jsonb(OLD) END;
  new_row jsonb := CASE WHEN TG_OP = 'DELETE' THEN '{}'::jsonb ELSE to_jsonb(NEW) END;
  changed text[];
  before_values jsonb;
  after_values jsonb;
  value_fields text[] := ARRAY['assigned_account_manager_id', 'assigned_inbox_manager_id',
    'assigned_sdr_id', 'relationship_status', 'relationship_type', 'active', 'role',
    'weekly_target', 'weekly_target_launch_date', 'monthly_booking_goal', 'bonus_pool_monthly'];
BEGIN
  SELECT coalesce(array_agg(key ORDER BY key), '{}') INTO changed
  FROM (SELECT key FROM jsonb_each(old_row) UNION SELECT key FROM jsonb_each(new_row)) keys
  WHERE old_row -> key IS DISTINCT FROM new_row -> key
    AND key NOT IN ('updated_at', 'recurring_cost_usd', 'avg_dollar_gen_pm', 'client_feedback_permalink_token');
  IF TG_OP = 'UPDATE' AND cardinality(changed) = 0 THEN RETURN NEW; END IF;
  SELECT coalesce(jsonb_object_agg(key, value), '{}') INTO before_values
    FROM jsonb_each(old_row) WHERE key = ANY(value_fields) AND key = ANY(changed);
  SELECT coalesce(jsonb_object_agg(key, value), '{}') INTO after_values
    FROM jsonb_each(new_row) WHERE key = ANY(value_fields) AND key = ANY(changed);
  INSERT INTO public.dashboard_activity_log (actor_id, actor_email, actor_role,
    event, entity_type, entity_id, changed_fields, details)
  VALUES (auth.uid(), auth.jwt() ->> 'email', coalesce(auth.jwt() ->> 'role', session_user),
    TG_TABLE_NAME || '.' || lower(TG_OP), TG_TABLE_NAME,
    CASE WHEN TG_TABLE_NAME = 'clients' OR TG_TABLE_NAME = 'clients_staging'
      THEN coalesce(new_row ->> 'client_code', old_row ->> 'client_code', '') || '/' || coalesce(new_row ->> 'client_id', old_row ->> 'client_id', '')
      ELSE coalesce(new_row ->> 'id', old_row ->> 'id') END,
    changed, jsonb_build_object('before', before_values, 'after', after_values));
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.audit_dashboard_mutation() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER audit_dashboard_clients AFTER INSERT OR UPDATE OR DELETE ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.audit_dashboard_mutation();
CREATE TRIGGER audit_dashboard_team_members AFTER INSERT OR UPDATE OR DELETE ON public.team_members
  FOR EACH ROW EXECUTE FUNCTION public.audit_dashboard_mutation();
CREATE TRIGGER audit_dashboard_staging AFTER INSERT OR UPDATE OR DELETE ON public.clients_staging
  FOR EACH ROW EXECUTE FUNCTION public.audit_dashboard_mutation();

CREATE FUNCTION public.record_dashboard_activity(p_event text, p_details jsonb DEFAULT '{}')
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE
  safe_details jsonb := '{}';
  record_id bigint;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF p_event = 'clients.export_prepared' THEN
    IF jsonb_typeof(p_details -> 'row_count') IS DISTINCT FROM 'number'
      OR (p_details ->> 'row_count') !~ '^[0-9]+$'
      OR (p_details ->> 'row_count')::numeric > 201000 THEN
      RAISE EXCEPTION 'Invalid export row count';
    END IF;
    safe_details := jsonb_build_object('row_count', (p_details ->> 'row_count')::integer);
  ELSIF p_event = 'page.view' THEN
    IF coalesce(p_details ->> 'path', '') NOT IN ('/clients', '/team-members', '/activity') THEN
      RAISE EXCEPTION 'Invalid page';
    END IF;
    safe_details := jsonb_build_object('path', p_details ->> 'path');
  ELSIF p_event NOT IN ('auth.sign_in', 'auth.sign_out_requested') THEN
    RAISE EXCEPTION 'Unsupported activity event';
  END IF;
  INSERT INTO public.dashboard_activity_log (actor_id, actor_email, actor_role, event, entity_type, details)
  VALUES (auth.uid(), auth.jwt() ->> 'email', coalesce(auth.jwt() ->> 'role', 'authenticated'),
    p_event, 'dashboard', safe_details) RETURNING id INTO record_id;
  RETURN record_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.record_dashboard_activity(text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_dashboard_activity(text, jsonb) TO authenticated;

DO $block$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.dashboard_activity_log;
  END IF;
END;
$block$;
NOTIFY pgrst, 'reload schema';
COMMIT;
