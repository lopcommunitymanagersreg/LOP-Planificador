import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { webcrypto, createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import worker from './worker.mjs';

globalThis.crypto ??= webcrypto;
const request = (path, options) => new Request(`https://lop.example${path}`, options);
const token = 'a'.repeat(43);
const tokenHash = createHash('sha256').update(token).digest('hex');

test('API returns JSON independently of SPA, with origin and method checks', async () => {
  let assetsCalls = 0;
  const env = { ASSETS: { fetch: () => { assetsCalls++; return new Response('<html>React</html>'); } } };
  for (const path of ['/', '/calendar']) assert.equal((await worker.fetch(request(path), env)).status, 200);
  const methods = await worker.fetch(request('/api/auth/methods'), env);
  assert.deepEqual(await methods.json(), { emailDelivery: false, google: false });
  assert.equal(methods.status, 200);
  for (const [path, options, status] of [
    ['/api', {}, 404], ['/api/unknown', {}, 404],
    ['/api/auth/session', {}, 401],
    ['/api/auth/methods', { method: 'POST' }, 405],
    ['/api/auth/session', { headers: { Origin: 'https://evil.example' } }, 403],
    ['/api/auth/session', { headers: { 'Sec-Fetch-Site': 'cross-site' } }, 403],
  ]) {
    const response = await worker.fetch(request(path, options), env);
    assert.equal(response.status, status);
    assert.match(response.headers.get('Content-Type'), /application\/json/);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.ok((await response.json()).error);
  }
  assert.equal(assetsCalls, 2);
});

test('initial SQL and D1 session validation reject forged, expired and revoked cookies', async () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys = ON');
    db.exec(readFileSync(new URL('./migrations/0001_auth.sql', import.meta.url), 'utf8'));
    const env = { DB: { prepare: (sql) => ({ bind: (...values) => ({ first: async () => db.prepare(sql).get(...values) ?? null }) }) } };
    const get = (cookie, bindings = env) => worker.fetch(request('/api/auth/session', { headers: { Cookie: cookie } }), bindings);
    for (const cookie of ['lop_session=forged', `lop_session=${token}`, `lop_session=${token}; lop_session=${token}`, 'lop_session=%ZZ']) {
      assert.equal((await get(cookie)).status, 401);
    }
    db.prepare('INSERT INTO users (id, name, email, password_hash) VALUES (?, ?, ?, ?)').run('u1', 'Test', 'test@example.invalid', 'unchanged-scrypt-fixture');
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(tokenHash, 'u1', Date.now() + 60000);
    const valid = await get(`lop_session=${token}`);
    assert.equal(valid.status, 200);
    assert.deepEqual(await valid.json(), { user: { id: 'u1', name: 'Test', email: 'test@example.invalid', image: null } });
    db.prepare('UPDATE sessions SET expires_at = ?').run(Date.now() - 1);
    assert.equal((await get(`lop_session=${token}`)).status, 401);
    db.prepare('DELETE FROM sessions').run();
    assert.equal((await get(`lop_session=${token}`)).status, 401);
    assert.equal((await get(`lop_session=${token}`, {})).status, 503);
    const failed = await get(`lop_session=${token}`, { DB: { prepare() { throw new Error('private database detail'); } } });
    assert.equal(failed.status, 503);
    assert.doesNotMatch(await failed.text(), /private database detail/);
    assert.equal(db.prepare('SELECT password_hash FROM users').get().password_hash, 'unchanged-scrypt-fixture');
    assert.throws(() => db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run('orphan', 'missing', Date.now()));
  } finally {
    db.close();
  }
});
