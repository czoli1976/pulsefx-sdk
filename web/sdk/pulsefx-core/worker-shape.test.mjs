import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {hasTopLevelAwait} from './worker-shape.mjs';

const worker = readFileSync(new URL('./worker.js', import.meta.url), 'utf8');

test('the worker has no top-level await', () => {
  assert.equal(hasTopLevelAwait(worker), false);
  assert.equal(hasTopLevelAwait('await import("./x.js");\n'), true);
  assert.equal(hasTopLevelAwait('export async function f(){ await 1 }\n'), false);
});

test('onmessage is assigned during evaluation and modules load inside it', () => {
  assert.match(worker, /self\.onmessage\s*=/);
  assert.match(worker, /import\('\.\/host\.js'\)/);
  const assignment = worker.indexOf('self.onmessage');
  const dynamic = worker.indexOf("import('./host.js')");
  assert.ok(assignment > 0 && dynamic > assignment);
});

test('cooperative detection does not read a user agent', () => {
  const src = readFileSync(new URL('./cooperative.mjs', import.meta.url), 'utf8');
  const feature = 'chromium-experimental-subgroup-matrix';
  const body = src.replaceAll(feature, '');
  assert.doesNotMatch(src, /userAgent/);
  assert.doesNotMatch(body, /Firefox|Safari|Chrome|Chromium/);
});
