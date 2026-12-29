import assert from 'node:assert/strict';
import test from 'node:test';
import { actorName, groupActivity, eventName, formatChange, objectDetails } from '../src/lib/activityPresentation.ts';

function entry(id, minutes, props = {}) {
  return { id, occurred_at: new Date(2026, 11, 29, 12, minutes).toISOString(), actor_id: 'user-1', actor_email: 'owner@example.test', actor_role: 'authenticated', event: 'page.view', entity_type: 'dashboard', entity_id: null, changed_fields: [], details: { path: '/clients' }, ...props };
}

test('nearby visits retain every original event without mutating the input', () => {
  const records = [entry(3, 10), entry(2, 8), entry(1, 5, { details: { path: '/team-members' } })];
  const saved = JSON.stringify(records);
  const groups = groupActivity(records);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].entries.map(row => row.id), [3, 2, 1]);
  assert.equal(JSON.stringify(records), saved);
  assert.equal(groupActivity(records, false).length, 3);
});

test('changes, exports and sign-ins interrupt grouping and remain separate', () => {
  for (const event of ['clients.update', 'clients.export_prepared', 'auth.sign_in']) {
    const groups = groupActivity([entry(3, 10), entry(2, 9, { event }), entry(1, 8)]);
    assert.equal(groups.length, 3);
    assert.equal(groups[1].kind, 'event');
  }
});

test('different users, unknown actors and gaps over five minutes never merge', () => {
  assert.equal(groupActivity([entry(2, 10), entry(1, 9, { actor_id: 'other' })]).length, 2);
  assert.equal(groupActivity([entry(2, 10, { actor_id: null, actor_email: null }), entry(1, 9, { actor_id: null, actor_email: null })]).length, 2);
  assert.equal(groupActivity([entry(2, 10), entry(1, 4)]).length, 2);
});

test('groups are limited to thirty minutes and do not cross local midnight', () => {
  const records = Array.from({ length: 8 }, (_, i) => entry(8 - i, 35 - i * 5));
  assert.deepEqual(groupActivity(records).map(group => group.entries.length), [7, 1]);
  assert.equal(groupActivity([
    entry(2, 0, { occurred_at: new Date(2026, 11, 29, 0, 1).toISOString() }),
    entry(1, 0, { occurred_at: new Date(2026, 11, 28, 23, 59).toISOString() }),
  ]).length, 2);
});

test('equal timestamps are retained, and invalid timestamps never merge', () => {
  assert.equal(groupActivity([entry(2, 10), entry(1, 10)])[0].entries.length, 2);
  assert.equal(groupActivity([entry(2, 10), entry(1, 9, { occurred_at: 'invalid' })]).length, 2);
});

test('labels describe recorded outcomes accurately without technical codes', () => {
  assert.equal(eventName(entry(1, 0)), 'Viewed Clients');
  assert.equal(eventName(entry(1, 0, { event: 'clients.export_prepared', details: { row_count: 1 } })), 'Prepared a client export · 1 client');
  assert.equal(eventName(entry(1, 0, { event: 'auth.sign_out_requested' })), 'Requested sign-out');
  assert.equal(formatChange('assigned_sdr_id', 'id-1', new Map([['id-1', 'Alex']])), 'Alex');
  assert.equal(formatChange('assigned_sdr_id', null, new Map()), 'Unassigned');
  assert.deepEqual(objectDetails(null), {});
  assert.equal(actorName(entry(1, 0, { actor_email: null })), 'User (email unavailable)');
  assert.equal(actorName(entry(1, 0, { actor_email: null, actor_id: null, actor_role: 'service_role' })), 'System (service_role)');
});
