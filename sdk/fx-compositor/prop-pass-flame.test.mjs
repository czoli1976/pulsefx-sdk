// PropPass sprite sheets and the flame (face props batch) against a recording WebGPU device: the frame index is written per
// encode, the sticker aspect is per cell, a flame prop draws through FlamePass after the props pass (copy + quad) placed from
// its sheet rectangle, and the sheet is drawn instead when the flame pipeline cannot be built.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

globalThis.GPUTextureUsage ??= {TEXTURE_BINDING: 4, COPY_DST: 2, RENDER_ATTACHMENT: 16, COPY_SRC: 1};
globalThis.GPUBufferUsage ??= {VERTEX: 32, INDEX: 16, UNIFORM: 64, COPY_DST: 8};
let failFlame = false;
globalThis.fetch = async url => (failFlame && String(url).includes('flame.wgsl') ? {ok: false, status: 404} : {ok: true, text: async () => readFileSync(new URL(url), 'utf8')});
const {PropPass} = await import('./prop-pass.mjs');
const {FLAME_GEOMETRY} = await import('./flame-pass.mjs');

function device() {
  const log = {pipelines: [], writes: [], passes: [], copies: 0};
  const d = {
    log,
    createShaderModule: ({code}) => ({code}),
    createRenderPipelineAsync: async desc => { log.pipelines.push(desc.label); return {label: desc.label, getBindGroupLayout: () => ({})}; },
    createSampler: () => ({}), createBindGroup: () => ({}),
    createTexture: desc => ({desc, width: desc.size[0], height: desc.size[1], createView: () => ({}), destroy() {}}),
    createBuffer: desc => ({size: desc.size, destroy() {}}),
    queue: {writeTexture() {}, writeBuffer: (buf, off, data) => log.writes.push({buf, off, data: Array.from(new Float32Array(data.buffer ?? data, data.byteOffset ?? 0, (data.byteLength ?? data.length * 4) / 4))}), copyExternalImageToTexture() {}},
  };
  d.encoder = () => ({copyTextureToTexture: () => log.copies++, beginRenderPass: desc => { const p = {label: desc.label, draws: []}; log.passes.push(p); return {setPipeline: pl => p.draws.push(pl.label), setBindGroup() {}, setVertexBuffer() {}, setIndexBuffer() {}, draw() {}, drawIndexed() {}, end() {}}; }});
  return d;
}
const target = {width: 1280, height: 720, createView: () => ({})};
const head = {tracked: true, frame: {anchors: {forehead: [640, 200], eyes: [640, 300], nose: [640, 360], chin: [640, 450]}, roll: 0, faceWidth: 300, eyeSpan: 180}};
const logo = {id: 'logo', anchor: 'forehead', offset: {x: 0, y: -0.85}, scale: 0.7, animation: {cols: 6, rows: 4, fps: 12}, bitmap: {width: 1008, height: 896}};
const flame = {id: 'flame', anchor: 'forehead', render: 'flame', offset: {x: 0, y: -0.78}, scale: 0.55, animation: {cols: 8, rows: 6, fps: 24}, bitmap: {width: 896, height: 1008}};
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('animated sticker: aspect per cell, cols/rows in the uniform, frame index advances per encode', async () => {
  const d = device(), pass = await PropPass.create(d, 'bgra8unorm', 1280, 720);
  pass.set(logo); pass.setHead(head);
  const placed = d.log.writes.filter(w => w.off === 0 && w.data.length === 12).at(-1).data;
  assert.ok(Math.abs(placed[3] / placed[2] - 224 / 168) < 1e-4, 'half sizes follow the 168x224 cell, not the 1008x896 sheet');
  assert.deepEqual(placed.slice(9, 11), [6, 4]);
  pass.encode(d.encoder(), target); await sleep(120); pass.encode(d.encoder(), target);
  const frames = d.log.writes.filter(w => w.off === 44).map(w => w.data[0]);
  assert.ok(frames.length === 2 && frames[1] >= 1 && frames[1] < 24, `frames ${frames}`);
  assert.equal(pass.encode(d.encoder(), target).flame, null, 'no flame props: flame stat null');
});

test('flame prop: shader pass after the props pass (one copy + one quad), placed from the sheet rectangle; state says shader', async () => {
  const d = device(), pass = await PropPass.create(d, 'bgra8unorm', 1280, 720);
  const st = await pass.set(flame);
  assert.equal(st.flame.render, 'shader'); assert.equal(st.props[0].drawnAs, 'shader');
  assert.ok(d.log.pipelines.includes('prop flame'));
  pass.set(logo);
  pass.setHead(head);
  const s = pass.encode(d.encoder(), target);
  assert.deepEqual(d.log.passes.map(p => p.label), ['fx-sdk props', 'prop flame'], 'stickers first, then the flame, both before the logo (compositor order)');
  assert.deepEqual(d.log.passes[0].draws, ['props sticker'], 'only the logo sticker: the flame sheet is not drawn when the shader is');
  assert.equal(d.log.copies, 1); assert.equal(s.drawCalls, 2); assert.equal(s.flame.drawn, true); assert.match(s.flame.quadPx, /^\d+x\d+$/);
  // placement: sheet rect width 0.55 fw = 165 px, cell 112x168 -> height 247.5; centre y = 200 - 0.78 x 300 = -34
  const place = pass.flamePlace(pass.props.get('flame'));
  const halfH = 165 / (112 / 168) / 2;
  assert.ok(Math.abs(place.h - 0.5624 * 2 * halfH) < 1e-6);
  assert.ok(Math.abs(place.by - (-34 + (0.975 - 0.5) * 2 * halfH)) < 1e-6); assert.equal(place.bx, 640);
  const [w, h] = s.flame.quadPx.split('x').map(Number);
  assert.ok(w <= Math.ceil(place.h * FLAME_GEOMETRY.QUAD_W) + 1 && h <= Math.ceil(place.h * FLAME_GEOMETRY.QUAD_H) + 1, 'quad clipped to the frame');
});

test('flame prop: if the shader cannot be built the sprite sheet is drawn instead and the error is reported', async () => {
  failFlame = true;
  try {
    const d = device(), pass = await PropPass.create(d, 'bgra8unorm', 1280, 720);
    const st = await pass.set(flame);
    assert.equal(st.flame.render, 'sheet'); assert.match(st.flame.error, /404/); assert.equal(st.props[0].drawnAs, 'sheet');
    pass.setHead(head);
    const s = pass.encode(d.encoder(), target);
    assert.equal(s.drawCalls, 1); assert.equal(d.log.copies, 0); assert.deepEqual(d.log.passes.map(p => p.label), ['fx-sdk props']);
    assert.equal(s.flame.render, 'sheet');
  } finally { failFlame = false; }
});

test('two flame props: the first uses the shader, the second its sheet (one FlamePass uniform per frame)', async () => {
  const d = device(), pass = await PropPass.create(d, 'bgra8unorm', 1280, 720);
  await pass.set(flame); await pass.set({...flame, id: 'flame2', offset: {x: 0.5, y: -0.78}});
  pass.setHead(head);
  const s = pass.encode(d.encoder(), target);
  assert.equal(d.log.copies, 1); assert.deepEqual(d.log.passes[0].draws, ['props sticker']); assert.equal(s.drawCalls, 2);
});
