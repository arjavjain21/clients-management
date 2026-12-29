import { supabase } from '@/integrations/supabase/client';
import type { Json } from '@/integrations/supabase/types';

export type ActivityEvent = 'clients.export_prepared' | 'page.view' | 'auth.sign_in' | 'auth.sign_out_requested';

export async function recordActivity(event: ActivityEvent, details: Json = {}) {
  const { error } = await supabase.rpc('record_dashboard_activity', { p_event: event, p_details: details });
  if (error) throw new Error(`Activity could not be recorded. ${error.message}`);
}

let warnedAboutBackgroundLogging = false;

// Background logging failures must not interrupt ordinary dashboard use.
// Exports still use recordActivity directly and require a successful log write.
export async function recordBackgroundActivity(event: ActivityEvent, details: Json = {}) {
  try {
    await recordActivity(event, details);
  } catch {
    if (!warnedAboutBackgroundLogging) {
      console.warn('Background activity logging is unavailable. Check the database migrations.');
      warnedAboutBackgroundLogging = true;
    }
  }
}
