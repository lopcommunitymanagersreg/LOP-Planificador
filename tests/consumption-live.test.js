import { test } from 'node:test';
import assert from 'node:assert/strict';
import { consumptionTiming } from '../src/consumption-polling.js';
import { measuredDB, internalCounters } from '../cloudflare/internal-consumption.mjs';
import { consumptionSnapshot } from '../cloudflare/consumption.mjs';

test('active and idle refresh intervals stay within requested bounds', () => {
  assert.deepEqual(consumptionTiming(0, 59_999), { active: true, banner: 3000, analytics: 45000 });
  assert.deepEqual(consumptionTiming(0, 60_000), { active: false, banner: 720000, analytics: 720000 });
});

test('D1 counts confirmed metadata exactly once and excludes rejected operations', async () => {
  let reject = false;
  const db = { prepare: () => ({ bind() { return this; }, async run() {
    if (reject) throw Error('failed');
    return { meta: { rows_read: 12, rows_written: 3 } };
  } }) };
  const measured = measuredDB(db);
  await measured.prepare('UPDATE').bind().run();
  assert.equal(internalCounters(db).rowsRead, 12);
  assert.equal(internalCounters(db).rowsWritten, 3);
  reject = true;
  await assert.rejects(measured.prepare('UPDATE').bind().run());
  assert.equal(internalCounters(db).rowsWritten, 3);
});

test('D1 first preserves returned row and captures read metadata', async () => {
  const db = { prepare: () => ({ bind() { return this; },
    first() { assert.fail('first discards metadata'); },
    async all() { return { results: [{ id: 'u1' }], meta: { rows_read: 4, rows_written: 0 } }; }
  }) };
  assert.deepEqual(await measuredDB(db).prepare('SELECT').bind().first(), { id: 'u1' });
  assert.equal(internalCounters(db).rowsRead, 4);
});

test('local polling never calls Analytics; account cache is throttled and bytes stay separate', async () => {
  let calls = 0, operations = 2;
  const original = globalThis.fetch;
  globalThis.fetch = async () => { calls++; return new Response('{}', { status: 403 }); };
  const env = { CF_METRICS_TOKEN: 'private', CF_ACCOUNT_ID: 'a'.repeat(32),
    DB: { prepare: sql => ({ bind: () => ({ first: async () => sql.includes('class_a')
      ? { class_a: operations, class_b: 0 } : { current_bytes: 700 } }) }) } };
  try {
    const now = new Date('2026-11-21T12:00:00Z');
    await consumptionSnapshot(env, true, now);
    const initial = calls;
    assert.ok(initial > 0);
    operations++;
    const data = await consumptionSnapshot(env, false, new Date(+now + 3000));
    assert.equal(calls, initial);
    assert.equal(data.metrics.r2A.value, 3);
    assert.equal(data.r2CurrentBytes.value, 700);
    assert.equal(data.metrics.r2Storage.value, null);
    await consumptionSnapshot(env, true, new Date(+now + 44000));
    assert.equal(calls, initial);
    await consumptionSnapshot(env, true, new Date(+now + 45000));
    assert.ok(calls > initial);
  } finally { globalThis.fetch = original; }
});
