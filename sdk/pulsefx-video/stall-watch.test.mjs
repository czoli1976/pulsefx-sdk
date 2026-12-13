import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createStallWatch} from './stall-watch.mjs';

test('the watchdog stays quiet until a stage is silent for longer than the timeout', () => {
  let now = 1000;
  const watch = createStallWatch({timeoutMs: 3000, now: () => now});
  assert.equal(watch.check(), null);
  watch.arm(now);
  now = 4000;
  assert.equal(watch.check(), null, 'exactly the timeout is not yet longer');
  now = 4001;
  const hit = watch.check();
  assert.equal(hit.stage, 'inference');
  assert.ok(hit.elapsedMs > 3000);
  assert.deepEqual(hit.stages.map(stage => stage.stage), ['inference', 'composite']);
  assert.equal(watch.check(), null, 'the same silence is reported once');
  watch.note('inference', now);
  watch.note('composite', now);
  now = 7001;
  assert.equal(watch.check(), null);
  now = 7002;
  const again = watch.check();
  assert.equal(again.stages.length, 2);
});

test('a stage that keeps moving does not stall, and timeout 0 never fires', () => {
  let now = 0;
  const watch = createStallWatch({timeoutMs: 100, now: () => now});
  watch.arm(0);
  now = 250;
  watch.note('composite', now);
  const hit = watch.check();
  assert.equal(hit.stage, 'inference');
  assert.deepEqual(hit.stages.map(stage => stage.stage), ['inference']);
  const off = createStallWatch({timeoutMs: 0, now: () => now});
  off.arm(0);
  now = 10_000;
  assert.equal(off.check(), null);
  off.disarm();
  assert.equal(off.armed, false);
});
