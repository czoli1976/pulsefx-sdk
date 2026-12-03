// Adaptive jitter buffer: growth, shrink, hysteresis, back-off, cap, fixed mode. node --test pulsefx-audio/jitter.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {AdaptiveBuffer, JITTER_DEFAULTS} from './jitter.mjs';

const Q = 128, QPS = 48000 / Q;                 // quanta per second = 375
/** Drive the controller like the worklet does: one observe() per quantum with headroom = B - 128 - jitter(t). */
function drive(buf, seconds, jitter = () => 0, st = {q: 0, locked: () => false}) {
  const end = st.q + Math.round(seconds * QPS);
  for (; st.q < end; st.q++) buf.observe((st.q + 1) * Q, buf.B - Q - jitter(st.q / QPS), st.locked(st.q));
  return st;
}

test('defaults: start at one render quantum above a prompt worker (5.33 ms), well below the old fixed 24 ms', () => {
  const b = new AdaptiveBuffer(); assert.equal(b.B, 256); assert.ok(Math.abs(b.ms - 5.333) < 0.001);
  assert.ok(b.ms < 24 / 4);
  assert.throws(() => new AdaptiveBuffer({initial: 100}), RangeError);
  assert.throws(() => new AdaptiveBuffer({shrinkHeadroom: 40}), RangeError, 'no hysteresis gap');
});

test('growth: a late quantum grows B at once by the deficit (+lowWater, rounded up to the step), capped at max', () => {
  const b = new AdaptiveBuffer();
  assert.equal(b.observe(Q, 128), 256, 'prompt: unchanged');
  const B1 = b.observe(2 * Q, -100);                    // 100 samples late
  assert.equal(B1, 256 + Math.ceil((32 + 100) / 32) * 32); assert.equal(b.grows, 1); assert.equal(b.lateQuanta, 1); assert.equal(b.lateSamples, 100);
  assert.equal(b.lastChange.kind, 'grow');
  const near = b.observe(3 * Q, 10);                    // not late but under the low-water mark: still grows (one step at least)
  assert.ok(near >= B1 + 32);
  const c = new AdaptiveBuffer(); for (let i = 1; i < 50; i++) c.observe(i * Q, -5000);
  assert.equal(c.B, JITTER_DEFAULTS.max, 'capped');
});

test('shrink: nothing for 20 s (memory window), then one step per 2 s while stable, down to the prompt-worker floor (192 = 4 ms) and no further', () => {
  const b = new AdaptiveBuffer(), st = drive(b, 19.9); assert.equal(b.B, 256, 'no change before the 20 s memory window is full');
  drive(b, 0.3, () => 0, st); assert.equal(b.B, 224, 'first step'); assert.equal(b.shrinks, 1);
  drive(b, 1.7, () => 0, st); assert.equal(b.B, 224, 'next one a window later');
  drive(b, 0.5, () => 0, st); assert.equal(b.B, 192, 'second step: headroom 96 >= 96');
  drive(b, 120, () => 0, st); assert.equal(b.B, 192, 'headroom there is 64 < 96: the floor for a prompt worker (4.0 ms)'); assert.equal(b.grows, 0); assert.equal(b.shrinks, 2);
});

test('shrink follows a quieter worker slowly: a 21 ms buffer is given back in steps of at most 256 samples, >= 2 s apart, to the floor', () => {
  const b = new AdaptiveBuffer({initial: 1024, max: 2400}), st = drive(b, 1, () => 0);   // first cut after the 20 s memory window
  const cuts = [], times = []; let last = b.B;
  for (let s = 0; s < 800; s++) { drive(b, 0.1, () => 0, st); if (b.B !== last) { cuts.push(last - b.B); times.push(st.q / QPS); last = b.B; } }
  assert.ok(cuts.every(d => d >= 32 && d <= 256), `cuts ${cuts}`); assert.equal(b.B, 192);
  for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 1.9, `gap ${times[i] - times[i - 1]}`);
  assert.ok(times[times.length - 1] < 45, 'back to the floor in under 45 s');
});

test('hysteresis: after a shrink the buffer is above the grow threshold, so a steady worker never makes it oscillate', () => {
  const jit = () => 100;                                    // constant 100 samples (2.1 ms) of worker lag: headroom 28 at B=256 < lowWater
  const b = new AdaptiveBuffer(), st = drive(b, 120, jit);
  const grows = b.grows, shrinks = b.shrinks, B = b.B;
  assert.equal(B, 288); assert.equal(grows, 1); assert.equal(shrinks, 0);   // one growth step (headroom 60 now: above 32, below the 96 needed to shrink)
  drive(b, 600, jit, st);
  assert.equal(b.grows, grows, 'no new growth in 10 more minutes'); assert.equal(b.shrinks, shrinks, 'no new shrink'); assert.equal(b.B, B);
  assert.equal(b.lateQuanta, 0, 'never late: growth happened on the near miss');
});

test('floor / hold-off: a growth is kept for 30 s (a returning spike meets the buffer that beat it), then given back; a new event inside the hold-off doubles it; it decays when quiet', () => {
  const b = new AdaptiveBuffer(), st = {q: 0, locked: () => false};
  drive(b, 3, () => 0, st);                                       // shrinks to 224 at 2 s
  b.observe((st.q + 1) * Q, -200); st.q++; assert.equal(b.backoff, 1);   // late event
  const Bg = b.B; assert.equal(b.snapshot().floorSamples, Bg);
  drive(b, 29, () => 0, st); assert.equal(b.B, Bg, 'held at the size that was needed for 30 s although the worker is prompt again');
  drive(b, 4.1, () => 0, st); assert.ok(b.B < Bg, 'given back after the hold-off, one clean 2 s window later');
  b.observe((st.q + 1) * Q, -200); st.q++;                       // another late event, well inside the 30 s of... no: the hold-off of the first growth is over
  assert.equal(b.backoff, 1, 'a late event after the hold-off is a fresh event, no back-off');
  drive(b, 1.5, () => 0, st); b.observe((st.q + 1) * Q, -200); st.q++;       // > 1 s later, inside this growth's hold-off
  assert.equal(b.backoff, 2, 'doubled');
  b.observe((st.q + 1) * Q, -200); st.q++; assert.equal(b.backoff, 2, 'a growth right after (same event, < 1 s) does not double again');
  const Bb = b.B; drive(b, 55, () => 0, st); assert.equal(b.B, Bb, 'hold-off is now 60 s');
  drive(b, 8, () => 0, st); assert.ok(b.B < Bb, 'then shrinks again');
  drive(b, 600, () => 0, st); assert.equal(b.backoff, 1, 'back-off decays when quiet'); assert.equal(b.B, 192);
});

test('a spike that comes back every 10 s settles at a buffer that covers it: late events stop after the first few, then none', () => {
  const b = new AdaptiveBuffer(), st = {q: 0, locked: () => false}; let lateAfter = 0;
  for (let t = 0; t < 600; t += 10) {                              // 10 s period: 1 quantum 400 samples late (a VAD-onset replay), otherwise prompt
    drive(b, 9.99, () => 0, st); const before = b.lateQuanta; b.observe((st.q + 1) * Q, b.B - Q - 400); st.q++; if (t >= 120 && b.lateQuanta > before) lateAfter++;
  }
  assert.equal(lateAfter, 0, 'no late events after 2 minutes'); assert.ok(b.B >= 128 + 400 + 32, `B ${b.B}`); assert.ok(b.grows <= 4, `grows ${b.grows}`);
});

test('lock: while a delay ramp is running growth is deferred (deficit remembered) and applied afterwards', () => {
  const b = new AdaptiveBuffer();
  assert.equal(b.observe(Q, -300, true), 256, 'locked: unchanged'); assert.equal(b.grows, 0);
  const B = b.observe(2 * Q, 20, false);                         // low but not late: grows by the remembered deficit
  assert.ok(B >= 256 + Math.ceil(332 / 32) * 32 - 32, `B ${B}`); assert.equal(b.grows, 1);
});

test('fixed mode (adaptive: false): never changes, still counts late quanta', () => {
  const b = new AdaptiveBuffer({adaptive: false}); drive(b, 20, t => (t > 5 && t < 6 ? 600 : 0));
  assert.equal(b.B, 256); assert.equal(b.grows + b.shrinks, 0); assert.ok(b.lateQuanta > 0);
});

test('a worker stall (tab throttled for 300 ms) grows B but it is given back after the hold-off, not kept', () => {
  const b = new AdaptiveBuffer(), st = drive(b, 5, () => 0);
  drive(b, 0.3, () => 14400, st);                                // 300 ms stall: 14400 samples of lag
  assert.equal(b.B, JITTER_DEFAULTS.max); const grew = b.B;
  drive(b, 120, () => 0, st); assert.ok(b.B < grew - 1000, `B ${b.B} came down`);
  drive(b, 120, () => 0, st); assert.equal(b.B, 192); assert.ok(b.backoff <= 2, `one long stall is one event, back-off ${b.backoff}`);
});
