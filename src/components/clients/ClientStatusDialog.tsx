import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useActivityAccess } from '@/hooks/useActivityAccess';
import { changeClientStatus, getClientStatusContext, retryStatusNotifications, type StatusRequest } from '@/lib/clientStatus';
import type { Client } from '@/types/database';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/hooks/use-toast';

export function ClientStatusDialog({ client, open, onOpenChange, onChanged }: { client: Client; open: boolean; onOpenChange: (open: boolean) => void; onChanged: (status: string) => void }) {
  const { canManageClientStatus } = useActivityAccess();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [target, setTarget] = useState('');
  const [note, setNote] = useState('');
  const [lastDay, setLastDay] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [confirmUnknown, setConfirmUnknown] = useState(false);
  const requestRef = useRef<{ fingerprint: string; request: StatusRequest } | null>(null);
  const { data, isLoading, error: loadError, refetch } = useQuery({
    queryKey: ['client-status-context', client.client_code, client.client_id],
    queryFn: () => getClientStatusContext(client.client_code, client.client_id),
    enabled: open && canManageClientStatus,
    refetchInterval: open ? 15000 : false,
    refetchOnWindowFocus: false,
  });
  // Keep the reviewed version stable during drafting. A background refresh must
  // not silently update optimistic-lock parameters after another admin edits it.
  const reviewed = useRef<typeof data>();
  useEffect(() => {
    if (open) { setTarget(''); setNote(''); setLastDay(''); setConfirmed(false); setError(''); setSaved(false); setConfirmUnknown(false); requestRef.current = null; reviewed.current = undefined; }
  }, [open, client.client_code, client.client_id]);
  if (!canManageClientStatus) return null;
  const needsLastDay = ['PAUSED', 'CANCELED', 'CANCELLED'].includes(target.trim().toUpperCase());
  const latest = data?.recent_changes[0];
  const hasUnknown = latest?.notifications.some(item => item.status === 'unknown');
  const hasFailed = latest?.notifications.some(item => item.status === 'failed');
  const hasRetryable = latest?.notifications.some(item => item.status === 'failed' || item.status === 'unknown');
  const save = async () => {
    const context = reviewed.current;
    if (!context) return;
    setSaving(true); setError('');
    try {
      const fingerprint = JSON.stringify([target, note.trim(), lastDay, confirmed]);
      if (requestRef.current?.fingerprint !== fingerprint) requestRef.current = { fingerprint, request: {
        p_request_id: crypto.randomUUID(), p_client_code: client.client_code, p_client_id: client.client_id,
        p_expected_status: context.current_status, p_expected_updated_at: context.updated_at,
        p_new_status: target, p_note: note.trim(), p_last_working_day: lastDay || null, p_confirmed: confirmed,
      } };
      const result = await changeClientStatus(requestRef.current.request);
      onChanged(result.new_status); setSaved(true);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['clients'] }), queryClient.invalidateQueries({ queryKey: ['metrics'] }),
        queryClient.invalidateQueries({ queryKey: ['activity-log'] }), refetch(),
      ]);
      toast({ title: 'Status saved', description: 'Team notifications are queued. Review delivery progress below.' });
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The status could not be saved.'); }
    finally { setSaving(false); }
  };
  return <Dialog open={open} onOpenChange={value => { if (!saving) onOpenChange(value); }}>
    <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
      <DialogHeader><DialogTitle>Change client status</DialogTitle><DialogDescription>{client.client_name || client.client_code} · {client.client_code} / {client.client_id}</DialogDescription></DialogHeader>
      {isLoading ? <p>Loading current status and recipients…</p> : loadError ? <div role="alert"><p>Status management is unavailable. Check that the status-workflow SQL has been installed.</p><Button variant="outline" onClick={() => void refetch()}>Retry loading</Button></div> : data && <div className="space-y-4">
        <div className="rounded-lg border p-3 text-sm"><p>Current status <strong>{data.current_status ?? 'Unset'}</strong></p><p className="mt-2 font-medium">Billing information not yet verified</p><p className="text-muted-foreground">Last billing, payment and renewal dates have not been verified. No billing CSV backfill has been applied.</p></div>
        {!saved && <>
          <label className="block space-y-1 text-sm font-medium">New status<select aria-label="New status" value={target} onChange={event => { if (!reviewed.current) reviewed.current = data; setTarget(event.target.value); }} className="h-10 w-full rounded-md border bg-background px-3" disabled={saving}><option value="">Select a status</option>{data.statuses.filter(value => value !== data.current_status).map(value => <option key={value} value={value}>{value}</option>)}</select></label>
          <label className="block space-y-1 text-sm font-medium">Operational comment<Textarea aria-label="Operational comment" value={note} onChange={event => setNote(event.target.value)} minLength={3} maxLength={2000} disabled={saving} placeholder="Explain what happened and what the team needs to do. Do not include client fees or private billing details." /></label>
          <p className="text-xs text-muted-foreground">This comment will be emailed to the listed recipients and posted through the Slack channel email. It does not replace the client’s general notes.</p>
          <label className="block space-y-1 text-sm font-medium">Last working day{needsLastDay ? ' (required)' : ' (optional)'}<Input aria-label="Last working day" type="date" value={lastDay} onChange={event => setLastDay(event.target.value)} disabled={saving} /></label>
          <p className="text-sm text-muted-foreground">The status changes immediately. The last working day is an instruction to the team. This action does not stop or restart inbox sending, change billing subscriptions or delete resources.</p>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 h-4 w-4 shrink-0" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} disabled={saving} />I confirm this status change, have reviewed the unverified billing information, and understand that operations must handle sending separately.</label>
        </>}
        <p className="text-xs text-muted-foreground">Recipients use saved assignments. Save assignment changes in the client form before sending a status notice.</p>
        <details><summary className="cursor-pointer text-sm font-medium">Notification recipients ({data.recipients.length})</summary><ul className="mt-2 space-y-2 text-xs">{data.recipients.map(recipient => <li key={recipient.email} className="break-all"><strong>{recipient.roles.join(', ')}</strong><br /><span>{recipient.email}</span></li>)}</ul></details>
        {data.missing_roles.length > 0 && <p role="status" className="rounded-md border p-3 text-sm">Missing recipient details for {data.missing_roles.join(', ')}. Known recipients will still be notified. Follow up with the missing role owners.</p>}
        {error && <div role="alert" className="text-sm text-destructive"><p>{error}</p><Button variant="outline" size="sm" className="mt-2" onClick={async () => { const result = await refetch(); if (result.data) { reviewed.current = result.data; requestRef.current = null; setConfirmed(false); setError(''); } }}>Refresh and review latest client</Button></div>}
        {latest && <section className="space-y-2 rounded-lg border p-3"><h3 className="font-medium">Latest status change</h3><p className="text-sm">{latest.previous_status ?? 'Unset'} → {latest.new_status} · {latest.actor_email}</p><p className="text-xs text-muted-foreground">{new Date(latest.occurred_at).toLocaleString()} · Last working day {latest.last_working_day ?? 'Not specified'}</p><p className="whitespace-pre-wrap break-words text-sm">{latest.note}</p><ul className="space-y-2">{latest.notifications.map(item => <li key={item.recipient} className="text-xs"><div className="flex flex-wrap justify-between gap-2"><span className="break-all">{item.recipient}</span><Badge variant="secondary">{item.status === 'accepted' ? 'Provider accepted' : item.status === 'unknown' ? 'Check delivery' : item.status}</Badge></div>{item.last_error && <p className="mt-1 text-muted-foreground">{item.last_error}</p>}</li>)}</ul><p className="text-xs text-muted-foreground">Provider acceptance confirms submission, not that the email was read or Slack displayed it. Pending jobs need the deployed sender and scheduled worker.</p>{hasRetryable && <div className="space-y-2">{hasUnknown && <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={confirmUnknown} onChange={event => setConfirmUnknown(event.target.checked)} />I checked provider history for uncertain deliveries. Resending may create duplicates.</label>}<Button variant="outline" size="sm" disabled={saving || Boolean(!hasFailed && hasUnknown && !confirmUnknown)} onClick={async () => { setSaving(true); setError(''); try { await retryStatusNotifications(latest.id, confirmUnknown); await refetch(); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Retry failed'); } finally { setSaving(false); } }}>Retry unsuccessful notifications</Button></div>}</section>}
      </div>}
      <DialogFooter><Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>Done</Button>{!saved && <Button onClick={() => void save()} disabled={saving || !data || !target || note.trim().length < 3 || !confirmed || (needsLastDay && !lastDay)}>{saving ? 'Saving…' : ['CANCELED','CANCELLED'].includes(target.toUpperCase()) ? 'Cancel client and notify team' : target.toUpperCase() === 'PAUSED' ? 'Pause client and notify team' : 'Confirm status and notify team'}</Button>}</DialogFooter>
    </DialogContent>
  </Dialog>;
}
