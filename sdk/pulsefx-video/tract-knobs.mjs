// Tract knobs declared on sonos/tract main f370faa13ba10cf586b66b51e437ff72de4a8388
// (wgpu/src/kernels/mod.rs, wgpu/src/pipeline.rs, wgpu/src/context.rs, core/src/{lanes,pool,transform}.rs).
// Defaults are the values in those declare_knob! lines. A disable knob defaults to false, so the
// optimised path runs. On wasm there is no process environment: createVideoEffects passes the
// rendered strings to the segmenter, which calls set_tract_knob before the device is created.
// TRACT_DISABLE_WGPU_PARALLEL_COMPILE is compiled out of wasm (not(target_arch = "wasm32")),
// so it is listed but not sent to the segmenter.

export const TRACT_KNOBS = Object.freeze([
  knob('TRACT_DISABLE_WGPU_SUBGROUPS', 'global', 'bool', false, 'wasm',
    'Skip subgroup GEMV and subgroup-matrix GEMM. Off by default: those paths run when the adapter supports them. Read when the device is created. Replaces TRACT_WGPU_SUBGROUPS, which is no longer declared.'),
  knob('TRACT_DISABLE_WGPU_GEMV_N_V4_K', 'global', 'bool', false, 'wasm',
    'Keep n=1 products with k past the workgroup on scalar gemv_n. By default those products use gemv_n_v4 when the m axis is contiguous and four-aligned.'),
  knob('TRACT_DISABLE_WGPU_COPY_VEC4', 'global', 'bool', false, 'wasm',
    'Keep multi-D copies on the scalar kernel. By default a contiguous last axis that is a multiple of four is copied four values at a time.'),
  knob('TRACT_DISABLE_WGPU_GLOBAL_MAX_POOL', 'global', 'bool', false, 'wasm',
    'Keep a global max pool on the serial reduce. By default it is one cooperative workgroup per channel.'),
  knob('TRACT_DISABLE_WGPU_POOL_VEC4', 'global', 'bool', false, 'wasm',
    'Keep NCHW global pools on scalar loads. By default a spatial size that is a multiple of four is reduced four values at a time.'),
  knob('TRACT_DISABLE_WGPU_CONV_1X1_GEMM', 'global', 'bool', false, 'wasm',
    'Keep a packed NCHW 1x1 convolution on the implicit-GEMM conv kernel. By default it runs as a matmul, except where the conv would already split K.'),
  knob('TRACT_DISABLE_WGPU_SOFTMAX_STRIDED', 'global', 'bool', false, 'wasm',
    'Keep a large strided softmax on one thread per row. By default that case is a cooperative workgroup per row.'),
  knob('TRACT_DISABLE_WGPU_CONV_VEC4', 'prepare', 'bool', false, 'wasm',
    'Keep the scalar tiled convolution for 1x1 layers whose reduction is contiguous. Read when a convolution is translated.'),
  knob('TRACT_DISABLE_WGPU_MEAN_F32', 'prepare', 'bool', false, 'wasm',
    'Keep an f32 mean over a trailing run of axes on the serial reduce. By default that mean is one cooperative workgroup per output.'),
  knob('TRACT_DISABLE_WGPU_FLASH', 'prepare', 'bool', false, 'wasm',
    'Keep attention on the unfused score-matrix path. By default eligible Sdpa ops use the flash kernel.'),
  knob('TRACT_DISABLE_WGPU_LN_FUSE', 'prepare', 'bool', false, 'wasm',
    'Leave a unary after LayerNorm as its own kernel. By default that unary is fused into the LayerNorm store.'),
  knob('TRACT_WGPU_ALLOW_F16_ACCUMULATION', 'prepare', 'bool', false, 'wasm',
    'Let f16 convolutions and matrix products accumulate in f16 instead of widening to f32. Off by default. Longpipe prepare turns it on for that model only.'),
  knob('TRACT_DISABLE_WGPU_GUIDED_UPSAMPLE', 'prepare', 'bool', false, 'wasm',
    'Leave an RVM refiner tail as separate bilinear resizes and elementwise dispatches. Off by default, so the fused upsample runs. Refine itself stays off unless the caller asks.'),
  knob('TRACT_DISABLE_WGPU_PARALLEL_COMPILE', 'global', 'bool', false, 'native',
    'Compile each shader on the thread that records its dispatch. Not linked into the wasm segmenter.'),
  knob('TRACT_WGPU_FRAME_BUDGET_MB', 'prepare', 'usize', 256, 'wasm',
    'Megabytes of buffers a frame may allocate before what it recorded so far is submitted. 0 never submits early.'),
  knob('TRACT_MAX_SEATS', 'prepare', 'usize', 256, 'wasm',
    'Most streams a laned runtime serves in one turn.'),
  knob('TRACT_TURN_LINGER_US', 'prepare', 'usize', 0, 'wasm',
    'How long a laned runtime waits for more streams once one is ready to run.'),
  knob('TRACT_POOL_WORKERS', 'prepare', 'option', null, 'wasm',
    'States a deployment config serves a model through. Unset, it is not pooled. The browser segmenter does not pool.'),
  knob('TRACT_POOL_QUEUE', 'prepare', 'usize', 64, 'wasm',
    'Most calls a pooled model holds waiting for a worker. The browser segmenter does not pool.'),
  knob('TRACT_EAGER_WEIGHT_MAX_BYTES', 'load', 'usize', 65536, 'wasm',
    'Bytes up to which a weight linked by name is read when linked. 0 keeps every linked weight lazy.'),
]);

const BY_NAME = new Map(TRACT_KNOBS.map(entry => [entry.name, entry]));

function knob(name, when, type, defaultValue, runtime, description) {
  return Object.freeze({name, when, type, default: defaultValue, runtime, description});
}

export function tractKnob(name) {
  const found = BY_NAME.get(name);
  if (!found) throw new TypeError(`Unknown tract knob "${name}"`);
  return found;
}

function render(entry, value) {
  if (entry.type === 'bool') {
    if (typeof value !== 'boolean') throw new TypeError(`${entry.name} must be a boolean`);
    return value ? 'true' : 'false';
  }
  if (entry.type === 'usize') {
    if (!Number.isInteger(value) || value < 0) throw new TypeError(`${entry.name} must be a non-negative integer`);
    return String(value);
  }
  if (value == null) return null;
  if (!Number.isInteger(value) || value < 0) throw new TypeError(`${entry.name} must be a non-negative integer or null`);
  return String(value);
}

/** Full map of knob name to the string set_tract_knob accepts. Native-only knobs are omitted when wasm is true. Unset option knobs are omitted. */
export function resolveTractKnobs(overrides = {}, {wasm = true} = {}) {
  if (overrides == null || typeof overrides !== 'object' || Array.isArray(overrides)) {
    throw new TypeError('tractKnobs must be an object');
  }
  const unknown = Object.keys(overrides).filter(name => !BY_NAME.has(name));
  if (unknown.length) {
    throw new TypeError(`Unknown tract knob ${unknown.map(name => `"${name}"`).join(', ')}`);
  }
  const out = {};
  for (const entry of TRACT_KNOBS) {
    if (wasm && entry.runtime !== 'wasm') continue;
    const value = Object.prototype.hasOwnProperty.call(overrides, entry.name) ? overrides[entry.name] : entry.default;
    const rendered = render(entry, value);
    if (rendered != null) out[entry.name] = rendered;
  }
  return Object.freeze(out);
}
