# Client status workflow setup

This release adds administrator-only status confirmation, a required operational comment, last-working-day instructions, immutable change records and queued notifications. It does not import the renewal CSV, verify billing, change exit dates, schedule future status transitions, stop inboxes, cancel subscriptions or delete resources.

Use project `onnbdclahsxoqdfgdsbm`. The existing privacy/activity migrations must already be installed, as in the current portal. Apply the sender and SQL before publishing the frontend, during a short maintenance window. The old status dropdown will be rejected once the SQL guard is installed. Normal client edits remain available.

## 1. Deploy the sender once

In the Supabase dashboard open Edge Functions and deploy a new function through the editor named exactly `process-client-status-notifications`.

Replace the example `index.ts` with the entire file at `supabase/functions/process-client-status-notifications/index.ts`. It is self-contained. Disable the gateway's legacy JWT verification for this function only, matching `verify_jwt = false` in the repository configuration. The function authenticates every POST with its generated private worker key. Never disable authentication on the existing send-mail function or expose a service-role key to the frontend.

Supabase supplies `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` inside Edge Functions automatically. The worker reuses the project's existing email-provider secrets. It prefers Resend when RESEND_API_KEY is configured, matching the existing sender.

- Resend needs `RESEND_API_KEY` and `EMAIL_FROM`, using a provider-verified sender.
- Brevo needs `BREVO_API_KEY` and `BREVO_SENDER_EMAIL`. `BREVO_SENDER_NAME` is optional.

Inspect names/status in Edge Function Secrets and reuse existing configuration. Enter any missing values securely there, never in source code or chat. No new provider needs to be purchased or configured if the current sender is working.

A GET to the deployed function returns HTTP 405. An unauthenticated POST returns HTTP 401. Neither request sends a message. JWT verification must be disabled at the gateway for the scheduled private-key POST to reach the function.

If administrative Supabase CLI access is available, run this from the repository root.

```sh
supabase functions deploy process-client-status-notifications --project-ref onnbdclahsxoqdfgdsbm --no-verify-jwt
```

## 2. Run the complete SQL file

In SQL Editor create a new query, paste every line of `supabase/migrations/20270102120000_client_status_workflow.sql` and Run. Do not paste only the function body or edit the generated key.

This single transaction creates the protected history and notification tables, verified-administrator permission check, atomic change RPC, direct-write guard, retry RPCs, generated private worker key and automatic minute-by-minute queue schedule. It enables the supported `pg_net` and `pg_cron` extensions and removes browser-role SELECT access to the internal HTTP request queue so private worker headers cannot be read there. It is safe to run again and preserves existing queue records and the generated key.

The final result should show `worker_schedules = 1`. `queued_notifications` will normally be zero before first use. Running setup does not send historical notifications or change any client status. If any statement errors, stop and inspect the error. The transaction rolls back. Do not remove the permission checks or guard to work around an error.

The SQL cannot deploy Edge Function code. A successful SQL result without step 1 leaves new emails queued.

## 3. Publish the frontend

Sync the merged GitHub version into Lovable and publish it. Reload the dashboard or sign out and in. The feature uses `can_manage_client_status`, separately from activity-history access. Arjav's verified work/Gmail accounts and Atishay's verified account are authorised.

Open a client and choose Change status. The ordinary edit form keeps status read-only and continues to save other fields. Ordinary users create Active clients. Existing administrator initial-status choices are preserved, including the insert-only notification defaults. Creating a new client is recorded by the existing creation audit; this feature queues lifecycle notices for subsequent status changes.

The confirmation shows the current status, required comment, last working day (required for Paused/Cancelled), explicit unverified billing information and recipient preview. Status changes apply immediately. A future last-working-day instruction does not schedule or delay the status change. The comment will be sent to recipients, so do not include client prices, payment amounts or private billing details.

The sender snapshots each distinct address once per change:

- Current assigned account manager, inbox manager and SDR, resolved through team-member IDs.
- Stuart / Operations at `pm@eagleinfoservice.com`.
- Adnan at `adnan@gethyperke.com`.
- Arjav at both `arjavjain777@gmail.com` and `arjav@eagleinfoservice.com`, as requested.
- Atishay at `atishay@eagleinfoservices.com`.
- Slack at `eis-admin-assistants-aaaaegjgay5pl6twlc2fhgt6sq@eagle-info-services.slack.com`.

Missing assignee emails are flagged in the preview and history; known recipients are still notified. A recipient appearing in multiple roles receives one message. The Slack email route must be verified in the intended admin-campaign-management channel. Existing assignment and target-change emails retain their existing recipients and behavior.

## 4. Verify delivery and permissions

Use staging for synthetic status changes. A production change sends real team notifications and must represent an intended operational action.

After a real authorised change, the dialog shows delivery progress and refreshes every 15 seconds. The worker claims up to five distinct recipient jobs per scheduled invocation. Allow a few minutes for a multi-recipient notice and any provider rate-limit retries.

- `superseded` records an unsent notice replaced by a newer status change. Older notices cannot be requeued after a later status change. The worker rechecks each claimed notice before sending; email already submitted cannot be recalled.
- `queued` waits for the scheduled sender.
- `sending` has a temporary exclusive sender lease.
- `Provider accepted` means the provider accepted the message; it does not prove inbox delivery, Slack receipt, reading or stopped sending.
- `failed` uses bounded backoff retries, up to five attempts, then requires intervention. Fix sender configuration before retrying.
- `Check delivery` means the outcome was uncertain or a sender crashed. It is not automatically resent. Check provider delivery history and acknowledge potential duplication before retrying.

Accepted recipients are never requeued by the retry action. Resend uses a stable per-job idempotency key; other providers and retries outside provider retention windows cannot guarantee exactly-once delivery. Failed status saves create no history or notification jobs. Retrying an identical committed request returns its existing result. Concurrent edits are rejected for review.

Confirm normal client edits, bonuses, assignments, target emails, exports and activity access still work. Ordinary accounts must not be able to change a status via the UI or a direct API write. They may continue creating Active clients and editing other permitted fields. Trusted database owners/service integrations retain their maintenance capabilities; external integrations that change statuses should be routed through an authorised workflow before they are used for this feature.

The normal mutation audit and the explicit status confirmation are separate retained events. Realtime client toasts use only the normal mutation event to avoid an extra duplicate announcement. General client Notes are unchanged and never automatically copied into these notices. New workflow history and delivery records are readable only by status administrators.

## Tests executed locally

- `node tests/client-status-database.mjs /tmp/audit-test/node_modules/@electric-sql/pglite/dist/index.js` checks SQL permissions, ordinary writes, confirmed/unverified administrators, transactional state, idempotency, stale edits, immutable history, recipient resolution, worker claims and retry fencing. Local `pg_net` and `pg_cron` interfaces are mocked. Extension installation and hosted scheduling require the live check above.
- `DENO_DIR=/tmp/status-deno-cache DENO_TLS_CA_STORE=system npm exec --cache=/tmp/clients-npm-cache --package=deno -- deno test --no-lock tests/status-email.test.ts` type-checks the sender and tests provider payloads, idempotency headers and delivery outcomes. All provider requests are simulated.
- `DASHBOARD_TEST_URL=http://127.0.0.1:5173 python tests/client-status-browser.py` checks the interface with synthetic authentication and intercepted backend responses.
- Existing privacy/database and history/presentation regressions, production build, TypeScript and changed-file lint are also applicable.

Hosted database administration, provider credentials and Lovable publishing are not supplied by a GitHub merge. The feature is live only after all deployment steps succeed.
