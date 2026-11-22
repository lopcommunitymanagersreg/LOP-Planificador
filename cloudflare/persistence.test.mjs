import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scryptSync, timingSafeEqual, webcrypto } from 'node:crypto';
import Database from 'better-sqlite3';
import { persistence, hashToken, sessionDurationMs } from './persistence.mjs';
import worker from './worker.mjs';

globalThis.crypto ??= webcrypto;
const salt = Buffer.alloc(16, 7);
const key = scryptSync('isolated-test-password', salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
const passwordHash = `scrypt$32768$8$1$${salt.toString('hex')}$${key.toString('hex')}`;
const user = { id: 'u1', name: 'Test', email: ' Test@Example.invalid ', passwordHash, emailVerified: true };

function binding(db) {
  return { prepare(sql) {
    return { bind(...args) {
      return {
        async first() { return db.prepare(sql).get(...args) ?? null; },
        async run() { const result = db.prepare(sql).run(...args); return { success: true, meta: { changes: result.changes } }; },
      };
    } };
  } };
}

test('D1 SQL persistence survives reopen; preserves scrypt; session lifecycle and JSON', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'lop-d1-isolated-'));
  const path = join(directory, 'test.sqlite');
  let db = new Database(path);
  try {
    db.pragma('foreign_keys = ON');
    const migrations = new URL('./migrations/', import.meta.url);
    for (const file of readdirSync(migrations).filter((name) => name.endsWith('.sql')).sort()) {
      db.exec(readFileSync(new URL(file, migrations), 'utf8'));
    }
    let store = persistence(binding(db));
    await store.createUser(user);
    await assert.rejects(store.createUser({ ...user, id: 'duplicate' }), /UNIQUE/);
    for (const hash of ['sha256$fake', passwordHash.replace('32768', '16384'), '']) {
      await assert.rejects(store.createUser({ ...user, id: 'invalid', passwordHash: hash }), /Invalid user/);
    }
    await store.createUser({ ...user, id: 'unverified', email: 'other@example.invalid', emailVerified: false });
    await assert.rejects(store.createSession('unverified'), /Verified user required/);
    await assert.rejects(store.createSession('missing'), /Verified user required/);
    await assert.rejects(store.createSession('u1', NaN), /Invalid time/);
    const now = Date.now();
    const issued = await store.createSession('u1', now);
    assert.equal(issued.expiresAt, now + sessionDurationMs);
    assert.match(issued.token, /^[A-Za-z0-9_-]{43}$/);
    const persisted = db.prepare('SELECT * FROM sessions').get();
    assert.equal(persisted.token_hash, await hashToken(issued.token));
    assert.notEqual(persisted.token_hash, issued.token);
    db.close();
    db = new Database(path);
    db.pragma('foreign_keys = ON');
    store = persistence(binding(db));
    const savedHash = db.prepare('SELECT password_hash FROM users WHERE id = ?').get('u1').password_hash;
    assert.equal(savedHash, passwordHash);
    const [, cost, r, p, hexSalt, hexKey] = savedHash.split('$');
    assert.ok(timingSafeEqual(Buffer.from(hexKey, 'hex'), scryptSync('isolated-test-password', Buffer.from(hexSalt, 'hex'), 64,
      { N: Number(cost), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 })));
    assert.equal((await store.sessionUser(issued.token, issued.expiresAt - 1)).id, 'u1');
    assert.equal(await store.sessionUser(issued.token, issued.expiresAt), null);
    const env = { DB: binding(db) };
    const get = (token) => worker.fetch(new Request('https://lop.example/api/auth/session', { headers: { Cookie: `lop_session=${token}` } }), env);
    const response = await get(issued.token);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.match(response.headers.get('Content-Type'), /application\/json/);
    assert.deepEqual(await response.json(), { user: { id: 'u1', name: 'Test', email: 'test@example.invalid', image: null } });
    await store.revokeSession(issued.token);
    assert.equal((await get(issued.token)).status, 401);
    const first = await store.createSession('u1');
    await store.createSession('u1');
    await store.revokeUserSessions('u1');
    assert.equal(await store.sessionUser(first.token), null);
    const expired = await store.createSession('u1', 0);
    await store.deleteExpiredSessions(expired.expiresAt);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
    await store.createSession('u1');
    db.prepare('DELETE FROM users WHERE id = ?').run('u1');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
    assert.throws(() => db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run('f'.repeat(64), 'missing', now), /FOREIGN KEY/);
    for (const method of ['GET', 'POST']) {
      const blocked = await worker.fetch(new Request('https://lop.example/api/auth/login', { method }), env);
      assert.equal(blocked.status, 404);
      assert.ok((await blocked.json()).error);
      assert.equal(blocked.headers.get('Set-Cookie'), null);
    }
  } finally {
    if (db.open) db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
