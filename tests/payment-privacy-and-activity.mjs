import { fileURLToPath, pathToFileURL } from 'node:url';
const { PGlite } = await import(process.argv[2] ? pathToFileURL(process.argv[2]).href : '@electric-sql/pglite');
import fs from 'node:fs';
import assert from 'node:assert/strict';
const root = fileURLToPath(new URL('../', import.meta.url));
const db = new PGlite();
const types = fs.readFileSync(root + 'src/integrations/supabase/types.ts','utf8');
const row = types.split('      clients: {\n        Row: {')[1].split('        }')[0];
const fields = [...row.matchAll(/          (\w+): ([^\n]+)/g)].map(([,name,type]) => {
 const sqlType = type.includes('[]') ? 'text[]' : type.includes('number') ? 'numeric' : type.includes('boolean') ? 'boolean' : 'text';
 return `${name} ${sqlType}`;
});
await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT (auth.jwt()->>'sub')::uuid $$;
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
CREATE TABLE clients (${fields.join(',')});
CREATE TABLE clients_staging (LIKE clients);
CREATE TABLE clients_audit_pricing (client_code text, new_recurring_cost_usd numeric);
CREATE TABLE team_members (id uuid PRIMARY KEY, full_name text, active boolean, role text);
CREATE VIEW pricing_exposed AS SELECT recurring_cost_usd FROM clients;
GRANT ALL ON clients, clients_staging, clients_audit_pricing, team_members, pricing_exposed TO anon, authenticated, service_role;
GRANT SELECT(recurring_cost_usd) ON clients TO authenticated;
GRANT SELECT(new_recurring_cost_usd) ON clients_audit_pricing TO authenticated;
GRANT SELECT(recurring_cost_usd) ON pricing_exposed TO authenticated;
ALTER TABLE clients ENABLE ROW LEVEL SECURITY;
CREATE POLICY auth_clients ON clients TO authenticated USING (true) WITH CHECK (true);
`);
await db.exec(fs.readFileSync(root+'supabase/migrations/20261125120000_client_payment_privacy_and_activity.sql','utf8'));
let count=0;
async function good(sql) { const result=await db.query(sql);count++;return result; }
async function denied(sql) { await assert.rejects(()=>db.query(sql));count++; }
await db.exec(`SET ROLE authenticated; SET request.jwt.claims='{"sub":"11111111-1111-4111-8111-111111111111","email":"manager@example.test","role":"authenticated"}';`);
const columns = fs.readFileSync(root+'src/lib/clientColumns.ts','utf8').match(/CLIENT_COLUMNS = '([^']+)'/)[1];
await good(`INSERT INTO clients (client_code,client_id,bonus_pool_monthly) VALUES ('TEST',1,50) RETURNING ${columns}`);
await good(`SELECT ${columns} FROM clients`);
for (const table of ['clients','clients_staging']) {
 for (const field of ['recurring_cost_usd','avg_dollar_gen_pm','client_feedback_permalink_token']) {
  await denied(`SELECT ${field} FROM ${table}`);
  await denied(`UPDATE ${table} SET ${field}=null`);
 }
 await denied(`SELECT * FROM ${table}`);
 await denied(`SELECT client_code FROM ${table} WHERE recurring_cost_usd > 0`);
 await denied(`SELECT client_code FROM ${table} ORDER BY recurring_cost_usd`);
}
await denied('SELECT * FROM clients_audit_pricing');
await denied('SELECT * FROM pricing_exposed');
await good(`UPDATE clients SET assigned_account_manager_id='manager-2', bonus_pool_monthly=75 WHERE client_code='TEST' RETURNING ${columns}`);
let audit=(await good(`SELECT * FROM dashboard_activity_log WHERE event='clients.update'`)).rows[0];
assert.equal(audit.actor_email,'manager@example.test');
assert.equal(audit.actor_id,'11111111-1111-4111-8111-111111111111');
assert.equal(audit.details.before.bonus_pool_monthly,50);
assert.equal(audit.details.after.bonus_pool_monthly,75);
assert.equal(audit.details.after.assigned_account_manager_id,'manager-2');
assert.ok(audit.occurred_at);
await good(`INSERT INTO team_members VALUES ('22222222-2222-4222-8222-222222222222','Team Member',true,'sdr')`);
await good(`UPDATE team_members SET active=false`);
await good(`DELETE FROM team_members`);
await good(`SELECT record_dashboard_activity('clients.export_prepared','{"row_count":1,"recurring_cost_usd":1234}')`);
audit=(await good(`SELECT * FROM dashboard_activity_log WHERE event='clients.export_prepared'`)).rows[0];
assert.deepEqual(audit.details,{row_count:1});
for (const sql of ["INSERT INTO dashboard_activity_log(event) VALUES ('fake')",'DELETE FROM dashboard_activity_log','UPDATE dashboard_activity_log SET actor_email=null',"SELECT record_dashboard_activity('clients.update','{}')", "SELECT record_dashboard_activity('clients.export_prepared','{\"row_count\":-1}')"]) await denied(sql);
await good(`SELECT record_dashboard_activity('page.view','{"path":"/activity"}')`);
await good(`SELECT record_dashboard_activity('auth.sign_in','{}')`);
await db.exec('RESET ROLE; SET ROLE anon;');
await denied('SELECT * FROM dashboard_activity_log');
await denied("SELECT record_dashboard_activity('auth.sign_in','{}')");
await denied('SELECT client_code FROM clients');
await db.exec(`RESET ROLE; SET request.jwt.claims='{}';`);
await good(`UPDATE clients SET recurring_cost_usd=1234, avg_dollar_gen_pm=5678 WHERE client_code='TEST'`);
assert.ok(!JSON.stringify((await good('SELECT * FROM dashboard_activity_log')).rows).includes('1234'));

// Follow-up restriction must preserve recording for everyone while allowing
// only the two confirmed, verified administrator accounts to read history.
await db.exec(`CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz);
INSERT INTO auth.users VALUES
 ('11111111-1111-4111-8111-111111111111','manager@example.test',now()),
 ('33333333-3333-4333-8333-333333333333','arjav@eagleinfoservice.com',now()),
 ('44444444-4444-4444-8444-444444444444','atishay@eagleinfoservices.com',now()),
 ('55555555-5555-4555-8555-555555555555','arjav@eagleinfoservice.com',null);`);
await db.exec(fs.readFileSync(root+'supabase/migrations/20261126120000_restrict_activity_history.sql','utf8'));
await db.exec(`SET ROLE authenticated; SET request.jwt.claims='{"sub":"11111111-1111-4111-8111-111111111111","email":"arjav@eagleinfoservice.com","role":"authenticated"}';`);
assert.equal((await good('SELECT can_view_dashboard_activity() AS allowed')).rows[0].allowed,false);
assert.equal((await good('SELECT * FROM dashboard_activity_log')).rows.length,0);
await good(`SELECT record_dashboard_activity('clients.export_prepared','{"row_count":2}')`);
await good(`UPDATE clients SET assigned_sdr_id='sdr-2' WHERE client_code='TEST'`);
assert.equal((await good('SELECT * FROM dashboard_activity_log')).rows.length,0);
for (const id of ['33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444']) {
 await db.exec(`SET request.jwt.claims='{"sub":"${id}","role":"authenticated"}';`);
 assert.equal((await good('SELECT can_view_dashboard_activity() AS allowed')).rows[0].allowed,true);
 assert.ok((await good('SELECT * FROM dashboard_activity_log')).rows.length > 0);
 assert.equal((await good("SELECT * FROM dashboard_activity_log WHERE event='clients.export_prepared' AND details->>'row_count'='2'")).rows.length,1);
 assert.equal((await good("SELECT * FROM dashboard_activity_log WHERE details->'after'->>'assigned_sdr_id'='sdr-2'")).rows.length,1);
 await denied('DELETE FROM dashboard_activity_log');
}
await db.exec(`SET request.jwt.claims='{"sub":"55555555-5555-4555-8555-555555555555","role":"authenticated"}';`);
assert.equal((await good('SELECT can_view_dashboard_activity() AS allowed')).rows[0].allowed,false);
assert.equal((await good('SELECT * FROM dashboard_activity_log')).rows.length,0);
await db.exec('RESET ROLE; SET ROLE anon;');
await denied('SELECT can_view_dashboard_activity()');
await denied('SELECT * FROM dashboard_activity_log');

// New Gmail access preserves the two existing administrators and denies unverified accounts.
await db.exec(`RESET ROLE;
INSERT INTO auth.users VALUES
 ('66666666-6666-4666-8666-666666666666','arjavjain777@gmail.com',now()),
 ('77777777-7777-4777-8777-777777777777','arjavjain777@gmail.com',null);`);
const gmailMigration = fs.readFileSync(root+'supabase/migrations/20261127120000_add_arjav_gmail_activity_access.sql','utf8');
await db.exec(gmailMigration);
// The migration may be rerun safely after an earlier successful application.
await db.exec(gmailMigration);
for (const id of ['33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444','66666666-6666-4666-8666-666666666666']) {
 await db.exec(`SET ROLE authenticated; SET request.jwt.claims='{"sub":"${id}","role":"authenticated"}';`);
 assert.equal((await good('SELECT can_view_dashboard_activity() AS allowed')).rows[0].allowed,true);
 assert.ok((await good('SELECT * FROM dashboard_activity_log')).rows.length > 0);
 await denied('DELETE FROM dashboard_activity_log');
}
for (const id of ['11111111-1111-4111-8111-111111111111','77777777-7777-4777-8777-777777777777']) {
 await db.exec(`SET request.jwt.claims='{"sub":"${id}","email":"arjavjain777@gmail.com","role":"authenticated"}';`);
 assert.equal((await good('SELECT can_view_dashboard_activity() AS allowed')).rows[0].allowed,false);
 assert.equal((await good('SELECT * FROM dashboard_activity_log')).rows.length,0);
}
await db.exec('RESET ROLE; SET ROLE anon;');
await denied('SELECT can_view_dashboard_activity()');
await denied('SELECT * FROM dashboard_activity_log');
// Also support the observed hosted state where the first migration exists but
// the previous restricted-access function/policies were never installed.
await db.exec(`RESET ROLE;
DROP POLICY activity_administrators_read ON dashboard_activity_log;
DROP POLICY restrict_activity_history ON dashboard_activity_log;
DROP FUNCTION can_view_dashboard_activity();
CREATE POLICY authenticated_read_dashboard_activity ON dashboard_activity_log FOR SELECT TO authenticated USING (true);`);
await db.exec(gmailMigration);
await db.exec(`SET ROLE authenticated; SET request.jwt.claims='{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}';`);
assert.equal((await good('SELECT * FROM dashboard_activity_log')).rows.length,0);
console.log(`${count} database checks passed, including verified Gmail administrator access, existing administrators, denied ordinary users, and migration repeatability.`);
await db.close();
