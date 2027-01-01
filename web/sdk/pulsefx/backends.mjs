// Which inference backends each effect can use in a browser, which one 'auto' picks, and the
// check of an explicit choice. Audio and video have separate lists and separate choices.
// Only backends the SDK really runs on are listed: video inference is WebGPU, and audio
// inference is WebAssembly on the CPU. WebGL is not a backend.

const BACKENDS = {video: ['webgpu'], audio: ['wasm']};

/** '' when video can start. A string is the reason it cannot. Audio-only calls do not need this. */
export function support(win = globalThis) {
  if (!win.navigator?.gpu) return 'This browser has no WebGPU, which Tract video segmentation needs. The compositor can draw on WebGL2 only when WebGPU is also present.';
  if (!win.Worker || !win.HTMLCanvasElement?.prototype.transferControlToOffscreen) return 'This browser lacks OffscreenCanvas in workers.';
  if (!win.HTMLVideoElement?.prototype.requestVideoFrameCallback) return 'This browser lacks requestVideoFrameCallback.';
  return '';
}

async function probeWebgpu(win) {
  const reason = support(win);
  if (reason) return {device: null, reason};
  try {
    const adapter = await win.navigator.gpu.requestAdapter({powerPreference: 'high-performance'});
    if (!adapter) return {device: null, reason: 'This browser has WebGPU but found no GPU it can use.'};
    const {description, vendor, architecture} = adapter.info ?? {};
    return {device: description || [vendor, architecture].filter(Boolean).join(' ') || null, reason: ''};
  } catch (error) {
    return {device: null, reason: `WebGPU failed to start: ${error?.message || error}`};
  }
}
function probeWasm(win) {
  return {device: null, reason: win.WebAssembly ? '' : 'This browser has no WebAssembly.'};
}
const PROBES = {webgpu: probeWebgpu, wasm: probeWasm};

async function list(effect, win) {
  const infos = [];
  let hasDefault = false;
  for (const backend of BACKENDS[effect]) {
    const {device, reason} = await PROBES[backend](win);
    const available = !reason;
    infos.push({backend, available, isDefault: available && !hasDefault, device, unavailableReason: reason || null});
    hasDefault ||= available;
  }
  return infos;
}
async function defaultOf(effect, win) {
  const infos = await list(effect, win);
  const found = infos.find(info => info.isDefault);
  if (!found) throw new Error(infos.map(info => info.unavailableReason).join(' '));
  return found.backend;
}

/** Backends video can use in a browser, best first, and whether each one works in this one. */
export const videoBackends = (win = globalThis) => list('video', win);
/** Backends audio can use in a browser, best first, and whether each one works in this one. */
export const audioBackends = (win = globalThis) => list('audio', win);
/** The backend 'auto' picks for video here. Rejects with the reason when there is none. */
export const defaultVideoBackend = (win = globalThis) => defaultOf('video', win);
/** The backend 'auto' picks for audio here. Rejects with the reason when there is none. */
export const defaultAudioBackend = (win = globalThis) => defaultOf('audio', win);

/** Reads create()'s `backends` option. An unknown effect or backend throws, it is never ignored. */
export function resolveBackends(choice = {}) {
  if (choice === null || typeof choice !== 'object') throw new TypeError('backends must be { video, audio }');
  const extra = Object.keys(choice).find(effect => !Object.hasOwn(BACKENDS, effect));
  if (extra) throw new TypeError(`backends has no "${extra}". It takes video and audio.`);
  const resolved = {};
  for (const [effect, known] of Object.entries(BACKENDS)) {
    const wanted = choice[effect] ?? 'auto';
    if (wanted !== 'auto' && !known.includes(wanted)) {
      throw new RangeError(`Unknown ${effect} backend "${wanted}". Use one of: auto, ${known.join(', ')}.`);
    }
    // One backend per effect today, so 'auto' is already known without probing the device.
    resolved[effect] = wanted === 'auto' ? known[0] : wanted;
  }
  return resolved;
}
