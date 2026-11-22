import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/index.js';
import { serveFrontend, validateProduction } from '../server/production.js';

test('production refuses an absent database and unconfigured origins', () => {
  assert.throws(() => validateProduction({}), /NODE_ENV/);
  assert.throws(() => validateProduction({ NODE_ENV: 'production' }), /LOP_DATABASE_PATH/);
  const configured = { NODE_ENV: 'production', LOP_DATABASE_PATH: fileURLToPath(import.meta.url),
    LOP_ALLOWED_ORIGINS: 'https://lop-planificador.lopcm.workers.dev' };
  assert.doesNotThrow(() => validateProduction(configured));
  for (const origin of ['', 'http://localhost:5173', 'https://example.com/path', '*']) {
    assert.throws(() => validateProduction({ ...configured, LOP_ALLOWED_ORIGINS: origin }), /LOP_ALLOWED_ORIGINS/);
  }
});

test('production serves the frontend and preserves JSON API and access controls', async () => {
  // No .env loader, real credentials or on-disk database.
  const app = serveFrontend(createApp({ databasePath: ':memory:', mailer: null,
    googleClient: null, googleClientId: null,
    facebookOAuthConfig: { configured: false }, instagramOAuthConfig: { configured: false },
    youtubeOAuthConfig: { configured: false }, tiktokOAuthConfig: { configured: false },
    socialTokenEncryptionKey: null,
  }));
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise((done) => server.once('listening', done));
    const base = `http://127.0.0.1:${server.address().port}`;
    for (const path of ['/', '/calendar']) {
      const response = await fetch(base + path);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /text\/html/);
      assert.match(await response.text(), /id="root"/);
    }
    const methods = await fetch(base + '/api/auth/methods');
    assert.equal(methods.status, 200);
    assert.equal(methods.headers.get('cache-control'), 'no-store');
    assert.equal((await methods.json()).google, false);
    const session = await fetch(base + '/api/auth/session');
    assert.equal(session.status, 401);
    assert.ok((await session.json()).error);
    const unknown = await fetch(base + '/api/auth/nonexistent');
    assert.equal(unknown.status, 404);
    assert.ok((await unknown.json()).error);
    const forbidden = await fetch(base + '/api/auth/login', {
      method: 'POST', headers: { Origin: 'https://untrusted.invalid' },
    });
    assert.equal(forbidden.status, 403);
    assert.ok((await forbidden.json()).error);
  } finally {
    await new Promise((done) => server.close(done));
    app.locals.database.close();
  }
});
