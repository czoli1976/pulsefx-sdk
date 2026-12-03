import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createBackendPicker, runtimeForModel} from './backend-picker.mjs';

function probe(flags) {
  return {
    webgpu: async () => flags.webgpu === true,
    webgl2: async () => flags.webgl2 === true,
    wasm: async () => flags.wasm === true,
    cpu: async () => flags.cpu !== false,
  };
}

test('inference auto prefers WebGPU, then WASM SIMD', async () => {
  const gpu = await createBackendPicker(probe({webgpu: true, wasm: true})).select();
  assert.deepEqual(gpu.inference, {requested: 'auto', resolved: 'webgpu', fallbackReason: null});
  const wasm = await createBackendPicker(probe({webgpu: false, wasm: true})).select();
  assert.deepEqual(wasm.inference, {requested: 'auto', resolved: 'wasm', fallbackReason: 'webgpu unavailable'});
  await assert.rejects(
    createBackendPicker(probe({webgpu: false, wasm: false})).select(),
    /inference auto/,
  );
});

test('an explicit inference backend does not fall back', async () => {
  await assert.rejects(
    createBackendPicker(probe({webgpu: false, wasm: true})).select({inference: {backend: 'webgpu'}}),
    /inference backend 'webgpu' is unavailable/,
  );
  await assert.rejects(
    createBackendPicker(probe({wasm: false, webgpu: true})).select({inference: {backend: 'wasm'}}),
    /inference backend 'wasm' is unavailable/,
  );
});

test('compositor auto is WebGPU, then WebGL2, then CPU', async () => {
  const first = await createBackendPicker(probe({webgpu: true, webgl2: true, wasm: true})).select();
  assert.equal(first.compositor.resolved, 'webgpu');
  assert.equal(first.compositor.fallbackReason, null);
  const gl = await createBackendPicker(probe({webgpu: false, webgl2: true, wasm: true})).select();
  assert.deepEqual(gl.compositor, {requested: 'auto', resolved: 'webgl2', fallbackReason: 'webgpu unavailable'});
  const cpu = await createBackendPicker(probe({webgpu: false, webgl2: false, wasm: true, cpu: true})).select();
  assert.deepEqual(cpu.compositor, {
    requested: 'auto', resolved: 'cpu', fallbackReason: 'webgpu and webgl2 unavailable',
  });
});

test('an explicit compositor backend does not fall back', async () => {
  const caps = probe({webgpu: false, webgl2: false, wasm: true, cpu: true});
  await assert.rejects(createBackendPicker(caps).select({compositor: {backend: 'webgpu'}}), /compositor backend 'webgpu'/);
  await assert.rejects(createBackendPicker(caps).select({compositor: {backend: 'webgl2'}}), /compositor backend 'webgl2'/);
  const cpu = await createBackendPicker(caps).select({compositor: {backend: 'cpu'}});
  assert.equal(cpu.compositor.resolved, 'cpu');
  assert.equal(cpu.compositor.fallbackReason, null);
});

test('inference wasm and compositor webgl2 are chosen independently', async () => {
  const picker = createBackendPicker(probe({webgpu: false, webgl2: true, wasm: true}));
  const chosen = await picker.select({
    inference: {backend: 'wasm'},
    compositor: {backend: 'webgl2'},
  });
  assert.equal(chosen.inference.resolved, 'wasm');
  assert.equal(chosen.compositor.resolved, 'webgl2');
  assert.deepEqual(picker.getStats().backends, chosen);
});

test('GRU and LSTM audio models stay on wasm when inference is webgpu', () => {
  for (const id of ['deepfilternet3', 'gtcrn', 'dtln', 'community-deepfilternet', 'fastenhancer', 'dpdfnet2-16k', 'dpdfnet8-48k-hr', 'ulunas-16k']) {
    assert.equal(runtimeForModel(id, 'webgpu'), 'wasm');
  }
  assert.equal(runtimeForModel('facemesh', 'webgpu'), 'webgpu');
  assert.equal(runtimeForModel('selfie', 'wasm'), 'wasm');
});

test('backendselected fires once; device loss re-runs auto without a second event', async () => {
  const events = [];
  let webgpu = true;
  const caps = {
    webgpu: async () => webgpu,
    webgl2: async () => true,
    wasm: async () => true,
    cpu: async () => true,
  };
  const picker = createBackendPicker(caps, {onEvent: (name, detail) => events.push([name, detail.compositor.resolved])});
  await picker.select();
  webgpu = false;
  const again = await picker.deviceLost();
  assert.equal(again.compositor.resolved, 'webgl2');
  assert.equal(again.compositor.fallbackReason, 'webgpu unavailable');
  assert.deepEqual(events, [['backendselected', 'webgpu']]);
});

test('device loss of an explicit backend throws when the probe fails', async () => {
  let webgpu = true;
  const picker = createBackendPicker({
    webgpu: async () => webgpu,
    webgl2: async () => true,
    wasm: async () => true,
    cpu: async () => true,
  });
  await picker.select({inference: {backend: 'webgpu'}, compositor: {backend: 'webgl2'}});
  webgpu = false;
  await assert.rejects(picker.deviceLost(), /inference backend 'webgpu' is unavailable/);
});

test('the picker does not read a user agent', () => {
  const src = readFileSync(new URL('./backend-picker.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /userAgent/);
});
