import { useActivityAccess } from '@/hooks/useActivityAccess';
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { useActivity } from '@/context/activity';

export function useRealtimeNotifications() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { push } = useActivity();
  const { allowed, loading } = useActivityAccess();

  useEffect(() => {
    if (loading) return;
    if (!allowed) {
      // Ordinary users refresh operational data without receiving private history.
      const timer = window.setInterval(() => {
        queryClient.invalidateQueries({ queryKey: ['clients'] });
        queryClient.invalidateQueries({ queryKey: ['metrics'] });
      }, 30000);
      return () => window.clearInterval(timer);
    }
    const channel = supabase.channel('dashboard-activity')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'dashboard_activity_log' }, (payload) => {
        const entry = payload.new;
        if (entry.entity_type !== 'clients' || !['clients.insert', 'clients.update', 'clients.delete'].includes(entry.event)) return;
        const action = entry.event === 'clients.insert' ? 'New client added' : entry.event === 'clients.delete' ? 'Client removed' : 'Client updated';
        const summary = `${action}: ${entry.entity_id ?? '—'} · ${entry.actor_email ?? entry.actor_role}`;
        toast({ title: action, description: summary });
        push({ id: String(entry.id), type: entry.event === 'clients.insert' ? 'insert' : 'update',
          at: Date.parse(entry.occurred_at), summary });
        queryClient.invalidateQueries({ queryKey: ['clients'] });
        queryClient.invalidateQueries({ queryKey: ['metrics'] });
      }).subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [toast, queryClient, push, allowed, loading]);
}
