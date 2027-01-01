# Client payment privacy and activity logging

The dashboard retains client operations, assignment workflows, booking targets, monthly bonus pools and team compensation. Client billing (`recurring_cost_usd`) and the legacy revenue metric (`avg_dollar_gen_pm`) are excluded from dashboard queries, CSV files, assignment email templates and client creation. The feedback permalink token is also excluded from dashboard queries and exports.

## Deployment

Deploy `supabase/migrations/20261125120000_client_payment_privacy_and_activity.sql`, followed immediately by `supabase/migrations/20261126120000_restrict_activity_history.sql`, through the linked Supabase project's normal migration workflow together with this frontend. This repository does not include administrative database credentials. A successful frontend build alone does not apply SQL to the hosted project.

The migration replaces browser table-wide SELECT, INSERT and UPDATE privileges on clients and staging with column privileges that exclude payment/revenue/token fields. Existing row policies continue to apply. It also removes browser access to pricing history and views with explicitly named pricing columns. Service-role access and stored finance data are retained. Existing trusted integrations using anonymous or authenticated access to pricing need to move that work to a trusted backend using service-role credentials. Never put a service-role key in Vite variables.

Coordinate deployment in a maintenance window. The old frontend uses `select('*')` and will receive permission errors after the SQL change. The new frontend requires the new activity RPC for exports and the audit table for live notifications. Apply the migration and deploy the new Lovable build together, then refresh open sessions. If the migration fails, its transaction rolls back. Do not restore broad finance grants to resolve an outdated frontend.

Before inviting members, verify against the hosted project with an ordinary authenticated account that listing, filtering, historical active-date filtering, creation, editing, bonuses, AM/IM/SDR assignment, team-member management, exports and live notifications work. Direct reads, filters and ordering on payment columns, pricing history, and staging payment fields must fail. Check Realtime responses and any additional deployed RPCs/views for aliases or JSON containing financial data. The repository does not provide a complete historical definition of every hosted database object, so the local fixture cannot establish the hosted project's full access surface.

## Audit coverage

`dashboard_activity_log` is persistent and append-only for dashboard users. Database triggers atomically record client, staging and team-member inserts, updates and deletes. All paths that mutate those tables, including bulk changes, automatic assignments and clearing assignments during team-member removal, use those triggers. Each record includes server time, authenticated user ID and email when present, event, record identifier, changed field names, and before/after assignment, status, role, booking-target and bonus values. Database operations without an authenticated user have a null actor ID and retain their role as the actor label.

Financial amounts, permalink tokens and general client note contents are excluded from new audit payloads. The dedicated status-change workflow intentionally records its explicit operational comment and sends it to the previewed recipients; administrators are instructed to keep client fees and private billing details out of that comment. Existing pricing history stays in the database for trusted backend access. Existing audit triggers are preserved.

The frontend records sign-ins through the sign-in form, sign-out requests, dashboard page visits and export preparation. Background logging failures produce one console warning per app load and do not show repeated pop-ups or interrupt signing in or out. Exports continue to require a successful log write. Missing or failing access checks hide history and deny its route by default. Browser events are claims made by the authenticated browser. Mutation records come from database triggers. Export records include the row count and are written before initiating the download. A failed log write prevents the export and shows an error. A prepared download cannot establish whether the user actually saved the file. After all access migrations, only the verified Supabase accounts arjav@eagleinfoservice.com, atishay@eagleinfoservices.com and arjavjain777@gmail.com can read the Activity log or receive private history through Realtime. The database checks the current account in auth.users by authenticated user ID, with verified email, and restricts reads using RLS. Other users continue to record events through the RPC and database triggers. Their client lists refresh every 30 seconds without subscribing to private history. The Activity log navigation item provides authorized administrators with paginated persistent history, user identity and timestamps. Clearing the bell's recent-notification list does not delete history.

This does not capture browser clicks, local filter keystrokes, failed database transactions, authentication attempts rejected by Supabase, or backend email-delivery outcomes. Supabase Auth and Edge Function logs remain the sources for those service outcomes. External tools using service-role credentials can bypass browser restrictions and must be restricted to trusted operators.

## Member access and remaining checks

Invite users through Supabase Authentication using individual accounts. The current app admits authenticated users equally and exposes a self-sign-up form. For an internal dashboard, disable public sign-ups in the hosted project's Auth settings before sharing access and review existing Auth accounts. Adding a team member record assigns work and does not create a login. Activity history is restricted to the confirmed administrator accounts listed above. Client operational access retains the existing authenticated-user model.

Review existing free-text notes, names, booking links and websites for manually entered client payment amounts. The app cannot reliably identify and remove money embedded in arbitrary text without changing legitimate operational data. Do not enter client pricing into those fields.

The legacy `avg_dollar_gen_pm` field has an ambiguous label. It is treated as confidential client revenue, while `bonus_pool_monthly` and booking targets remain available. The public `VITE_LOVABLE_WRITE_SECRET` header in the existing client cannot serve as a private credential because Vite bundles these variables into browser JavaScript. Review any hosted policies that rely on that header.

## Validation

Run `npm run build` and `npx tsc --noEmit -p tsconfig.app.json`.

Run the database regression fixture without changing project dependencies.

```sh
npm install --prefix /tmp/dashboard-audit-test --cache /tmp/clients-npm-cache --no-audit --no-fund --package-lock=false @electric-sql/pglite@0.6.4
node tests/payment-privacy-and-activity.mjs /tmp/dashboard-audit-test/node_modules/@electric-sql/pglite/dist/index.js
```

Use the version actually available in the npm registry if the pinned command needs maintenance. The test uses a synthetic schema derived from the checked-in database types and tests the actual migration, legacy table/column grants, finance access denial, safe CRUD and immutable audit attribution. It does not contact the hosted database.

Start `npm run dev -- --host 127.0.0.1 --strictPort`, then run `python tests/dashboard-privacy-browser.py` with Python Playwright and `/usr/bin/chromium` installed. The browser test uses synthetic authentication and intercepts Supabase HTTP traffic. It checks visible bonuses, editing bonuses, explicit query columns, safe CSV output even with extra sensitive fields in a response, the create dialog, attributed history, and blocked export when logging fails.

Repository-wide lint has existing failures. Compare results with the base commit when evaluating lint regressions.

## Additional Gmail administrator

The user authorized dashboard login and activity-history access for arjavjain777@gmail.com. Apply `supabase/migrations/20261127120000_add_arjav_gmail_activity_access.sql` after the original activity-table migration. This update can be run safely even if the earlier restricted-history migration is missing, and can be rerun without duplicating policies. It preserves the two existing administrator accounts and requires verified email on all three accounts.

The SQL authorization update does not create a login or send an invitation. In Supabase Authentication, find the exact email in Users. If the account already exists, use its normal sign-in or password-recovery flow. Otherwise use Add user and Send invitation, with the dashboard URL as the allowed redirect. The invite must be accepted and the email verified before history access is enabled. Do not insert users directly into auth.users or mark an unverified address as verified manually.

## Readable history interface

The history page now groups nearby page visits for display, adds user/date/action filters, keeps technical data expandable and uses cursor pagination. No additional database migration is needed for this interface. See [the design notes and research sources](activity-history-design.md) and the read-only member-permission check in `docs/sql/verify_dashboard_member_access.sql`.
