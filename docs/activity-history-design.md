# Activity history design and verification

## Sources consulted

- [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html), read from the [official OWASP source](https://github.com/OWASP/CheatSheetSeries/blob/master/cheatsheets/Logging_Cheat_Sheet.md). Guidance includes retaining individual events with when, where, who and what, limiting access, excluding sensitive data and testing logging behavior. The documentation website returned HTTP 403, so the official source was used.
- [Supabase row-level security documentation](https://supabase.com/docs/guides/database/postgres/row-level-security). Application visibility controls supplement database privileges and RLS. Views can bypass row policies unless designed carefully.

## Display choices

Page visits are grouped only in memory for the current displayed page. Consecutive visits must have the same known actor, fall on the same local calendar day, have no gap greater than five minutes and span at most thirty minutes. These are display windows, not authenticated sessions. Any client change, export, account event or different user interrupts a group. Unknown system actors are not merged. Equal-timestamp events retain their IDs and ordering.

Each group can be expanded to see every original visit and exact timestamp. Individual events remain available through the grouping toggle. Friendly action labels distinguish export preparation from a saved download and a sign-out request from a confirmed sign-out. IDs, ISO timestamps, original event names and JSON remain available in Technical details. Current client and team names help identify records, with IDs retained for historical verification. Current names do not replace recorded identifiers or establish historical names.

Filters run on the server and include activity type, user email and date range. A dedicated option excludes page views for reviewing substantive changes. Date boundaries use the viewer's local timezone, including a calendar-based exclusive end date. The timezone is shown explicitly. Counts describe only the current loaded records and displayed entries.

Pagination uses the existing `(occurred_at DESC, id DESC)` index and a timestamp/ID cursor instead of offsets. Fetching one extra record determines whether another page exists. Incoming events above the cursor do not repeat or displace entries in later pages. Refresh returns to the latest records. Groups never silently combine records from unloaded pages, and the UI explains that groups can continue on another page.

## Backend protections

No schema migration is introduced by the history UI. The database continues to retain individual append-only records with authenticated actor IDs, server timestamps and safe change values. Activity read access remains restricted to the explicitly authorized, verified administrator accounts. Client and team mutations still use atomic database audit triggers, and exports still require successful logging before download. No events are deleted, deduplicated or overwritten by the display.

The existing design is append-only for dashboard roles, not tamper-proof against database owners or service-role administrators. Define retention and archival requirements separately before introducing any deletion policy. The UI does not treat browser-reported page visits as equivalent to database-recorded mutations.

## Validation

- `node --test tests/activity-presentation.mjs` covers grouping boundaries, preservation of individual records, user separation, intervening actions, midnight, invalid timestamps and human-readable labels.
- `python tests/activity-history-browser.py` covers grouping and expansion, individual view, current-name resolution, readable changes, filters, validation, empty states, stable pagination when new events arrive, Refresh and mobile layout. It uses synthetic local responses.
- Existing privacy browser and database regression suites remain applicable. Build, TypeScript and changed-file lint must pass before release.

## Inviting ordinary members

Inviting someone does not add them to the activity-administrator allowlist. Use individual Supabase Auth invitations and keep public self-sign-up disabled for an internal dashboard. Before sharing client data, run `docs/sql/verify_dashboard_member_access.sql` in the hosted SQL Editor. All `money_readable` values must be false. Verify Activity RLS and its restrictive administrator policy, and test that an ordinary signed-in account cannot open history. Also check a normal client export for client billing fields and review free-text notes for manually entered payment amounts.

Local fixture tests do not prove the current hosted privileges. The administrator's supplied activity-log screen establishes that history retrieval and page-visit logging work for that account, but does not establish ordinary-user permissions or financial-column restrictions.
