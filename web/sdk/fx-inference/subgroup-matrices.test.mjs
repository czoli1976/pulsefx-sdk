import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createDevices} from '../pulsefx-core/host.js';
import {subgroupDeviceFeatures, subgroupMatrixStatus, SUBGROUP_MATRIX_FEATURE} from './subgroup-matrices.mjs';

const MATRIX = SUBGROUP_MATRIX_FEATURE;
const square = (componentType, resultComponentType = componentType) => ({
  M: 8, N: 8, K: 8, componentType, resultComponentType,
});

function adapter(features, configs = [square('f32')]) {
  const featureSet = new Set(features);
  return {
    features: featureSet,
    info: {subgroupMinSize: 32, subgroupMaxSize: 32, subgroupMatrixConfigs: configs},
    requests: [],
    async requestDevice(desc = {}) {
      this.requests.push(desc);
      return {features: new Set(desc.requiredFeatures || [])};
    },
  };
}

function gpu(adapter) {
  return {requestAdapter: async () => adapter};
}

test('default off never requests subgroup matrices', async () => {
  const device = adapter(['subgroups', MATRIX, 'shader-f16']);
  const created = await createDevices({backend: 'webgpu'}, gpu(device));
  assert.equal(created.subgroupMatrices.requested, false);
  assert.equal(created.subgroupMatrices.supported, true);
  assert.equal(created.subgroupMatrices.active, false);
  assert.equal(device.requests.length, 1);
  assert.ok(!device.requests[0].requiredFeatures?.includes(MATRIX));
  assert.deepEqual(subgroupDeviceFeatures(device, {}), []);
  assert.deepEqual(subgroupDeviceFeatures(device, {subgroupMatrices: false}), []);
});

test('opt-in on an unsupported adapter falls back without throwing', async () => {
  const device = adapter([]);
  const created = await createDevices({
    backend: 'webgpu',
    inference: {subgroupMatrices: true},
  }, gpu(device));
  assert.equal(created.subgroupMatrices.requested, true);
  assert.equal(created.subgroupMatrices.supported, false);
  assert.equal(created.subgroupMatrices.active, false);
  assert.equal(created.subgroupMatrices.error, undefined);
  assert.ok(!device.requests[0].requiredFeatures?.includes(MATRIX));
  assert.deepEqual(subgroupMatrixStatus(device, {subgroupMatrices: true}), {
    requested: true, supported: false, active: false,
  });
});

test('opt-in on a supporting adapter requests the feature and marks it active', async () => {
  const device = adapter(['subgroups', MATRIX, 'shader-f16'], [square('f16')]);
  const created = await createDevices({
    backend: 'webgpu',
    inference: {subgroupMatrices: true},
  }, gpu(device));
  assert.deepEqual(created.subgroupMatrices, {requested: true, supported: true, active: true});
  assert.ok(device.requests[0].requiredFeatures.includes(MATRIX));
  assert.ok(device.requests[0].requiredFeatures.includes('shader-f16'));
});

test('subgroup selection does not read a user agent', () => {
  const src = readFileSync(new URL('./subgroup-matrices.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /userAgent|navigator/);
});
