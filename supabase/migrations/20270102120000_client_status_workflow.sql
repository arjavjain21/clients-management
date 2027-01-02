-- Target project onnbdclahsxoqdfgdsbm. Requires the existing clients,
-- team_members, relationship_statuses and dashboard_activity_log tables.
-- Safe to run again. No billing backfill, historical emails or exit-date changes.
BEGIN;
CREATE SCHEMA IF NOT EXISTS client_status_private;
REVOKE ALL ON SCHEMA client_status_private FROM PUBLIC, anon, authenticated;
CREATE TABLE IF NOT EXISTS client_status_private.settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  project_url text NOT NULL,
  worker_key text NOT NULL,
  slack_email text NOT NULL,
  operations_email text NOT NULL,
  adnan_email text NOT NULL,
  owner_email text NOT NULL,
  owner_work_email text NOT NULL,
  atishay_email text NOT NULL
);
INSERT INTO client_status_private.settings VALUES (
  true, 'https://onnbdclahsxoqdfgdsbm.supabase.co',
  replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  'eis-admin-assistants-aaaaegjgay5pl6twlc2fhgt6sq@eagle-info-services.slack.com',
  'pm@eagleinfoservice.com', 'adnan@gethyperke.com',
  'arjavjain777@gmail.com', 'arjav@eagleinfoservice.com', 'atishay@eagleinfoservices.com'
) ON CONFLICT DO NOTHING;
REVOKE ALL ON client_status_private.settings FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.can_manage_client_status()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = auth.uid()
    AND u.email_confirmed_at IS NOT NULL
    AND lower(u.email) IN ('arjav@eagleinfoservice.com', 'arjavjain777@gmail.com', 'atishay@eagleinfoservices.com'));
$$;
REVOKE ALL ON FUNCTION public.can_manage_client_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_manage_client_status() TO authenticated;

CREATE TABLE IF NOT EXISTS public.client_status_changes (
  id uuid PRIMARY KEY,
  sequence_id bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  client_code text NOT NULL,
  client_id bigint NOT NULL,
  client_name text,
  previous_status text,
  new_status text NOT NULL,
  note text NOT NULL CHECK (length(btrim(note)) BETWEEN 3 AND 2000),
  last_working_day date,
  billing_verification text NOT NULL DEFAULT 'unverified' CHECK (billing_verification = 'unverified'),
  actor_id uuid NOT NULL,
  actor_email text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  missing_roles text[] NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS client_status_changes_client_idx ON public.client_status_changes(client_code, client_id, sequence_id DESC);
CREATE TABLE IF NOT EXISTS public.client_status_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  change_id uuid NOT NULL REFERENCES public.client_status_changes(id),
  recipient text NOT NULL,
  recipient_roles text[] NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','accepted','failed','unknown','superseded')),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  claim_token uuid,
  lease_until timestamptz,
  provider_id text,
  last_error text,
  accepted_at timestamptz,
  UNIQUE(change_id, recipient)
);
CREATE INDEX IF NOT EXISTS client_status_notifications_pending_idx ON public.client_status_notifications(status, next_attempt_at);
ALTER TABLE public.client_status_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_status_notifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.client_status_changes, public.client_status_notifications FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.client_status_changes, public.client_status_notifications TO authenticated;
DROP POLICY IF EXISTS status_admin_read ON public.client_status_changes;
CREATE POLICY status_admin_read ON public.client_status_changes FOR SELECT TO authenticated USING (public.can_manage_client_status());
DROP POLICY IF EXISTS status_notification_admin_read ON public.client_status_notifications;
CREATE POLICY status_notification_admin_read ON public.client_status_notifications FOR SELECT TO authenticated USING (public.can_manage_client_status());
DROP POLICY IF EXISTS status_admin_read_restriction ON public.client_status_changes;
CREATE POLICY status_admin_read_restriction ON public.client_status_changes AS RESTRICTIVE FOR SELECT TO authenticated USING (public.can_manage_client_status());
DROP POLICY IF EXISTS status_notification_read_restriction ON public.client_status_notifications;
CREATE POLICY status_notification_read_restriction ON public.client_status_notifications AS RESTRICTIVE FOR SELECT TO authenticated USING (public.can_manage_client_status());

CREATE OR REPLACE FUNCTION client_status_private.recipients(p_code text, p_id bigint)
RETURNS TABLE(email text, roles text[]) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  WITH destinations AS (
    SELECT v.email, v.role FROM client_status_private.settings s
    CROSS JOIN LATERAL (VALUES
      (s.slack_email,'Slack channel'),(s.operations_email,'Stuart / Operations'),
      (s.adnan_email,'Adnan'),(s.owner_email,'Arjav (Gmail)'),(s.owner_work_email,'Arjav (work)'),(s.atishay_email,'Atishay')
    ) v(email,role)
    UNION ALL
    SELECT t.email, a.role FROM public.clients c
    CROSS JOIN LATERAL (VALUES
      (c.assigned_account_manager_id,'Account manager'),
      (c.assigned_inbox_manager_id,'Inbox manager'),(c.assigned_sdr_id,'SDR')
    ) a(id,role)
    JOIN public.team_members t ON t.id = a.id
    WHERE c.client_code = p_code AND c.client_id = p_id
  ) SELECT lower(btrim(d.email)), array_agg(DISTINCT d.role ORDER BY d.role)
    FROM destinations d WHERE d.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    GROUP BY lower(btrim(d.email));
$$;
REVOKE ALL ON FUNCTION client_status_private.recipients(text,bigint) FROM PUBLIC, anon, authenticated;

-- Regular writes may edit other client fields. Status changes must use the
-- administrator RPC, whose SECURITY DEFINER role performs the protected write.
CREATE OR REPLACE FUNCTION public.guard_client_status_write()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF current_user IN ('anon','authenticated') THEN
    IF TG_OP = 'INSERT' THEN
      IF upper(btrim(coalesce(NEW.relationship_status,''))) <> 'ACTIVE' AND NOT public.can_manage_client_status() THEN
        RAISE EXCEPTION 'Only administrators can select a non-Active initial status.' USING ERRCODE = '42501';
      END IF;
    ELSIF NEW.relationship_status IS DISTINCT FROM OLD.relationship_status THEN
      RAISE EXCEPTION 'Use the administrator Change status action.' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS guard_client_status_write ON public.clients;
CREATE TRIGGER guard_client_status_write BEFORE INSERT OR UPDATE OF relationship_status ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.guard_client_status_write();
REVOKE ALL ON FUNCTION public.guard_client_status_write() FROM PUBLIC, anon, authenticated;
REVOKE UPDATE(relationship_status) ON public.clients FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_client_status_context(p_client_code text, p_client_id bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE c public.clients%ROWTYPE; recipient_list jsonb; missing text[];
BEGIN
  IF NOT public.can_manage_client_status() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501'; END IF;
  SELECT * INTO c FROM public.clients WHERE client_code = p_client_code AND client_id = p_client_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Client not found'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('email',r.email,'roles',r.roles) ORDER BY r.email),'[]') INTO recipient_list FROM client_status_private.recipients(p_client_code,p_client_id) r;
  SELECT coalesce(array_agg(role ORDER BY role),'{}') INTO missing FROM unnest(ARRAY['Account manager','Inbox manager','SDR']) role
    WHERE NOT EXISTS (SELECT 1 FROM client_status_private.recipients(p_client_code,p_client_id) r WHERE role = ANY(r.roles));
  RETURN jsonb_build_object('client_code',c.client_code,'client_id',c.client_id,'client_name',c.client_name,
    'current_status',c.relationship_status,'updated_at',c.updated_at,
    'statuses',(SELECT coalesce(jsonb_agg(name ORDER BY name),'[]') FROM public.relationship_statuses),
    'recipients',recipient_list,'missing_roles',missing,'billing_verification','unverified',
    'recent_changes',(SELECT coalesce(jsonb_agg(x ORDER BY x.sequence_id DESC),'[]') FROM (
      SELECT e.id,e.sequence_id,e.previous_status,e.new_status,e.note,e.last_working_day,e.actor_email,e.occurred_at,e.missing_roles,
        (SELECT coalesce(jsonb_agg(jsonb_build_object('recipient',n.recipient,'roles',n.recipient_roles,'status',n.status,'attempts',n.attempts,'last_error',n.last_error) ORDER BY n.recipient),'[]') FROM public.client_status_notifications n WHERE n.change_id=e.id) AS notifications
      FROM public.client_status_changes e WHERE e.client_code=p_client_code AND e.client_id=p_client_id ORDER BY e.sequence_id DESC LIMIT 5
    ) x));
END;
$$;
REVOKE ALL ON FUNCTION public.get_client_status_context(text,bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_client_status_context(text,bigint) TO authenticated;

CREATE OR REPLACE FUNCTION public.change_client_status(
  p_request_id uuid, p_client_code text, p_client_id bigint,
  p_expected_status text, p_expected_updated_at text, p_new_status text,
  p_note text, p_last_working_day date, p_confirmed boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE c public.clients%ROWTYPE; prior public.client_status_changes%ROWTYPE;
  canonical text; actor_email text; missing text[]; message text; title text; recipient_count integer;
BEGIN
  IF NOT public.can_manage_client_status() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501'; END IF;
  IF p_request_id IS NULL OR p_confirmed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Confirm the change and billing acknowledgement'; END IF;
  IF length(btrim(coalesce(p_note,''))) NOT BETWEEN 3 AND 2000 THEN RAISE EXCEPTION 'An operational comment of 3 to 2000 characters is required'; END IF;
  SELECT name INTO canonical FROM public.relationship_statuses WHERE name = p_new_status;
  IF canonical IS NULL THEN RAISE EXCEPTION 'Select a valid relationship status'; END IF;
  IF upper(btrim(canonical)) IN ('PAUSED','CANCELED','CANCELLED') AND p_last_working_day IS NULL THEN RAISE EXCEPTION 'Last working day is required'; END IF;
  SELECT * INTO c FROM public.clients WHERE client_code=p_client_code AND client_id=p_client_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Client not found'; END IF;
  SELECT * INTO prior FROM public.client_status_changes WHERE id=p_request_id;
  IF FOUND THEN
    IF prior.actor_id <> auth.uid() OR prior.client_code <> p_client_code OR prior.client_id <> p_client_id
      OR prior.new_status <> canonical OR prior.note <> btrim(p_note) OR prior.last_working_day IS DISTINCT FROM p_last_working_day THEN
      RAISE EXCEPTION 'This request ID belongs to a different change';
    END IF;
    RETURN jsonb_build_object('id',prior.id,'new_status',prior.new_status,'replayed',true);
  END IF;
  IF c.relationship_status IS DISTINCT FROM p_expected_status OR c.updated_at::timestamptz IS DISTINCT FROM p_expected_updated_at::timestamptz THEN
    RAISE EXCEPTION 'Client changed since this dialog opened. Refresh and review again.' USING ERRCODE = '40001';
  END IF;
  IF c.relationship_status IS NOT DISTINCT FROM canonical THEN RAISE EXCEPTION 'The client already has this status'; END IF;
  SELECT u.email INTO actor_email FROM auth.users u WHERE u.id=auth.uid();
  SELECT coalesce(array_agg(role ORDER BY role),'{}') INTO missing FROM unnest(ARRAY['Account manager','Inbox manager','SDR']) role
    WHERE NOT EXISTS (SELECT 1 FROM client_status_private.recipients(p_client_code,p_client_id) r WHERE role=ANY(r.roles));
  INSERT INTO public.client_status_changes(id,client_code,client_id,client_name,previous_status,new_status,note,last_working_day,actor_id,actor_email,missing_roles)
    VALUES(p_request_id,c.client_code,c.client_id,c.client_name,c.relationship_status,canonical,btrim(p_note),p_last_working_day,auth.uid(),actor_email,missing);
  UPDATE public.client_status_notifications n SET status='superseded',last_error='A newer status change replaced this unsent notice.'
    WHERE n.status IN ('queued','failed') AND n.change_id IN (
      SELECT e.id FROM public.client_status_changes e WHERE e.client_code=p_client_code AND e.client_id=p_client_id AND e.id<>p_request_id
    );
  UPDATE public.clients SET relationship_status=canonical, updated_at=clock_timestamp() WHERE client_code=p_client_code AND client_id=p_client_id;
  title := left(regexp_replace(format('Client %s status changed from %s to %s',c.client_code,coalesce(c.relationship_status,'Unset'),canonical),E'[\r\n]+',' ','g'),400);
  message := format(E'Client %s\nCode %s / %s\nStatus %s -> %s\nChanged by %s\nRecorded at %s UTC\n\nOperational comment\n%s\n\nLast working day %s\nBilling information NOT VERIFIED. No billing backfill has been applied.\n\nThe status changes immediately. The last working day is an operational instruction. This action does not stop or restart inbox sending, change billing subscriptions or delete resources. Operations must confirm those actions separately.\n\nClient dashboard https://clients-management.lovable.app/clients\nReference %s',
    coalesce(c.client_name,c.client_code),c.client_code,c.client_id,coalesce(c.relationship_status,'Unset'),canonical,actor_email,
    to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS'),btrim(p_note),coalesce(p_last_working_day::text,'Not specified'),p_request_id);
  INSERT INTO public.client_status_notifications(change_id,recipient,recipient_roles,subject,body)
    SELECT p_request_id,r.email,r.roles,title,message FROM client_status_private.recipients(p_client_code,p_client_id) r;
  GET DIAGNOSTICS recipient_count = ROW_COUNT;
  IF recipient_count = 0 THEN RAISE EXCEPTION 'No valid notification recipients configured'; END IF;
  INSERT INTO public.dashboard_activity_log(actor_id,actor_email,actor_role,event,entity_type,entity_id,changed_fields,details)
    VALUES(auth.uid(),actor_email,'authenticated','clients.status_change_confirmed','clients',c.client_code||'/'||c.client_id,
      ARRAY['relationship_status'],jsonb_build_object('change_id',p_request_id,'note',btrim(p_note),'last_working_day',p_last_working_day,
        'before',jsonb_build_object('relationship_status',c.relationship_status),'after',jsonb_build_object('relationship_status',canonical),
        'billing_verification','unverified','recipient_count',recipient_count,'missing_roles',missing));
  RETURN jsonb_build_object('id',p_request_id,'new_status',canonical,'replayed',false,'recipient_count',recipient_count,'missing_roles',missing);
END;
$$;
REVOKE ALL ON FUNCTION public.change_client_status(uuid,text,bigint,text,text,text,text,date,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.change_client_status(uuid,text,bigint,text,text,text,text,date,boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.retry_client_status_notifications(p_change_id uuid, p_confirm_unknown boolean DEFAULT false)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE affected integer;
BEGIN
  IF NOT public.can_manage_client_status() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501'; END IF;
  UPDATE public.client_status_notifications SET status='queued',attempts=0,next_attempt_at=now(),last_error=NULL,claim_token=NULL,lease_until=NULL
    WHERE change_id=p_change_id AND (status='failed' OR (status='unknown' AND p_confirm_unknown))
    AND NOT EXISTS (SELECT 1 FROM public.client_status_changes newer JOIN public.client_status_changes original
      ON newer.client_code=original.client_code AND newer.client_id=original.client_id
      WHERE original.id=p_change_id AND newer.sequence_id>original.sequence_id);
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected > 0 THEN
    INSERT INTO public.dashboard_activity_log(actor_id,actor_email,actor_role,event,entity_type,details)
      VALUES(auth.uid(),(SELECT u.email FROM auth.users u WHERE u.id=auth.uid()),'authenticated','clients.status_notification_retry','dashboard',jsonb_build_object('change_id',p_change_id,'recipients_requeued',affected,'ambiguous_delivery_confirmed',p_confirm_unknown));
  END IF;
  RETURN affected;
END;
$$;
REVOKE ALL ON FUNCTION public.retry_client_status_notifications(uuid,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.retry_client_status_notifications(uuid,boolean) TO authenticated;

-- Internal worker RPCs. Service-role credentials remain inside Supabase only.
CREATE OR REPLACE FUNCTION public.validate_client_status_worker(p_key text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT coalesce(length(p_key)=64 AND EXISTS(SELECT 1 FROM client_status_private.settings WHERE worker_key=p_key),false);
$$;
CREATE OR REPLACE FUNCTION public.claim_client_status_notifications(p_limit integer DEFAULT 10)
RETURNS TABLE(job_id uuid, token uuid, recipient text, subject text, body text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  -- A crashed sender may already have submitted a message. Never resend an
  -- expired lease automatically; an administrator must reconcile it first.
  UPDATE public.client_status_notifications SET status='unknown',last_error='Sender lease expired; delivery must be checked before retry',claim_token=NULL,lease_until=NULL
    WHERE status='sending' AND lease_until < now();
  RETURN QUERY WITH candidates AS (
    SELECT n.id FROM public.client_status_notifications n
    WHERE n.status IN ('queued','failed') AND n.next_attempt_at <= now() AND n.attempts < 5
    ORDER BY n.next_attempt_at,n.id FOR UPDATE SKIP LOCKED LIMIT greatest(1,least(coalesce(p_limit,10),25))
  ), claimed AS (
    UPDATE public.client_status_notifications n SET status='sending',attempts=n.attempts+1,
      claim_token=gen_random_uuid(),lease_until=now()+interval '10 minutes'
    FROM candidates c WHERE n.id=c.id RETURNING n.*
  ) SELECT x.id,x.claim_token,x.recipient,x.subject,x.body FROM claimed x;
END;
$$;
CREATE OR REPLACE FUNCTION public.begin_client_status_notification(p_id uuid,p_token uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE current_job public.client_status_notifications%ROWTYPE;
BEGIN
  SELECT * INTO current_job FROM public.client_status_notifications WHERE id=p_id AND status='sending' AND claim_token=p_token FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM public.client_status_changes newer JOIN public.client_status_changes original
    ON newer.client_code=original.client_code AND newer.client_id=original.client_id
    WHERE original.id=current_job.change_id AND newer.sequence_id>original.sequence_id) THEN
    UPDATE public.client_status_notifications SET status='superseded',last_error='A newer status change replaced this unsent notice.',claim_token=NULL,lease_until=NULL WHERE id=p_id;
    RETURN false;
  END IF;
  RETURN true;
END;
$$;
CREATE OR REPLACE FUNCTION public.finish_client_status_notification(p_id uuid,p_token uuid,p_outcome text,p_provider_id text DEFAULT NULL,p_error text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE affected integer;
BEGIN
  IF p_outcome NOT IN ('accepted','failed','unknown') THEN RAISE EXCEPTION 'Invalid delivery outcome'; END IF;
  UPDATE public.client_status_notifications SET status=p_outcome,provider_id=left(p_provider_id,300),last_error=left(p_error,500),
    accepted_at=CASE WHEN p_outcome='accepted' THEN now() ELSE NULL END,
    next_attempt_at=now()+least(interval '1 hour',interval '1 minute' * power(2,attempts)),lease_until=NULL,claim_token=NULL
    WHERE id=p_id AND status='sending' AND claim_token=p_token;
  GET DIAGNOSTICS affected=ROW_COUNT;
  RETURN affected=1;
END;
$$;
REVOKE ALL ON FUNCTION public.validate_client_status_worker(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_client_status_notifications(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.begin_client_status_notification(uuid,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_client_status_notification(uuid,uuid,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_client_status_worker(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_client_status_notifications(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.begin_client_status_notification(uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_client_status_notification(uuid,uuid,text,text,text) TO service_role;

-- HOSTED SCHEDULING START. pg_net sends only a private worker key to this
-- project's worker endpoint. The key is never returned to browser clients.
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
-- Request headers contain the private worker key while queued.
REVOKE SELECT ON net.http_request_queue FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE FUNCTION client_status_private.kick_worker()
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE request_id bigint; config client_status_private.settings%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.client_status_notifications WHERE
    (status IN ('queued','failed') AND attempts<5 AND next_attempt_at<=now()) OR (status='sending' AND lease_until<now())) THEN RETURN NULL; END IF;
  SELECT * INTO config FROM client_status_private.settings WHERE singleton;
  SELECT net.http_post(url:=config.project_url||'/functions/v1/process-client-status-notifications',
    headers:=jsonb_build_object('Content-Type','application/json','x-client-status-worker-key',config.worker_key),
    body:='{}'::jsonb,timeout_milliseconds:=120000) INTO request_id;
  RETURN request_id;
END;
$$;
REVOKE ALL ON FUNCTION client_status_private.kick_worker() FROM PUBLIC, anon, authenticated;
DO $$
DECLARE existing_job bigint;
BEGIN
  FOR existing_job IN SELECT jobid FROM cron.job WHERE jobname='client-status-notification-worker' LOOP
    PERFORM cron.unschedule(existing_job);
  END LOOP;
  PERFORM cron.schedule('client-status-notification-worker','* * * * *','SELECT client_status_private.kick_worker();');
END;
$$;
-- HOSTED SCHEDULING END.
NOTIFY pgrst,'reload schema';
COMMIT;

SELECT 'Status-workflow database installed; deploy the sender function and publish the frontend before use.' AS setup_result,
  (SELECT count(*) FROM cron.job WHERE jobname='client-status-notification-worker') AS worker_schedules,
  (SELECT count(*) FROM public.client_status_notifications WHERE status='queued') AS queued_notifications;
