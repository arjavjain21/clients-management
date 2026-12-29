-- Apply after 20261125120000_client_payment_privacy_and_activity.sql.
BEGIN;

-- Resolve the current account from auth.users so a caller-supplied email or
-- editable user metadata cannot grant history access. Require verified email.
CREATE FUNCTION public.can_view_dashboard_activity()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM auth.users u
    WHERE u.id = auth.uid()
      AND u.email_confirmed_at IS NOT NULL
      AND lower(u.email) IN ('arjav@eagleinfoservice.com', 'atishay@eagleinfoservices.com')
  );
$function$;
REVOKE ALL ON FUNCTION public.can_view_dashboard_activity() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_view_dashboard_activity() TO authenticated;

DROP POLICY IF EXISTS authenticated_read_dashboard_activity ON public.dashboard_activity_log;
CREATE POLICY activity_administrators_read ON public.dashboard_activity_log
  FOR SELECT TO authenticated USING (public.can_view_dashboard_activity());
-- Keep the same restriction even if another permissive SELECT policy is added.
CREATE POLICY restrict_activity_history ON public.dashboard_activity_log
  AS RESTRICTIVE FOR SELECT TO authenticated USING (public.can_view_dashboard_activity());

-- Mutation triggers and record_dashboard_activity keep recording all users.
NOTIFY pgrst, 'reload schema';
COMMIT;
