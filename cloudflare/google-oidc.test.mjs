import assert from 'node:assert/strict';
import { test } from 'node:test';
import { webcrypto, createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import Database from 'better-sqlite3';
import worker from './worker.mjs';
import { verifyIdToken } from './google-oidc.mjs';

globalThis.crypto ??= webcrypto;
const base = 'https://lop.example';
const request = (path, options) => new Request(base + path, options);
const b64 = value => Buffer.from(value).toString('base64url');

test('Google OIDC: signed tokens, browser binding, PKCE, replay, authorized subject and logout', async () => {
  const db = new Database(':memory:');
  const originalFetch = globalThis.fetch;
  try {
    db.pragma('foreign_keys = ON');
    for (const file of readdirSync(new URL('./migrations/', import.meta.url)).sort()) {
      db.exec(readFileSync(new URL(`./migrations/${file}`, import.meta.url), 'utf8'));
    }
    db.prepare('INSERT INTO users (id, name, email, password_hash, email_verified, google_sub) VALUES (?, ?, ?, ?, ?, ?)')
      .run('fictional', 'Fictional', 'fictional@example.invalid', 'untouched-fixture', 1, 'authorized-sub');
    const env = { GOOGLE_CLIENT_ID: 'fictional-client', GOOGLE_CLIENT_SECRET: 'fictional-secret',
      GOOGLE_REDIRECT_URI: base + '/api/auth/google/callback',
      DB: { prepare(sql) { return { bind(...args) { return {
        async first() { return db.prepare(sql).get(...args) ?? null; },
        async run() { return db.prepare(sql).run(...args); },
      }; } }; } } };
    const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
    const jwk = { ...await crypto.subtle.exportKey('jwk', pair.publicKey), kid: 'fixture', alg: 'RS256', use: 'sig' };
    const sign = async (claims, header = { alg: 'RS256', kid: 'fixture' }) => {
      const input = `${b64(JSON.stringify(header))}.${b64(JSON.stringify(claims))}`;
      return `${input}.${b64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(input)))}`;
    };
    let current, overrides = {}, tokenCalls = 0;
    globalThis.fetch = async (url, options) => {
      if (url === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({ keys: [jwk] });
      assert.equal(url, 'https://oauth2.googleapis.com/token');
      tokenCalls++;
      assert.equal(options.redirect, 'error');
      assert.equal(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'), current.searchParams.get('code_challenge'));
      return Response.json({ id_token: await sign({ iss: 'https://accounts.google.com', aud: env.GOOGLE_CLIENT_ID,
        sub: 'authorized-sub', nonce: current.searchParams.get('nonce'), iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 300, email: 'fictional@example.invalid', ...overrides }) });
    };
    const begin = async () => {
      const response = await worker.fetch(request('/api/auth/google'), env);
      assert.equal(response.status, 302);
      current = new URL(response.headers.get('Location'));
      assert.equal(current.searchParams.get('scope'), 'openid email profile');
      assert.equal(current.searchParams.get('code_challenge_method'), 'S256');
      assert.equal(current.searchParams.has('include_granted_scopes'), false);
      assert.match(response.headers.get('Set-Cookie'), /Secure; HttpOnly; SameSite=Lax/);
      return { cookie: response.headers.get('Set-Cookie').split(';')[0],
        path: `/api/auth/google/callback?code=fictional&state=${current.searchParams.get('state')}` };
    };
    const callback = flow => worker.fetch(request(flow.path, { headers: { Cookie: flow.cookie, 'Sec-Fetch-Site': 'cross-site' } }), env);
    assert.equal((await (await worker.fetch(request('/api/auth/methods'), env)).json()).google, true);
    const flow = await begin();
    assert.match((await callback({ ...flow, cookie: '' })).headers.get('Location'), /google-error/);
    assert.equal(tokenCalls, 0);
    const success = await callback(flow);
    assert.equal(success.headers.get('Location'), '/');
    const sessionCookie = /lop_session=([A-Za-z0-9_-]{43})/.exec(success.headers.get('Set-Cookie'))[0];
    assert.equal(db.prepare('SELECT count(*) AS n FROM sessions').get().n, 1);
    assert.match((await callback(flow)).headers.get('Location'), /google-error/);
    assert.equal(tokenCalls, 1);
    assert.equal((await worker.fetch(request('/api/auth/session', { headers: { Cookie: sessionCookie } }), env)).status, 200);
    assert.equal((await worker.fetch(request('/api/auth/logout', { method: 'POST', headers: { Origin: 'https://evil.example', Cookie: sessionCookie } }), env)).status, 403);
    const logout = await worker.fetch(request('/api/auth/logout', { method: 'POST', headers: { Origin: base, Cookie: sessionCookie } }), env);
    assert.equal(logout.status, 200);
    assert.match(logout.headers.get('Set-Cookie'), /Max-Age=0; Secure; HttpOnly; SameSite=Lax/);
    assert.equal(db.prepare('SELECT count(*) AS n FROM sessions').get().n, 0);
    for (const change of [{ sub: 'unlinked-same-email' }, { nonce: 'wrong' }, { iss: 'https://evil.example' },
      { aud: 'other' }, { exp: 1 }, { sub: '' }, { azp: 'other' }, { iat: 9999999999 }]) {
      overrides = change;
      assert.match((await callback(await begin())).headers.get('Location'), /google-error/);
      assert.equal(db.prepare('SELECT count(*) AS n FROM sessions').get().n, 0);
    }
    overrides = {};
    const expired = await begin();
    db.prepare('UPDATE google_oidc_transactions SET expires_at = 0').run();
    assert.match((await callback(expired)).headers.get('Location'), /google-error/);
    const errorFlow = await begin();
    errorFlow.path += '&error=access_denied';
    assert.match((await callback(errorFlow)).headers.get('Location'), /google-error/);
    const claims = { iss: 'accounts.google.com', aud: 'fictional-client', sub: 's', nonce: 'a'.repeat(43),
      iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300 };
    const signed = await sign(claims);
    assert.equal((await verifyIdToken(signed, 'fictional-client', claims.nonce)).sub, 's');
    const parts = signed.split('.');
    parts[1] = b64(JSON.stringify({ ...claims, sub: 'forged' }));
    await assert.rejects(verifyIdToken(parts.join('.'), 'fictional-client', claims.nonce));
    await assert.rejects(verifyIdToken(await sign(claims, { alg: 'none', kid: 'fixture' }), 'fictional-client', claims.nonce));
    await assert.rejects(verifyIdToken(await sign(claims, { alg: 'RS256', kid: 'unknown' }), 'fictional-client', claims.nonce));
    assert.deepEqual(db.prepare('SELECT id, password_hash, google_sub FROM users').all(),
      [{ id: 'fictional', password_hash: 'untouched-fixture', google_sub: 'authorized-sub' }]);
  } finally { globalThis.fetch = originalFetch; db.close(); }
});
