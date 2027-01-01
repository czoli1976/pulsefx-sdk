import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {hardenWasmGlue} from '../../scripts/harden-wasm-glue.mjs';
const template = readFileSync(new URL('../../scripts/templates/tract-subgroup-hook.js.in', import.meta.url), 'utf8');
const {installTractSubgroupHook} = await import('data:text/javascript;base64,' + Buffer.from(template + '\nexport {installTractSubgroupHook};').toString('base64'));

const expected = readFileSync(new URL('../../vendor/tract/subgroup-request-device.txt', import.meta.url), 'utf8');

test('static subgroup hook adds supported features once and retries with the original descriptor', async t => {
  const calls = [];
  class Adapter {
    features = new Set(['subgroups', 'subgroup-size-control', 'chromium-experimental-subgroup-matrix']);
    info = {subgroupMinSize: 8, subgroupMaxSize: 32, subgroupMatrixConfigs: [
      {component_type: 'f16', result_component_type: 'f32', M: 8, N: 8, K: 16},
    ]};
    requestDevice(descriptor) {
      calls.push(descriptor);
      return descriptor.requiredFeatures.includes('subgroups') ? Promise.reject(new Error('driver rejects subgroups')) : Promise.resolve('device');
    }
  }
  const previous = Object.fromEntries(['GPUAdapter', '__tractWantSubgroups', '__tractSubgroupInfo'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  t.after(() => {
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  globalThis.GPUAdapter = Adapter;
  globalThis.__tractWantSubgroups = true;
  installTractSubgroupHook();
  const hooked = Adapter.prototype.requestDevice;
  installTractSubgroupHook();
  assert.equal(Adapter.prototype.requestDevice, hooked);
  const descriptor = {requiredFeatures: ['shader-f16']};
  const adapter = new Adapter();
  assert.equal(await adapter.requestDevice(descriptor), 'device');
  assert.deepEqual(calls[0].requiredFeatures, ['shader-f16', 'subgroups', 'subgroup-size-control', 'chromium-experimental-subgroup-matrix']);
  assert.equal(calls[1], descriptor);
  assert.deepEqual(descriptor.requiredFeatures, ['shader-f16']);
  assert.equal(globalThis.__tractSubgroupInfo.hasSubgroups, false);
  globalThis.__tractWantSubgroups = false;
  await adapter.requestDevice(descriptor);
  assert.deepEqual(calls[2].requiredFeatures, ['shader-f16']);
  assert.deepEqual(globalThis.__tractSubgroupInfo.configs, [{componentType: 'f16', resultComponentType: 'f32', M: 8, N: 8, K: 16}]);
  adapter.features.clear();
  globalThis.__tractWantSubgroups = true;
  await adapter.requestDevice(descriptor);
  assert.deepEqual(calls[3].requiredFeatures, ['shader-f16']);
});

test('glue hardening is repeatable and only dispatches the pinned Tract script', async () => {
  const fixture = 'function getStringFromWasm0(s) { return s; }\nexport function invoke(arg0, arg1) { return eval(getStringFromWasm0(arg0, arg1)); }';
  const hardened = hardenWasmGlue(fixture);
  assert.equal(hardenWasmGlue(hardened), hardened);
  assert.ok(!hardened.includes('return eval('));
  assert.throws(() => hardenWasmGlue('unexpected upstream glue'), /Expected exactly one/);
  const module = await import('data:text/javascript;base64,' + Buffer.from(hardened).toString('base64'));
  assert.throws(() => module.invoke('globalThis.unexpected = true'), /Unsupported Tract script/);
  assert.equal(module.invoke(expected), undefined); // no GPUAdapter in Node
});
