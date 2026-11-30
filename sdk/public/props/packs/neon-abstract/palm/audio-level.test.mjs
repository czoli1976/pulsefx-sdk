import test from 'node:test'; import assert from 'node:assert/strict';
import {createLevelSmoother, rmsLevel} from './audio-level.mjs';
test('rmsLevel maps silence to 0 and full-scale square to 1', () => {
  assert.equal(rmsLevel(new Float32Array(256)), 0);
  assert.ok(Math.abs(rmsLevel(new Float32Array(256).fill(1)) - 1) < 1e-6);
});
test('smoother: fast attack, slow release, clamped', () => {
  const s = createLevelSmoother();
  const up = s.push(1); assert.ok(up > 1.2);                       // one step of attack 0.6 -> 0.35 + 1.6*0.6
  let v = up; for (let i = 0; i < 3; i++) v = s.push(0);
  assert.ok(v > 0.35 && v < up);                                    // still decaying after 3 frames
  for (let i = 0; i < 10; i++) assert.ok(s.push(1) <= 1.5);
});
