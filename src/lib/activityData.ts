import { supabase } from '@/integrations/supabase/client';

export type ActivityFilters = { event: string; email: string; from: string; to: string };
export type ActivityCursor = { at: string; id: number };
export const ACTIVITY_PAGE_SIZE = 50;
export const DEFAULT_ACTIVITY_FILTERS: ActivityFilters = { event: 'all', email: '', from: '', to: '' };

export async function loadActivity(filters: ActivityFilters, cursor?: ActivityCursor) {
  let query = supabase.from('dashboard_activity_log').select('*')
    .order('occurred_at', { ascending: false }).order('id', { ascending: false }).limit(ACTIVITY_PAGE_SIZE + 1);
  if (filters.event === 'important') query = query.neq('event', 'page.view');
  else if (filters.event === 'clients' || filters.event === 'team_members') query = query.in('event', [`${filters.event}.insert`, `${filters.event}.update`, `${filters.event}.delete`, ...(filters.event === 'clients' ? ['clients.status_change_confirmed'] : [])]);
  else if (filters.event === 'auth') query = query.like('event', 'auth.%');
  else if (filters.event !== 'all') query = query.eq('event', filters.event);
  if (filters.email) {
    const escaped = filters.email.replace(/[\\%_*]/g, '\\$&');
    query = query.ilike('actor_email', `%${escaped}%`);
  }
  if (filters.from) query = query.gte('occurred_at', new Date(`${filters.from}T00:00:00`).toISOString());
  if (filters.to) {
    const exclusiveEnd = new Date(`${filters.to}T00:00:00`);
    exclusiveEnd.setDate(exclusiveEnd.getDate() + 1);
    query = query.lt('occurred_at', exclusiveEnd.toISOString());
  }
  if (cursor) query = query.or(`occurred_at.lt.${cursor.at},and(occurred_at.eq.${cursor.at},id.lt.${cursor.id})`);
  const { data, error } = await query;
  if (error) throw error;
  return { entries: (data ?? []).slice(0, ACTIVITY_PAGE_SIZE), hasMore: (data?.length ?? 0) > ACTIVITY_PAGE_SIZE };
}
