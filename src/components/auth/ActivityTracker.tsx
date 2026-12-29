import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { recordBackgroundActivity } from '@/lib/activityLog';

export function ActivityTracker() {
  const { pathname } = useLocation();
  useEffect(() => {
    let active = true;
    let reportedUser: string | null = null;
    const report = (event: 'page.view' | 'auth.sign_in') => {
      const details = event === 'page.view' ? { path: pathname } : {};
      void recordBackgroundActivity(event, details);
    };
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      // Defer Supabase calls outside the auth callback to avoid its internal lock.
      if (session) {
        setTimeout(() => {
          if (!active) return;
          if ((event === 'INITIAL_SESSION' || event === 'SIGNED_IN') && reportedUser !== session.user.id && ['/clients', '/team-members', '/activity'].includes(pathname)) {
            reportedUser = session.user.id;
            report('page.view');
          }
        }, 0);
      }
    });
    return () => { active = false; subscription.unsubscribe(); };
  }, [pathname]);
  return null;
}
