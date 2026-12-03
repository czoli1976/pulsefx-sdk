// What one camera frame submits. The pool is built at init. planGpuFrame never
// adds a texture or a pipeline. A crossfade is two mask composites of the same
// camera frame and the same mask, then one blend, in a single submission.

import {isNewSourceFrame} from '../pulsefx-core/frame-rate.mjs';

export const PIPELINES = ['mask-mix', 'blur', 'crossfade', 'present', 'cover'];
export const BLUR_SCALES = [4, 5, 6, 7, 8];

export function createResourcePool(width, height) {
  const textures = {
    camera: [width, height],
    mask: [160, 160],
    image: [width, height],
    video: [640, 360],
    compositeA: [width, height],
    compositeB: [width, height],
    cover: [width, height],
  };
  for (const scale of BLUR_SCALES) {
    textures[`blur${scale}`] = [Math.max(1, Math.floor(width / scale)), Math.max(1, Math.floor(height / scale))];
  }
  return {width, height, textures, pipelines: [...PIPELINES]};
}

export function pooledBlurScale(scale) {
  let best = BLUR_SCALES[0];
  let err = Math.abs(scale - best);
  for (const candidate of BLUR_SCALES) {
    const next = Math.abs(scale - candidate);
    if (next < err) {
      best = candidate;
      err = next;
    }
  }
  return best;
}

export function planGpuFrame(decision) {
  if (!decision || decision.dropped) return {passes: [], allocations: 0, submit: false, singleSubmission: true};
  if (decision.kind === 'raw') {
    return {passes: [{name: 'present', source: 'camera'}], allocations: 0, submit: true, singleSubmission: true};
  }
  if (decision.kind === 'cover') {
    return {passes: [{name: 'cover', cover: decision.cover}], allocations: 0, submit: true, singleSubmission: true};
  }
  if (decision.kind === 'crossfade') {
    return {
      passes: [
        {name: 'composite', target: 'compositeA', config: decision.from, cameraId: decision.cameraId, maskId: decision.maskId},
        {name: 'composite', target: 'compositeB', config: decision.to, cameraId: decision.cameraId, maskId: decision.maskId},
        {name: 'crossfade', older: 'compositeA', newer: 'compositeB', weight: decision.weight},
      ],
      allocations: 0,
      submit: true,
      singleSubmission: true,
    };
  }
  return {
    passes: [{name: 'composite', target: 'canvas', config: decision.config, cameraId: decision.cameraId, maskId: decision.maskId}],
    allocations: 0,
    submit: true,
    singleSubmission: true,
  };
}

export function createVideoUploadGate() {
  let presented;
  let uploads = 0;
  return {
    get uploads() { return uploads; },
    // True when this presentedFrames value should hit the GPU. WebGPU then
    // copyExternalImageToTexture's the VideoFrame. WebGL2 texImage2D's it once
    // storage exists, then texSubImage2D into the pooled texture.
    upload(presentedFrames, send) {
      if (!isNewSourceFrame(presented, presentedFrames)) return false;
      presented = presentedFrames;
      uploads += 1;
      send();
      return true;
    },
  };
}
