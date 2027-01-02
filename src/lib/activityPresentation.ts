import type { Database, Json } from '@/integrations/supabase/types';

export type ActivityRecord = Database['public']['Tables']['dashboard_activity_log']['Row'];
export type ActivityGroup = { kind: 'visits' | 'event'; entries: ActivityRecord[] };

export const PAGE_NAMES: Record<string, string> = {
  '/clients': 'Clients', '/team-members': 'Team Members', '/activity': 'Activity log',
};

const FIELD_NAMES: Record<string, string> = {
  assigned_account_manager_id: 'Account manager', assigned_inbox_manager_id: 'Inbox manager',
  assigned_sdr_id: 'SDR', bonus_pool_monthly: 'Monthly bonus pool', monthly_booking_goal: 'Monthly booking goal',
  relationship_status: 'Status', relationship_type: 'Relationship type', weekly_target: 'Weekly target',
  weekly_target_launch_date: 'Target launch date', send_internal_notification: 'Internal notifications',
  full_name: 'Name', active: 'Active status', role: 'Role', notes: 'Notes', closelix: 'Closelix',
};

export function objectDetails(value: Json | undefined): Record<string, Json | undefined> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

export function pageName(entry: ActivityRecord) {
  const path = objectDetails(entry.details).path;
  return typeof path === 'string' ? PAGE_NAMES[path] ?? path : 'Unknown page';
}

// Group only consecutive visits by the same known actor, on the same local day,
// with <=5 minutes between visits and <=30 minutes across the whole group.
// Preserve every input record. Changes, exports and access events stay separate.
export function groupActivity(entries: ActivityRecord[], grouped = true): ActivityGroup[] {
  const result: ActivityGroup[] = [];
  for (const entry of entries) {
    const previous = result[result.length - 1];
    const latest = previous?.entries[0];
    const oldest = previous?.entries[previous.entries.length - 1];
    const actor = entry.actor_id ?? entry.actor_email;
    const sameActor = latest && actor && actor === (latest.actor_id ?? latest.actor_email);
    const at = Date.parse(entry.occurred_at);
    const oldestAt = oldest ? Date.parse(oldest.occurred_at) : NaN;
    const latestAt = latest ? Date.parse(latest.occurred_at) : NaN;
    if (grouped && entry.event === 'page.view' && previous?.kind === 'visits' && sameActor &&
      oldestAt >= at && oldestAt - at <= 5 * 60_000 && latestAt - at <= 30 * 60_000 &&
      new Date(latestAt).toDateString() === new Date(at).toDateString()) {
      previous.entries.push(entry);
    } else {
      result.push({ kind: entry.event === 'page.view' ? 'visits' : 'event', entries: [entry] });
    }
  }
  return result;
}

export function actorName(entry: ActivityRecord) {
  return entry.actor_email ?? (entry.actor_id ? 'User (email unavailable)' : `System (${entry.actor_role})`);
}

export function fieldName(field: string) {
  return FIELD_NAMES[field] ?? field.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
}

export function eventName(entry: ActivityRecord) {
  const names: Record<string, string> = {
    'clients.status_change_confirmed': 'Confirmed a client status change', 'clients.status_notification_retry': 'Retried status notifications',
    'clients.insert': 'Added a client', 'clients.update': 'Updated a client', 'clients.delete': 'Removed a client',
    'team_members.insert': 'Added a team member', 'team_members.update': 'Updated a team member', 'team_members.delete': 'Removed a team member',
    'clients_staging.insert': 'Added an import row', 'clients_staging.update': 'Updated an import row', 'clients_staging.delete': 'Removed an import row',
    'auth.sign_in': 'Signed in', 'auth.sign_out_requested': 'Requested sign-out',
    'page.view': `Viewed ${pageName(entry)}`,
  };
  if (entry.event === 'clients.export_prepared') {
    const count = objectDetails(entry.details).row_count;
    return typeof count === 'number' ? `Prepared a client export · ${count.toLocaleString()} ${count === 1 ? 'client' : 'clients'}` : 'Prepared a client export';
  }
  return names[entry.event] ?? 'Other activity';
}

export function formatChange(field: string, value: Json | undefined, members: ReadonlyMap<string, string>) {
  if (value === null || value === undefined || value === '') return field.startsWith('assigned_') ? 'Unassigned' : 'Not set';
  if (field.startsWith('assigned_') && typeof value === 'string') return members.get(value) ?? `Member ${value.slice(0, 8)}…`;
  if (field === 'bonus_pool_monthly' && typeof value === 'number') return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(value);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) return value.map(item => String(item)).join(', ');
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}
