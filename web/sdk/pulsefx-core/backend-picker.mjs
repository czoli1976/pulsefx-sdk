// Two independent backend choices. Detection is feature probing only.
// 'auto' walks a chain. An explicit backend that is missing throws.

export const INFERENCE_BACKENDS = ['auto', 'webgpu', 'wasm'];
export const COMPOSITOR_BACKENDS = ['auto', 'webgpu', 'webgl2', 'cpu'];

// GRU/LSTM audio nets do not stay on tract-wgpu. They run on tract WASM SIMD
// even when the rest of inference resolved to WebGPU.
const WASM_AUDIO = ['deepfilternet', 'dfn3', 'gtcrn', 'dtln', 'fastenhancer', 'dpdfnet', 'ulunas'];

export function runtimeForModel(modelId, inferenceResolved) {
  const id = String(modelId ?? '').toLowerCase();
  if (WASM_AUDIO.some(name => id.includes(name))) return 'wasm';
  return inferenceResolved;
}

export function createBackendPicker(probe, {onEvent} = {}) {
  let announced = false;
  let backends = null;
  let request = {inference: {backend: 'auto'}, compositor: {backend: 'auto'}};

  async function select(next = request) {
    request = {
      inference: {backend: next.inference?.backend ?? 'auto'},
      compositor: {backend: next.compositor?.backend ?? 'auto'},
    };
    backends = await selectBackends(request, probe);
    if (!announced) {
      announced = true;
      onEvent?.('backendselected', backends);
    }
    return backends;
  }

  // Device loss. auto walks the chain again with whatever the probe says now.
  // An explicit backend that has disappeared throws. The event stays one-time.
  async function deviceLost() {
    if (!backends) return select(request);
    return select(request);
  }

  return {
    select,
    deviceLost,
    getStats() {
      return {backends};
    },
  };
}

export async function selectBackends(request, probe) {
  const [inference, compositor] = await Promise.all([
    resolveInference(request.inference?.backend ?? 'auto', probe),
    resolveCompositor(request.compositor?.backend ?? 'auto', probe),
  ]);
  return {inference, compositor};
}

async function resolveInference(requested, probe) {
  if (!INFERENCE_BACKENDS.includes(requested)) {
    throw new TypeError(`inference backend must be ${INFERENCE_BACKENDS.join(', ')}`);
  }
  if (requested === 'webgpu') {
    if (!await probe.webgpu()) throw new Error("inference backend 'webgpu' is unavailable");
    return {requested, resolved: 'webgpu', fallbackReason: null};
  }
  if (requested === 'wasm') {
    if (!await probe.wasm()) throw new Error("inference backend 'wasm' is unavailable");
    return {requested, resolved: 'wasm', fallbackReason: null};
  }
  if (await probe.webgpu()) return {requested, resolved: 'webgpu', fallbackReason: null};
  if (await probe.wasm()) return {requested, resolved: 'wasm', fallbackReason: 'webgpu unavailable'};
  throw new Error('inference auto: no WebGPU adapter and no WASM SIMD');
}

async function resolveCompositor(requested, probe) {
  if (!COMPOSITOR_BACKENDS.includes(requested)) {
    throw new TypeError(`compositor backend must be ${COMPOSITOR_BACKENDS.join(', ')}`);
  }
  if (requested === 'webgpu') {
    if (!await probe.webgpu()) throw new Error("compositor backend 'webgpu' is unavailable");
    return {requested, resolved: 'webgpu', fallbackReason: null};
  }
  if (requested === 'webgl2') {
    if (!await probe.webgl2()) throw new Error("compositor backend 'webgl2' is unavailable");
    return {requested, resolved: 'webgl2', fallbackReason: null};
  }
  if (requested === 'cpu') {
    if (!await probe.cpu()) throw new Error("compositor backend 'cpu' is unavailable");
    return {requested, resolved: 'cpu', fallbackReason: null};
  }
  if (await probe.webgpu()) return {requested, resolved: 'webgpu', fallbackReason: null};
  if (await probe.webgl2()) return {requested, resolved: 'webgl2', fallbackReason: 'webgpu unavailable'};
  if (await probe.cpu()) return {requested, resolved: 'cpu', fallbackReason: 'webgpu and webgl2 unavailable'};
  throw new Error('compositor auto: no WebGPU, WebGL2, or CPU compositor');
}

// Browser probe. No user-agent. Missing globals are "unavailable", not a guess.
export function browserProbe() {
  return {
    async webgpu() {
      const gpu = globalThis.navigator?.gpu;
      if (!gpu?.requestAdapter) return false;
      try {
        const adapter = await gpu.requestAdapter({powerPreference: 'high-performance'});
        if (!adapter) return false;
        return typeof adapter.requestDevice === 'function';
      } catch {
        return false;
      }
    },
    async webgl2() {
      const canvas = globalThis.document?.createElement?.('canvas');
      if (!canvas?.getContext) return false;
      try {
        const gl = canvas.getContext('webgl2');
        if (!gl) return false;
        const color = gl.getExtension?.('EXT_color_buffer_float') || gl.getParameter?.(gl.MAX_DRAW_BUFFERS) > 0;
        return Boolean(color);
      } catch {
        return false;
      }
    },
    async wasm() {
      return typeof WebAssembly !== 'undefined' && WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
    },
    async cpu() {
      return true;
    },
  };
}
