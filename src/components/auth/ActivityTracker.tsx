import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { recordActivity } from '@/lib/activityLog';
import { useToast } from '@/hooks/use-toast';

export function ActivityTracker() {
  const { pathname } = useLocation();
  const { toast } = useToast();
  useEffect(() => {
    let active = true;
    const report = (event: 'page.view' | 'auth.sign_in') => {
      const details = event === 'page.view' ? { path: pathname } : {};
      void recordActivity(event, details).catch(() => {
        if (active) toast({ title: 'Activity logging unavailable', description: 'Your visit could not be logged. Contact the dashboard administrator.', variant: 'destructive' });
      });
    };
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      // Defer Supabase calls outside the auth callback to avoid its internal lock.
      if (session) {
        setTimeout(() => {
          if (!active) return;
          if ((event === 'INITIAL_SESSION' || event === 'SIGNED_IN') && ['/clients', '/team-members', '/activity'].includes(pathname)) report('page.view');
        }, 0);
      }
    });
    return () => { active = false; subscription.unsubscribe(); };
  }, [pathname, toast]);
  return null;
}
