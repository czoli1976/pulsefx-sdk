// Opt-in subgroup-matrix kernels for tract inference. Detection uses only the
// adapter's features and limits. The default is off, so device creation does
// not request the feature unless inference.subgroupMatrices is true.

import {cooperativeSupport, usesCooperative} from '../pulsefx-core/cooperative.mjs';

export const SUBGROUP_MATRIX_FEATURE = 'chromium-experimental-subgroup-matrix';
export const SHADER_F16 = 'shader-f16';

export function inferenceConfig(inference = {}) {
  return {subgroupMatrices: inference?.subgroupMatrices === true};
}

/**
 * requested: the caller set inference.subgroupMatrices
 * supported: adapter.features and adapter.info pass cooperativeSupport
 * active: requested, supported, and the device actually has the feature
 */
export function subgroupMatrixStatus(adapter, inference = {}, device = null) {
  const requested = inferenceConfig(inference).subgroupMatrices;
  const supported = cooperativeSupport(adapter);
  const active = requested && supported && !!device && usesCooperative(device);
  return {requested, supported, active};
}

// Features to pass to requestDevice. Empty unless the caller opted in and this
// adapter can run the kernels. shader-f16 is included only when the adapter
// already exposes it, so an f16 matrix config can be used without a failed request.
export function subgroupDeviceFeatures(adapter, inference = {}) {
  const status = subgroupMatrixStatus(adapter, inference);
  if (!status.requested || !status.supported) return [];
  const features = [SUBGROUP_MATRIX_FEATURE];
  if (adapter.features?.has(SHADER_F16)) features.push(SHADER_F16);
  return features;
}
