import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// ---- fakes: DOM, MediaStream, a Worker that answers PixelLab's request/reply protocol ----
const listeners = {doc: new Map()};
const fakeSize = {w: 640, h: 360};
const doc = {
  hidden: false,
  addEventListener(type, fn) { (listeners.doc.get(type) ?? listeners.doc.set(type, new Set()).get(type)).add(fn); },
  removeEventListener(type, fn) { listeners.doc.get(type)?.delete(fn); },
  createElement(tag) {
    if (tag === 'video') return {muted: false, playsInline: false, autoplay: false, srcObject: null, style: {}, videoWidth: fakeSize.w, videoHeight: fakeSize.h, play: async () => {}, requestVideoFrameCallback: fn => { fakeSize.cb = fn; return 7; }, cancelVideoFrameCallback() {}, setAttribute() {}, remove() { this.removed = true; }};
    return fakeCanvas();
  },
};
function fakeCanvas() {
  const stopped = {value: false};
  const c = {width: 0, height: 0, draws: [], transferControlToOffscreen: () => ({}), getContext: kind => (kind === '2d' ? {drawImage: src => c.draws.push(src)} : null), captureStream: () => ({getVideoTracks: () => [{kind: 'video', stop() { stopped.value = true; }, stopped}]})};
  fakeCanvas.made.push(c); return c;
}
fakeCanvas.made = [];
const workerLog = [];
class FakeWorker {
  constructor() { FakeWorker.last = this; FakeWorker.all.push(this); this.log = []; }
  postMessage(msg) {
    workerLog.push(msg); this.log.push(msg);
    if (msg.type === 'init' && FakeWorker.failNextInit) { FakeWorker.failNextInit = false; queueMicrotask(() => this.onmessage?.({data: {id: msg.id, error: 'Error: model failed to load'}})); return; }
    const reply = msg.type === 'init' ? {ops: 86, ratio: undefined, f16: false, cooperative: false, sharedDevice: true} : {};
    if (msg.type === 'init' && FakeWorker.holdInit) {
      FakeWorker.heldInit = () => queueMicrotask(() => this.onmessage?.({data: {id: msg.id, result: reply}}));
      return;
    }
    queueMicrotask(() => this.onmessage?.({data: {id: msg.id, result: reply}}));
  }
  terminate() { this.terminated = true; }
}
FakeWorker.all = [];
Object.assign(globalThis, {
  document: doc, Worker: FakeWorker, MediaStream: class { constructor(tracks) { this.tracks = tracks; } },
  HTMLCanvasElement: {prototype: {transferControlToOffscreen() {}}}, HTMLVideoElement: {prototype: {requestVideoFrameCallback() {}}},
  createImageBitmap: async () => ({close() {}}),
});
Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {gpu: {}}});

function fakeTrack() {
  const handlers = new Map();
  return {
    kind: 'video', handlers,
    addEventListener(type, fn) { (handlers.get(type) ?? handlers.set(type, new Set()).get(type)).add(fn); },
    removeEventListener(type, fn) { handlers.get(type)?.delete(fn); },
    count: type => handlers.get(type)?.size ?? 0,
    fire(type) { for (const fn of [...(handlers.get(type) ?? [])]) fn(); },
  };
}
const {createVideoEffects, preloadVideoEffects, VIEWS} = await import('./video-effects.mjs');
const {selectModel, modelsForSize, modelFamilies, familyOf, groupFamilies, resolveVariant, optionDefaults, refinesByDefault} = await import('../fx-inference/model-select.mjs');
const {modelsFor} = await import('../fx-inference/models.mjs');
const make = (extra = {}) => { const track = fakeTrack(); return createVideoEffects({track, model: 'mediapipe-landscape', ...extra}).then(fx => ({fx, track})); };
const visibility = () => listeners.doc.get('visibilitychange')?.size ?? 0;

test('visible again while running: counters reset and liveSince moves', async () => {
  const {fx} = await make();
  // simulate PixelLab messages reaching the wrapper
  FakeWorker.last.onmessage({data: {compositeMs: 12, advanced: true}});
  FakeWorker.last.onmessage({data: {mask: 9}});
  let s = fx.getStats();
  assert.equal(s.outputFrames, 1); assert.equal(s.mask, 9); assert.equal(s.compositeMs, 12);
  const before = s.liveSince;
  await new Promise(r => setTimeout(r, 5));
  doc.hidden = true; for (const fn of listeners.doc.get('visibilitychange')) fn();
  assert.equal(fx.getStats().outputFrames, 1, 'hidden: nothing is reset');
  doc.hidden = false; for (const fn of listeners.doc.get('visibilitychange')) fn();
  s = fx.getStats();
  assert.deepEqual({sent: s.sent, drops: s.drops, mask: s.mask, compositeMs: s.compositeMs, outputFrames: s.outputFrames, gpuFrames: s.gpuFrames}, {sent: 0, drops: 0, mask: null, compositeMs: null, outputFrames: 0, gpuFrames: 0});
  assert.ok(s.liveSince > before);
  fx.stop();
});

test('stop() removes the visibility listener and the track ended listener', async () => {
  const baseline = visibility();
  const {fx, track} = await make();
  assert.equal(visibility(), baseline + 1); assert.equal(track.count('ended'), 1);
  fx.stop();
  assert.equal(visibility(), baseline); assert.equal(track.count('ended'), 0);
  assert.equal(fx.running, false);
  fx.stop();   // idempotent
});

test('the input track ending stops the effects and cleans up', async () => {
  const baseline = visibility();
  const {fx, track} = await make();
  track.fire('ended');
  assert.equal(fx.running, false); assert.equal(track.count('ended'), 0); assert.equal(visibility(), baseline);
});

test('visibility changes after stop() do not touch the stats', async () => {
  const {fx} = await make();
  FakeWorker.last.onmessage({data: {mask: 5}});
  fx.stop();
  for (const fn of listeners.doc.get('visibilitychange') ?? []) fn();
  assert.equal(fx.getStats().mask, 5);
});

test('setOptions accepts only refine, hold, view, motion and validates them', async () => {
  const {fx} = await make();
  assert.doesNotThrow(() => fx.setOptions({refine: false, hold: true, motion: true, view: 'mask'}));
  for (const view of VIEWS) assert.doesNotThrow(() => fx.setOptions({view}));
  assert.deepEqual([...VIEWS], ['final', 'composited', 'mask']);
  assert.throws(() => fx.setOptions({bogus: 1}), /unknown option "bogus"/);
  assert.throws(() => fx.setOptions({view: 'depth'}), RangeError);
  assert.throws(() => fx.setOptions({refine: 'yes'}), /boolean/);
  assert.throws(() => fx.setOptions(null), TypeError);
  assert.throws(() => fx.setOptions({view: 'mask', nope: true}), /unknown option/);
  fx.stop();
});

test('createVideoEffects rejects an unknown view up front', async () => {
  await assert.rejects(make({view: 'depth'}), RangeError);
});

test('no internals leak: no canvas, no raw model entry, no mutable stats; read-only info', async () => {
  const {fx} = await make();
  await tick();
  for (const key of ["canvas", "model", "stats", "ops", "size"]) assert.equal(key in fx, false, `${key} must not be exposed`);
  assert.equal(fx.modelId, 'mediapipe-landscape');
  assert.ok(Object.isFrozen(fx.info));
  assert.deepEqual({ops: fx.info.ops, shared: fx.info.sharedDevice, w: fx.info.width, h: fx.info.height, name: fx.info.modelName}, {ops: 86, shared: true, w: 640, h: 360, name: 'MediaPipe 256 × 144'});
  assert.throws(() => { 'use strict'; fx.info.ops = 1; }, TypeError);
  fx.stop();
});

test('getStats returns a frozen snapshot, not the live object', async () => {
  const {fx} = await make();
  const a = fx.getStats();
  assert.ok(Object.isFrozen(a));
  assert.throws(() => { 'use strict'; a.sent = 99; }, TypeError);
  FakeWorker.last.onmessage({data: {mask: 3}});
  assert.equal(a.mask, null, 'earlier snapshot does not change');
  assert.equal(fx.getStats().mask, 3);
  assert.deepEqual(fx.getStats().ingest, {requested: 'auto', effective: 'canvas', reason: 'segmenter has no video-frame ingest'});
  fx.stop();
});

test('an init failure keeps passthrough until stop() cleans the listeners', async () => {
  const baseline = visibility(); const track = fakeTrack();
  const original = FakeWorker.prototype.postMessage;
  FakeWorker.prototype.postMessage = function (msg) { queueMicrotask(() => this.onmessage({data: {id: msg.id, error: 'Error: no adapter'}})); };
  let fx;
  try { fx = await createVideoEffects({track, model: 'mediapipe-landscape'}); await assert.rejects(fx.ready, /no adapter/); }
  finally { FakeWorker.prototype.postMessage = original; }
  assert.equal(fx.status, 'error');
  assert.equal(fx.running, true);
  assert.equal(visibility(), baseline + 1);
  fx.stop();
  assert.equal(visibility(), baseline); assert.equal(track.count('ended'), 0);
});

// ---- model choice by source size (PixelLab: modelsFor + showModels) ----
test('modelsForSize is modelsFor: RVM everywhere, other models only for their own frame shape', () => {
  assert.deepEqual(modelsForSize(1280, 720), modelsFor(1280, 720));
  const land = modelsForSize(1280, 720).map(m => m.id);
  assert.ok(land.includes('rvm') && land.includes('mediapipe-landscape') && land.includes('lp-xs'));
  assert.equal(land.includes('mediapipe'), false);
  const square = modelsForSize(480, 480).map(m => m.id);
  assert.ok(square.includes('mediapipe') && square.includes('rvm')); assert.equal(square.includes('lp-xs'), false);
  const portrait = modelsForSize(720, 1280).map(m => m.id);
  assert.ok(portrait.includes('rvm')); assert.equal(portrait.includes('lp-xs'), false); assert.equal(portrait.includes('mediapipe'), false);
});

test('selectModel mirrors showModels: keep the pick while offered, else rvm, else the first', () => {
  const pick = (w, h, previous) => selectModel({width: w, height: h, previous});
  assert.equal(pick(1280, 720).id, 'rvm');
  assert.equal(pick(1280, 720, 'lp-xs').id, 'lp-xs');
  assert.equal(pick(480, 480, 'lp-xs').id, 'rvm', 'a pick that no longer fits falls back to the default');
  assert.equal(pick(480, 480, 'mediapipe').id, 'mediapipe');
  assert.equal(pick(640, 360, 'not-a-model').id, 'rvm');
  assert.deepEqual(pick(1280, 720).models, modelsFor(1280, 720));
  assert.ok(pick(1280, 720).models.some(m => m.id === pick(1280, 720).id));
  // resolution change: the pick follows the list
  let id = pick(1280, 720, 'lp-xs').id; id = pick(480, 480, id).id; assert.equal(id, 'rvm');
});

test('no model given: the default for the first-frame size is used', async () => {
  fakeSize.w = 1280; fakeSize.h = 720;
  const {fx} = await make({model: undefined});
  assert.equal(fx.modelId, 'rvm'); assert.equal(workerLog.at(-2).payload?.model ?? workerLog.findLast(m => m.type === 'init').payload.model, 'rvm');
  fx.stop(); fakeSize.w = 640; fakeSize.h = 360;
});

test('an exact id that is not offered for the source size throws a clear error and leaves no listeners', async () => {
  const baseline = visibility(); const track = fakeTrack();
  fakeSize.w = 480; fakeSize.h = 480;
  await assert.rejects(createVideoEffects({track, model: 'lp-xs'}), /Model "lp-xs" is not offered for a 480×480 \(square\) source; allowed: .*rvm/);
  assert.equal(visibility(), baseline); assert.equal(track.count('ended'), 0);
  fakeSize.w = 640; fakeSize.h = 360;
  await assert.rejects(createVideoEffects({track: fakeTrack(), model: 'no-such-model'}), /Unknown model "no-such-model".*families: .*mediapipe/);
});

test('a family is resolved to the variant for the source and reported on the result', async () => {
  fakeSize.w = 640; fakeSize.h = 360;
  const {fx} = await make({model: 'mediapipe'});
  assert.equal(fx.modelId, 'mediapipe-landscape'); assert.equal(fx.family, 'mediapipe');
  assert.equal(workerLog.findLast(m => m.type === 'init').payload.model, 'mediapipe-landscape');
  assert.ok(fx.info.families.some(f => f.family === 'lp' && f.ids.includes('lp-large')));
  assert.ok(Object.isFrozen(fx.info.families));
  fx.stop();
  fakeSize.w = 480; fakeSize.h = 480;
  const sq = await make({model: 'mediapipe'});
  assert.equal(sq.fx.modelId, 'mediapipe'); sq.fx.stop();
  await assert.rejects(make({model: 'lp'}), /family "lp" has no variant for a 480×480 \(square\)/);
  fakeSize.w = 640; fakeSize.h = 360;
});

test('the adapter\'s shader-f16 picks the rvm variant (shaderF16 option)', async () => {
  const a = await make({model: 'rvm', shaderF16: false}); assert.equal(a.fx.modelId, 'rvm-fp32'); a.fx.stop();
  const b = await make({model: 'rvm', shaderF16: true}); assert.equal(b.fx.modelId, 'rvm'); b.fx.stop();
  const c = await make({model: undefined, shaderF16: false}); assert.equal(c.fx.modelId, 'rvm-fp32', 'the default follows the same rule'); c.fx.stop();
  const d = await make({model: 'rvm-fp32', shaderF16: true}); assert.equal(d.fx.modelId, 'rvm-fp32', 'exact ids are never remapped'); d.fx.stop();
});

test('an allowed model is accepted and sent to the worker', async () => {
  const {fx} = await make({model: 'lp-xs'});
  assert.equal(fx.modelId, 'lp-xs');
  assert.equal(workerLog.findLast(m => m.type === 'init').payload.model, 'lp-xs');
  fx.stop();
});

// ---- families: tests at 640x360, 1280x720 and 720x720 ----
const sel = (w, h, model, extra = {}) => selectModel({width: w, height: h, model, ...extra});
test('family resolution: mediapipe', () => {
  assert.equal(sel(640, 360, 'mediapipe').id, 'mediapipe-landscape');
  assert.equal(sel(1280, 720, 'mediapipe').id, 'mediapipe-landscape');
  assert.equal(sel(720, 720, 'mediapipe').id, 'mediapipe');
});
test('Longpipe ids need shader-f16 when the adapter does not have it', () => {
  assert.throws(() => sel(640, 360, 'lp-large', {shaderF16: false}), /lp-large needs shader-f16, and this adapter does not have it/);
  assert.throws(() => sel(640, 360, 'lp-xs', {shaderF16: false}), /lp-xs needs shader-f16/);
  assert.throws(() => sel(1280, 720, 'lp', {shaderF16: false}), /lp-xl needs shader-f16/);
  assert.equal(sel(640, 360, 'lp-large').id, 'lp-large', 'an unknown adapter still selects the id');
  assert.equal(sel(640, 360, 'lp', {shaderF16: true}).id, 'lp-large');
  assert.equal(sel(640, 360, 'rvm', {shaderF16: false}).id, 'rvm-fp32', 'RVM still falls back to the fp32 graph');
});
test('family resolution: lp picks the variant whose input is closest to the source; none for a square source', () => {
  assert.equal(sel(640, 360, 'lp').id, 'lp-large');     // 640x400
  assert.equal(sel(1280, 720, 'lp').id, 'lp-xl');       // 1280x768
  assert.equal(sel(320, 180, 'lp').id, 'lp-small');     // 384x224 is closer to 16:9 than xs 384x240
  assert.throws(() => sel(720, 720, 'lp'), /family "lp" has no variant for a 720×720 \(square\)/);
  assert.throws(() => sel(640, 360, 'lp-xs', {}) && sel(720, 720, 'lp-xs'), /not offered/);
});
test('family resolution: rvm follows shader-f16 at every size; the other families map to themselves', () => {
  for (const [w, h] of [[640, 360], [1280, 720], [720, 720]]) {
    assert.equal(sel(w, h, 'rvm').id, 'rvm');
    assert.equal(sel(w, h, 'rvm', {shaderF16: true}).id, 'rvm');
    assert.equal(sel(w, h, 'rvm', {shaderF16: false}).id, 'rvm-fp32');
    assert.equal(sel(w, h, 'rvm').family, 'rvm');
  }
  assert.equal(sel(1280, 720, 'modnet').id, 'modnet');
  assert.equal(sel(1280, 720, 'pp').id, 'pp-humanseg-v2');
  assert.equal(sel(1280, 720, 'pp-humanseg-v2').id, 'pp-humanseg-v2', 'exact ids still work');
});
test('selectModel reports the family list for the size, and exact ids behave as before', () => {
  const r = sel(1280, 720);
  assert.equal(r.id, 'rvm'); assert.equal(r.family, 'rvm');
  assert.deepEqual(r.families.map(f => f.family), [...new Set(r.models.map(m => familyOf(m)))]);
  assert.deepEqual(r.families.find(f => f.family === 'lp').ids, ['lp-xs', 'lp-small', 'lp-medium', 'lp-large', 'lp-xl']);
  assert.equal(r.families.find(f => f.family === 'mediapipe').ids.includes('mediapipe'), false, 'the square variant is not offered at 16:9');
  assert.equal(sel(1280, 720, 'lp-small').id, 'lp-small');
  assert.equal(sel(1280, 720, 'rvm-fp32', {shaderF16: true}).id, 'rvm-fp32');
  assert.equal(selectModel({width: 480, height: 480, previous: 'lp-xs'}).id, 'rvm');
  assert.deepEqual(modelFamilies().find(f => f.family === 'rvm').ids, ['rvm', 'rvm-fp32']);
});

// ---- generic: every family in the table, and a synthetic one ----
const SIZES = [[640, 360], [1280, 720], [720, 720]];
const logDist = (e, w, h) => (e.width > 0 ? Math.abs(Math.log(e.width / w)) + Math.abs(Math.log(e.height / h)) : 0);
test('every family in the table resolves by the documented rules at 640x360, 1280x720 and 720x720', () => {
  assert.ok(modelFamilies().length >= 5);
  for (const family of modelFamilies()) for (const [w, h] of SIZES) for (const shaderF16 of [undefined, true, false]) {
    const offered = modelsFor(w, h).filter(m => familyOf(m) === family.family);
    if (!offered.length) { assert.throws(() => sel(w, h, family.family, {shaderF16}), new RegExp(`family "${family.family}" has no variant`), `${family.family} ${w}x${h}`); continue; }
    const needsF16 = m => m.manifest?.precision === 'f16-body' || m.manifest?.features?.fp16 === 'always';
    if (shaderF16 === false && offered.every(needsF16)) {
      assert.throws(() => sel(w, h, family.family, {shaderF16}), /needs shader-f16/, `${family.family} ${w}x${h}`);
      continue;
    }
    // independent oracle: shape (modelsFor) -> precision -> closest input -> earliest
    const fp16 = m => /fp16/.test(m.url ?? m.file ?? '');
    const pref = offered.filter(m => fp16(m) === (shaderF16 !== false));
    const pool = pref.length ? pref : offered;
    const best = Math.min(...pool.map(m => logDist(m, w, h)));
    const expected = pool.find(m => logDist(m, w, h) === best).id;
    const got = sel(w, h, family.family, {shaderF16});
    assert.equal(got.id, expected, `${family.family} at ${w}x${h} shaderF16=${shaderF16}`);
    assert.equal(got.family, family.family);
    assert.ok(modelsForSize(w, h).some(m => m.id === got.id), 'the variant is one the size offers');
    // exact ids keep working
    for (const m of offered.filter(m => m.id !== family.family)) assert.equal(sel(w, h, m.id).id, m.id);
  }
});

test('pinned expectations from the table at the three sizes', () => {
  const at = (w, h, f, o) => sel(w, h, f, o).id;
  assert.deepEqual(SIZES.map(([w, h]) => at(w, h, 'mediapipe')), ['mediapipe-landscape', 'mediapipe-landscape', 'mediapipe']);
  assert.deepEqual(SIZES.slice(0, 2).map(([w, h]) => at(w, h, 'lp')), ['lp-large', 'lp-xl']);
  assert.deepEqual(SIZES.map(([w, h]) => at(w, h, 'rvm', {shaderF16: false})), ['rvm-fp32', 'rvm-fp32', 'rvm-fp32']);
  assert.deepEqual(SIZES.map(([w, h]) => at(w, h, 'rvm', {shaderF16: true})), ['rvm', 'rvm', 'rvm']);
});

test('families are derived from the table with no per-family code: a synthetic family resolves the same way', () => {
  const synth = [
    {id: 'zz-a', width: 256, height: 144, url: 'models/zz_a.onnx'},
    {id: 'zz-b', width: 512, height: 288, url: 'models/zz_b.onnx'},
    {id: 'zz-c', width: 1024, height: 576, url: 'models/zz_c.onnx'},
    {id: 'zz-c-fp16', width: 1024, height: 576, url: 'models/zz_c_fp16.onnx'},
    {id: 'other-x', width: 100, height: 100, family: 'zz'},   // an explicit `family` joins an entry to a family
    {id: 'solo'},
  ];
  assert.deepEqual(groupFamilies(synth).map(g => [g.family, g.ids]), [['zz', ['zz-a', 'zz-b', 'zz-c', 'zz-c-fp16', 'other-x']], ['solo', ['solo']]]);
  const zz = synth.filter(e => familyOf(e) === 'zz');
  const pick = (w, h, shaderF16) => resolveVariant(zz.filter(e => e.id !== 'other-x'), {width: w, height: h, shaderF16}).id;
  assert.equal(pick(640, 360), 'zz-c-fp16', 'fp16 preferred when the adapter has (or may have) shader-f16');
  assert.equal(pick(640, 360, false), 'zz-b', 'without shader-f16: the closest non-fp16 variant (512x288 vs 1024x576 for 640x360)');
  assert.equal(pick(300, 170, false), 'zz-a');
  assert.equal(pick(2000, 1000, false), 'zz-c');
  assert.equal(resolveVariant([{id: 'only'}], {width: 1, height: 1}).id, 'only');
  assert.throws(() => resolveVariant([], {width: 1, height: 1}), /at least one/);
  // a tie goes to the earlier entry
  assert.equal(resolveVariant([{id: 't1', width: 100, height: 100}, {id: 't2', width: 100, height: 100}], {width: 100, height: 100}).id, 't1');
});

test('no per-family branches in the selector source', () => {
  const src = readFileSync(new URL('../fx-inference/model-select.mjs', import.meta.url), 'utf8').split('\n').filter(l => !l.trimStart().startsWith('//')).join('\n');
  for (const name of ['mediapipe', 'lp', 'longpipe', 'modnet', 'humanseg']) assert.doesNotMatch(src, new RegExp(`['"\`]${name}['"\`]`), `${name} is hard-coded`);
  assert.doesNotMatch(src, /startsWith\(['"]lp|kind === ['"]rvm/);
});

// ---- per-model defaults: refine off for RVM (owner decision), hold = PixelLab holdsUncertainMask ----
const nextFrame = async () => { fakeSize.cb(0, {presentedFrames: (fakeSize.n = (fakeSize.n ?? 0) + 1)}); await new Promise(r => setTimeout(r, 5)); return workerLog.findLast(m => m.type === 'frame').payload; };
test('optionDefaults: refine off only for RVM; hold follows PixelLab holdsUncertainMask', async () => {
  const {MODELS, holdsUncertainMask} = await import('../fx-inference/models.mjs');
  for (const m of MODELS) {
    assert.deepEqual(optionDefaults(m), {refine: m.kind !== 'rvm', hold: holdsUncertainMask(m)}, m.id);
    assert.equal(refinesByDefault(m), m.kind !== 'rvm');
  }
  assert.equal(optionDefaults(MODELS.find(m => m.id === 'rvm')).refine, false);
  assert.equal(optionDefaults(MODELS.find(m => m.id === 'rvm')).hold, false);
  assert.equal(optionDefaults(MODELS.find(m => m.id === 'mediapipe-landscape')).refine, true);
});

test('RVM starts with refine off, other models on; info reports defaults and hold support', async () => {
  const r = await make({model: 'rvm', shaderF16: true});
  assert.deepEqual({...r.fx.info.defaults}, {refine: false, hold: false}); assert.equal(r.fx.info.supportsHold, false);
  let payload = await nextFrame();
  assert.equal(payload.refine, false); assert.equal(payload.hold, false);
  r.fx.stop();
  const m = await make({model: 'mediapipe-landscape'});
  assert.deepEqual({...m.fx.info.defaults}, {refine: true, hold: true}); assert.equal(m.fx.info.supportsHold, true);
  payload = await nextFrame();
  assert.equal(payload.refine, true); assert.equal(payload.hold, true);
  m.fx.stop();
});

test('explicit refine wins over the default, for RVM too, and setOptions can turn it on later', async () => {
  const a = await make({model: 'rvm', refine: true, shaderF16: true});
  assert.equal((await nextFrame()).refine, true); a.fx.stop();
  const b = await make({model: 'mediapipe-landscape', refine: false});
  assert.equal((await nextFrame()).refine, false); b.fx.stop();
  const c = await make({model: 'rvm', shaderF16: true});
  c.fx.setOptions({refine: true});
  assert.equal((await nextFrame()).refine, true); c.fx.stop();
});

// ---- live model switching: setModel ----
const tick = (ms = 5) => new Promise(r => setTimeout(r, ms));
const firstFrameFrom = w => { w.onmessage({data: {mask: 7}}); w.onmessage({data: {compositeMs: 3, advanced: true}}); };
const frameAfter = async () => { fakeSize.cb(0, {presentedFrames: (fakeSize.n = (fakeSize.n ?? 0) + 1)}); await tick(); };

test('setModel swaps to the new model with the SAME output track, after its first masked frame, and frees the old worker', async () => {
  const events = [];
  const {fx} = await make({onEvent: e => events.push(e)});
  const track = fx.track, oldWorker = FakeWorker.last;
  oldWorker.onmessage({data: {compositeMs: 4, advanced: true}});
  assert.ok(fx.getStats().outputFrames >= 1);
  const done = fx.setModel('modnet');
  await tick();
  const newWorker = FakeWorker.last;
  assert.notEqual(newWorker, oldWorker);
  assert.equal(fx.modelId, 'mediapipe-landscape', 'old model still active while the new one loads');
  assert.equal(fx.switching, 'modnet');
  assert.ok(newWorker.log.some(m => m.type === 'init' && m.payload.model === 'modnet'));
  assert.ok(newWorker.log.some(m => m.type === 'background'), 'background applied to the new worker');
  await frameAfter();
  assert.ok(newWorker.log.some(m => m.type === 'frame'), 'the loading model is fed camera frames');
  assert.ok(oldWorker.log.filter(m => m.type === 'frame').length >= 1, 'the old model keeps producing frames');
  newWorker.onmessage({data: {compositeMs: 3, advanced: true}});
  await tick();
  assert.equal(fx.modelId, 'mediapipe-landscape', 'a composite before any mask does not swap');
  firstFrameFrom(newWorker);
  const info = await done;
  assert.equal(fx.track, track, 'output MediaStreamTrack identity unchanged');
  assert.equal(fx.modelId, 'modnet'); assert.equal(info.modelId, 'modnet'); assert.equal(fx.info.modelId, 'modnet'); assert.equal(fx.switching, null);
  assert.equal(oldWorker.terminated, true, 'old worker (segmenter, device, textures) torn down');
  assert.equal(fx.getStats().outputFrames, 0, 'stats reset on swap');
  assert.deepEqual(events.filter(e => e.type === 'model').map(e => e.phase), ['switching', 'switched']);
  fx.stop(); assert.equal(newWorker.terminated, true);
});

test('setModel accepts a family and resolves the variant for the source size', async () => {
  const {fx} = await make({model: 'modnet'});
  const done = fx.setModel('mediapipe'); await tick();
  firstFrameFrom(FakeWorker.last);
  assert.equal((await done).modelId, 'mediapipe-landscape');
  fx.stop();
});

test('rapid setModel calls: the latest wins, earlier pending switches reject with AbortError and their workers stop', async () => {
  const {fx} = await make();
  const track = fx.track;
  const first = fx.setModel('modnet'); await tick();
  const firstWorker = FakeWorker.last;
  const firstRejected = assert.rejects(first, e => e.name === 'AbortError');
  const second = fx.setModel('pp-humanseg-v2'); await tick();
  await firstRejected;
  assert.equal(firstWorker.terminated, true);
  firstFrameFrom(firstWorker);   // late messages from the cancelled worker change nothing
  firstFrameFrom(FakeWorker.last);
  assert.equal((await second).modelId, 'pp-humanseg-v2');
  assert.equal(fx.modelId, 'pp-humanseg-v2'); assert.equal(fx.track, track);
  fx.stop();
});

test('setModel failure keeps the old model running and emits an error event', async () => {
  const events = [];
  const {fx} = await make({onEvent: e => events.push(e)});
  const oldWorker = FakeWorker.last;
  FakeWorker.failNextInit = true;
  await assert.rejects(fx.setModel('modnet'), /failed to load/);
  assert.equal(fx.modelId, 'mediapipe-landscape'); assert.equal(fx.running, true); assert.equal(oldWorker.terminated, undefined);
  assert.equal(fx.switching, null);
  assert.ok(events.some(e => e.type === 'error' && e.phase === 'switch' && e.modelId === 'modnet'));
  await frameAfter();
  assert.ok(oldWorker.log.filter(m => m.type === 'frame').length >= 1, 'old model still serves frames');
  fx.stop();
});

test('setModel to a model not offered for the size throws and keeps the old model', async () => {
  const {fx} = await make();
  await assert.rejects(fx.setModel('mediapipe-square-does-not-exist'));
  assert.equal(fx.modelId, 'mediapipe-landscape');
  fx.stop();
});

test('per-model defaults follow the swap unless the caller set refine', async () => {
  const {fx} = await make();
  const toRvm = fx.setModel('rvm-fp32'); await tick(); firstFrameFrom(FakeWorker.last); await toRvm;
  assert.deepEqual({...fx.info.defaults}, {refine: false, hold: false}); assert.equal(fx.info.supportsHold, false);
  await frameAfter();
  let frame = FakeWorker.last.log.findLast(m => m.type === 'frame').payload;
  assert.equal(frame.refine, false); assert.equal(frame.hold, false);
  const back = fx.setModel('modnet'); await tick(); firstFrameFrom(FakeWorker.last); await back;
  await frameAfter();
  frame = FakeWorker.last.log.findLast(m => m.type === 'frame').payload;
  assert.equal(frame.refine, true); assert.equal(frame.hold, true);
  fx.setOptions({refine: false});
  const again = fx.setModel('pp-humanseg-v2'); await tick(); firstFrameFrom(FakeWorker.last); await again;
  await frameAfter();
  assert.equal(FakeWorker.last.log.findLast(m => m.type === 'frame').payload.refine, false, 'caller override survives the swap');
  fx.stop();
});

test('hold off is carried to the new worker', async () => {
  const {fx} = await make();
  await fx.setHold(false);
  const done = fx.setModel('modnet'); await tick();
  assert.ok(FakeWorker.last.log.some(m => m.type === 'hold' && m.payload.enabled === false));
  firstFrameFrom(FakeWorker.last); await done; fx.stop();
});

test('the output canvas shows the active model only (composites from the loading worker are not drawn)', async () => {
  fakeCanvas.made.length = 0;
  const {fx} = await make();
  const out = fakeCanvas.made[0], first = fakeCanvas.made[1];
  FakeWorker.last.onmessage({data: {compositeMs: 4, advanced: true}});
  assert.equal(out.draws.at(-1), first);
  const done = fx.setModel('modnet'); await tick();
  const second = fakeCanvas.made.at(-1); const drawsBefore = out.draws.length;
  FakeWorker.last.onmessage({data: {compositeMs: 3, advanced: true}});
  assert.equal(out.draws.length, drawsBefore, 'loading worker frames are not shown');
  FakeWorker.all.at(-2).onmessage({data: {compositeMs: 4, advanced: true}});
  assert.equal(out.draws.at(-1), first, 'the previous model stays on the output canvas while the next one loads');
  firstFrameFrom(FakeWorker.last); await done;
  assert.equal(out.draws.at(-1), second);
  fx.stop();
});

test('switchable: false keeps PixelLab\'s zero-copy path and refuses setModel', async () => {
  fakeCanvas.made.length = 0;
  const {fx} = await make({switchable: false});
  assert.ok(fakeCanvas.made.length >= 2, 'the output canvas stays on the page for passthrough; the worker gets its own canvas');
  await assert.rejects(fx.setModel('modnet'), /switchable/);
  fx.stop();
});

test('stop() during a pending switch rejects it and stops both workers', async () => {
  const {fx} = await make();
  const oldWorker = FakeWorker.last;
  const done = fx.setModel('modnet'); await tick();
  const newWorker = FakeWorker.last;
  const rejected = assert.rejects(done, e => e.name === 'AbortError');
  fx.stop();
  await rejected;
  assert.equal(oldWorker.terminated, true); assert.equal(newWorker.terminated, true);
});

test('a switch cancelled while the new model is still initialising stops that worker too', async () => {
  const {fx} = await make();
  const realPost = FakeWorker.prototype.postMessage;
  let held = null;
  FakeWorker.prototype.postMessage = function (msg) { if (msg.type === 'init' && !held && FakeWorker.all.length) { held = this; this.log.push(msg); return; } return realPost.call(this, msg); };
  const first = fx.setModel('modnet'); const firstRejected = assert.rejects(first, e => e.name === 'AbortError');
  await tick();
  FakeWorker.prototype.postMessage = realPost;
  const slow = held;
  const second = fx.setModel('pp-humanseg-v2'); await tick();
  await firstRejected;
  assert.equal(slow.terminated, true, 'the half-initialised worker is terminated');
  firstFrameFrom(FakeWorker.last);
  assert.equal((await second).modelId, 'pp-humanseg-v2');
  fx.stop();
});

const unusableFrame = () => Object.assign(new Error("Failed to execute 'createImageBitmap' on 'Window': The image source is not usable."), {name: 'InvalidStateError'});

test('setModel retries an unusable camera frame and still swaps', async () => {
  const {fx} = await make();
  const real = globalThis.createImageBitmap;
  let n = 0;
  globalThis.createImageBitmap = async () => { n++; if (n <= 2) throw unusableFrame(); return {close() {}}; };
  try {
    const done = fx.setModel('modnet');
    await tick(100);
    firstFrameFrom(FakeWorker.last);
    assert.equal((await done).modelId, 'modnet');
    assert.ok(n >= 3, `grabbed after in-call retries (calls=${n})`);
    assert.equal(fx.modelId, 'modnet'); assert.equal(fx.switching, null);
  } finally { globalThis.createImageBitmap = real; fx.stop(); }
});

test('setModel leaves a switch pending across unusable frames and lands on a later one', async () => {
  const {fx} = await make();
  const real = globalThis.createImageBitmap;
  let n = 0;
  // feedPending (first call, no launch): attempts 1–3 fail. Each later camera frame runs launch() then
  // feedPending: launch must succeed (calls 4 and 8) so the old model keeps running; feedPending fails
  // on 5–7 and succeeds from 9.
  const fail = new Set([1, 2, 3, 5, 6, 7]);
  globalThis.createImageBitmap = async () => { n++; if (fail.has(n)) throw unusableFrame(); return {close() {}}; };
  try {
    const done = fx.setModel('modnet');
    await tick(120);
    assert.equal(fx.modelId, 'mediapipe-landscape', 'old model stays active while grabs fail');
    assert.equal(fx.switching, 'modnet');
    await frameAfter(); await tick(120);
    assert.equal(fx.modelId, 'mediapipe-landscape');
    await frameAfter(); await tick(40);
    firstFrameFrom(FakeWorker.last);
    assert.equal((await done).modelId, 'modnet');
    assert.equal(fx.modelId, 'modnet');
  } finally { globalThis.createImageBitmap = real; fx.stop(); }
});

test('setModel still rejects a genuine feed error and keeps the old model running', async () => {
  const events = [];
  const {fx} = await make({onEvent: e => events.push(e)});
  const oldWorker = FakeWorker.last;
  const real = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async () => { throw new Error('GPU lost'); };
  try {
    await assert.rejects(fx.setModel('modnet'), /GPU lost/);
    assert.equal(fx.modelId, 'mediapipe-landscape'); assert.equal(fx.running, true);
    assert.equal(oldWorker.terminated, undefined);
    assert.equal(fx.switching, null);
    assert.ok(events.some(e => e.type === 'error' && e.phase === 'switch' && /GPU lost/.test(e.message)));
  } finally { globalThis.createImageBitmap = real; fx.stop(); }
});

// ---- batch 28 Nov: logger, models API, video background, overlay ----
const {addLogSink, removeLogSink, consoleSink, setLogLevel, getLogLevel} = await import('../pulsefx-core/logger.mjs');
const captureLog = () => { removeLogSink(consoleSink); const got = []; const off = addLogSink(e => got.push(e)); return {got, done: () => { off(); addLogSink(consoleSink); }}; };

test('createVideoEffects({logLevel}) sets the SDK level; a failed switch is a warn while the old model keeps running', async () => {
  const cap = captureLog();
  const {fx} = await make({logLevel: 'info'});
  await tick();
  assert.equal(getLogLevel(), 'info');
  assert.ok(cap.got.some(e => e.level === 'info' && /^Loaded MediaPipe 256 × 144 \(mediapipe-landscape\)/.test(e.message) && /PulseFX SDK 1\.0\.0/.test(e.message)));
  FakeWorker.failNextInit = true;
  await assert.rejects(fx.setModel('modnet'));
  assert.ok(cap.got.some(e => e.level === 'warn' && /switch to MODNet 512 × 288 failed; MediaPipe 256 × 144 keeps running/.test(e.message)));
  FakeWorker.last.onmessage({data: {log: {level: 'error', message: 'X: sha256 mismatch (download)'}}});
  assert.ok(cap.got.some(e => e.level === 'error' && e.scope === 'pulsefx-video' && /sha256 mismatch/.test(e.message)), 'worker diagnostics reach the logger');
  fx.stop(); cap.done(); setLogLevel('warn');
});

test('fx.models() is the manifest for this source: fits, recommended, features, performance', async () => {
  const {fx} = await make();
  const list = fx.models();
  assert.deepEqual(list.camera, {width: 640, height: 360});
  assert.equal(list.models.length, 12);
  const rvm = list.models.find(m => m.id === 'rvm');
  assert.equal(rvm.fits, true); assert.equal(rvm.default, true); assert.equal(rvm.inputMode, 'camera');
  assert.deepEqual(rvm.features, {maskRefinement: 'off', holdUncertain: 'unsupported', fp16: 'unsupported', sharedDevice: 'off', scale: 'auto'});
  assert.deepEqual(rvm.performance, {msPerFrame: null, measuredOn: null});
  assert.equal(list.models.find(m => m.id === 'mediapipe').fits, false, 'square model does not fit 16:9');
  assert.equal(list.models.filter(m => m.recommended).length, 1);
  assert.equal(list.models.find(m => m.recommended).id, list.recommended);
  fx.stop();
});

test('video background: frames pumped as backgroundFrame, drop-if-busy, stops on another mode', async () => {
  const Prev = globalThis.HTMLVideoElement;
  class FakeVideo { constructor() { this.readyState = 4; this.cbs = []; } requestVideoFrameCallback(fn) { this.cbs.push(fn); return this.cbs.length; } cancelVideoFrameCallback() { this.cancelled = true; } }
  FakeVideo.prototype.requestVideoFrameCallback = FakeVideo.prototype.requestVideoFrameCallback;
  globalThis.HTMLVideoElement = FakeVideo;
  const {fx} = await make();
  const w = FakeWorker.last;
  await assert.rejects(fx.setBackground({mode: 'video', video: {}}), TypeError);
  const v = new FakeVideo();
  await fx.setBackground({mode: 'video', video: v});
  assert.ok(w.log.some(m => m.type === 'background' && m.payload.mode === 'image' && m.payload.bitmap), 'first frame through the image path');
  v.cbs.at(-1)(); v.cbs.at(-1)();          // second callback while the first frame is still on its way: dropped
  await tick(); await tick();
  const firstWave = w.log.filter(m => m.type === 'backgroundFrame');
  assert.equal(firstWave.length, 1);
  assert.equal(firstWave[0].payload.first, true, 'the first pumped frame is flagged so the worker can enter image mode');
  assert.equal(fx.getStats().backgroundDrops, 1);
  v.cbs.at(-1)(); await tick(); await tick();
  const frames = w.log.filter(m => m.type === 'backgroundFrame');
  assert.equal(frames.length, 2);
  assert.equal(frames[1].payload.first, false);
  await fx.setBackground({mode: 'blur', blur: 'custom', strength: 70});
  assert.equal(v.cancelled, true);
  assert.deepEqual(w.log.at(-1).payload, {mode: 'blur', colour: undefined, blur: 'custom', strength: 70, harmonize: false});
  await assert.rejects(fx.setBackground({mode: 'blur', blur: 'medium'}), RangeError);
  fx.stop(); globalThis.HTMLVideoElement = Prev;
});


test('video background at createVideoEffects starts the pump without setBackground', async () => {
  const Prev = globalThis.HTMLVideoElement;
  class FakeVideo { constructor() { this.readyState = 4; this.cbs = []; } requestVideoFrameCallback(fn) { this.cbs.push(fn); return this.cbs.length; } cancelVideoFrameCallback() { this.cancelled = true; } }
  FakeVideo.prototype.requestVideoFrameCallback = FakeVideo.prototype.requestVideoFrameCallback;
  globalThis.HTMLVideoElement = FakeVideo;
  const v = new FakeVideo();
  const {fx} = await make({background: {mode: 'video', video: v}});
  await tick();
  const w = FakeWorker.last;
  assert.ok(w.log.some(m => m.type === 'background' && m.payload.mode === 'image' && m.payload.bitmap), 'init sends the current frame through the image path');
  assert.ok(v.cbs.length >= 1, 'the rVFC pump is armed at init');
  v.cbs.at(-1)(); await tick(); await tick();
  const pumped = w.log.filter(m => m.type === 'backgroundFrame');
  assert.equal(pumped.length, 1);
  assert.equal(pumped[0].payload.first, true);
  assert.equal(fx.getStats().backgroundFrames, 1);
  fx.stop();
  assert.equal(v.cancelled, true);
  globalThis.HTMLVideoElement = Prev;
});

test('video background at init waits for loadeddata before sending frames', async () => {
  const Prev = globalThis.HTMLVideoElement;
  class FakeVideo {
    constructor() { this.readyState = 0; this.cbs = []; this.listeners = new Map(); }
    addEventListener(type, fn) { (this.listeners.get(type) ?? this.listeners.set(type, new Set()).get(type)).add(fn); }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    requestVideoFrameCallback(fn) { this.cbs.push(fn); return this.cbs.length; }
    cancelVideoFrameCallback() { this.cancelled = true; }
    fire(type) { for (const fn of [...(this.listeners.get(type) ?? [])]) fn(); }
  }
  FakeVideo.prototype.requestVideoFrameCallback = FakeVideo.prototype.requestVideoFrameCallback;
  globalThis.HTMLVideoElement = FakeVideo;
  const v = new FakeVideo();
  const pending = make({background: {mode: 'video', video: v}});
  const {fx} = await pending;
  assert.equal(fx.status, 'passthrough', 'the output track is live before the background video decodes');
  const w = FakeWorker.last;
  assert.equal(w.log.some(m => m.type === 'background'), false);
  v.readyState = 4;
  v.fire('loadeddata');
  await tick();
  assert.ok(w.log.some(m => m.type === 'background' && m.payload.mode === 'image'), 'the first frame is sent after loadeddata');
  assert.ok(v.cbs.length >= 1, 'the pump starts once the video is ready');
  v.cbs.at(-1)(); await tick(); await tick();
  assert.equal(w.log.filter(m => m.type === 'backgroundFrame').length, 1);
  fx.stop(); globalThis.HTMLVideoElement = Prev;
});

test('overlay: setOverlay uploads once, setEnabled flips the flag only, errors are events + logged, a switch carries it', async () => {
  const cap = captureLog();
  const events = [];
  const {fx} = await make({onEvent: e => events.push(e)});
  const w = FakeWorker.last;
  await fx.setOverlay({bitmap: {width: 100, height: 50, close() {}}, anchor: 'bottom-right', opacity: 0.85, blend: 'soft-light'});
  let m = w.log.filter(x => x.type === 'overlay').at(-1);
  assert.ok(m.payload.bitmap); assert.equal(m.payload.anchor, 'bottom-right'); assert.equal(m.payload.blend, 'soft-light'); assert.equal(m.payload.enabled, true);
  await fx.setEnabled('overlay', false);
  m = w.log.filter(x => x.type === 'overlay').at(-1);
  assert.equal(m.payload.enabled, false); assert.equal(m.payload.bitmap, undefined, 'toggle does not re-send the logo');
  await assert.rejects(fx.setEnabled('grade', true), RangeError);
  await assert.rejects(fx.setOverlay({anchor: 'middle'}), RangeError);
  assert.ok(events.some(e => e.type === 'overlayerror'));
  assert.ok(cap.got.some(e => e.level === 'error' && /^Overlay: .*continues without the logo/.test(e.message)));
  FakeWorker.last.onmessage({data: {compositeMs: 2, advanced: true, overlay: {enabled: true, blend: 'soft-light', width: 77, height: 38, encodeMs: 0.1}}});
  assert.deepEqual(fx.getStats().overlay, {enabled: true, blend: 'soft-light', width: 77, height: 38, encodeMs: 0.1, gpuMs: null});
  await fx.setEnabled('overlay', true);
  const done = fx.setModel('modnet'); await tick(); await tick(); await tick();
  const nw = FakeWorker.last;
  assert.ok(nw.log.some(x => x.type === 'overlay' && x.payload.bitmap && x.payload.enabled), 'the new model worker gets the logo');
  firstFrameFrom(nw); await done;
  await fx.clearOverlay();
  assert.deepEqual(nw.log.filter(x => x.type === 'overlay').at(-1).payload, {clear: true});
  fx.stop(); cap.done();
});

test('getStats().delay: capture -> output age per composited frame, from captureTime when present, else the frame-callback time (labelled)', async () => {
  const {fx} = await make();
  assert.equal(fx.getStats().delay.n, 0); assert.equal(fx.getStats().delay.last, null);
  const settle = () => new Promise(r => setTimeout(r, 20));
  fakeSize.cb(performance.now(), {presentedFrames: 1, captureTime: performance.now() - 40}); await settle();
  FakeWorker.last.onmessage({data: {compositeMs: 3, advanced: true}});
  let d = fx.getStats().delay;
  assert.equal(d.basis, 'captureTime'); assert.equal(d.n, 1); assert.ok(d.last >= 40 && d.last < 400, `delay ${d.last}`);
  FakeWorker.last.onmessage({data: {compositeMs: 3, advanced: false}});
  assert.equal(fx.getStats().delay.n, 1, 'a re-draw that does not advance the output is not a new output frame');
  fakeSize.cb(performance.now(), {presentedFrames: 2}); await settle();                 // browser gives no captureTime
  FakeWorker.last.onmessage({data: {compositeMs: 3, advanced: true}});
  d = fx.getStats().delay; assert.equal(d.basis, 'frame-callback'); assert.equal(d.n, 2); assert.ok(d.last >= 0 && d.last < 400);
  fx.stop();
});

test('create returns a live track in passthrough, then ready after the first composited frame', async () => {
  const events = [];
  fakeCanvas.made.length = 0;
  const {fx} = await make({onEvent: e => events.push(e)});
  assert.equal(fx.status, 'passthrough');
  assert.equal(fx.track.kind, 'video');
  assert.equal(fx.running, true);
  const out = fakeCanvas.made[0];
  fakeSize.cb?.(performance.now(), {presentedFrames: 1});
  assert.ok(out.draws.length >= 1, 'the live camera is drawn on the output canvas while the model loads');
  let settled = false;
  fx.ready.then(() => { settled = true; });
  await new Promise(r => setTimeout(r, 0));
  assert.equal(settled, false);
  FakeWorker.last.onmessage({data: {mask: 4}});
  FakeWorker.last.onmessage({data: {compositeMs: 6, advanced: true}});
  await fx.ready;
  assert.equal(fx.status, 'ready');
  assert.ok(events.some(e => e.type === 'status' && e.status === 'passthrough'));
  assert.ok(events.some(e => e.type === 'status' && e.status === 'ready'));
  const stats = fx.getStats();
  assert.equal(stats.status, 'ready');
  assert.equal(stats.modelId, 'mediapipe-landscape');
  assert.ok(stats.fps >= 1);
  assert.equal(stats.modelFps, 1);
  assert.equal(stats.modelMs, 4);
  assert.equal(stats.compositeMs, 6);
  assert.equal(stats.compositeMsMean, 6);
  assert.equal(stats.outputFrames, 1);
  fx.stop();
});

test('a camera frame during model load does not block frames after the model is ready', async () => {
  FakeWorker.holdInit = true;
  FakeWorker.heldInit = null;
  try {
    const {fx} = await make();
    fakeSize.cb(performance.now(), {presentedFrames: 1});
    await tick();
    assert.equal(FakeWorker.last.log.some(m => m.type === 'frame'), false, 'no frame is sent before init finishes');
    FakeWorker.heldInit();
    await tick(30);
    fakeSize.cb(performance.now(), {presentedFrames: 2});
    await tick(30);
    assert.ok(FakeWorker.last.log.some(m => m.type === 'frame'), 'frames resume after the model is ready');
    fx.stop();
  } finally {
    FakeWorker.holdInit = false;
    FakeWorker.heldInit = null;
  }
});

test('a failed segmenter start keeps the passthrough track and rejects ready', async () => {
  FakeWorker.failNextInit = true;
  const events = [];
  const {fx} = await make({onEvent: e => events.push(e)});
  await assert.rejects(fx.ready, /failed to load/);
  assert.equal(fx.status, 'error');
  assert.equal(fx.running, true);
  assert.equal(fx.track.stopped.value, false);
  assert.ok(events.some(e => e.type === 'error' && e.phase === 'init'));
  fx.stop();
});

test('setBackground({harmonize}) reaches the worker, and setHarmonize sticks for the next background', async () => {
  const {fx} = await make();
  const w = FakeWorker.last;
  await fx.setBackground({mode: 'colour', colour: '#447a76', harmonize: true});
  assert.equal(w.log.at(-1).type, 'background');
  assert.equal(w.log.at(-1).payload.harmonize, true);
  await fx.setHarmonize(false);
  assert.deepEqual(w.log.at(-1).payload, {enabled: false});
  await fx.setBackground({mode: 'blur', blur: 'high'});
  assert.equal(w.log.at(-1).payload.harmonize, false);
  fx.stop();
});

test('fx.info.ratio is the RVM auto scale, and null for a fixed-size model', async () => {
  const {rvmScale} = await import('../fx-inference/models.mjs');
  const rvm = await make({model: 'rvm', shaderF16: true});
  await tick();
  assert.equal(rvm.fx.info.ratio, rvmScale(640, 360, 'auto'));
  rvm.fx.stop();
  const other = await make();
  await tick();
  assert.equal(other.fx.info.ratio, null);
  other.fx.stop();
});

test('preload warms the model before any camera element, and the first frame does not load again', async () => {
  const videos = [];
  const orig = doc.createElement;
  doc.createElement = function (tag) {
    const el = orig.call(this, tag);
    if (tag === 'video') videos.push(el);
    return el;
  };
  try {
    const before = FakeWorker.all.length;
    const pre = await preloadVideoEffects({model: 'mediapipe-landscape', width: 640, height: 360});
    assert.equal(videos.length, 0, 'preload does not open a camera element');
    assert.equal(FakeWorker.all.length, before + 1);
    const worker = FakeWorker.last;
    const prepared = worker.log.filter(m => m.type === 'prepare');
    assert.equal(prepared.length, 1);
    assert.deepEqual(prepared[0].payload.size, {width: 640, height: 360});
    assert.equal(prepared[0].payload.model, 'mediapipe-landscape');
    assert.equal(prepared[0].payload.ratio, 'auto');
    assert.equal(worker.log.some(m => m.type === 'init' || m.type === 'frame'), false);
    assert.equal(pre.modelId, 'mediapipe-landscape');
    assert.equal(pre.width, 640);
    assert.equal(pre.height, 360);
    assert.equal(pre.ratio, null);
    const {fx} = await make({preloaded: pre});
    await tick(30);
    assert.equal(FakeWorker.last, worker, 'createVideoEffects reuses the preloaded worker');
    assert.equal(worker.log.filter(m => m.type === 'prepare').length, 1);
    assert.equal(worker.log.filter(m => m.type === 'init').length, 1);
    fakeSize.cb(performance.now(), {presentedFrames: 1});
    await tick(30);
    assert.equal(worker.log.filter(m => m.type === 'frame').length, 1);
    assert.equal(worker.log.filter(m => m.type === 'prepare').length, 1, 'the first frame does not load the model');
    fx.stop();
    assert.equal(worker.terminated, true);
  } finally {
    doc.createElement = orig;
  }
});

test('a preload handle is used once, and a different model is refused before it is claimed', async () => {
  const pre = await preloadVideoEffects({model: 'mediapipe-landscape', width: 640, height: 360});
  await assert.rejects(make({preloaded: pre, model: 'modnet'}), /preloaded model is mediapipe-landscape/);
  const {fx} = await make({preloaded: pre});
  await assert.rejects(make({preloaded: pre}), /already used/);
  fx.stop();
  const gone = await preloadVideoEffects({model: 'rvm', width: 640, height: 360, shaderF16: true});
  gone.dispose();
  await assert.rejects(make({preloaded: gone, model: 'rvm', shaderF16: true}), /disposed/);
  await assert.rejects(preloadVideoEffects({model: 'rvm'}), /width and height/);
});

test('stop sends release before terminate when the worker keeps a VideoFrame', async () => {
  const original = FakeWorker.prototype.postMessage;
  FakeWorker.prototype.postMessage = function (msg) {
    workerLog.push(msg); this.log.push(msg);
    const reply = msg.type === 'init'
      ? {ops: 86, ratio: undefined, f16: false, cooperative: false, sharedDevice: true, videoFrames: true, runFrame: true}
      : {};
    queueMicrotask(() => this.onmessage?.({data: {id: msg.id, result: reply}}));
  };
  try {
    const {fx} = await make();
    await tick();
    const w = FakeWorker.last;
    const order = [];
    const origTerminate = w.terminate.bind(w);
    w.terminate = () => { order.push(...w.log.map(m => m.type)); origTerminate(); };
    fx.stop();
    assert.equal(w.terminated, undefined);
    await tick();
    assert.equal(w.terminated, true);
    assert.ok(order.includes('release'));
    assert.ok(w.log.some(m => m.type === 'release'));
  } finally {
    FakeWorker.prototype.postMessage = original;
  }
});

test('the stall watchdog reports the silent stage and recover restarts the worker', async () => {
  const events = [];
  const {fx} = await make({stallTimeoutMs: 40, onEvent: event => events.push(event)});
  await tick(30);
  assert.equal(fx.info.ops, 86);
  await tick(130);
  const stalls = events.filter(event => event.type === 'stall');
  assert.equal(stalls.length, 1, 'a stall is reported once until the stage moves again');
  assert.ok(stalls[0].elapsedMs >= 40);
  assert.ok(stalls[0].stage === 'inference' || stalls[0].stage === 'composite');
  assert.ok(stalls[0].stages.length >= 1);
  assert.ok(stalls[0].stages.every(stage => stage.elapsedMs >= 40 && (stage.stage === 'inference' || stage.stage === 'composite')));
  const before = FakeWorker.all.length;
  const info = await fx.recover();
  assert.equal(info.modelId, 'mediapipe-landscape');
  assert.ok(events.some(event => event.type === 'recover' && event.phase === 'ready'));
  assert.equal(FakeWorker.all.length, before + 1);
  assert.equal(FakeWorker.all.at(-2).terminated, true);
  assert.equal(fx.running, true);
  fx.stop();
});

test('a device-loss rebind does not report a stall, and the clocks restart after rebound', async () => {
  const events = [];
  const {fx} = await make({stallTimeoutMs: 40, onEvent: event => events.push(event)});
  await tick(30);
  assert.equal(fx.info.ops, 86);
  FakeWorker.last.onmessage({data: {device: 'lost', message: 'device lost'}});
  await tick(130);
  assert.equal(events.some(event => event.type === 'stall'), false, 'silence during rebind is not a stall');
  assert.ok(events.some(event => event.type === 'device' && event.phase === 'lost'));
  FakeWorker.last.onmessage({data: {device: 'rebound', message: 'rebound'}});
  assert.ok(events.some(event => event.type === 'device' && event.phase === 'rebound'));
  await tick(130);
  assert.equal(events.filter(event => event.type === 'stall').length, 1);
  fx.stop();
});

test('stallTimeoutMs 0 does not report a stall, and a negative timeout is refused', async () => {
  const events = [];
  const {fx} = await make({stallTimeoutMs: 0, onEvent: event => events.push(event)});
  await tick(80);
  assert.equal(events.some(event => event.type === 'stall'), false);
  fx.stop();
  await assert.rejects(make({stallTimeoutMs: -1}), /stallTimeoutMs/);
});
