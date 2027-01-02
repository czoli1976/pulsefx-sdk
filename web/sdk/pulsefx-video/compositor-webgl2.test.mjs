import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolveCompositorBackend, compositorSupport, hasWebGL2} from './compositor-backend.mjs';

function fakeGl() {
  const log = {passes: [], uploads: 0, draws: 0};
  let bound = null;
  const gl = {
    VERTEX_SHADER: 35633, FRAGMENT_SHADER: 35632, COMPILE_STATUS: 35713, LINK_STATUS: 35714,
    TEXTURE_2D: 3553, TEXTURE0: 33984, FRAMEBUFFER: 36160, COLOR_ATTACHMENT0: 36064,
    TRIANGLES: 4, LINEAR: 9729, NEAREST: 9728, CLAMP_TO_EDGE: 33071, RGBA: 6408, UNSIGNED_BYTE: 5121, FLOAT: 5126,
    RGBA16F: 34842, RGBA32F: 34836, UNPACK_FLIP_Y_WEBGL: 37440,
    createShader: () => ({}), shaderSource() {}, compileShader() {}, getShaderParameter: () => true, getShaderInfoLog: () => '',
    createProgram: () => ({}),
    attachShader() {}, linkProgram() {}, getProgramParameter: () => true, getProgramInfoLog: () => '',
    createTexture: () => ({width: 0, height: 0}),
    createFramebuffer: () => ({}),
    bindTexture() {}, bindFramebuffer() {}, texParameteri() {},
    texImage2D() { log.uploads++; },
    texSubImage2D() { log.uploads++; },
    framebufferTexture2D() {}, viewport() {}, pixelStorei() {},
    useProgram(prog) { bound = prog; },
    getUniformLocation: (_prog, name) => name,
    uniform1i() {}, uniform1f() {}, uniform1ui() {}, uniform2f() {}, uniform4f() {},
    activeTexture() {},
    drawArrays() { log.draws++; if (bound?.name) log.passes.push(bound.name); },
    copyTexSubImage2D() {}, flush() {},
  };
  return {gl, log};
}

async function compositor() {
  globalThis.OffscreenCanvas ??= class {
    constructor(w, h) { this.width = w; this.height = h; }
    getContext() { return {drawImage() {}, getImageData: () => ({data: new Uint8ClampedArray(this.width * this.height * 4)})}; }
  };
  globalThis.performance ??= {now: () => Date.now()};
  const {WebGL2Compositor} = await import('./compositor-webgl2.js');
  const {gl, log} = fakeGl();
  const canvas = {width: 640, height: 360, getContext: () => gl};
  const c = await WebGL2Compositor.create(gl, {width: 256, height: 144}, canvas);
  return {c, log};
}

test('auto compositor backend prefers WebGPU and falls back to WebGL2', () => {
  assert.equal(resolveCompositorBackend('auto', {navigator: {gpu: {}}, OffscreenCanvas: class { getContext() { return {}; } }}), 'webgpu');
  assert.equal(resolveCompositorBackend('auto', {navigator: {}, OffscreenCanvas: class { getContext(kind) { return kind === 'webgl2' ? {} : null; } }}), 'webgl2');
  assert.throws(() => resolveCompositorBackend('webgpu', {navigator: {}}), /WebGPU/);
  assert.equal(compositorSupport({navigator: {}, OffscreenCanvas: class { getContext() { return {}; } }}), '');
  assert.match(compositorSupport({navigator: {}}), /WebGL2/);
  assert.equal(hasWebGL2({OffscreenCanvas: class { getContext() { return {}; } }}), true);
});

test('WebGL2 colour mode draws one composite pass', async () => {
  const {c, log} = await compositor();
  c.setColour('#447a76');
  c.setHold(false);
  c.uploadFrame({width: 640, height: 360}, 1);
  c.setMaskFrame(1);
  const drawn = c.draw(true, 'final', {frameId: 1, hold: false});
  assert.deepEqual(drawn.passes, ['composite']);
  assert.equal(drawn.warped, false);
  assert.ok(log.uploads > 0);
});

test('WebGL2 blur mode shrinks, blurs twice, then composites', async () => {
  const {c} = await compositor();
  c.setBlur('high');
  c.setHold(false);
  c.uploadFrame({width: 640, height: 360}, 1);
  c.setMaskFrame(1);
  const drawn = c.draw(true, 'final', {frameId: 1, hold: false});
  assert.deepEqual(drawn.passes, ['down', 'blur', 'blur', 'composite']);
});

test('WebGL2 low and high blur use different reduced sizes', async () => {
  const {c} = await compositor();
  c.setBlur('low');
  assert.deepEqual(c.reducedSize, [160, 90]);
  c.setBlur('high');
  assert.deepEqual(c.reducedSize, [80, 45]);
});

test('WebGL2 mask view skips the blur chain', async () => {
  const {c} = await compositor();
  c.setBlur('high');
  c.setHold(false);
  c.uploadFrame({width: 640, height: 360}, 1);
  c.setMaskFrame(1);
  const drawn = c.draw(false, 'mask', {frameId: 1, hold: false});
  assert.deepEqual(drawn.passes, ['composite']);
});

test('WebGL2 hold adds one mask-blend pass for a new mask', async () => {
  const {c} = await compositor();
  c.setColour('#447a76');
  c.setHold(true);
  c.uploadFrame({width: 640, height: 360}, 1);
  c.setMaskFrame(1);
  const first = c.draw(false, 'final', {frameId: 1, hold: true});
  const second = c.draw(false, 'final', {frameId: 1, hold: true});
  assert.deepEqual(first.passes, ['hold', 'composite']);
  assert.deepEqual(second.passes, ['composite']);
});

test('WebGL2 keeps the inference frame in the ring', async () => {
  const {c} = await compositor();
  c.setInferenceFrame(1);
  c.uploadFrame({width: 640, height: 360}, 1);
  for (let id = 2; id < 20; id++) c.uploadFrame({width: 640, height: 360}, id);
  assert.ok(c.ringTexture(1), 'frame 1 (inference frame) must stay in the ring');
});

test('WebGL2 mask upload accepts a packed Tract readback', async () => {
  const {c} = await compositor();
  const bytes = new Uint8Array(256 * 144);
  bytes.fill(200);
  bytes.stride = 256;
  c.uploadMask(bytes, 256, 144);
  assert.equal(c.maskTexture.width, 256);
  assert.equal(c.maskTexture.height, 144);
});

test('WebGL2 none and image modes composite without a blur chain', async () => {
  const {c} = await compositor();
  c.setHold(false);
  c.uploadFrame({width: 640, height: 360}, 1);
  c.setMaskFrame(1);
  c.setNone();
  assert.deepEqual(c.draw(false, 'final', {frameId: 1, hold: false}).passes, ['composite']);
  c.setImage({width: 32, height: 32});
  assert.deepEqual(c.draw(false, 'final', {frameId: 1, hold: false}).passes, ['composite']);
});

test('WebGL2 overlay draws after the composite', async () => {
  const {c} = await compositor();
  c.setColour('#447a76');
  c.setHold(false);
  c.uploadFrame({width: 640, height: 360}, 1);
  c.setMaskFrame(1);
  c.setOverlay({bitmap: {width: 32, height: 16}, enabled: true});
  const drawn = c.draw(false, 'final', {frameId: 1, hold: false});
  assert.deepEqual(drawn.passes, ['composite', 'overlay']);
  assert.equal(drawn.overlay.enabled, true);
});
