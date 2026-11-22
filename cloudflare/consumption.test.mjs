import assert from 'node:assert/strict';
import { test } from 'node:test';
import { webcrypto } from 'node:crypto';
import { collectConsumption } from './consumption.mjs';
import worker from './worker.mjs';
import { quotas, percentage, consumptionState } from '../src/consumption.js';
globalThis.crypto ??= webcrypto;
const now = new Date('2026-11-02T12:00:00Z');
const configured = { CF_METRICS_TOKEN: 'server-secret', CF_ACCOUNT_ID: 'a'.repeat(32) };
const reply = body => new Response(JSON.stringify(body));

test('percentages, exact thresholds, maximum across every metric and unknown values', () => {
  for (const value of [null, undefined, '', NaN, Infinity, -1]) assert.equal(percentage(value, 100), null);
  assert.equal(percentage(0, 100), 0);
  assert.equal(percentage(125, 100), 125);
  assert.equal(percentage(1, 0), null);
  assert.equal(consumptionState().label, 'Sin datos');
  for (const q of quotas) for (const [p, level] of [[0, 'normal'], [79.99, 'normal'], [80, 'warning'], [90, 'danger'], [95, 'critical'], [120, 'critical']]) {
    assert.equal(consumptionState({ [q.id]: { value: q.limit * p / 100 } }).level, level);
  }
});
test('missing secrets, HTTP errors, GraphQL errors, empty and malformed responses never become zero', async () => {
  assert.ok(Object.values((await collectConsumption({}, () => assert.fail(), now)).metrics).every(m => m.value === null));
  for (const fetcher of [async () => new Response('secret', { status: 403 }), async () => reply({ errors: [{ message: 'server-secret' }] }), async () => reply({ data: { viewer: { accounts: [{}] } } }), async () => reply({ data: { viewer: { accounts: [{ d1AnalyticsAdaptiveGroups: [] }] } } }), async () => { throw Error('server-secret'); }]) {
    const result = await collectConsumption(configured, fetcher, now);
    assert.ok(Object.values(result.metrics).every(m => m.value === null));
    assert.equal(result.updatedAt, null);
    assert.ok(!JSON.stringify(result).includes('server-secret'));
  }
});
test('official APIs aggregate account usage; internal counters remain explicitly scoped', async () => {
  const fetcher = async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer server-secret');
    if (url.includes('/d1/database')) return reply({ success: true, result: [{ file_size: 1e9 }, { file_size: 2e9 }] });
    const { query } = JSON.parse(options.body);
    assert.ok(!query.includes('scriptName:') && !query.includes('databaseId:') && !query.includes('bucketName:'));
    const account = query.includes('d1Analytics') ? { d1AnalyticsAdaptiveGroups: [{ sum: { rowsRead: 10, rowsWritten: 0 } }] }
      : query.includes('workersInvocations') ? { workersInvocationsAdaptive: [{ sum: { requests: 80000 } }] }
        : query.includes('r2Operations') ? { r2OperationsAdaptiveGroups: [{ sum: { requests: 7 }, dimensions: { actionType: 'PutObject' } }, { sum: { requests: 3 }, dimensions: { actionType: 'GetObject' } }] }
          : { r2StorageAdaptiveGroups: [1, 2].map(d => ({ max: { payloadSize: 3e9, metadataSize: 0 }, dimensions: { bucketName: 'bucket', datetime: `2026-11-0${d}T00:00:00Z` } })) };
    return reply({ data: { viewer: { accounts: [account] } } });
  };
  const { metrics } = await collectConsumption(configured, fetcher, now);
  assert.equal(metrics.d1Storage.value, 3);
  assert.equal(metrics.d1Write.value, 0);
  assert.equal(metrics.r2A.value, 7);
  assert.equal(metrics.r2B.value, 3);
  assert.equal(metrics.r2Storage.value, 0.2);
  assert.equal(metrics.r2Storage.source, 'internal');
  assert.equal(metrics.workers.source, 'official');
  const internal = await collectConsumption({ DB: { prepare: () => ({ bind: () => ({ first: async () => ({ class_a: 9, class_b: null }) }) }) } }, undefined, now);
  assert.equal(internal.metrics.r2A.scope, 'application');
  assert.equal(internal.metrics.r2B.value, null);
});
test('admin endpoint requires existing session and explicit server-side admin ID; no writes', async () => {
  const db = user => ({ prepare: sql => {
    assert.match(sql, /^SELECT/);
    return { bind: () => ({ first: async () => sql.includes('FROM sessions') ? user : null }) };
  } });
  const request = (headers = {}, method = 'GET') => new Request('https://lop.test/api/admin/consumption', { method, headers });
  const cookie = { Cookie: `lop_session=${'a'.repeat(43)}` };
  for (const [headers, env, expected] of [
    [{}, {}, 401], [cookie, { DB: db(null) }, 401],
    [cookie, { DB: db({ id: 'u1' }) }, 403],
    [cookie, { DB: db({ id: 'u1' }), CONSUMPTION_ADMIN_IDS: 'u2' }, 403],
    [cookie, { DB: db({ id: 'u1' }), CONSUMPTION_ADMIN_IDS: 'u1' }, 200],
    [{ ...cookie, Origin: 'https://evil.test' }, { DB: db({ id: 'u1' }), CONSUMPTION_ADMIN_IDS: 'u1' }, 403],
  ]) {
    const response = await worker.fetch(request(headers), env);
    assert.equal(response.status, expected);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
  }
  assert.equal((await worker.fetch(request(cookie, 'POST'), {})).status, 405);
});
