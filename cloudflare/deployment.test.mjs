import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { validateDeployment } from './deployment-check.mjs';
import worker from './worker.mjs';

const template = readFileSync(new URL('./wrangler.toml', import.meta.url), 'utf8');
const configured = template;
const missingId = configured.replace(/^database_id\s*=.*$/m, 'database_id = "REPLACE_WITH_D1_DATABASE_ID"');
test('deployment blocks missing D1 UUID, missing build and accidental Worker changes', () => {
  assert.throws(() => validateDeployment(missingId, true), /UUID/);
  assert.throws(() => validateDeployment(configured, false), /dist/);
  assert.throws(() => validateDeployment(configured.replace('name = "lop-planificador"', 'name = "other"'), true), /inesperada/);
  assert.throws(() => validateDeployment(configured.replace('keep_vars = true', 'keep_vars = false'), true), /inesperada/);
  assert.doesNotThrow(() => validateDeployment(configured, true));
});
test('SPA paths reach ASSETS while API paths keep JSON and Google requires runtime bindings', async () => {
  const paths = [];
  const env = { ASSETS: { fetch(request) { paths.push(new URL(request.url).pathname); return new Response('SPA'); } } };
  assert.equal(await (await worker.fetch(new Request('https://lop.example/calendar'), env)).text(), 'SPA');
  for (const path of ['/api', '/api/missing']) {
    const response = await worker.fetch(new Request(`https://lop.example${path}`), env);
    assert.equal(response.status, 404);
    assert.match(response.headers.get('Content-Type'), /application\/json/);
  }
  const bindings = { ...env, DB: {}, GOOGLE_CLIENT_ID: 'synthetic', GOOGLE_CLIENT_SECRET: 'synthetic', GOOGLE_REDIRECT_URI: 'https://lop.example/api/auth/google/callback' };
  const methods = await worker.fetch(new Request('https://lop.example/api/auth/methods'), bindings);
  assert.equal((await methods.json()).google, true);
  assert.deepEqual(paths, ['/calendar']);
});
