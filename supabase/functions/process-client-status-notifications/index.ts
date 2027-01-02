// Deploy this function with JWT verification disabled. Every request requires
// the generated private worker key, validated through a service-role-only RPC.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.55.0';

type Job = { job_id: string; token: string; recipient: string; subject: string; body: string };
type Outcome = { outcome: 'accepted' | 'failed' | 'unknown'; providerId?: string; error?: string };

export async function deliverStatusEmail(job: Job, settings: Record<string, string>, send: typeof fetch = fetch): Promise<Outcome> {
  const resend = settings.RESEND_API_KEY;
  const brevo = settings.BREVO_API_KEY && settings.BREVO_SENDER_EMAIL;
  if (resend && !settings.EMAIL_FROM) return { outcome: 'failed', error: 'Configure EMAIL_FROM with the verified Resend sender.' };
  if (!resend && !brevo) return { outcome: 'failed', error: 'Email provider is not configured. Configure the existing Resend or Brevo settings.' };
  // Match the existing send-mail function's provider preference. This worker
  // cannot send arbitrary browser-provided recipients or content.
  const url = resend ? 'https://api.resend.com/emails' : 'https://api.brevo.com/v3/smtp/email';
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const subject = job.subject.replace(/[\r\n]+/g, ' ');
  let body: Record<string, unknown>;
  if (resend) {
    headers.Authorization = `Bearer ${resend}`;
    headers['Idempotency-Key'] = `client-status-${job.job_id}`;
    body = { from: settings.EMAIL_FROM || 'noreply@example.com', to: [job.recipient], subject, text: job.body };
  } else {
    headers['api-key'] = settings.BREVO_API_KEY;
    body = { sender: { email: settings.BREVO_SENDER_EMAIL, name: settings.BREVO_SENDER_NAME || 'Operations' }, to: [{ email: job.recipient }], subject, textContent: job.body };
  }
  try {
    const response = await send(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    if (response.ok) {
      // A successful status is authoritative even if a provider returns an
      // empty or unreadable response body. Never retry an accepted message.
      let result: Record<string, unknown> = {};
      try { result = await response.json(); } catch { /* accepted without ID */ }
      return { outcome: 'accepted', providerId: String(result.id ?? result.messageId ?? '') || undefined };
    }
    if (response.status === 429) return { outcome: 'failed', error: 'Email provider rate limit; scheduled retry.' };
    if (response.status >= 500 || response.status === 408) return { outcome: 'unknown', error: `Provider returned HTTP ${response.status}; verify delivery before retrying.` };
    return { outcome: 'failed', error: `Email provider rejected the request (HTTP ${response.status}). Check sender and provider configuration.` };
  } catch {
    return { outcome: 'unknown', error: 'Network outcome uncertain; verify provider delivery history before retrying.' };
  }
}

type RpcResult = { data: unknown; error: unknown };
type WorkerClient = { rpc: (name: string, args: Record<string, unknown>) => Promise<RpcResult> };
const connectWorker = (url: string, key: string): WorkerClient => {
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return { rpc: async (name, args) => { const { data, error } = await client.rpc(name, args); return { data, error }; } };
};

export async function handleStatusNotificationRequest(
  request: Request,
  settings: Record<string, string>,
  connect: (url: string, key: string) => WorkerClient = connectWorker,
  deliver: typeof deliverStatusEmail = deliverStatusEmail,
): Promise<Response> {
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const key = request.headers.get('x-client-status-worker-key') ?? '';
  if (!/^[a-f0-9]{64}$/.test(key)) return new Response('Unauthorized', { status: 401 });
  const url = settings.SUPABASE_URL;
  const serviceKey = settings.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return new Response('Worker environment unavailable', { status: 503 });
  const client = connect(url, serviceKey);
  const validation = await client.rpc('validate_client_status_worker', { p_key: key });
  if (validation.error || validation.data !== true) return new Response('Unauthorized', { status: 401 });
  const { data, error } = await client.rpc('claim_client_status_notifications', { p_limit: 5 });
  if (error) return Response.json({ ok: false, error: 'Unable to claim notification jobs' }, { status: 503 });
  let accepted = 0;
  let failed = 0;
  for (const job of (data ?? []) as Job[]) {
    const ready = await client.rpc('begin_client_status_notification', { p_id: job.job_id, p_token: job.token });
    if (ready.error) { failed++; continue; }
    if (ready.data !== true) continue;
    const outcome = await deliver(job, settings);
    const finished = await client.rpc('finish_client_status_notification', { p_id: job.job_id, p_token: job.token, p_outcome: outcome.outcome, p_provider_id: outcome.providerId ?? null, p_error: outcome.error ?? null });
    if (!finished.error && finished.data === true && outcome.outcome === 'accepted') accepted++;
    else failed++;
  }
  // Never return recipient addresses, message contents or configuration.
  return Response.json({ ok: failed === 0, accepted, attention_required: failed });
}

Deno.serve((request: Request) => {
    const settings = Object.fromEntries(['SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY','RESEND_API_KEY','EMAIL_FROM','BREVO_API_KEY','BREVO_SENDER_EMAIL','BREVO_SENDER_NAME'].map(name => [name, Deno.env.get(name) ?? '']));
    return handleStatusNotificationRequest(request, settings);
});
