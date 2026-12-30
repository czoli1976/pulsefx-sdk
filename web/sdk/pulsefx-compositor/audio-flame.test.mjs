// Audio flame batch (29 Nov 2026): audioReactive options, the level message, flame uniforms (level + gains, 112 bytes) and the
// sheet fallback (grows about its base, plays faster) against a recording WebGPU device. Level 0 must give the idle loop.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

globalThis.GPUTextureUsage ??= {TEXTURE_BINDING: 4, COPY_DST: 2, RENDER_ATTACHMENT: 16, COPY_SRC: 1};
globalThis.GPUBufferUsage ??= {VERTEX: 32, INDEX: 16, UNIFORM: 64, COPY_DST: 8};
let failFlame = false;
globalThis.fetch = async url => (failFlame && String(url).includes('flame.wgsl') ? {ok: false, status: 404} : {ok: true, text: async () => readFileSync(new URL(url), 'utf8')});
const {PropPass, reactiveSheetPlacement} = await import('./prop-pass.mjs');
const {flameAudioUniforms, FLAME_UNIFORM_BYTES} = await import('./flame-pass.mjs');
const {normaliseProp, reactiveLevel, packPropSpec, AUDIO_REACTIVE_DEFAULTS, stickerPlacement} = await import('./props.mjs');

function device() {
  const log = {writes: [], passes: []};
  const d = {
    log,
    createShaderModule: ({code}) => ({code}),
    createRenderPipelineAsync: async desc => ({label: desc.label, getBindGroupLayout: () => ({})}),
    createSampler: () => ({}), createBindGroup: () => ({}),
    createTexture: desc => ({desc, width: desc.size[0], height: desc.size[1], createView: () => ({}), destroy() {}}),
    createBuffer: desc => ({size: desc.size, destroy() {}}),
    queue: {writeTexture() {}, writeBuffer: (buf, off, data) => log.writes.push({buf, off, data: Array.from(new Float32Array(data.buffer ?? data, data.byteOffset ?? 0, (data.byteLength ?? data.length * 4) / 4))}), copyExternalImageToTexture() {}},
  };
  d.encoder = () => ({copyTextureToTexture() {}, beginRenderPass: desc => { const p = {label: desc.label}; log.passes.push(p); return {setPipeline() {}, setBindGroup() {}, setVertexBuffer() {}, setIndexBuffer() {}, draw() {}, drawIndexed() {}, end() {}}; }});
  return d;
}
const target = {width: 1280, height: 720, createView: () => ({})};
const head = {tracked: true, frame: {anchors: {forehead: [640, 300], eyes: [640, 380], nose: [640, 420], chin: [640, 500]}, roll: 0, faceWidth: 300, eyeSpan: 180}};
const flame = (ar) => ({id: 'flame', anchor: 'forehead', render: 'flame', offset: {x: 0, y: -1.08}, scale: 1.1, animation: {cols: 8, rows: 6, fps: 24}, bitmap: {width: 896, height: 1008}, ...(ar !== undefined ? {audioReactive: ar} : {})});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const flameWrites = d => d.log.writes.filter(w => w.data.length === FLAME_UNIFORM_BYTES / 4);

test('audioReactive options: shorthand, defaults, ranges, flame only; reactiveLevel applies sensitivity and the switch', () => {
  const p = normaliseProp({id: 'f', render: 'flame', audioReactive: true});
  assert.equal(p.audioReactive.enabled, true); assert.equal(p.audioReactive.height, AUDIO_REACTIVE_DEFAULTS.height);
  assert.equal(normaliseProp({id: 'f', render: 'flame'}).audioReactive, null);
  const patched = normaliseProp({audioReactive: {sensitivity: 2}}, p);
  assert.equal(patched.audioReactive.sensitivity, 2); assert.equal(patched.audioReactive.enabled, true, 'patches keep the rest');
  assert.throws(() => normaliseProp({id: 's', audioReactive: true}), /render 'flame'/);
  assert.throws(() => normaliseProp({id: 'f', render: 'flame', audioReactive: {sensitivity: -1}}), RangeError);
  assert.throws(() => normaliseProp({id: 'f', render: 'flame', audioReactive: {floorDb: -10, ceilDb: -20}}), RangeError);
  assert.equal(reactiveLevel(p.audioReactive, 0.4), 0.4); assert.equal(reactiveLevel(patched.audioReactive, 0.8), 1);
  assert.equal(reactiveLevel({...p.audioReactive, enabled: false}, 0.9), 0); assert.equal(reactiveLevel(null, 0.9), 0);
});

test('pack v1.3.0: the flame entry carries audioReactive (off by default) and packPropSpec passes only the known keys', () => {
  const pack = JSON.parse(readFileSync(new URL('../public/props/packs/neon-abstract/props.json', import.meta.url), 'utf8'));
  assert.equal(pack.version, '1.3.0');
  const entry = pack.props.find(p => p.id === 'flame'), spec = packPropSpec(entry, '/p/');
  assert.equal(spec.audioReactive.enabled, false);
  assert.deepEqual(Object.keys(spec.audioReactive).sort(), Object.keys(AUDIO_REACTIVE_DEFAULTS).sort());
  assert.equal(normaliseProp({...spec, audioReactive: {...spec.audioReactive, enabled: true}}).audioReactive.releaseMs, 350);
});

test('flame.wgsl: level + 4 gains after uv_scale (112-byte struct); every audio term is 1 + gain x level', () => {
  const s = readFileSync(new URL('./shaders/flame.wgsl', import.meta.url), 'utf8');
  assert.match(s, /uv_scale: vec2f,[^\n]*\n\s*level: f32,[\s\S]*g_height: f32,[\s\S]*g_bright: f32,[\s\S]*g_core: f32,[\s\S]*g_embers: f32,\s*\/\/[^\n]*\n\};/);
  for (const g of ['g_height', 'g_bright', 'g_core', 'g_embers']) assert.match(s, new RegExp(`1\\.0 \\+ (0\\.5 \\* )?fl\\.${g} \\* L`));
  assert.equal(FLAME_UNIFORM_BYTES, 112);
  assert.deepEqual(flameAudioUniforms(0, AUDIO_REACTIVE_DEFAULTS), [0, 0, 0, 0, 0], 'level 0: all gains 0 -> the idle loop');
  assert.deepEqual(flameAudioUniforms(2, {height: 0.45, brightness: 0.5, core: 0.8, embers: 1}), [1, 0.45, 0.5, 0.8, 1], 'clamped to 1');
});

test('level message: set({level}) with no id stores the level only; the shader flame gets it when audioReactive is on', async () => {
  const d = device(), pass = await PropPass.create(d, 'bgra8unorm', 1280, 720);
  assert.deepEqual(pass.set({level: 0.6}), {level: 0.6}); assert.equal(pass.props.size, 0);
  assert.deepEqual(pass.set({level: 7}), {level: 1}); pass.set({level: 0.6});
  await pass.set(flame(false)); pass.setHead(head);
  let s = pass.encode(d.encoder(), target);
  assert.deepEqual(flameWrites(d).at(-1).data.slice(20, 25), [0, 0, 0, 0, 0], 'audioReactive off: idle loop');
  assert.equal(s.flame.audio, false); assert.equal(s.flame.level, 0);
  await pass.set({id: 'flame', audioReactive: {enabled: true, sensitivity: 1.5}});
  s = pass.encode(d.encoder(), target);
  const u = flameWrites(d).at(-1).data.slice(20, 25);
  assert.ok(Math.abs(u[0] - 0.9) < 1e-6 && Math.abs(u[1] - 0.45) < 1e-6 && Math.abs(u[4] - 1) < 1e-6, `uniforms ${u}`);
  assert.equal(s.flame.audio, true); assert.equal(s.flame.level, 0.9); assert.equal(s.flame.audioLevel, 0.6);
  pass.set({level: 0}); pass.encode(d.encoder(), target);
  assert.deepEqual(flameWrites(d).at(-1).data.slice(20, 25), [0, 0, 0, 0, 0], 'level back to 0: idle loop again');
});

test('sheet fallback (flame.wgsl 404): grows about the flame base and plays faster with the level; level 0 = normal sheet', async () => {
  failFlame = true;
  try {
    const d = device(), pass = await PropPass.create(d, 'bgra8unorm', 1280, 720);
    const st = await pass.set(flame({enabled: true})); assert.equal(st.flame.render, 'sheet');
    pass.setHead(head);
    const e = pass.props.get('flame'), base = stickerPlacement(e.opts, head.frame, e.aspect);
    const big = reactiveSheetPlacement(e.opts, head.frame, e.aspect, 1);
    assert.ok(Math.abs(big.halfH / base.halfH - 1.35) < 1e-9 && Math.abs(big.halfW / base.halfW - 1.35) < 1e-9);
    const baseY = p => p.cy + (e.opts.flame.baseAt - 0.5) * 2 * p.halfH;
    assert.ok(Math.abs(baseY(big) - baseY(base)) < 1e-6, 'the flame base stays put');
    assert.deepEqual(reactiveSheetPlacement(e.opts, head.frame, e.aspect, 0), {...base, scale: 1});
    // playback: same wall time, level 1 advances the sheet clock about twice as far as level 0 (sheetRate 1)
    const clock = async level => { pass.set({level}); e.sheetLast = undefined; e.sheetClock = 0; pass.encode(d.encoder(), target); await sleep(150); pass.encode(d.encoder(), target); return e.sheetClock; };
    const c0 = await clock(0), c1 = await clock(1);
    assert.ok(c1 / c0 > 1.7 && c1 / c0 < 2.3, `sheet clock ${c0} vs ${c1}`);
    const w = d.log.writes.filter(x => x.off === 0 && x.data.length === 12).at(-1).data;
    assert.ok(Math.abs(w[3] - big.halfH) < 1e-3, 'uniform carries the grown rectangle');
    const s = pass.encode(d.encoder(), target);
    assert.equal(s.flame.render, 'sheet'); assert.equal(s.flame.level, 1);
  } finally { failFlame = false; }
});

test('video-effects wiring: followAudioLevel / setPropLevel send the level on the existing props message (worker.js unchanged)', () => {
  const ve = readFileSync(new URL('../pulsefx-video/video-effects.mjs', import.meta.url), 'utf8');
  assert.match(ve, /followAudioLevel\(track, opts = \{\}\)/); assert.match(ve, /setPropLevel\(level\)/);
  assert.match(ve, /propsRequest\(p, \{op: 'set', prop: \{level\}\}\)/);
  assert.match(ve, /createAudioLevel\(track/);
  const worker = readFileSync(new URL('../pulsefx-video/worker.js', import.meta.url), 'utf8');
  assert.doesNotMatch(worker, /setLevel|audioLevel|op === 'level'|prop\.level/, 'no level handling added to PixelLab worker.js');
  const idx = readFileSync(new URL('../pulsefx-video/index.mjs', import.meta.url), 'utf8');
  assert.match(idx, /AUDIO_REACTIVE_DEFAULTS/); assert.match(idx, /createAudioLevel/);
});
