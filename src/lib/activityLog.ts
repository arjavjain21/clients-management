import { supabase } from '@/integrations/supabase/client';
import type { Json } from '@/integrations/supabase/types';

export type ActivityEvent = 'clients.export_prepared' | 'page.view' | 'auth.sign_in' | 'auth.sign_out_requested';

export async function recordActivity(event: ActivityEvent, details: Json = {}) {
  const { error } = await supabase.rpc('record_dashboard_activity', { p_event: event, p_details: details });
  if (error) throw new Error(`Activity could not be recorded. ${error.message}`);
}
