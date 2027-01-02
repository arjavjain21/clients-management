import { supabase } from '@/integrations/supabase/client';

export type StatusRecipient = { email: string; roles: string[] };
export type StatusNotification = { recipient: string; roles: string[]; status: 'queued' | 'sending' | 'accepted' | 'failed' | 'unknown' | 'superseded'; attempts: number; last_error: string | null };
export type StatusChange = { id: string; previous_status: string | null; new_status: string; note: string; last_working_day: string | null; actor_email: string; occurred_at: string; missing_roles: string[]; notifications: StatusNotification[] };
export type StatusContext = { client_code: string; client_id: number; client_name: string | null; current_status: string | null; updated_at: string; statuses: string[]; recipients: StatusRecipient[]; missing_roles: string[]; billing_verification: 'unverified'; recent_changes: StatusChange[] };
export type StatusRequest = { p_request_id: string; p_client_code: string; p_client_id: number; p_expected_status: string | null; p_expected_updated_at: string; p_new_status: string; p_note: string; p_last_working_day: string | null; p_confirmed: boolean };

export async function getClientStatusContext(code: string, id: number): Promise<StatusContext> {
  const { data, error } = await supabase.rpc('get_client_status_context', { p_client_code: code, p_client_id: id });
  if (error) throw new Error(error.message);
  return data as unknown as StatusContext;
}

export async function changeClientStatus(request: StatusRequest) {
  const { data, error } = await supabase.rpc('change_client_status', request);
  if (error) throw new Error(error.message);
  return data as unknown as { id: string; new_status: string; replayed: boolean };
}

export async function retryStatusNotifications(id: string, confirmUnknown: boolean) {
  const { data, error } = await supabase.rpc('retry_client_status_notifications', { p_change_id: id, p_confirm_unknown: confirmUnknown });
  if (error) throw new Error(error.message);
  return data;
}
