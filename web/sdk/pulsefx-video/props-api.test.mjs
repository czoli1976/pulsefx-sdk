// Props API plumbing (video-effects.mjs): setProp / clearProp / setEnabled('props'), the face worker hand-off, the
// head mapping into output pixels, stats, errors and the carry-over on setModel. Fake DOM, fake workers, no GPU.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const fakeSize = {w: 1280, h: 720};
const doc = {
  hidden: false, addEventListener() {}, removeEventListener() {},
  createElement(tag) {
    if (tag === 'video') return {muted: false, playsInline: false, autoplay: false, srcObject: null, style: {}, videoWidth: fakeSize.w, videoHeight: fakeSize.h, play: async () => {}, requestVideoFrameCallback: fn => { fakeSize.cb = fn; return 7; }, cancelVideoFrameCallback() {}, setAttribute() {}, remove() {}};
    return {width: 0, height: 0, transferControlToOffscreen: () => ({}), getContext: () => ({drawImage() {}}), captureStream: () => ({getVideoTracks: () => [{kind: 'video', stop() {}}]})};
  },
};
const HEAD = {tracked: true, presence: 0.99, detectorRan: true, rmsPx: 1.2, frame: {anchors: {forehead: [320, 100], eyes: [320, 150], nose: [320, 190], chin: [320, 240]}, roll: 0.1, eyeSpan: 80, faceWidth: 140},
  pose: {R: [1, 0, 0, 0, -1, 0, 0, 0, -1], t: [0, 0, 60]}, camera: {focal: 640, cx: 320, cy: 180}, width: 640, height: 360, timings: {detMs: 5, prepMs: 2, lmMs: 30, pnpMs: 0.2, totalMs: 38}};
class FakeWorker {
  constructor(url) { this.face = String(url).includes('face-worker.js'); this.log = []; (this.face ? FakeWorker.faces : FakeWorker.gpus).push(this); }
  postMessage(msg) {
    this.log.push(msg);
    let reply = {};
    if (this.face && msg.type === 'init') reply = {loadMs: 12, canonical: {vertices: new Float32Array(468 * 3), triangles: new Uint16Array(898 * 3)}};
    else if (this.face && msg.type === 'track') reply = FakeWorker.nextHead ?? HEAD;
    else if (msg.type === 'init') reply = {ops: 86, f16: false, cooperative: false, sharedDevice: true};
    else if (msg.type === 'props') reply = {enabled: true, props: []};
    queueMicrotask(() => this.onmessage?.({data: {id: msg.id, result: reply}}));
  }
  terminate() { this.terminated = true; }
}
FakeWorker.faces = []; FakeWorker.gpus = [];
const bitmaps = [];
Object.assign(globalThis, {
  document: doc, Worker: FakeWorker, MediaStream: class { constructor(t) { this.tracks = t; } },
  HTMLCanvasElement: {prototype: {transferControlToOffscreen() {}}}, HTMLVideoElement: {prototype: {requestVideoFrameCallback() {}}},
  createImageBitmap: async (src, opts) => { const b = {width: opts?.resizeWidth ?? src?.width ?? 1280, height: opts?.resizeHeight ?? src?.height ?? 720, opts, close() { this.closed = true; }}; bitmaps.push(b); return b; },
});
Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {gpu: {}}});
const glbBytes = readFileSync(new URL('../public/props/crown.glb', import.meta.url));
globalThis.fetch = async url => (String(url).endsWith('.glb') ? {ok: true, arrayBuffer: async () => glbBytes.buffer.slice(glbBytes.byteOffset, glbBytes.byteOffset + glbBytes.byteLength)} : {ok: false, status: 404});

const {createVideoEffects, PASSES, PROPS, FACE_ASSETS, FACE_LANDMARKERS} = await import('./video-effects.mjs');
const {addLogSink, removeLogSink, consoleSink} = await import('../pulsefx-core/logger.mjs');
const tick = (ms = 5) => new Promise(r => setTimeout(r, ms));
const frame = async () => { fakeSize.cb(0, {presentedFrames: (fakeSize.n = (fakeSize.n ?? 0) + 1)}); await tick(); };
const make = (extra = {}) => createVideoEffects({track: {kind: 'video', addEventListener() {}, removeEventListener() {}}, model: 'mediapipe-landscape', ...extra});
const quiet = () => { removeLogSink(consoleSink); const got = []; const off = addLogSink(e => got.push(e)); return {got, done: () => { off(); addLogSink(consoleSink); }}; };

test('PASSES has props; PROPS lists the built-ins; face assets default next to pulsefx-video', () => {
  assert.deepEqual([...PASSES], ['overlay', 'props']);
  assert.deepEqual(Object.keys(PROPS), ['party-hat', 'star-glasses', 'moustache', 'crown', 'glasses', 'clown-face', 'clown-nose', 'clown-wig',
    'angine-white-face', 'angine-white-hat', 'angine-white-nose', 'angine-white-braids', 'angine-white-braids-back', 'angine-black-hood', 'angine-black-nose']);
  assert.equal(PROPS.crown.type, 'mesh'); assert.equal(PROPS['party-hat'].type, 'sticker');
  assert.match(FACE_ASSETS.landmarkerUrl, /pulsefx-video\/models\/face\/face_landmarks\.nnef\.tgz$/);
});

test('setProp: sticker uploads once, patch re-sends options only, face worker starts and its head reaches the GPU worker in output pixels', async () => {
  const log = quiet();
  const events = [];
  const fx = await make({onEvent: e => events.push(e), face: {urls: {wasmUrl: '/pulsefx-video/pulsefx_video_face.wasm'}, options: {adaptive: false}}});   // fixed every-2nd-frame pacing
  const gpu = FakeWorker.gpus.at(-1);
  const opts = await fx.setProp({id: 'party-hat', bitmap: {width: 256, height: 320, close() {}}});
  assert.equal(opts.anchor, 'forehead'); assert.equal(opts.scale, 0.75, 'built-in defaults fill the options');
  const sets = () => gpu.log.filter(x => x.type === 'props' && x.payload.op === 'set');
  let m = sets().at(-1);
  assert.ok(m.payload.prop.bitmap, 'first set sends the bitmap'); assert.equal(m.payload.prop.id, 'party-hat');
  await fx.setProp({id: 'party-hat', scale: 1.2});
  m = sets().at(-1);
  assert.equal(m.payload.prop.bitmap, undefined, 'a patch does not re-send the sticker'); assert.equal(m.payload.prop.scale, 1.2);
  const face = FakeWorker.faces.at(-1);
  assert.ok(face, 'the face worker was created');
  await tick();
  const init = face.log.find(x => x.type === 'init');
  assert.match(init.payload.landmarkerUrl, /face_landmark_192\.nnef\.tgz$/, 'default landmarker: fast, 192 px'); assert.equal(init.payload.options.landmarkerSize, 192);
  assert.equal(init.payload.wasmUrl, '/pulsefx-video/pulsefx_video_face.wasm'); assert.match(init.payload.detectorUrl, /blaze_face_short_range\.nnef\.tgz$/);
  assert.ok(gpu.log.some(x => x.type === 'props' && x.payload.canonical?.vertices?.length === 468 * 3), 'the canonical mesh goes to the GPU worker once ready');
  await frame(); await frame(); await frame(); await tick(20);
  const tracks = face.log.filter(x => x.type === 'track');
  assert.equal(tracks.length, 2, 'every 2nd camera frame (frames 1 and 3)');
  assert.deepEqual([tracks[0].payload.bitmap.width, tracks[0].payload.bitmap.height], [640, 360], 'downscaled to 640 wide before the transfer');
  const head = gpu.log.filter(x => x.type === 'propHead').at(-1).payload.head;
  // face image 640x360 -> video 1280x720 -> output 1280x720 (cover, no crop): x2
  assert.deepEqual(head.frame.anchors.forehead, [640, 200]); assert.equal(head.frame.faceWidth, 280); assert.equal(head.camera.focal, 1280);
  assert.ok(events.some(e => e.type === 'proptracking' && e.tracked === true));
  gpu.onmessage({data: {compositeMs: 2, advanced: true, props: {enabled: true, count: 1, drawCalls: 1, encodeMs: 0.05, tracked: true}}});
  const s = fx.getStats().props;
  assert.equal(s.drawCalls, 1); assert.equal(s.count, 1); assert.equal(s.gpuMs, null, 'no GPU timer: stays null, not invented');
  assert.equal(s.face.runs, 2); assert.equal(s.face.landmarkerMs, 30); assert.equal(s.face.detectorRuns, 2);
  fx.stop(); log.done();
  assert.ok(face.terminated, 'stop() terminates the face worker');
});

test("setEnabled('props') flips the flag without re-upload; disabled props stop face runs; clearProp clears one or all", async () => {
  const log = quiet();
  const fx = await make();
  const gpu = FakeWorker.gpus.at(-1);
  await fx.setProp({id: 'moustache', bitmap: {width: 400, height: 140, close() {}}});
  await tick();
  const face = FakeWorker.faces.at(-1);
  await fx.setEnabled('props', false);
  const m = gpu.log.filter(x => x.type === 'props').at(-1);
  assert.deepEqual([m.payload.op, m.payload.enabled], ['enabled', false]);
  const before = face.log.filter(x => x.type === 'track').length;
  await frame(); await frame(); await frame(); await tick(20);
  assert.equal(face.log.filter(x => x.type === 'track').length, before, 'no face runs while props are off');
  await fx.setEnabled('props', true);
  await fx.clearProp('moustache');
  assert.deepEqual(gpu.log.filter(x => x.type === 'props').at(-1).payload, {op: 'clear', id: 'moustache'});
  await fx.clearProp();
  assert.equal(gpu.log.filter(x => x.type === 'props').at(-1).payload.id, undefined);
  assert.deepEqual(fx.props, []);
  fx.stop(); log.done();
});

test('mesh props fetch the .glb once; bad options reject, log, emit properror and the video keeps running', async () => {
  const log = quiet();
  const events = [];
  const fx = await make({onEvent: e => events.push(e)});
  const gpu = FakeWorker.gpus.at(-1);
  await fx.setProp({id: 'crown'});
  const m = gpu.log.filter(x => x.type === 'props' && x.payload.op === 'set').at(-1);
  assert.ok(m.payload.prop.glb instanceof ArrayBuffer && m.payload.prop.glb.byteLength === glbBytes.byteLength); assert.equal(m.payload.prop.type, 'mesh');
  await assert.rejects(fx.setProp({id: 'crown', anchor: 'ear'}), RangeError);
  await assert.rejects(fx.setProp({id: 'party-hat', occludeByMask: 'behind'}), /3D \(mesh\) props only/);
  await assert.rejects(fx.setProp({id: 'custom-sticker'}), /needs bitmap, url or src/);
  await assert.rejects(fx.setEnabled('grade', true), RangeError);
  assert.equal(events.filter(e => e.type === 'properror').length, 3);
  assert.ok(log.got.some(e => e.level === 'error' && /^Props: .*continues without that prop/.test(e.message)));
  assert.equal(fx.running, true);
  fx.stop(); log.done();
});

test('setModel carries the props and the on/off flag into the new worker', async () => {
  const log = quiet();
  const fx = await make();
  await fx.setProp({id: 'star-glasses', bitmap: {width: 512, height: 200, close() {}}});
  await fx.setEnabled('props', false);
  const done = fx.setModel('modnet'); await tick(); await tick(); await tick();
  const nw = FakeWorker.gpus.at(-1);
  const props = nw.log.filter(x => x.type === 'props');
  assert.ok(props.some(x => x.payload.op === 'enabled' && x.payload.enabled === false));
  assert.ok(props.some(x => x.payload.op === 'set' && x.payload.prop.id === 'star-glasses' && x.payload.prop.bitmap), 'the sticker is re-sent to the new worker');
  nw.onmessage({data: {mask: 7}}); nw.onmessage({data: {compositeMs: 3, advanced: true}});
  await done;
  fx.stop(); log.done();
});

test('lost face: the head goes to the GPU worker as untracked and a proptracking event fires', async () => {
  const log = quiet();
  const events = [];
  const fx = await make({onEvent: e => events.push(e)});
  const gpu = FakeWorker.gpus.at(-1);
  await fx.setProp({id: 'party-hat', bitmap: {width: 10, height: 10, close() {}}});
  await tick();
  await frame(); await tick(20);
  FakeWorker.nextHead = {tracked: false, detectorRan: true, timings: {detMs: 5, totalMs: 6}};
  await frame(); await frame(); await tick(20);
  FakeWorker.nextHead = null;
  assert.deepEqual(gpu.log.filter(x => x.type === 'propHead').at(-1).payload.head, {tracked: false});
  assert.deepEqual(events.filter(e => e.type === 'proptracking').map(e => e.tracked), [true, false]);
  fx.stop(); log.done();
});

test('setFaceDebug: starts face tracking without a prop, asks the worker for landmarks, emits facedebug in output pixels, and null when switched off or lost', async () => {
  const log = quiet();
  const events = [];
  const lm = new Float32Array(478 * 3); for (let i = 0; i < 478; i++) { lm[i * 3] = 100 + i % 40; lm[i * 3 + 1] = 50 + Math.floor(i / 40); }
  FakeWorker.nextHead = {...HEAD, landmarks: lm, crop: {x: 60, y: 20, size: 160}};
  try {
    const fx = await make({onEvent: e => events.push(e), face: {urls: {wasmUrl: '/w.wasm'}}});
    const nFaces = FakeWorker.faces.length;
    fx.setFaceDebug(true);
    await tick();
    assert.equal(FakeWorker.faces.length, nFaces + 1, 'debug alone starts the tracker');
    const face = FakeWorker.faces.at(-1);
    await frame(); await frame(); await tick(20);
    const track = face.log.findLast(x => x.type === 'track');
    assert.equal(track.payload.debug, true, 'the worker is asked to keep the landmarks');
    const ev = events.findLast(e => e.type === 'facedebug');
    assert.ok(ev?.face, 'facedebug event');
    assert.equal(ev.face.landmarks.length, 478 * 2); assert.equal(ev.face.landmarks[0], 200); assert.equal(ev.face.landmarks[1], 100, 'x2: 640x360 face image -> 1280x720 output');
    assert.deepEqual(ev.face.crop, [120, 40, 320]);
    fx.setFaceDebug(false);
    assert.equal(events.findLast(e => e.type === 'facedebug').face, null);
    fx.stop();
  } finally { FakeWorker.nextHead = undefined; log.done(); }
});

test('landmarker choice: fast (192) by default, accurate (256) on request, switchable live, bad names rejected', async () => {
  const log = quiet();
  assert.deepEqual(Object.keys(FACE_LANDMARKERS), ['fast', 'accurate']);
  assert.deepEqual([FACE_LANDMARKERS.fast.size, FACE_LANDMARKERS.accurate.size], [192, 256]);
  await assert.rejects(make({face: {landmarker: 'turbo'}}), /face\.landmarker must be one of/);
  const events = [];
  const fx = await make({onEvent: e => events.push(e), face: {landmarker: 'accurate'}});
  await fx.setProp({id: 'moustache', bitmap: {width: 400, height: 140, close() {}}}); await tick();
  const first = FakeWorker.faces.at(-1);
  const init1 = first.log.find(x => x.type === 'init').payload;
  assert.match(init1.landmarkerUrl, /face_landmarks\.nnef\.tgz$/); assert.equal(init1.options.landmarkerSize, 256);
  assert.equal(fx.getStats().props.faceLandmarker, 'accurate'); assert.match(fx.getStats().props.faceModel, /landmarker-256-f32/);
  await assert.rejects(fx.setFaceModel('nope'), /unknown landmarker/);
  assert.equal(await fx.setFaceModel('accurate'), 'accurate'); assert.equal(FakeWorker.faces.at(-1), first, 'same model: nothing restarts');
  assert.equal(await fx.setFaceModel('fast'), 'fast'); await tick();
  assert.ok(first.terminated, 'the old face worker is terminated');
  const second = FakeWorker.faces.at(-1); assert.notEqual(second, first);
  const init2 = second.log.find(x => x.type === 'init').payload;
  assert.match(init2.landmarkerUrl, /face_landmark_192\.nnef\.tgz$/); assert.equal(init2.options.landmarkerSize, 192);
  assert.ok(events.some(e => e.type === 'facemodel' && e.model === 'fast'));
  assert.match(fx.getStats().props.faceModel, /landmarker-192-f32/);
  fx.stop(); log.done();
});

test('face.urls.landmarkerUrl and face.options.session override the variant (custom model)', async () => {
  const log = quiet();
  const fx = await make({face: {urls: {landmarkerUrl: '/custom/lm.onnx'}, options: {session: {landmarkerSize: 224, redetectEvery: 10}}}});
  await fx.setProp({id: 'moustache', bitmap: {width: 400, height: 140, close() {}}}); await tick();
  const init = FakeWorker.faces.at(-1).log.find(x => x.type === 'init').payload;
  assert.equal(init.landmarkerUrl, '/custom/lm.onnx'); assert.deepEqual(init.options, {landmarkerSize: 224, redetectEvery: 10});
  fx.stop(); log.done();
});

test('load-time pass: props set in parallel build the prop pass once, warmProps builds it disabled, the face tracker starts before the glb arrives', async () => {
  const log = quiet();
  const fx = await make();
  const gpu = FakeWorker.gpus.at(-1);
  await fx.warmProps();
  const pre = gpu.log.filter(x => x.type === 'props');
  assert.equal(pre.length, 1); assert.deepEqual([pre[0].payload.op, pre[0].payload.enabled], ['enabled', false], 'warm: built, disabled (the compositor keeps skipping unchanged frames)');
  await fx.warmProps();
  assert.equal(gpu.log.filter(x => x.type === 'props').length, 1, 'warm is idempotent');
  // fetch is held until we release it: the face worker must already exist by then
  let release; const held = new Promise(r => { release = r; });
  const realFetch = globalThis.fetch; let facesWhenFetched = null;
  globalThis.fetch = async url => { facesWhenFetched = FakeWorker.faces.length; await held; return realFetch(url); };
  const all = Promise.all([fx.setProp({id: 'crown'}), fx.setProp({id: 'glasses'}), fx.setProp({id: 'moustache', bitmap: {width: 400, height: 140, close() {}}})]);
  await tick(20);
  assert.ok(FakeWorker.faces.length >= 1 && facesWhenFetched !== null, 'face worker created while the asset is still downloading');
  release(); await all; globalThis.fetch = realFetch;
  const msgs = gpu.log.filter(x => x.type === 'props');
  assert.equal(msgs.filter(x => x.payload.op === 'set').length, 3);
  assert.deepEqual([msgs[1].payload.op, msgs[1].payload.enabled], ['enabled', true], 'the first real request flips the pass on');
  assert.equal(msgs.filter(x => x.payload.op === 'enabled').length, 2, 'init (false) then one flip (true): no duplicate builds');
  fx.stop(); log.done();
});
