// Device setup for the worker. Every WebGPU device pulsefx-core creates — the compositor
// device and, when inference does not share it, the tract device — gets its own
// Firefox completion poll. Subgroup matrices are requested only when
// inference.subgroupMatrices is true and the adapter's features say it can run them.

import {attachDevicePolls, detectSlowCompletion} from './firefox-poll.mjs';
import {subgroupDeviceFeatures, subgroupMatrixStatus} from '../fx-inference/subgroup-matrices.mjs';

let session = null;

export async function command(type, payload = {}) {
  if (type === 'init') {
    session = await openSession(payload);
    return session.info;
  }
  if (type === 'destroy') {
    session = null;
    return {};
  }
  if (!session) throw new Error('The worker is not initialised.');
  if (type === 'polls') return {devices: session.info.devices, polls: session.info.polls};
  throw new Error(`Unknown command: ${type}`);
}

export async function openSession(payload, gpu) {
  const created = await createDevices(payload, gpu);
  const preference = payload.firefoxPoll ?? 'auto';
  const detected = preference === 'auto' && created.compositorDevice
    ? await detectSlowCompletion(created.compositorDevice)
    : false;
  const polls = attachDevicePolls(created.devices, {
    preference,
    detected,
    schedule: (fn, ms) => setTimeout(fn, ms),
    clear: id => clearTimeout(id),
  });
  const info = {
    backend: created.backend,
    devices: created.devices.length,
    polls: polls.length,
    sharedDevice: created.tractDevice === created.compositorDevice && created.compositorDevice !== null,
    subgroupMatrices: created.subgroupMatrices,
    firefoxPoll: payload.firefoxPoll ?? 'auto',
  };
  return {polls, ...created, info};
}

export async function createDevices(payload, gpu = globalThis.navigator?.gpu) {
  const inference = payload.inference ?? {};
  let backend = payload.backend || 'auto';
  if (backend === 'auto') backend = gpu ? 'webgpu' : 'cpu';
  const absent = {requested: inference.subgroupMatrices === true, supported: false, active: false};
  if (backend !== 'webgpu' || !gpu) {
    return {backend: backend === 'webgl2' ? 'webgl2' : 'cpu', devices: [], compositorDevice: null, tractDevice: null, subgroupMatrices: absent};
  }
  const adapter = await gpu.requestAdapter({powerPreference: 'high-performance'});
  if (!adapter) {
    return {backend: 'cpu', devices: [], compositorDevice: null, tractDevice: null, subgroupMatrices: absent};
  }
  const required = subgroupDeviceFeatures(adapter, inference);
  const compositorDevice = await adapter.requestDevice(required.length ? {requiredFeatures: required} : {});
  let tractDevice = null;
  if (payload.sharedDevice !== false && payload.tract !== false) {
    tractDevice = compositorDevice;
  } else if (payload.separateTractDevice) {
    tractDevice = await adapter.requestDevice(required.length ? {requiredFeatures: required} : {});
  }
  const devices = [compositorDevice];
  if (tractDevice && tractDevice !== compositorDevice) devices.push(tractDevice);
  return {
    backend: 'webgpu',
    devices,
    compositorDevice,
    tractDevice,
    subgroupMatrices: subgroupMatrixStatus(adapter, inference, compositorDevice),
  };
}
