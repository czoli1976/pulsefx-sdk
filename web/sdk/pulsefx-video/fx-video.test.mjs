import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, resolve} from 'node:path';
import {hasTopLevelAwait} from '../pulsefx-core/worker-shape.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const read = p => readFileSync(resolve(here, p), 'utf8');
const vendor = f => resolve(here, '../vendor/pixellab', f);

// --- the reuse rule: pulsefx-video/* is PixelLab's file; every change is recorded in pulsefx-video/adaptations/<file>.diff ---------
// The test recomputes `git diff --no-index -U0 vendor/pixellab/<file> pulsefx-video/<file>` and requires it to equal the recorded
// diff, so an unlisted edit fails. motion.js has none. Regenerate a .diff only together with the list in PIXELLAB-CHANGES.md.
import {execFileSync} from 'node:child_process';
const gitDiff = file => {
  try { execFileSync('git', ['diff', '--no-index', '-U0', vendor(file), resolve(here, file)], {encoding: 'utf8'}); return ''; }
  catch (error) { if (error.status !== 1) throw error; return error.stdout.split('\n').slice(error.stdout.split('\n').findIndex(l => l.startsWith('+++ ')) + 1).join('\n'); }
};
for (const file of ['compositor.js', 'worker.js', 'gpu-client.js', 'motion.js']) {
  test(`pulsefx-video/${file} differs from vendor/pixellab/${file} only by the recorded adaptations`, {skip: !existsSync(vendor(file))}, () => {
    assert.equal(gitDiff(file), read(`adaptations/${file}.diff`));
    if (file === 'motion.js') assert.equal(read(file), readFileSync(vendor(file), 'utf8'));
  });
}

test('every module the worker and compositor load resolves inside the SDK', () => {
  const paths = read('worker.js').match(/const PATHS = (\{.*\});/)[1];
  const table = Function(`return ${paths}`)();
  for (const target of Object.values(table)) assert.ok(existsSync(resolve(here, target)), `${target} is missing`);
  for (const f of ['../pulsefx-compositor/pairing.mjs', '../pulsefx-compositor/mask-hold.mjs', './motion.js']) assert.ok(existsSync(resolve(here, f)));
  for (const needed of ['models.mjs', 'pairing.mjs', 'firefox-poll.mjs', 'cooperative.mjs', 'compositor.js']) assert.ok(table[needed], `worker.js asks for ${needed}`);
});

test('the GPU worker has no top-level await (Chrome drops the first message otherwise)', () => {
  assert.equal(hasTopLevelAwait(read('worker.js')), false);
});

// --- the PixelLab compositor against a recording WebGPU device -----------------------------------------
function fakeGpu() {
  const log = {passes: [], submits: 0, uploads: 0, writes: 0};
  const texture = (d = {}) => ({width: d.size?.[0] ?? 1, height: d.size?.[1] ?? 1, label: d.label, createView: () => ({}), destroy() {}});
  const pipelineOf = name => ({name, getBindGroupLayout: () => ({})});
  const device = {
    features: new Set(),
    createShaderModule: ({code}) => ({code}),
    createRenderPipelineAsync: async ({fragment, vertex}) => pipelineOf(fragment.module.code.includes('struct Over {') ? 'overlay' : fragment.module.code.includes('holdParams') ? 'hold' : fragment.module.code.includes('struct Down') ? 'down' : fragment.module.code.includes('struct Blur') ? 'blur' : 'composite'),
    createSampler: () => ({}), createTexture: texture, createBuffer: () => ({}),
    createBindGroup: () => ({}),
    createCommandEncoder: () => {
      const passes = [];
      return {
        copyTextureToTexture: (src, dst, size) => { log.copies = [...(log.copies ?? []), {origin: src.origin, size}]; },
        beginRenderPass: () => { const p = {pipeline: null}; passes.push(p); return {setPipeline: pl => { p.pipeline = pl.name; }, setBindGroup() {}, draw() {}, end() {}}; },
        finish: () => ({passes}),
      };
    },
    queue: {
      writeTexture: () => log.writes++, writeBuffer: (buffer, offset, data) => { log.writes++; log.lastWrite = data; },
      copyExternalImageToTexture: () => log.uploads++,
      submit: ([buffer]) => { log.submits++; log.passes.push(buffer.passes.map(p => p.pipeline)); },
    },
  };
  return {device, log, texture};
}

async function compositor() {
  globalThis.GPUTextureUsage = {TEXTURE_BINDING: 4, COPY_DST: 2, RENDER_ATTACHMENT: 16, COPY_SRC: 1};
  globalThis.GPUBufferUsage = {UNIFORM: 64, COPY_DST: 8};
  Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {gpu: {getPreferredCanvasFormat: () => 'bgra8unorm'}}});
  // The compositor fetches pulsefx-compositor/shaders/overlay.wgsl next to it; Node's fetch has no file: scheme.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async url => (String(url).startsWith('file:') ? new Response(readFileSync(new URL(url))) : realFetch(url));
  globalThis.OffscreenCanvas ??= class { constructor(w, h) { this.width = w; this.height = h; } getContext() { return {drawImage() {}, getImageData: () => ({data: new Uint8ClampedArray(64)})}; } };
  globalThis.performance ??= {now: () => Date.now()};
  const {Compositor} = await import('./compositor.js');
  const {device, log, texture} = fakeGpu();
  const context = {configure() {}, getCurrentTexture: () => texture()};
  const canvas = {width: 640, height: 360, getContext: () => context};
  const mask = texture({size: [256, 144]});
  return {c: await Compositor.create(device, mask, canvas), log};
}

test('colour mode: one frame is one command buffer with one composite pass', async () => {
  const {c, log} = await compositor();
  c.setColour('#447a76'); c.setHold(false);
  c.uploadFrame({}, 1); c.setMaskFrame(1);
  const drawn = c.draw(true, 'final', {frameId: 1, hold: false});
  assert.equal(log.submits, 1);
  assert.deepEqual(log.passes[0], ['composite']);
  assert.equal(log.uploads, 1);
  assert.equal(drawn.warped, false);
});

test('blur mode: shrink, horizontal, vertical, then composite, in PixelLab order, still one submit', async () => {
  const {c, log} = await compositor();
  c.setBlur('high'); c.setHold(false);
  c.uploadFrame({}, 1); c.setMaskFrame(1);
  c.draw(true, 'final', {frameId: 1, hold: false});
  assert.equal(log.submits, 1);
  assert.deepEqual(log.passes[0], ['down', 'blur', 'blur', 'composite']);
});

test('low and high blur shrink the frame differently (4x vs 8x), so they cannot look the same', async () => {
  const {c} = await compositor();
  c.setBlur('low'); const [lw, lh] = [c.reduced[0].width, c.reduced[0].height];
  c.setBlur('high'); const [hw, hh] = [c.reduced[0].width, c.reduced[0].height];
  assert.deepEqual([lw, lh], [160, 90]);
  assert.deepEqual([hw, hh], [80, 45]);
});

test('the mask view skips the blur chain', async () => {
  const {c, log} = await compositor();
  c.setBlur('high'); c.setHold(false);
  c.uploadFrame({}, 1); c.setMaskFrame(1);
  c.draw(false, 'mask', {frameId: 1, hold: false});
  assert.deepEqual(log.passes[0], ['composite']);
});

test('hold adds one mask-blend pass for a new mask and none for a repeated draw of the same mask', async () => {
  const {c, log} = await compositor();
  c.setColour('#447a76'); c.setHold(true);
  c.uploadFrame({}, 1); c.setMaskFrame(1);
  c.draw(false, 'final', {frameId: 1, hold: true});
  c.draw(false, 'final', {frameId: 1, hold: true});
  assert.deepEqual(log.passes[0], ['hold', 'composite']);
  assert.deepEqual(log.passes[1], ['composite']);
});

test('a camera frame is not recycled while its mask is still being computed', async () => {
  const {c} = await compositor();
  c.setInferenceFrame(1); c.uploadFrame({}, 1);
  for (let id = 2; id < 20; id++) c.uploadFrame({}, id);
  assert.ok(c.ringTexture(1), 'frame 1 (inference frame) must stay in the ring');
});

test('videoEffectsSupport names the missing browser feature', async () => {
  const {videoEffectsSupport} = await import('./video-effects.mjs');
  assert.match(videoEffectsSupport({navigator: {}}), /WebGPU|WebGL2/);
  assert.match(videoEffectsSupport({navigator: {gpu: {}}, Worker: class {}, HTMLCanvasElement: {prototype: {}}}), /OffscreenCanvas/);
  const ok = {navigator: {gpu: {}}, Worker: class {}, HTMLCanvasElement: {prototype: {transferControlToOffscreen() {}}}, HTMLVideoElement: {prototype: {requestVideoFrameCallback() {}}}};
  assert.equal(videoEffectsSupport(ok), '');
});

test('custom blur scales the High blur sample spacing by strength / 50', async () => {
  const {c, log} = await compositor();
  c.setBlur('high'); const high = [...log.lastWrite];
  c.setBlur('custom', 50); assert.deepEqual([...log.lastWrite], high);
  c.setBlur('custom', 100); assert.ok(Math.abs(log.lastWrite[1] - 2 * high[1]) < 1e-9);
  c.setBlur('custom', 0); assert.equal(log.lastWrite[1], 0);
  assert.deepEqual([c.reduced[0].width, c.reduced[0].height], [80, 45]);
});

test('a video background frame reads the ambient colour back only every 15th frame', async () => {
  const {c} = await compositor();
  let reads = 0;
  const Real = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class extends Real { getContext() { const ctx = super.getContext(); return {...ctx, getImageData: (...a) => { reads++; return ctx.getImageData(...a); }}; } };
  const bitmap = {width: 1280, height: 720};
  c.setImage(bitmap); assert.equal(reads, 1);
  for (let i = 0; i < 30; i++) c.setImage(bitmap, {video: true});
  assert.equal(reads, 1 + 2);
  globalThis.OffscreenCanvas = Real;
});

test('overlay: final pass only when enabled, on held frames too, rect copy only, toggling does not re-upload', async () => {
  const {c, log} = await compositor();
  c.setColour('#447a76'); c.setHold(false);
  c.uploadFrame({}, 1); c.setMaskFrame(1);
  c.draw(false, 'final', {frameId: 1, hold: false});
  assert.deepEqual(log.passes.at(-1), ['composite']);
  c.setOverlay({bitmap: {width: 200, height: 100}, anchor: 'bottom-right', offset: {x: 16, y: 16}, size: {width: 0.12}, opacity: 0.85, blend: 'multiply'});
  let uploads = log.uploads;
  const drawn = c.draw(false, 'final', {frameId: 1, hold: false});
  assert.deepEqual(log.passes.at(-1), ['composite', 'overlay']);
  assert.equal(drawn.overlay.enabled, true); assert.equal(drawn.overlay.blend, 'multiply');
  assert.deepEqual(log.copies.at(-1), {origin: {x: 640 - 77 - 16, y: 360 - 38 - 16}, size: [77, 38]});
  c.uploadFrame({}, 2); c.draw(false, 'final', {frameId: 2, hold: false});    // frame 2 has no mask yet: the held pair is shown
  assert.deepEqual(log.passes.at(-1), ['composite', 'overlay']);
  c.draw(false, 'mask', {frameId: 2, hold: false});
  assert.deepEqual(log.passes.at(-1), ['composite', 'overlay']);
  uploads = log.uploads;
  c.setOverlay({enabled: false});
  assert.deepEqual(c.draw(false, 'final', {frameId: 2, hold: false}).overlay, {enabled: false});
  assert.deepEqual(log.passes.at(-1), ['composite']);
  c.setOverlay({enabled: true, opacity: 0.5});
  assert.equal(log.uploads, uploads, 'no re-upload on toggle or option change');
  assert.throws(() => c.setOverlay({bitmap: {width: 4096, height: 10}}), /2048/);
  c.clearOverlay(); assert.equal(c.overlayState().resident, false);
  assert.deepEqual(log.passes.at(-1), ['composite']);
});
