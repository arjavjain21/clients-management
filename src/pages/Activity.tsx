import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw, History, ArrowRight } from 'lucide-react';
import { useActivityAccess } from '@/hooks/useActivityAccess';
import { supabase } from '@/integrations/supabase/client';
import { AuthGuard } from '@/components/auth/AuthGuard';
import { AppHeader } from '@/components/layout/AppHeader';
import { AppSidebar } from '@/components/layout/AppSidebar';
import { useSidebarState } from '@/hooks/useSidebarState';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { DEFAULT_ACTIVITY_FILTERS, loadActivity, type ActivityCursor } from '@/lib/activityData';
import { actorName, eventName, fieldName, formatChange, groupActivity, objectDetails, pageName, type ActivityGroup, type ActivityRecord } from '@/lib/activityPresentation';

const formatTime = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });

function EventDetails({ entry, members }: { entry: ActivityRecord; members: ReadonlyMap<string, string> }) {
  const details = objectDetails(entry.details);
  const before = objectDetails(details.before);
  const after = objectDetails(details.after);
  return <div className="space-y-3 pt-3 text-sm">
    {typeof details.note === 'string' && <p className="whitespace-pre-wrap break-words">{details.note}</p>}
    {typeof details.last_working_day === 'string' && <p>Last working day {details.last_working_day}</p>}
    {details.billing_verification === 'unverified' && <p className="text-muted-foreground">Billing information was unverified when this change was confirmed.</p>}
    {entry.changed_fields.length > 0 && <dl className="space-y-2">{entry.changed_fields.map(field => {
      const hasValues = Object.prototype.hasOwnProperty.call(before, field) || Object.prototype.hasOwnProperty.call(after, field);
      return <div key={field} className="grid gap-1 sm:grid-cols-[12rem_1fr]">
        <dt className="font-medium">{fieldName(field)}</dt>
        <dd className="flex flex-wrap items-center gap-2 text-muted-foreground">{hasValues ? <>
          <span>{formatChange(field, before[field], members)}</span><ArrowRight aria-label="changed to" className="h-3 w-3" /><span className="text-foreground">{formatChange(field, after[field], members)}</span>
        </> : 'Changed; values were not recorded'}</dd>
      </div>;
    })}</dl>}
    {entry.event === 'clients.export_prepared' && <p className="text-muted-foreground">The export was prepared for download. This does not confirm that the file was saved.</p>}
    <details className="rounded-md bg-muted/40 p-3">
      <summary className="cursor-pointer text-xs text-muted-foreground">Technical details</summary>
      <dl className="mt-2 grid gap-1 text-xs break-all">
        <div><dt className="inline font-medium">Event ID </dt><dd className="inline">{entry.id}</dd></div>
        <div><dt className="inline font-medium">User ID </dt><dd className="inline">{entry.actor_id ?? 'No authenticated user'}</dd></div>
        <div><dt className="inline font-medium">Timestamp </dt><dd className="inline">{entry.occurred_at}</dd></div>
        <div><dt className="inline font-medium">Event type </dt><dd className="inline">{entry.event}</dd></div>
        {entry.entity_id && <div><dt className="inline font-medium">Record ID </dt><dd className="inline">{entry.entity_id}</dd></div>}
      </dl>
      <pre className="mt-2 whitespace-pre-wrap break-all text-xs">{JSON.stringify(entry.details, null, 2)}</pre>
    </details>
  </div>;
}

function ActivityEntry({ group, members, clients }: { group: ActivityGroup; members: ReadonlyMap<string, string>; clients: ReadonlyMap<string, string> }) {
  const entry = group.entries[0];
  const multipleVisits = group.kind === 'visits' && group.entries.length > 1;
  const counts = new Map<string, number>();
  if (group.kind === 'visits') for (const visit of group.entries) counts.set(pageName(visit), (counts.get(pageName(visit)) ?? 0) + 1);
  const title = multipleVisits ? `Browsed ${counts.size} ${counts.size === 1 ? 'page' : 'pages'} · ${group.entries.length} visits` : eventName(entry);
  const category = group.kind === 'visits' ? 'Page visit' : entry.event === 'clients.export_prepared' ? 'Export' : entry.event.startsWith('auth.') ? 'Account' : 'Change';
  const record = entry.entity_type === 'clients' && entry.entity_id ? clients.get(entry.entity_id) ?? `Client ${entry.entity_id.split('/')[0]}` : entry.entity_type === 'team_members' && entry.entity_id ? members.get(entry.entity_id) ?? 'Former team member' : entry.entity_type === 'clients_staging' ? 'Client import' : null;
  return <article className="rounded-xl border bg-card p-4 sm:p-5" aria-label={title}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2"><h2 className="font-semibold">{title}</h2><Badge variant="secondary" className="font-normal">{category}</Badge></div>
        <p className="text-sm text-muted-foreground break-all">{actorName(entry)}{record && <span className="text-foreground"> · {record}</span>}</p>
      </div>
      <div className="text-xs text-muted-foreground sm:text-right"><time dateTime={entry.occurred_at} title={entry.occurred_at}>{formatTime(entry.occurred_at)}</time>{multipleVisits && <div>From {new Date(group.entries[group.entries.length - 1].occurred_at).toLocaleTimeString()}</div>}</div>
    </div>
    {group.kind === 'visits' && <p className="mt-3 text-sm text-muted-foreground">{Array.from(counts).map(([name, count]) => `${name}${count > 1 ? ` (${count})` : ''}`).join(' · ')}</p>}
    {group.kind === 'event' && entry.changed_fields.length > 0 && <p className="mt-3 text-sm text-muted-foreground">{entry.changed_fields.slice(0, 3).map(fieldName).join(', ')}{entry.changed_fields.length > 3 ? ` and ${entry.changed_fields.length - 3} more` : ''}</p>}
    <details className="mt-3 border-t pt-3">
      <summary className="cursor-pointer text-sm font-medium text-primary">{multipleVisits ? `View all ${group.entries.length} visits` : 'View details'}</summary>
      {multipleVisits ? <ol className="mt-3 space-y-3">{group.entries.map(visit => <li key={visit.id} className="border-l-2 pl-3"><p className="text-sm">Viewed {pageName(visit)} <span className="text-muted-foreground">· {formatTime(visit.occurred_at)}</span></p><EventDetails entry={visit} members={members} /></li>)}</ol> : <EventDetails entry={entry} members={members} />}
    </details>
  </article>;
}

function ActivityContent() {
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useSidebarState();
  const [filters, setFilters] = useState(DEFAULT_ACTIVITY_FILTERS);
  const [draft, setDraft] = useState(DEFAULT_ACTIVITY_FILTERS);
  const [cursors, setCursors] = useState<ActivityCursor[]>([]);
  const [grouped, setGrouped] = useState(true);
  const [filterError, setFilterError] = useState('');
  const cursor = cursors[cursors.length - 1];
  const { data, error, isLoading, isFetching, refetch, dataUpdatedAt } = useQuery({
    queryKey: ['activity-log', filters, cursor ?? null],
    queryFn: () => loadActivity(filters, cursor),
  });
  const entries = data?.entries ?? [];
  const groups = groupActivity(entries, grouped);
  const memberIds = [...new Set(entries.flatMap(entry => {
    const details = objectDetails(entry.details);
    return [objectDetails(details.before), objectDetails(details.after)].flatMap(values => Object.entries(values).filter(([key, value]) => key.startsWith('assigned_') && typeof value === 'string').map(([, value]) => String(value))).concat(entry.entity_type === 'team_members' && entry.entity_id ? [entry.entity_id] : []);
  }))].sort();
  const clientCodes = [...new Set(entries.filter(entry => entry.entity_type === 'clients' && entry.entity_id).map(entry => entry.entity_id!.split('/')[0]))].sort();
  const { data: names } = useQuery({
    queryKey: ['activity-log', 'names', memberIds, clientCodes, dataUpdatedAt],
    enabled: memberIds.length > 0 || clientCodes.length > 0,
    queryFn: async () => {
      const [members, clients] = await Promise.all([
        memberIds.length ? supabase.from('team_members').select('id,full_name').in('id', memberIds) : Promise.resolve({ data: [] }),
        clientCodes.length ? supabase.from('clients').select('client_code,client_id,client_name').in('client_code', clientCodes) : Promise.resolve({ data: [] }),
      ]);
      return {
        members: new Map((members.data ?? []).map(member => [member.id, member.full_name])),
        clients: new Map((clients.data ?? []).map(client => [`${client.client_code}/${client.client_id}`, client.client_name || `Client ${client.client_code}`])),
      };
    },
  });
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return <div className="min-h-screen bg-background">
    <AppSidebar open={open} onOpenChange={setOpen} collapsed={collapsed} onCollapsedChange={setCollapsed} />
    <div className={cn('transition-all', collapsed ? 'lg:pl-16' : 'lg:pl-64')}>
      <AppHeader onMenuClick={() => setOpen(true)} />
      <main className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3"><div><h1 className="text-2xl font-bold tracking-tight">Activity log</h1><p className="mt-1 text-sm text-muted-foreground">See who changed client data, prepared exports, or visited the dashboard.</p></div><Button variant="outline" disabled={isFetching} onClick={() => { if (cursors.length) setCursors([]); else void refetch(); }}><RefreshCw className={cn('mr-2 h-4 w-4', isFetching && 'animate-spin')} />Refresh</Button></div>
        <form className="rounded-xl border bg-card p-4 space-y-3" onSubmit={event => {
          event.preventDefault();
          if (draft.from && draft.to && draft.from > draft.to) { setFilterError('Choose an end date on or after the start date.'); return; }
          setFilterError(''); setFilters({ ...draft, email: draft.email.trim() }); setCursors([]);
        }}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="min-w-0 space-y-1 text-sm font-medium">Activity type<select aria-label="Activity type" value={draft.event} onChange={event => setDraft({ ...draft, event: event.target.value })} className="flex h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm font-normal"><option value="all">All activity</option><option value="important">Changes, exports and account activity</option><option value="page.view">Page visits</option><option value="clients">Client changes</option><option value="team_members">Team changes</option><option value="clients.export_prepared">Exports</option><option value="auth">Account activity</option></select></label>
            <label className="min-w-0 space-y-1 text-sm font-medium">User email<Input type="search" value={draft.email} onChange={event => setDraft({ ...draft, email: event.target.value })} placeholder="Search by email" className="font-normal" /></label>
            <label className="min-w-0 space-y-1 text-sm font-medium">From date<Input type="date" value={draft.from} onChange={event => setDraft({ ...draft, from: event.target.value })} className="font-normal" /></label>
            <label className="min-w-0 space-y-1 text-sm font-medium">To date<Input type="date" value={draft.to} onChange={event => setDraft({ ...draft, to: event.target.value })} className="font-normal" /></label>
          </div>
          <div className="flex flex-wrap items-center gap-3"><Button type="submit" size="sm">Apply filters</Button><Button type="button" variant="ghost" size="sm" onClick={() => { setDraft(DEFAULT_ACTIVITY_FILTERS); setFilters(DEFAULT_ACTIVITY_FILTERS); setCursors([]); setFilterError(''); }}>Reset</Button><label className="ml-auto flex items-center gap-2 text-sm"><input type="checkbox" checked={grouped} onChange={event => setGrouped(event.target.checked)} className="h-4 w-4 accent-primary" />Group nearby page visits</label></div>
          {filterError && <p role="alert" className="text-sm text-destructive">{filterError}</p>}
        </form>
        <div className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground"><p>{entries.length} recorded {entries.length === 1 ? 'event' : 'events'} · {groups.length} displayed {groups.length === 1 ? 'entry' : 'entries'}</p><p>Times shown in {timezone}{dataUpdatedAt ? ` · Updated ${new Date(dataUpdatedAt).toLocaleTimeString()}` : ''}</p></div>
        <p className="text-xs text-muted-foreground">Grouping changes the display only. Expand an entry to see each original visit. Names reflect current client and team records.</p>
        {error ? <div role="alert" className="rounded-xl border p-5"><p className="font-medium">Activity could not be loaded</p><p className="mt-1 text-sm text-muted-foreground">Try Refresh. If this continues, ask an administrator to check activity logging.</p></div> : isLoading ? <p role="status" className="p-6 text-muted-foreground">Loading activity…</p> : groups.length ? <div className="space-y-3">{groups.map(group => <ActivityEntry key={group.entries[0].id} group={group} members={names?.members ?? new Map()} clients={names?.clients ?? new Map()} />)}</div> : <div className="rounded-xl border border-dashed p-10 text-center"><History className="mx-auto mb-3 h-8 w-8 text-muted-foreground" /><h2 className="font-semibold">No matching activity</h2><p className="mt-1 text-sm text-muted-foreground">Try a different date or user, or choose All activity to include page visits.</p></div>}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4"><p className="text-xs text-muted-foreground">Page {cursors.length + 1}. Visit groups may continue on another page.</p><div className="flex gap-2"><Button variant="outline" disabled={!cursors.length || isFetching} onClick={() => setCursors(cursors.slice(0, -1))}>Previous</Button><Button variant="outline" disabled={!data?.hasMore || isFetching || Boolean(error)} onClick={() => { const last = entries[entries.length - 1]; if (last) setCursors([...cursors, { at: last.occurred_at, id: last.id }]); }}>Next</Button></div></div>
      </main>
    </div>
  </div>;
}

function RestrictedActivity() {
  const { allowed, loading } = useActivityAccess();
  if (loading) return <p className="p-6">Checking access…</p>;
  if (!allowed) return <Navigate to="/clients" replace />;
  return <ActivityContent />;
}

export default function Activity() { return <AuthGuard><RestrictedActivity /></AuthGuard>; }
