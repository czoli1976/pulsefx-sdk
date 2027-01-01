import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {hasTopLevelAwait} from '../pulsefx-core/worker-shape.mjs';
import {createFaceTracker} from './face-tracker.mjs';

test('the face worker has no top-level await and only loads tract (no other runtime)', () => {
  const src = readFileSync(new URL('./face-worker.js', import.meta.url), 'utf8');
  assert.equal(hasTopLevelAwait(src), false);
  assert.match(src, /tract-cpu\.mjs/);
  assert.doesNotMatch(src, /onnxruntime|ort\.|tfjs|mediapipe\/tasks|navigator\.gpu/);
});

test('face tracker: drop-if-busy and every-Nth pacing; pacing counters and the 640-px downscale', async () => {
  const posted = [];
  let release;
  const worker = {postMessage(msg) {
    posted.push(msg);
    if (msg.type === 'init') queueMicrotask(() => worker.onmessage({data: {id: msg.id, result: {loadMs: 1, canonical: null}}}));
    else release = () => worker.onmessage({data: {id: msg.id, result: {tracked: true, timings: {totalMs: 3, lmMs: 2}}}});
  }, terminate() {}};
  const heads = [];
  const t = createFaceTracker({urls: {}, options: {every: 2, adaptive: false}, makeWorker: () => worker, createBitmap: async (s, o) => ({...o, close() {}}), onHead: h => heads.push(h)});
  await t.start();
  const a = t.offer({}, 1280, 720);          // frame 1: runs
  await new Promise(r => setTimeout(r, 1));
  assert.equal(await t.offer({}, 1280, 720), false);   // busy
  release(); assert.equal(await a, true);
  const c = t.offer({}, 1280, 720);          // frame 3: (3 - 1) % 2 === 0 -> runs
  await new Promise(r => setTimeout(r, 1));
  release(); assert.equal(await c, true);
  assert.equal(await t.offer({}, 1280, 720), false);   // frame 4: skipped by rate
  assert.deepEqual([t.stats.runs, t.stats.skippedBusy, t.stats.skippedRate], [2, 1, 1]);
  assert.equal(posted.filter(m => m.type === 'track')[0].payload.bitmap.resizeWidth, 640);
  assert.equal(posted.filter(m => m.type === 'track')[0].payload.bitmap.resizeHeight, 360);
  assert.equal(heads.length, 2);
  t.stop();
});

// Adaptive rate: fake worker answering instantly with a scripted motion; returns which offered frames started a run.
async function adaptiveRun(motions, options = {}) {
  let i = 0;
  const worker = {postMessage(msg) {
    if (msg.type === 'init') queueMicrotask(() => worker.onmessage({data: {id: msg.id, result: {loadMs: 1, landmarkerSize: 192, canonical: null}}}));
    else queueMicrotask(() => worker.onmessage({data: {id: msg.id, result: {tracked: true, motion: motions[Math.min(i++, motions.length - 1)], timings: {totalMs: 3}}}}));
  }, terminate() {}};
  const t = createFaceTracker({urls: {}, options, makeWorker: () => worker, createBitmap: async (s, o) => ({...o, close() {}}), onHead() {}});
  await t.start();
  const ran = [];
  for (let f = 0; f < 24; f++) ran.push(await t.offer({}, 640, 360) ? 1 : 0);
  const out = {ran, stats: {...t.stats}}; t.stop(); return out;
}

test('adaptive rate: a still head settles to every 2nd frame, a moving head runs every frame', async () => {
  const still = await adaptiveRun([{speed: 0.01, angular: 0.02}]);
  assert.equal(still.stats.moving, false); assert.equal(still.stats.every, 2);
  assert.deepEqual(still.ran.slice(-6), [1, 0, 1, 0, 1, 0]);                // settled: every 2nd frame
  assert.deepEqual(still.ran.slice(0, 3), [1, 1, 1]);                        // not yet settled: every frame for `settle` results
  const moving = await adaptiveRun([{speed: 0.6, angular: 0.1}]);
  assert.equal(moving.stats.moving, true); assert.equal(moving.stats.every, 1);
  assert.ok(moving.ran.every(x => x === 1));
  const turning = await adaptiveRun([{speed: 0.0, angular: 1.2}]);          // rotating in place counts as moving
  assert.ok(turning.ran.every(x => x === 1));
});

test('adaptive rate: speeds up again as soon as the head moves; adaptive:false keeps the fixed rate; first result counts as moving', async () => {
  const calm = {speed: 0.01, angular: 0.01}, fast = {speed: 0.9, angular: 0};
  const r = await adaptiveRun([...Array(10).fill(calm), ...Array(10).fill(fast)]);
  assert.equal(r.stats.every, 1);
  assert.deepEqual(r.ran.slice(-4), [1, 1, 1, 1]);
  const fixed = await adaptiveRun([fast], {adaptive: false, every: 3});
  assert.equal(fixed.stats.every, 3);
  assert.equal(fixed.ran.filter(Boolean).length, 8);                         // 24 frames / 3
  assert.equal((await adaptiveRun([undefined])).stats.every, 1);             // no motion info yet: treated as moving
});
