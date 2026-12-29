-- Requires the activity table from 20261125120000_client_payment_privacy_and_activity.sql.
-- Also installs the restricted-read policies if the earlier restriction was not applied.
BEGIN;

CREATE OR REPLACE FUNCTION public.can_view_dashboard_activity()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM auth.users u
    WHERE u.id = auth.uid()
      AND u.email_confirmed_at IS NOT NULL
      AND lower(u.email) IN (
        'arjav@eagleinfoservice.com',
        'atishay@eagleinfoservices.com',
        'arjavjain777@gmail.com'
      )
  );
$function$;
REVOKE ALL ON FUNCTION public.can_view_dashboard_activity() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_view_dashboard_activity() TO authenticated;

DROP POLICY IF EXISTS authenticated_read_dashboard_activity ON public.dashboard_activity_log;
DROP POLICY IF EXISTS activity_administrators_read ON public.dashboard_activity_log;
DROP POLICY IF EXISTS restrict_activity_history ON public.dashboard_activity_log;
CREATE POLICY activity_administrators_read ON public.dashboard_activity_log
  FOR SELECT TO authenticated USING (public.can_view_dashboard_activity());
CREATE POLICY restrict_activity_history ON public.dashboard_activity_log
  AS RESTRICTIVE FOR SELECT TO authenticated USING (public.can_view_dashboard_activity());

NOTIFY pgrst, 'reload schema';
COMMIT;
