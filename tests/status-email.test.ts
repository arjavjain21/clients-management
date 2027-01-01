// Capture server registration so the production entrypoint can stay canonical
// while tests exercise it without opening a real listener or reading secrets.
const originalServe = Deno.serve;
let registrations = 0;
Deno.serve = (() => { registrations++; return {}; }) as unknown as typeof Deno.serve;
const { deliverStatusEmail, handleStatusNotificationRequest } = await import('../supabase/functions/process-client-status-notifications/index.ts');
Deno.serve = originalServe;


function assert(condition: unknown, message = 'Assertion failed'): asserts condition { if (!condition) throw new Error(message); }
const job = { job_id: 'job-1', token: 'lease-1', recipient: 'member@example.test', subject: 'Client TEST: ACTIVE to PAUSED', body: 'Operational comment. Billing NOT VERIFIED.' };
const resend = { RESEND_API_KEY: 'test-key', EMAIL_FROM: 'ops@example.test' };

Deno.test('Resend uses the saved recipient and a stable per-job idempotency key', async () => {
  let calls = 0;
  const outcome = await deliverStatusEmail(job, resend, (async (url, options) => {
    calls++;
    assert(url === 'https://api.resend.com/emails');
    const headers = options?.headers as Record<string,string>;
    assert(headers['Idempotency-Key'] === 'client-status-job-1');
    const body = JSON.parse(String(options?.body));
    assert(body.to.length === 1 && body.to[0] === job.recipient);
    assert(body.text === job.body && !body.html);
    return Response.json({ id: 'provider-1' });
  }) as typeof fetch);
  assert(calls === 1 && outcome.outcome === 'accepted' && outcome.providerId === 'provider-1');
});

Deno.test('provider acceptance with an empty response body must not cause a duplicate send', async () => {
  const outcome = await deliverStatusEmail(job, resend, (async () => new Response('', { status: 202 })) as typeof fetch);
  assert(outcome.outcome === 'accepted');
});

Deno.test('Brevo uses the existing sender settings and plain text content', async () => {
  const outcome = await deliverStatusEmail(job, { BREVO_API_KEY: 'test', BREVO_SENDER_EMAIL: 'ops@example.test' }, (async (url, options) => {
    assert(url === 'https://api.brevo.com/v3/smtp/email');
    const body = JSON.parse(String(options?.body));
    assert(body.to[0].email === job.recipient && body.sender.email === 'ops@example.test');
    assert(body.textContent === job.body);
    return Response.json({ messageId: 'brevo-1' });
  }) as typeof fetch);
  assert(outcome.outcome === 'accepted' && outcome.providerId === 'brevo-1');
});

Deno.test('missing sender configuration fails without calling an external service', async () => {
  let calls = 0;
  const configurations: Record<string, string>[] = [{}, { RESEND_API_KEY: 'test' }];
  for (const settings of configurations) {
    const outcome = await deliverStatusEmail(job, settings, (async () => { calls++; return Response.json({}); }) as typeof fetch);
    assert(outcome.outcome === 'failed');
  }
  assert(calls === 0);
});

Deno.test('rate limiting can retry while timeouts and server errors require reconciliation', async () => {
  for (const [status, expected] of [[429,'failed'],[400,'failed'],[500,'unknown'],[408,'unknown']] as const) {
    const outcome = await deliverStatusEmail(job, resend, (async () => new Response('', { status })) as typeof fetch);
    assert(outcome.outcome === expected, `Unexpected outcome for HTTP ${status}`);
  }
  const outcome = await deliverStatusEmail(job, resend, (async () => { throw new Error('Network timeout'); }) as typeof fetch);
  assert(outcome.outcome === 'unknown');
});

Deno.test('public worker requests cannot send or claim jobs without the private key', async () => {
  let connected = 0;
  const connect = () => { connected++; return { rpc: async () => ({ data: false, error: null }) }; };
  assert((await handleStatusNotificationRequest(new Request('https://worker.test'), {}, connect)).status === 405);
  assert((await handleStatusNotificationRequest(new Request('https://worker.test', { method: 'POST' }), {}, connect)).status === 401);
  assert(connected === 0);
  const response = await handleStatusNotificationRequest(new Request('https://worker.test', { method: 'POST', headers: {'x-client-status-worker-key': 'a'.repeat(64)} }), { SUPABASE_URL: 'https://backend.test', SUPABASE_SERVICE_ROLE_KEY: 'server-only-test-key' }, connect);
  assert(response.status === 401 && Number(connected) === 1);
});

Deno.test('authenticated worker uses only claimed content and fences completion', async () => {
  const calls: string[] = [];
  const response = await handleStatusNotificationRequest(new Request('https://worker.test', { method: 'POST', headers: {'x-client-status-worker-key': 'a'.repeat(64)}, body: JSON.stringify({ to: 'unrequested@example.test' }) }),
    { SUPABASE_URL: 'https://backend.test', SUPABASE_SERVICE_ROLE_KEY: 'server-only-test-key' },
    () => ({ rpc: async (name, args) => {
      calls.push(name);
      if (name === 'validate_client_status_worker') return { data: true, error: null };
      if (name === 'claim_client_status_notifications') return { data: [job], error: null };
      assert(args.p_id === job.job_id && args.p_token === job.token);
      return { data: true, error: null };
    } }),
    async savedJob => { assert(savedJob.recipient === job.recipient); return { outcome: 'accepted', providerId: 'provider-1' }; });
  const result = await response.json();
  assert(result.accepted === 1 && result.ok === true && !JSON.stringify(result).includes(job.recipient));
  assert(calls.join(',') === 'validate_client_status_worker,claim_client_status_notifications,begin_client_status_notification,finish_client_status_notification');
});

Deno.test('a superseded claimed notice never reaches the provider', async () => {
  let sent = 0;
  const response = await handleStatusNotificationRequest(new Request('https://worker.test', { method: 'POST', headers: {'x-client-status-worker-key': 'a'.repeat(64)} }),
    { SUPABASE_URL: 'https://backend.test', SUPABASE_SERVICE_ROLE_KEY: 'server-only-test-key' },
    () => ({ rpc: async name => ({ error: null, data: name === 'validate_client_status_worker' ? true : name === 'claim_client_status_notifications' ? [job] : false }) }),
    async () => { sent++; return { outcome: 'accepted' }; });
  assert(response.status === 200 && sent === 0);
});

Deno.test('deployment entrypoint registers its HTTP handler', () => assert(registrations === 1));
