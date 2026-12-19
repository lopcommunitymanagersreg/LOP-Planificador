import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';

test('banner renders both halves, all metrics, provenance, missing data, timestamp and status', async () => {
  const compiled = await build({ entryPoints: ['src/ConsumptionBanner.jsx'], bundle: true, write: false, platform: 'node', format: 'cjs', external: ['react'], loader: { '.css': 'empty' } });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports);
  const View = module.exports.ConsumptionBannerView;
  const empty = renderToStaticMarkup(React.createElement(View, {}));
  assert.equal((empty.match(/class="consumption-half"/g) || []).length, 2);
  assert.equal((empty.match(/role="meter"/g) || []).length, 7);
  assert.match(empty, /Sin datos/);
  assert.doesNotMatch(empty, /NORMAL|aria-valuenow/);
  const populated = renderToStaticMarkup(React.createElement(View, { data: { updatedAt: '2026-11-21T10:00:00Z', metrics: {
    d1Read: { value: 4750000, source: 'official' }, r2A: { value: 12, source: 'internal', scope: 'application' },
  } } }));
  assert.match(populated, /consumption-critical/);
  assert.match(populated, /Oficial/);
  assert.match(populated, /Estimación interna/);
  assert.match(populated, /Parcial/);
  assert.match(populated, /2026/);
  const css = readFileSync('src/consumption.css', 'utf8');
  assert.doesNotMatch(css, /overflow-x:\s*auto|min-width:\s*2000px/);
  assert.match(css, /minmax\(0, 1fr\) minmax\(0, 1fr\)/);
});
