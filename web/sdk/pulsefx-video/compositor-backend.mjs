// Compositor backend choice. Inference stays on Tract WebGPU. The compositor can
// draw with WebGPU or WebGL2. `auto` prefers WebGPU. Live video still needs WebGPU for Tract, so `auto` does not start a session on WebGL2 alone.

export const COMPOSITOR_BACKENDS = Object.freeze(['auto', 'webgpu', 'webgl2']);

export function hasWebGPU(win = globalThis) {
  return Boolean(win?.navigator?.gpu);
}

export function hasWebGL2(win = globalThis) {
  try {
    if (typeof win?.OffscreenCanvas === 'function') {
      return Boolean(new win.OffscreenCanvas(1, 1).getContext('webgl2'));
    }
    const canvas = win?.document?.createElement?.('canvas');
    return Boolean(canvas?.getContext?.('webgl2'));
  } catch {
    return false;
  }
}

/** Resolve `auto` | `webgpu` | `webgl2`. Throws when the requested backend is missing. */
export function resolveCompositorBackend(requested = 'auto', win = globalThis) {
  if (!COMPOSITOR_BACKENDS.includes(requested)) {
    throw new RangeError(`compositorBackend must be one of ${COMPOSITOR_BACKENDS.join(', ')}`);
  }
  const gpu = hasWebGPU(win);
  if (requested === 'webgpu') {
    if (!gpu) throw new Error('This browser has no WebGPU, which the WebGPU compositor needs.');
    return 'webgpu';
  }
  if (requested === 'webgl2') {
    if (!hasWebGL2(win)) throw new Error('This browser has no WebGL2, which the WebGL2 compositor needs.');
    return 'webgl2';
  }
  if (gpu) return 'webgpu';
  if (hasWebGL2(win)) return 'webgl2';
  throw new Error('This browser has no WebGPU and no WebGL2, which the compositor needs.');
}

/**
 * Empty string when the compositor can start. WebGL2 covers the draw path when
 * WebGPU is absent. Tract video inference still needs WebGPU; the worker reports that.
 */
export function compositorSupport(win = globalThis) {
  if (hasWebGPU(win)) return '';
  if (hasWebGL2(win)) return '';
  return 'This browser has no WebGPU and no WebGL2, which the compositor needs.';
}
