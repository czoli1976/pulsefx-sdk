// pulsefx-core/audio-level.mjs (audio flame batch): dBFS mapping and the time-based attack/release follower.
import test from 'node:test'; import assert from 'node:assert/strict';
import {rmsDb, dbToLevel, createLevelFollower, normaliseLevelOptions, AUDIO_LEVEL_DEFAULTS} from './audio-level.mjs';

test('rmsDb: full-scale square is 0 dBFS, a 0.1 sine is about -23 dBFS, silence is the floor', () => {
  assert.ok(Math.abs(rmsDb(new Float32Array(512).fill(1))) < 1e-6);
  const sine = Float32Array.from({length: 4800}, (_, i) => 0.1 * Math.sin(2 * Math.PI * 440 * i / 48000));
  assert.ok(Math.abs(rmsDb(sine) - (20 * Math.log10(0.1 / Math.SQRT2))) < 0.05);
  assert.equal(rmsDb(new Float32Array(256)), -120);
});

test('dbToLevel: floor -> 0, ceil -> 1, linear between, clamped; bad range throws', () => {
  assert.equal(dbToLevel(-80), 0); assert.equal(dbToLevel(-50), 0); assert.equal(dbToLevel(-12), 1); assert.equal(dbToLevel(0), 1);
  assert.ok(Math.abs(dbToLevel(-31) - 0.5) < 1e-9);
  assert.throws(() => dbToLevel(-20, {floorDb: -10, ceilDb: -20}), RangeError);
  assert.deepEqual({...normaliseLevelOptions()}, {...AUDIO_LEVEL_DEFAULTS});
  assert.throws(() => normaliseLevelOptions({attackMs: 0}), RangeError);
});

test('follower: fast attack, slow release, independent of the read rate; returns to exactly 0 in silence', () => {
  const run = (stepMs, ms, db, f) => { let v; for (let t = 0; t < ms; t += stepMs) v = f.push(db, stepMs); return v; };
  const a = createLevelFollower(), b = createLevelFollower();
  const up10 = run(10, 100, -12, a), up25 = run(25, 100, -12, b);
  assert.ok(up10 > 0.9 && Math.abs(up10 - up25) < 1e-9, `attack after 100 ms: ${up10} vs ${up25}`);   // 1 - e^(-100/40) = 0.918
  const down = run(10, 100, -90, a);
  assert.ok(down > 0.6, `release is slow: ${down}`);                                                   // 0.918 x e^(-100/350) = 0.69
  run(10, 6000, -90, a);
  assert.equal(a.value, 0);
  a.push(-12, 40); a.reset(); assert.equal(a.value, 0);
  assert.equal(createLevelFollower().push(-12, 0), 0, 'no time elapsed: no change');
});
