import { useActivityAccess } from '@/hooks/useActivityAccess';
import { Navigate } from 'react-router-dom';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { AuthGuard } from '@/components/auth/AuthGuard';
import { AppHeader } from '@/components/layout/AppHeader';
import { AppSidebar } from '@/components/layout/AppSidebar';
import { useSidebarState } from '@/hooks/useSidebarState';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const PAGE_SIZE = 50;

function ActivityContent() {
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useSidebarState();
  const [page, setPage] = useState(0);
  const { data, error, isLoading, refetch } = useQuery({
    queryKey: ['activity-log', page],
    queryFn: async () => {
      const result = await supabase.from('dashboard_activity_log').select('*', { count: 'exact' })
        .order('occurred_at', { ascending: false }).order('id', { ascending: false })
        .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1);
      if (result.error) throw result.error;
      return result;
    },
  });
  return <div className="min-h-screen bg-background">
    <AppSidebar open={open} onOpenChange={setOpen} collapsed={collapsed} onCollapsedChange={setCollapsed} />
    <div className={cn('transition-all', collapsed ? 'lg:pl-16' : 'lg:pl-64')}>
      <AppHeader onMenuClick={() => setOpen(true)} />
      <main className="p-6 space-y-4">
        <div className="flex items-center justify-between"><h1 className="text-2xl font-bold">Activity log</h1><Button variant="outline" onClick={() => void refetch()}>Refresh</Button></div>
        <p className="text-sm text-muted-foreground">Client and team changes are recorded by the database. Export entries record preparation of a download, including the requesting user and row count.</p>
        {error && <p role="alert" className="text-destructive">Activity log could not be loaded. Check that the database migration has been deployed.</p>}
        {isLoading ? <p>Loading activity…</p> : <div className="overflow-auto border rounded-md"><table className="w-full text-sm text-left">
          <thead><tr className="border-b"><th className="p-3">When</th><th className="p-3">User</th><th className="p-3">Action</th><th className="p-3">Record</th><th className="p-3">Changes</th></tr></thead>
          <tbody>{data?.data.map(entry => <tr key={entry.id} className="border-b align-top">
            <td className="p-3 whitespace-nowrap" title={entry.occurred_at}>{new Date(entry.occurred_at).toLocaleString()}</td>
            <td className="p-3">{entry.actor_email ?? entry.actor_role}<div className="text-xs text-muted-foreground">{entry.actor_id}</div></td>
            <td className="p-3">{entry.event}</td><td className="p-3">{entry.entity_id ?? '—'}</td>
            <td className="p-3"><div>{entry.changed_fields.join(', ')}</div><pre className="whitespace-pre-wrap text-xs">{JSON.stringify(entry.details, null, 2)}</pre></td>
          </tr>)}</tbody>
        </table>{!error && data?.data.length === 0 && <p className="p-3">No activity recorded yet.</p>}</div>}
        <div className="flex gap-3 items-center"><Button variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button><span>Page {page + 1}</span><Button variant="outline" disabled={!data || (page + 1) * PAGE_SIZE >= (data.count ?? 0)} onClick={() => setPage(page + 1)}>Next</Button></div>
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
