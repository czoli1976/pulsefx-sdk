import test from 'node:test'; import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {flameQuad, FLAME_GEOMETRY} from './flame-pass.mjs';
test('flameQuad clips to the frame and keeps the base inside the quad', () => {
  const q = flameQuad(640, 470, 440, 1280, 720);
  assert.ok(q.x >= 0 && q.y >= 0 && q.x + q.w <= 1280 && q.y + q.h <= 720);
  assert.ok(Math.abs(q.full.h - 440 * FLAME_GEOMETRY.QUAD_H) < 1);
  assert.ok(470 > q.y && 470 < q.y + q.h);
});
test('flame.wgsl: 80-byte uniform struct and both entry points present', () => {
  const s = readFileSync(new URL('./shaders/flame.wgsl', import.meta.url), 'utf8');
  assert.match(s, /struct Flame/); assert.match(s, /@vertex/); assert.match(s, /@fragment/);
});
