import { useEffect, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';

import { ActivityAccessContext } from '@/hooks/useActivityAccess';

export function ActivityAccessProvider({ children }: { children: ReactNode }) {
  const [access, setAccess] = useState({ allowed: false, loading: true, canManageClientStatus: false });
  const queryClient = useQueryClient();
  useEffect(() => {
    let active = true;
    let generation = 0;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      const current = ++generation;
      setAccess({ allowed: false, loading: Boolean(session), canManageClientStatus: false });
      queryClient.removeQueries({ queryKey: ['activity-log'] });
      queryClient.removeQueries({ queryKey: ['client-status-context'] });
      if (!session) return;
      // Supabase calls must run outside the auth callback's lock.
      setTimeout(() => {
        if (!active || current !== generation) return;
        void supabase.rpc('can_view_dashboard_activity').then(({ data, error }) => {
          if (active && current === generation) setAccess(previous => ({ ...previous, allowed: !error && data === true, loading: false }));
        });
        void supabase.rpc('can_manage_client_status').then(({ data, error }) => {
          if (active && current === generation) setAccess(previous => ({ ...previous, canManageClientStatus: !error && data === true }));
        });
      }, 0);
    });
    return () => { active = false; subscription.unsubscribe(); };
  }, [queryClient]);
  return <ActivityAccessContext.Provider value={access}>{children}</ActivityAccessContext.Provider>;
}

