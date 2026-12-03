// Wig sway (3 Dec 2026): fur tips lag a head turn, then settle. The scalp shell does not move.
// Thresholds are the design's own numbers (SWAY_DEFAULTS), not camera measurements.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {normaliseProp, normaliseSway, SWAY_DEFAULTS, swayStep, swayOffset} from './props.mjs';
import {parseGlb} from './glb.mjs';

const yaw = deg => {
  const th = deg * Math.PI / 180, c = Math.cos(th), s = Math.sin(th);
  return [c, 0, s, 0, 1, 0, -s, 0, c];   // row-major, +Y
};
const degOf = s => Math.hypot(...s.angle) * 180 / Math.PI;
const sw = normaliseSway({});

test('clown wig sways by default; other props do not; null / false turns it off', () => {
  const w = normaliseProp({id: 'clown-wig'});
  assert.equal(w.sway.enabled, true);
  assert.equal(w.sway.strength, SWAY_DEFAULTS.strength);
  assert.equal(w.sway.maxDeg, SWAY_DEFAULTS.maxDeg);
  assert.equal(normaliseProp({id: 'clown-wig', sway: {strength: 0.4}}).sway.strength, 0.4);
  assert.equal(normaliseProp({id: 'clown-wig', sway: null}).sway, null);
  assert.equal(normaliseProp({id: 'clown-wig', sway: false}).sway, null);
  assert.equal(normaliseProp({id: 'clown-nose'}).sway, null);
  assert.equal(normaliseProp({id: 'crown'}).sway, null);
  assert.throws(() => normaliseProp({id: 'crown', sway: {}}), /render 'fur'/);
  assert.throws(() => normaliseSway({maxDeg: 90}), /maxDeg/);
  assert.throws(() => normaliseSway({strength: -1}), /strength/);
});

test('swayStep: a yaw lags the opposite way, stays inside maxDeg, and settles back to rest', () => {
  let s = swayStep(null, yaw(0), 0, sw);
  assert.equal(degOf(s), 0, 'starts at rest');
  // 15 degrees in one frame: the hair does not take the whole turn
  s = swayStep(s, yaw(15), 1 / 30, sw);
  assert.ok(s.angle[1] < -8 * Math.PI / 180, `lags opposite the yaw (${(s.angle[1] * 180 / Math.PI).toFixed(2)} deg)`);
  assert.ok(degOf(s) <= sw.maxDeg + 1e-6, `clamped (${degOf(s).toFixed(2)} deg)`);
  const held = yaw(15);
  for (let i = 0; i < 60; i++) s = swayStep(s, held, 1 / 30, sw);   // 2 s, head still
  assert.ok(degOf(s) < 0.5, `settles (${degOf(s).toFixed(3)} deg after 2 s)`);
  s = swayStep(s, yaw(40), 0.5, sw);
  assert.equal(degOf(s), 0, 'a gap over 0.25 s resets to rest');
});

test('swayStep ignores still-head pose noise under the deadzone', () => {
  let s = swayStep(null, yaw(0), 1 / 30, sw), pose = 0, worst = 0;
  for (let i = 0; i < 90; i++) {
    pose += i % 2 ? 0.03 : -0.03;   // ±0.03 deg/frame, under deadzoneDeg 0.08
    s = swayStep(s, yaw(pose), 1 / 30, sw);
    worst = Math.max(worst, degOf(s));
  }
  assert.equal(worst, 0, `noise produced ${worst} deg of sway`);
});

test('swayOffset keeps the scalp put and moves the tips with the lag', () => {
  const angle = [0, -12 * Math.PI / 180, 0];
  const pos = [0.15, -0.02, -0.03], nrm = [0.01, 0.02, 0.005];
  assert.deepEqual(swayOffset(pos, nrm, 0, angle), [0, 0, 0], 'root shell does not move');
  const tip = swayOffset(pos, nrm, 1, angle), mid = swayOffset(pos, nrm, 0.5, angle);
  assert.ok(Math.abs(mid[0] - tip[0] / 2) < 1e-9 && Math.abs(mid[2] - tip[2] / 2) < 1e-9, 'linear in shell height');
  const cm = Math.hypot(...tip) * 100;
  assert.ok(cm > 1 && cm < 6, `a 12 deg lag moves this side point ${cm.toFixed(2)} cm`);
  // the real wig: the widest base vertex's tip moves, its root does not
  const g = parseGlb(readFileSync(new URL('../public/props/clown/clown-wig.glb', import.meta.url)));
  const v = g.parts[0].vertices;
  let best = 0, at = 0;
  for (let i = 0; i < v.length; i += 8) {
    const r = v[i] * v[i] + v[i + 1] * v[i + 1] + v[i + 2] * v[i + 2];
    if (r > best) { best = r; at = i; }
  }
  const p = [v[at], v[at + 1], v[at + 2]], n = [v[at + 3], v[at + 4], v[at + 5]];
  assert.deepEqual(swayOffset(p, n, 0, angle), [0, 0, 0]);
  const moved = Math.hypot(...swayOffset(p, n, 1, angle)) * 100;
  assert.ok(moved > 1.5 && moved < 8, `widest wig tip (${(Math.sqrt(best) * 100).toFixed(1)} cm from the anchor) moves ${moved.toFixed(2)} cm at 12 deg`);
});

test('fur shader applies the same offset, weighted to zero on the root shell', () => {
  const code = readFileSync(new URL('./shaders/prop-fur.wgsl', import.meta.url), 'utf8');
  assert.match(code, /let w = h;\s*p \+= cross\(fur\.c\.xyz, v\.pos\) \* w \+ cross\(fur\.c\.xyz, v\.nrm\) \* w;/);
});

test('swayStep is a small CPU step', () => {
  let s = swayStep(null, yaw(0), 0, sw);
  const t0 = performance.now();
  for (let i = 0; i < 1000; i++) s = swayStep(s, yaw((i % 40) * 0.4), 1 / 30, sw);
  const ms = (performance.now() - t0) / 1000;
  assert.ok(ms < 0.5, `${ms.toFixed(4)} ms per step (Node)`);
  assert.ok(degOf(s) <= sw.maxDeg + 1e-6);
});

test('PropPass: the wig still draws as fur behind the person, and a head turn shows up as sway', async () => {
  globalThis.GPUTextureUsage ??= {TEXTURE_BINDING: 4, COPY_DST: 2, RENDER_ATTACHMENT: 16, COPY_SRC: 1};
  globalThis.GPUBufferUsage ??= {VERTEX: 32, INDEX: 16, UNIFORM: 64, COPY_DST: 8};
  globalThis.fetch = async url => ({ok: true, text: async () => readFileSync(new URL(url), 'utf8')});
  const {PropPass} = await import('./prop-pass.mjs');
  const {parseObj} = await import('../fx-inference/face-track.mjs');
  const canonical = parseObj(readFileSync(new URL('../../prototype/weights/face/canonical_face_model.obj', import.meta.url), 'utf8'));
  const draws = [];
  const d = {
    createShaderModule: ({code}) => ({code}),
    createRenderPipelineAsync: async desc => ({label: desc.label, getBindGroupLayout: () => ({})}),
    createSampler: () => ({}), createBindGroup: () => ({}),
    createTexture: desc => ({desc, createView: () => ({}), destroy() {}}),
    createBuffer: desc => ({size: desc.size, destroy() {}}),
    queue: {writeTexture() {}, writeBuffer(buf, off, data) { buf.written = Float32Array.from(data); }, copyExternalImageToTexture() {}},
  };
  const pass = await PropPass.create(d, 'bgra8unorm', 1280, 720, canonical);
  pass.set({id: 'clown-wig', glb: readFileSync(new URL('../public/props/clown/clown-wig.glb', import.meta.url))});
  assert.equal(pass.props.get('clown-wig').furUniform, undefined, 'uniform appears once the head is placed');
  const head = (deg) => {
    const th = deg * Math.PI / 180, c = Math.cos(th), s = Math.sin(th);
    // frontal pose (canonical y up -> camera y down) times a model-space yaw: R = diag(1,-1,-1) * yaw
    const R = [c, 0, s, 0, -1, 0, s, 0, -c];
    return {tracked: true, frame: {anchors: {forehead: [640, 200], eyes: [640, 300], nose: [640, 360], chin: [640, 450]}, roll: 0, faceWidth: 300, eyeSpan: 180},
      pose: {R, t: [0, 0, 60]}, camera: {focal: 1280, cx: 640, cy: 360}};
  };
  const enc = () => ({beginRenderPass: () => { const p = []; draws.push(p); return {setPipeline: pl => p.push(pl.label), setBindGroup() {}, setVertexBuffer() {}, setIndexBuffer() {}, draw() {}, drawIndexed() {}, end() {}}; }});
  pass.setHead(head(0));
  assert.equal(pass.props.get('clown-wig').furUniform.size, 48);
  let r = pass.encode(enc(), {createView: () => ({})});
  assert.deepEqual(r.sways, [{id: 'clown-wig', deg: 0}]);
  assert.ok(r.fur.shells >= 2 && r.fur.triangles === r.fur.baseTriangles * r.fur.shells, 'fur shells still instanced');
  assert.equal(r.behind.mask, false);
  assert.ok(draws[0].includes('props fur') && draws[0].includes('props face occluder'));
  await new Promise(res => setTimeout(res, 40));
  pass.setHead(head(20));
  r = pass.encode(enc(), {createView: () => ({})});
  assert.ok(r.sways[0].deg > 5, `wig lags a 20 deg turn (${r.sways[0].deg} deg)`);
  const u = pass.props.get('clown-wig').furUniform.written;
  assert.ok(Math.hypot(u[8], u[9], u[10]) > 0.05, 'lag rotation is in the fur uniform');
  pass.set({id: 'clown-wig', sway: null});
  await new Promise(res => setTimeout(res, 40));
  pass.setHead(head(40));
  r = pass.encode(enc(), {createView: () => ({})});
  assert.equal(r.sways, null, 'sway: null keeps the wig rigid');
  assert.ok(draws.at(-1).includes('props fur'), 'fur draw remains');
});
