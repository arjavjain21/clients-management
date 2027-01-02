import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
const { PGlite } = await import(process.argv[2] ? pathToFileURL(process.argv[2]).href : '@electric-sql/pglite');
const root = fileURLToPath(new URL('../', import.meta.url));
const db = new PGlite();
const types = fs.readFileSync(root+'src/integrations/supabase/types.ts','utf8');
const row = types.split('      clients: {\n        Row: {')[1].split('        }')[0];
const fields = [...row.matchAll(/          (\w+): ([^\n]+)/g)].map(([,name,type]) => {
  let sqlType = type.includes('[]') ? 'text[]' : type.includes('number') ? 'numeric' : type.includes('boolean') ? 'boolean' : 'text';
  if (['created_at','updated_at'].includes(name)) sqlType='timestamptz';
  if (/^assigned_.*_id$/.test(name)) sqlType='uuid';
  if (name==='client_id') sqlType='bigint';
  return `${name} ${sqlType}`;
});
await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth; CREATE SCHEMA extensions;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT (auth.jwt()->>'sub')::uuid $$;
CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz);
GRANT USAGE ON SCHEMA public,auth TO authenticated,anon,service_role;
CREATE TABLE clients(${fields.join(',')}); CREATE TABLE clients_staging(LIKE clients);
CREATE TABLE clients_audit_pricing(client_code text,new_recurring_cost_usd numeric);
CREATE TABLE team_members(id uuid PRIMARY KEY,full_name text,email text,active boolean,role text);
CREATE TABLE relationship_statuses(name text PRIMARY KEY);
INSERT INTO relationship_statuses VALUES ('ACTIVE'),('PAUSED'),('CANCELLED'),('PENDING');
GRANT ALL ON clients,clients_staging,clients_audit_pricing,team_members,relationship_statuses TO authenticated,anon,service_role;
ALTER TABLE clients ENABLE ROW LEVEL SECURITY;
CREATE POLICY auth_clients ON clients TO authenticated USING(true) WITH CHECK(true);
CREATE SCHEMA net; CREATE TABLE net.http_request_queue(url text,headers jsonb,body jsonb);
GRANT SELECT ON net.http_request_queue TO PUBLIC;
CREATE FUNCTION net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds integer) RETURNS bigint LANGUAGE plpgsql AS $$ BEGIN INSERT INTO net.http_request_queue VALUES(url,headers,body); RETURN 1; END; $$;
CREATE SCHEMA cron; CREATE TABLE cron.job(jobid bigint GENERATED ALWAYS AS IDENTITY,jobname text,schedule text,command text);
CREATE FUNCTION cron.unschedule(p_id bigint) RETURNS boolean LANGUAGE plpgsql AS $$ BEGIN DELETE FROM cron.job WHERE jobid=p_id; RETURN true; END; $$;
CREATE FUNCTION cron.schedule(p_name text,p_schedule text,p_command text) RETURNS bigint LANGUAGE plpgsql AS $$ DECLARE id bigint; BEGIN INSERT INTO cron.job(jobname,schedule,command) VALUES(p_name,p_schedule,p_command) RETURNING jobid INTO id; RETURN id; END; $$;
`);
await db.exec(fs.readFileSync(root+'supabase/migrations/20261125120000_client_payment_privacy_and_activity.sql','utf8'));
const migration=fs.readFileSync(root+'supabase/migrations/20270102120000_client_status_workflow.sql','utf8').replace(/^CREATE EXTENSION IF NOT EXISTS pg_(net|cron).*;$/gm,'-- Extension installation is mocked in the local PostgreSQL fixture.');
await db.exec(migration);
await db.exec(migration); // repeatable copy/paste
const defaultsFile=fs.readdirSync(root+'supabase/migrations').find(name=>name.startsWith('20261124142723'));
const defaultsSQL=fs.readFileSync(root+'supabase/migrations/'+defaultsFile,'utf8');
await db.exec(defaultsSQL.slice(defaultsSQL.indexOf('CREATE OR REPLACE FUNCTION public.clients_set_internal_notification_default')));
const admin='33333333-3333-4333-8333-333333333333';
const ordinary='11111111-1111-4111-8111-111111111111';
const adnan='22222222-2222-4222-8222-222222222222';
await db.exec(`INSERT INTO auth.users VALUES
('${admin}','arjavjain777@gmail.com',now()),
('${ordinary}','member@example.test',now()),
('44444444-4444-4444-8444-444444444444','atishay@eagleinfoservices.com',now()),
('55555555-5555-4555-8555-555555555555','arjav@eagleinfoservice.com',now()),
('66666666-6666-4666-8666-666666666666','arjavjain777@gmail.com',null);
INSERT INTO team_members VALUES('${adnan}','Adnan','adnan@gethyperke.com',true,'sdr');
INSERT INTO clients(client_code,client_id,client_name,relationship_status,updated_at,bonus_pool_monthly,assigned_sdr_id,notes) VALUES('TEST',1,'Sample Client','ACTIVE','2027-01-01T00:00:00Z',75,'${adnan}','General notes must survive');`);
let checks=0;
async function good(sql,params=[]) {checks++;return db.query(sql,params);}
async function denied(sql,params=[]) {checks++;await assert.rejects(()=>db.query(sql,params));}
async function login(id,email='not-trusted@example.test') {await db.exec('RESET ROLE; SET ROLE authenticated;');await db.query("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:id,email,role:'authenticated'})]);}
await db.exec('CREATE POLICY simulated_legacy_read ON client_status_changes FOR SELECT TO authenticated USING(true); CREATE POLICY simulated_legacy_read ON client_status_notifications FOR SELECT TO authenticated USING(true);');
await login(ordinary,'arjavjain777@gmail.com');
assert.equal((await good('SELECT can_manage_client_status() AS yes')).rows[0].yes,false);
await denied("SELECT get_client_status_context('TEST',1)");
await denied("UPDATE clients SET relationship_status='PAUSED' WHERE client_code='TEST'");
await good("UPDATE clients SET bonus_pool_monthly=80 WHERE client_code='TEST'");
await good("INSERT INTO clients(client_code,client_id,relationship_status,updated_at,relationship_type) VALUES('NEW',2,'ACTIVE',now(),'HYPERKE DFY')");
assert.equal((await good("SELECT send_internal_notification AS enabled FROM clients WHERE client_code='NEW'")).rows[0].enabled,true);
await good("UPDATE clients SET send_internal_notification=false WHERE client_code='NEW'");
await denied("INSERT INTO clients(client_code,client_id,relationship_status) VALUES('BYPASS',3,'CANCELLED')");
assert.equal((await good('SELECT * FROM client_status_changes')).rows.length,0);
await denied('SELECT * FROM client_status_private.settings');
await denied('SELECT * FROM net.http_request_queue');
await denied('SELECT validate_client_status_worker(\'bad\')');
await denied('SELECT * FROM claim_client_status_notifications()');
await denied("SELECT retry_client_status_notifications('99999999-9999-4999-8999-999999999999',true)");
for (const id of [admin,'44444444-4444-4444-8444-444444444444','55555555-5555-4555-8555-555555555555']) {await login(id);assert.equal((await good('SELECT can_manage_client_status() AS yes')).rows[0].yes,true);}
await login('66666666-6666-4666-8666-666666666666');
assert.equal((await good('SELECT can_manage_client_status() AS yes')).rows[0].yes,false);
await login(admin);
await good("INSERT INTO clients(client_code,client_id,relationship_status,updated_at) VALUES('ADMIN-PAUSED',4,'PAUSED',now())");
assert.equal((await good("SELECT send_internal_notification AS enabled FROM clients WHERE client_code='ADMIN-PAUSED'")).rows[0].enabled,false);
const context=(await good("SELECT get_client_status_context('TEST',1) AS context")).rows[0].context;
assert.equal(context.recipients.length,6); // Adnan is fixed and assigned, but receives one message.
assert.ok(context.recipients.find(item=>item.email==='adnan@gethyperke.com').roles.includes('SDR'));
assert.deepEqual(context.missing_roles,['Account manager','Inbox manager']);
assert.equal(context.billing_verification,'unverified');
const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const args=[id,'TEST',1,'ACTIVE',context.updated_at,'PAUSED','Client requested pause','2027-01-02',true];
const call='SELECT change_client_status($1,$2,$3,$4,$5,$6,$7,$8,$9) AS result';
await denied(call,[...args.slice(0,6),'',...args.slice(7)]);
await denied(call,[...args.slice(0,7),null,true]);
await denied(call,[...args.slice(0,8),false]);
await denied(call,[...args.slice(0,4),'2020-01-01',...args.slice(5)]);
assert.equal((await good('SELECT count(*)::int AS n FROM client_status_changes')).rows[0].n,0);
const result=(await good(call,args)).rows[0].result;
assert.equal(result.new_status,'PAUSED');
assert.equal((await good("SELECT relationship_status,bonus_pool_monthly,notes FROM clients WHERE client_code='TEST'")).rows[0].notes,'General notes must survive');
assert.equal((await good('SELECT count(*)::int AS n FROM client_status_notifications')).rows[0].n,6);
assert.equal((await good("SELECT count(*)::int AS n FROM dashboard_activity_log WHERE event='clients.status_change_confirmed'")).rows[0].n,1);
assert.equal((await good(call,args)).rows[0].result.replayed,true);
assert.equal((await good('SELECT count(*)::int AS n FROM client_status_notifications')).rows[0].n,6);
await denied(call,[...args.slice(0,6),'Different operation',...args.slice(7)]);
await denied(call,['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',...args.slice(1)]);
await denied('UPDATE client_status_changes SET note=\'Changed history\'');
await denied('DELETE FROM client_status_notifications');
await denied('SELECT recurring_cost_usd FROM clients');
// Failure after the attempted client update must roll back the entire change.
await db.exec('RESET ROLE;');
const originalSettings=(await db.query('SELECT slack_email,operations_email,adnan_email,owner_email,owner_work_email,atishay_email FROM client_status_private.settings')).rows[0];
await db.exec("UPDATE client_status_private.settings SET slack_email='',operations_email='',adnan_email='',owner_email='',owner_work_email='',atishay_email='';");
await login(admin);
const newContext=(await good("SELECT get_client_status_context('NEW',2) AS context")).rows[0].context;
await denied(call,['cccccccc-cccc-4ccc-8ccc-cccccccccccc','NEW',2,'ACTIVE',newContext.updated_at,'PAUSED','No delivery destination','2027-01-02',true]);
assert.equal((await good("SELECT relationship_status FROM clients WHERE client_code='NEW'")).rows[0].relationship_status,'ACTIVE');
assert.equal((await good("SELECT send_internal_notification AS enabled FROM clients WHERE client_code='NEW'")).rows[0].enabled,false);
assert.equal((await good("SELECT count(*)::int AS n FROM client_status_changes WHERE client_code='NEW'")).rows[0].n,0);
await db.exec('RESET ROLE;');
await db.query('UPDATE client_status_private.settings SET slack_email=$1,operations_email=$2,adnan_email=$3,owner_email=$4,owner_work_email=$5,atishay_email=$6',Object.values(originalSettings));
await login(ordinary);
assert.equal((await good('SELECT * FROM client_status_notifications')).rows.length,0);
await login(admin);
// Service-only worker validation, claims, fencing and safe retry behavior.
await db.exec('RESET ROLE;');
const key=(await db.query('SELECT worker_key FROM client_status_private.settings')).rows[0].worker_key;
assert.equal((await good('SELECT count(*)::int AS n FROM cron.job')).rows[0].n,1);
await good('SELECT client_status_private.kick_worker()');
assert.equal((await good('SELECT count(*)::int AS n FROM net.http_request_queue')).rows[0].n,1);
await db.exec('SET ROLE service_role;');
assert.equal((await good('SELECT validate_client_status_worker($1) AS yes',[key])).rows[0].yes,true);
assert.equal((await good('SELECT validate_client_status_worker($1) AS yes',['x'.repeat(64)])).rows[0].yes,false);
const jobs=(await good('SELECT * FROM claim_client_status_notifications(2)')).rows;
assert.equal(jobs.length,2);
assert.ok(!jobs[0].body.includes('General notes must survive'));
assert.ok(jobs[0].body.includes('NOT VERIFIED'));
assert.ok(jobs[0].body.includes('Client requested pause'));
await good('SELECT finish_client_status_notification($1,$2,$3,$4,$5)',[jobs[0].job_id,jobs[0].token,'accepted','provider-id',null]);
assert.equal((await good('SELECT finish_client_status_notification($1,$2,$3) AS yes',[jobs[0].job_id,jobs[0].token,'failed'])).rows[0].yes,false);
await good('SELECT finish_client_status_notification($1,$2,$3,$4,$5)',[jobs[1].job_id,jobs[1].token,'unknown',null,'Timeout']);
await login(admin);
assert.equal((await good('SELECT retry_client_status_notifications($1,false) AS n',[id])).rows[0].n,0);
assert.equal((await good('SELECT retry_client_status_notifications($1,true) AS n',[id])).rows[0].n,1);
const after=(await good("SELECT get_client_status_context('TEST',1) AS context")).rows[0].context;
assert.equal(after.recent_changes[0].actor_email,'arjavjain777@gmail.com');
assert.equal(after.recent_changes[0].notifications.filter(n=>n.status==='accepted').length,1);
// Exclusive claims cannot overlap, and expired claims require reconciliation.
await db.exec('RESET ROLE; SET ROLE service_role;');
const moreJobs=(await good('SELECT * FROM claim_client_status_notifications(1)')).rows;
assert.equal(moreJobs.length,1);
await db.exec('RESET ROLE;');
await db.query("UPDATE client_status_notifications SET lease_until=now()-interval '1 minute' WHERE id=$1",[moreJobs[0].job_id]);
await db.exec('SET ROLE service_role;');
const nextJobs=(await good('SELECT * FROM claim_client_status_notifications(25)')).rows;
assert.ok(!nextJobs.some(job=>job.job_id===moreJobs[0].job_id));
await login(admin);
assert.equal((await good('SELECT status FROM client_status_notifications WHERE id=$1',[moreJobs[0].job_id])).rows[0].status,'unknown');
// Even a legacy table-wide UPDATE grant cannot bypass the invoker guard.
await db.exec('RESET ROLE; GRANT UPDATE ON clients TO authenticated;');
await login(admin);
await denied("UPDATE clients SET relationship_status='CANCELLED'");
await good("UPDATE clients SET notes='Updated normal note' WHERE client_code='TEST'");
// A later status supersedes unsent notices, and a claimed stale notice is
// rechecked before contacting the provider. Old uncertain jobs cannot be retried.
const newest=(await good("SELECT get_client_status_context('TEST',1) AS context")).rows[0].context;
await good(call,['dddddddd-dddd-4ddd-8ddd-dddddddddddd','TEST',1,newest.current_status,newest.updated_at,'CANCELLED','Cancellation confirmed after pause','2027-01-03',true]);
assert.equal((await good("SELECT count(*)::int AS n FROM client_status_notifications WHERE change_id=$1 AND status IN ('queued','failed')",[id])).rows[0].n,0);
assert.equal((await good('SELECT retry_client_status_notifications($1,true) AS n',[id])).rows[0].n,0);
if (nextJobs.length) {
  await db.exec('RESET ROLE; SET ROLE service_role;');
  assert.equal((await good('SELECT begin_client_status_notification($1,$2) AS yes',[nextJobs[0].job_id,nextJobs[0].token])).rows[0].yes,false);
  await login(admin);
  assert.equal((await good('SELECT status FROM client_status_notifications WHERE id=$1',[nextJobs[0].job_id])).rows[0].status,'superseded');
}
console.log(`${checks} client-status database checks passed. Scheduler HTTP and extension APIs were mocked; live scheduler deployment still needs verification.`);
await db.close();
