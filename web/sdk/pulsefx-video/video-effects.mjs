// Track in, track out for PixelLab's compositor and segmenter (pulsefx-video/worker.js + compositor.js, unchanged
// apart from import paths). This file only wraps what PixelLab's main.js does around them:
// camera frame -> createImageBitmap -> worker 'frame' request, paced by pulsefx-core/frame-pump.mjs,
// with the worker drawing into a transferred OffscreenCanvas whose captureStream() is the output track.
//
//   const fx = await createVideoEffects({track, model: 'rvm', background: {mode: 'blur', blur: 'high'}});
//   room.publish(fx.track);            // Twilio / Vonage / LiveKit take a MediaStreamTrack
//   fx.setBackground({mode: 'colour', colour: '#447a76'});   fx.stop();
//
// Input size: the worker's 'frame' command centre-crops ("cover") any input size to the output canvas
// size, so a camera that renegotiates its resolution mid-call keeps the same output size and the same output
// track. `width`/`height` default to the first frame's size.
import {GpuClient} from './gpu-client.js';
import {model as modelEntry, holdsUncertainMask, offersF16, sharesDeviceByDefault, rvmScale} from '../fx-inference/models.mjs';
import {selectModel, optionDefaults, listModels, supports} from '../fx-inference/model-select.mjs';
import {emptyPump, rememberFrame, startSend, finishSend} from '../pulsefx-core/frame-pump.mjs';
import {createLogger, setLogLevel} from '../pulsefx-core/logger.mjs';
import {DelayStat} from '../pulsefx-core/av-sync.mjs';
import {normaliseOverlay} from '../pulsefx-compositor/overlay.mjs';
import {normaliseProp, mapHeadToOutput, mapLandmarksToOutput, smoothLandmarks, BUILTIN_PROPS} from '../pulsefx-compositor/props.mjs';
import {normaliseWeather, expressionSignals, stepMood} from '../pulsefx-compositor/weather.mjs';
import {createFaceTracker} from './face-tracker.mjs';
import {createAudioLevel, normaliseLevelOptions} from '../pulsefx-core/audio-level.mjs';
import {VERSION, buildInfo, versionLine} from './version.mjs';
import {resolveTractKnobs} from './tract-knobs.mjs';
import {COMPOSITOR_BACKENDS, compositorSupport, hasWebGPU, resolveCompositorBackend} from './compositor-backend.mjs';
import {INGEST_MODES, resolveIngest} from './ingest.mjs';
import {createStallWatch} from './stall-watch.mjs';

const STALL_TIMEOUT_MS = 3000;

function currentRatio(entry, width, height, applied) {
  if (entry.kind !== 'rvm') return null;
  return typeof applied === 'number' ? applied : rvmScale(width, height, 'auto');
}

// VideoFrames stay open inside the worker until `release`. Terminate only after that close.
function shutdownClient(client, pipeline, error = new Error('stopped')) {
  if (!client) return;
  if (pipeline?.prepared?.videoFrames) {
    client.request('release', {}, [], 1000).catch(() => {}).finally(() => client.close(error));
    return;
  }
  client.close(error);
}

/**
 * Load and warm a model before the camera exists. Resolves after the worker has fetched the
 * weights, built the plan and run warm-up. Pass the handle to `createVideoEffects({track, preloaded})`.
 * The output size is `width` × `height`. An RVM plan is rebuilt only when that size changes.
 */
export async function preloadVideoEffects({
  model, width, height, shaderF16, f16 = false, sharedDevice, cooperative = false, tractKnobs = {}, onEvent = () => {}, logLevel,
} = {}) {
  if (logLevel !== undefined) setLogLevel(logLevel);
  const unsupported = videoEffectsSupport();
  if (unsupported) throw new Error(unsupported);
  if (!(Number.isFinite(width) && width > 0) || !(Number.isFinite(height) && height > 0)) {
    throw new TypeError('preloadVideoEffects needs a positive width and height');
  }
  const gpuF16 = shaderF16 ?? await adapterHasF16();
  const selection = selectModel({width, height, model, shaderF16: gpuF16});
  const entry = modelEntry(selection.id);
  const knobs = resolveTractKnobs(tractKnobs);
  let listener = message => {
    if (message.download !== undefined) onEvent({type: 'download', fraction: message.download, status: message.status, modelId: entry.id});
    else if (message.prepare !== undefined) onEvent({type: 'state', state: 'preparing', fraction: message.prepare, modelId: entry.id});
    else if (message.fatal) onEvent({type: 'error', phase: 'preload', message: typeof message.fatal === 'string' ? message.fatal : message.fatal?.message});
    else if (message.log) log.log(message.log.level, message.log.message, message.log.data);
    else if (message.status) onEvent({type: 'status', status: message.status, modelId: entry.id});
  };
  const client = new GpuClient(message => listener(message));
  let reply;
  try {
    reply = await client.request('prepare', {
      model: entry.id, size: {width, height}, ratio: 'auto',
      f16: offersF16(entry) && f16, cooperative, sharedDevice: sharedDevice ?? sharesDeviceByDefault(entry), knobs,
    }, [], 180000);
  } catch (error) {
    client.close(error);
    throw error;
  }
  const state = {consumed: false, disposed: false};
  const effectiveF16 = Boolean(offersF16(entry) && f16);
  const effectiveShared = sharedDevice ?? sharesDeviceByDefault(entry);
  const handle = {
    modelId: entry.id,
    width, height,
    ratio: currentRatio(entry, width, height, reply?.ratio),
    ops: typeof reply?.ops === 'number' ? reply.ops : null,
    f16: effectiveF16,
    cooperative: Boolean(cooperative),
    sharedDevice: effectiveShared,
    dispose() {
      if (state.consumed || state.disposed) return;
      state.disposed = true;
      client.close(new Error('disposed'));
    },
  };
  Object.defineProperties(handle, {
    client: {value: client},
    selection: {value: selection},
    knobs: {value: knobs},
    shaderF16: {value: gpuF16},
    requestedF16: {value: Boolean(f16)},
    sharedPassed: {value: sharedDevice},
    setListener: {value: fn => { listener = fn; }},
    claim: {value: () => {
      if (state.disposed) throw new Error('preloadVideoEffects handle was disposed');
      if (state.consumed) throw new Error('preloadVideoEffects handle was already used');
      state.consumed = true;
      return handle;
    }},
  });
  return handle;
}

const log = createLogger('pulsefx-video');
/** Passes setEnabled can toggle. */
export const PASSES = Object.freeze(['overlay', 'props']);
const BLUR_LEVELS = Object.freeze(['low', 'high', 'custom']);

/** Views PixelLab's main.js offers ('composited', 'mask'); 'final' is this wrapper's name for the default composited picture. */
export const VIEWS = Object.freeze(['final', 'composited', 'mask']);
export {INGEST_MODES};
const OPTION_KEYS = Object.freeze(['refine', 'hold', 'view', 'motion', 'ingest']);
function checkOptions(next) {
  if (next === null || typeof next !== 'object') throw new TypeError('setOptions needs an object');
  for (const [key, value] of Object.entries(next)) {
    if (!OPTION_KEYS.includes(key)) throw new TypeError(`setOptions: unknown option "${key}" (known: ${OPTION_KEYS.join(', ')})`);
    if (key === 'view') { if (!VIEWS.includes(value)) throw new RangeError(`setOptions: view must be one of ${VIEWS.join(', ')}, got ${JSON.stringify(value)}`); }
    else if (key === 'ingest') { if (!INGEST_MODES.includes(value)) throw new RangeError(`setOptions: ingest must be one of ${INGEST_MODES.join(', ')}, got ${JSON.stringify(value)}`); }
    else if (typeof value !== 'boolean') throw new TypeError(`setOptions: ${key} must be a boolean`);
  }
}

/** Whether the WebGPU adapter has shader-f16 (undefined when it cannot be asked). */
async function adapterHasF16() {
  try { const adapter = await navigator.gpu?.requestAdapter?.(); return adapter ? adapter.features.has('shader-f16') : undefined; } catch { return undefined; }
}

// A logo source -> ImageBitmap (decoded once, off the hot path). URL: fetched CORS (a tainted image cannot be uploaded).
async function decodeLogo(source) {
  if (source === undefined || source === null) return null;
  if (globalThis.ImageBitmap && source instanceof ImageBitmap) return createImageBitmap(source);
  if (typeof source === 'string' || source instanceof URL) {
    const response = await fetch(source, {mode: 'cors'}).catch(error => { throw new Error(`could not fetch ${source}: ${error.message || error}`); });
    if (!response.ok) throw new Error(`${source}: HTTP ${response.status}`);
    return createImageBitmap(await response.blob()).catch(() => { throw new Error(`${source} is not a decodable image`); });
  }
  return createImageBitmap(source).catch(error => { throw new Error(`the logo could not be decoded: ${error.message || error}`); });
}

// Head-locked props: face assets (tract wasm CPU + BlazeFace short-range + Face Landmarker f32 + canonical mesh).
// Defaults resolve next to this file (pulsefx-video/models/face/...); the test page passes its own wasm URL.
const faceUrl = file => new URL(`./models/face/${file}`, import.meta.url).href;
export const FACE_ASSETS = Object.freeze({
  wasmUrl: new URL('./pulsefx_video_face.wasm', import.meta.url).href,
  detectorUrl: faceUrl('blaze_face_short_range.nnef.tgz'), landmarkerUrl: faceUrl('face_landmarks.nnef.tgz'), canonicalUrl: faceUrl('canonical_face_model.obj'),
});
/** Landmarker variants (both float32 Tract NNEF, wasm CPU). 'fast': MediaPipe face_landmark, 192 px input, 468 points; 'accurate':
 *  Face Landmarker, 256 px input, 478 points (what shipped before the speed work). `createVideoEffects({face: {landmarker}})`
 *  picks one (default 'fast'); `fx.setFaceModel(kind)` switches live. Timings and disagreement: CHANGES-BATCH.md "Props speed". */
export const FACE_LANDMARKERS = Object.freeze({
  fast: Object.freeze({file: 'face_landmark_192.nnef.tgz', size: 192, label: 'fast (192 px, 468 points)'}),
  accurate: Object.freeze({file: 'face_landmarks.nnef.tgz', size: 256, label: 'accurate (256 px, 478 points)'}),
});
/** Built-in prop ids and labels (pulsefx-compositor/props.mjs). */
export const PROPS = Object.freeze(Object.fromEntries(Object.entries(BUILTIN_PROPS).map(([id, p]) => [id, Object.freeze({type: p.type, label: p.label})])));
const propAsset = src => (typeof src === 'string' && !/^[a-z]+:|^\//i.test(src) ? new URL(`../${src}`, import.meta.url).href : src);

const HAVE_CURRENT_DATA = 2;
const VIDEO_READY_TIMEOUT_MS = 15000;
const VIDEO_ELEMENT_ERROR = "setBackground({mode: 'video'}) needs a playing <video> element as `video`";
// Pending-model camera grab during setModel: retry up to 3 times inside feedPending, 25 ms apart
// (setTimeout, not requestVideoFrameCallback). launch() already calls feedPending after each
// active frame, so a further retry happens on the next delivered frame. 25 ms is a short yield
// that unit tests can wait for with timers. The whole wait is capped at SWITCH_FIRST_FRAME_MS,
// the same 15 s budget as a worker 'frame' request and waitForBackgroundVideo.
const PENDING_GRAB_ATTEMPTS = 3;
const PENDING_GRAB_RETRY_MS = 25;
const SWITCH_FIRST_FRAME_MS = 15000;
function isBackgroundVideo(value) {
  return globalThis.HTMLVideoElement && value instanceof HTMLVideoElement;
}
/** Resolve once `video` has a decoded frame (readyState >= HAVE_CURRENT_DATA), or immediately if it already does. */
async function waitForBackgroundVideo(el, timeoutMs = VIDEO_READY_TIMEOUT_MS) {
  if (el.readyState >= HAVE_CURRENT_DATA) return;
  await new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      el.removeEventListener?.('loadeddata', onReady);
      el.removeEventListener?.('canplay', onReady);
      el.removeEventListener?.('error', onError);
      fn(arg);
    };
    const onReady = () => { if (el.readyState >= HAVE_CURRENT_DATA) finish(resolve); };
    const onError = () => finish(reject, new Error('The video background failed to load.'));
    const timer = setTimeout(() => finish(reject, new Error('Timed out waiting for the video background to decode a frame.')), timeoutMs);
    el.addEventListener?.('loadeddata', onReady);
    el.addEventListener?.('canplay', onReady);
    el.addEventListener?.('error', onError);
    onReady();
  });
}

export function videoEffectsSupport(win = globalThis) {
  const compositor = compositorSupport(win);
  if (compositor) return compositor;
  // Live video cannot start without WebGPU: Tract segmentation needs it, even when the compositor can draw on WebGL2.
  if (!hasWebGPU(win)) return 'This browser has no WebGPU, which Tract video segmentation needs. The compositor can draw on WebGL2 only when WebGPU is also present.';
  if (!win.Worker || !win.HTMLCanvasElement?.prototype.transferControlToOffscreen) return 'This browser lacks OffscreenCanvas in workers.';
  if (!win.HTMLVideoElement?.prototype.requestVideoFrameCallback) return 'This browser lacks requestVideoFrameCallback.';
  return '';
}

export async function createVideoEffects({
  track, model, shaderF16, background = {mode: 'blur', blur: 'high'}, width, height,
  refine, hold, view = 'final', motion = false, harmonize = false,
  f16 = false, sharedDevice, cooperative = false, onEvent = () => {}, canvas, frameRate = 30, switchable = true, logLevel, face = {},
  ingest = 'auto', tractKnobs = {}, preloaded, stallTimeoutMs, compositorBackend = 'auto',
} = {}) {
  if (logLevel !== undefined) setLogLevel(logLevel);
  const unsupported = videoEffectsSupport();
  if (unsupported) throw new Error(unsupported);
  if (!track || track.kind !== 'video') throw new Error('createVideoEffects needs a video MediaStreamTrack');
  if (!VIEWS.includes(view)) throw new RangeError(`view must be one of ${VIEWS.join(', ')}`);
  if (!COMPOSITOR_BACKENDS.includes(compositorBackend)) throw new RangeError(`compositorBackend must be one of ${COMPOSITOR_BACKENDS.join(', ')}`);
  const resolvedCompositor = resolveCompositorBackend(compositorBackend);
  if (!INGEST_MODES.includes(ingest)) throw new RangeError(`ingest must be one of ${INGEST_MODES.join(', ')}, got ${JSON.stringify(ingest)}`);
  if (stallTimeoutMs !== undefined && !(Number.isFinite(stallTimeoutMs) && stallTimeoutMs >= 0)) {
    throw new RangeError('stallTimeoutMs must be a non-negative number of milliseconds (0 disables the watchdog)');
  }
  const stallMs = stallTimeoutMs ?? STALL_TIMEOUT_MS;
  if (preloaded && (typeof preloaded.claim !== 'function' || !preloaded.modelId)) throw new TypeError('preloaded must be a preloadVideoEffects handle');
  if (preloaded && f16 === true && !preloaded.requestedF16) throw new Error('preloaded effects were built with f16 off; call preloadVideoEffects({f16: true}) or omit f16 here');
  if (preloaded && cooperative === true && !preloaded.cooperative) throw new Error('preloaded effects were built without cooperative matrices; preload again with cooperative: true');
  if (preloaded && sharedDevice !== undefined && Boolean(sharedDevice) !== Boolean(preloaded.sharedDevice)) {
    throw new Error(`preloaded sharedDevice is ${preloaded.sharedDevice}; createVideoEffects passed ${sharedDevice}`);
  }
  let knobs = resolveTractKnobs(tractKnobs);
  if (preloaded && tractKnobs && Object.keys(tractKnobs).length) {
    for (const [key, value] of Object.entries(knobs)) {
      if (preloaded.knobs[key] !== value) throw new Error(`preloaded tract knob ${key} is ${JSON.stringify(preloaded.knobs[key])}; createVideoEffects passed ${JSON.stringify(value)}`);
    }
  }
  if (preloaded) {
    f16 = preloaded.requestedF16;
    cooperative = preloaded.cooperative;
    if (sharedDevice === undefined) sharedDevice = preloaded.sharedPassed;
    knobs = preloaded.knobs;
  }
  if (background?.mode === 'video' && !isBackgroundVideo(background.video)) throw new TypeError(VIDEO_ELEMENT_ERROR);
  if (background && Object.prototype.hasOwnProperty.call(background, 'harmonize')) harmonize = Boolean(background.harmonize);
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.autoplay = true;
  video.setAttribute('playsinline', '');
  video.setAttribute('aria-hidden', 'true');
  // A detached video often never exposes drawable frames, so the passthrough canvas stays blank.
  video.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;';
  (document.body ?? document.documentElement)?.appendChild?.(video);
  video.srcObject = new MediaStream([track]);
  await video.play();
  const size = {
    width: width || (preloaded ? preloaded.width : video.videoWidth),
    height: height || (preloaded ? preloaded.height : video.videoHeight),
  };
  const output = canvas ?? document.createElement('canvas');
  output.width = size.width; output.height = size.height;
  const gpuF16 = preloaded ? preloaded.shaderF16 : (shaderF16 ?? await adapterHasF16());
  // Model by source size and family: see fx-inference/model-select.mjs. Throws (clear message) when the request cannot be served.
  let selection;
  try {
    if (preloaded && model !== undefined) {
      const wanted = selectModel({width: preloaded.width, height: preloaded.height, model, shaderF16: gpuF16});
      if (wanted.id !== preloaded.modelId) throw new Error(`preloaded model is ${preloaded.modelId}; createVideoEffects resolved "${model}" to ${wanted.id}`);
    }
    selection = preloaded ? preloaded.selection : selectModel({width: size.width, height: size.height, model, shaderF16: gpuF16});
  }
  catch (error) { video.srcObject = null; video.remove?.(); throw error; }

  // Live model switching (setModel) needs a stable output track while a second PixelLab worker loads the new model.
  // An OffscreenCanvas can be transferred to one worker only, so with `switchable` (default) each model's worker draws
  // into its own canvas and the output canvas copies the active one (one 2D drawImage per composited frame).
  // `switchable: false` keeps PixelLab's exact zero-copy path (the output canvas goes to the worker) and no setModel.
  const blit = switchable ? output.getContext('2d') : null;
  let live = true, pump = emptyPump(), cb = 0, bg = background;
  const stall = createStallWatch({timeoutMs: stallMs});
  let stallTimer = null;
  // Device-loss rebind keeps the same worker. Silence during that rebuild is not a stall.
  let deviceRecovery = false;
  const publishStall = () => {
    if (!live || document.hidden || deviceRecovery) return;
    const hit = stall.check();
    if (!hit) return;
    onEvent({
      type: 'stall',
      stage: hit.stage,
      elapsedMs: Math.round(hit.elapsedMs),
      stages: hit.stages.map(stage => ({stage: stage.stage, elapsedMs: Math.round(stage.elapsedMs)})),
    });
  };
  const explicit = {refine: refine !== undefined};
  let opts = {refine, hold: hold ?? true, view, motion, ingest};
  let bgPump = null, overlay = null;   // overlay: {bitmap (kept for a model switch), opts, enabled}
  const fresh = () => ({sent: 0, drops: 0, mask: null, compositeMs: null, outputFrames: 0, gpuFrames: 0, liveSince: performance.now(), backgroundFrames: 0, backgroundDrops: 0, dbg: null});
  const stats = {...fresh(), overlay: {enabled: false, blend: null, width: null, height: null, encodeMs: null, gpuMs: null}, props: null};
  // One-second observation window. Counts divided by 1s are the rates. Means use only the samples still inside the window.
  const WINDOW_MS = 1000;
  const roll = {output: [], mask: [], composite: [], input: []};
  const prune = (arr, now) => { while (arr.length && now - arr[0].t > WINDOW_MS) arr.shift(); };
  const pushRoll = (arr, sample) => { const now = performance.now(); sample.t = now; arr.push(sample); prune(arr, now); };
  const meanOf = arr => { const now = performance.now(); prune(arr, now); if (!arr.length) return null; let sum = 0; for (const sample of arr) sum += sample.ms; return sum / arr.length; };
  // Head-locked props: {id -> {opts, bitmap | glb}}; the face tracker starts on the first setProp.
  const props = new Map();
  if (face.landmarker !== undefined && !FACE_LANDMARKERS[face.landmarker]) throw new Error(`face.landmarker must be one of ${Object.keys(FACE_LANDMARKERS).join(', ')}`);
  let propsEnabled = true, faceTracker = null, canonical = null, tracked = false, faceDebug = false, faceLandmarker = face.landmarker ?? 'fast';
  // Mood cloud / seasonal particles. Not props (they do not take a MAX_PROPS slot). The cloud's mood is stepped here
  // from the landmarker points; the GPU pass only draws it. preview forces the drawn mood and leaves the hysteresis alone.
  let weather = normaliseWeather({});
  let moodMem = {mood: 'idle'};
  // Audio-reactive props (audio flame batch): the live level, measured here (main thread) and sent to the video worker.
  const audioLevel = {level: 0, sent: -1, sentAt: 0, sends: 0, follower: null, timer: null, source: null, db: null};
  const reactiveProps = () => [...props.values()].some(e => e.opts.audioReactive?.enabled);
  const sendLevel = (level, force = false) => {
    audioLevel.level = level;
    const now = performance.now();
    if (!reactiveProps()) return;
    // at most every 33 ms, and only when it moved (or to land exactly on 0 so the flame returns to its idle loop)
    if (!force && (now - audioLevel.sentAt < 33 || (Math.abs(level - audioLevel.sent) < 0.01 && !(level === 0 && audioLevel.sent !== 0)))) return;
    audioLevel.sent = level; audioLevel.sentAt = now; audioLevel.sends++;
    Promise.all([active, pending].filter(p => p?.prepared).map(p => propsRequest(p, {op: 'set', prop: {level}}))).catch(() => {});
  };
  const stopFollow = () => { clearInterval(audioLevel.timer); audioLevel.follower?.close(); Object.assign(audioLevel, {timer: null, follower: null, source: null, db: null}); };
  const propStats = () => ({audio: {following: Boolean(audioLevel.follower), source: audioLevel.source, level: Math.round(audioLevel.level * 1000) / 1000, db: audioLevel.db === null ? null : Math.round(audioLevel.db * 10) / 10, sends: audioLevel.sends},
    enabled: propsEnabled, count: props.size, drawCalls: 0, encodeMs: null, gpuMs: null, faceModel: `blazeface-short+landmarker-${FACE_LANDMARKERS[faceLandmarker].size}-f32 (tract wasm CPU)`, faceLandmarker, ...(stats.props ?? {}), face: faceTracker ? {...faceTracker.stats} : null});
  // Capture -> output delay for A/V accounting (pulsefx-core/av-sync.mjs). `meta` = the requestVideoFrameCallback metadata of the camera
  // frame last handed to the worker; when its composite lands on the output canvas the picture's age is recorded. Measured from
  // metadata.captureTime (the camera's capture timestamp) when the browser provides it, otherwise from the frame-callback time
  // (basis 'frame-callback': excludes the camera/driver delay before the browser saw the frame). Excludes captureStream-to-consumer.
  const delayStat = new DelayStat(60); let lastMeta = null, shownMeta = null;
  const noteOutputDelay = () => { if (shownMeta) delayStat.push(performance.now() - shownMeta.t, shownMeta.basis); };
  const resetStats = () => { Object.assign(stats, fresh()); delayStat.v.length = 0; };
  // PixelLab main.js: when the tab becomes visible again the rates and counters restart (frames resume on their own).
  const onVisibility = () => { if (!document.hidden && live) { resetStats(); stall.arm(); } };
  document.addEventListener('visibilitychange', onVisibility);
  let outTrack = null, active = null, pending = null, generation = 0;
  const onEnded = () => stop();
  track.addEventListener('ended', onEnded);

  // One segmenter worker running one model, drawing into its own canvas when switchable.
  // `adopted` is a preloadVideoEffects handle: same worker, so init does not download or warm up again.
  async function openPipeline(sel, holder = {}, adopted = null) {
    const entry = modelEntry(sel.id);
    const surface = document.createElement('canvas');
    if (switchable) { surface.width = size.width; surface.height = size.height; }
    const offscreen = surface.transferControlToOffscreen();
    const p = {entry, selection: sel, surface, prepared: null, client: null, busy: false, masks: 0, composites: 0, firstFrame: null};
    p.firstFrame = new Promise(resolve => { p.resolveFirst = resolve; });
    const onWorkerMessage = message => {
      if (message.download !== undefined) reportState('downloading', {fraction: message.download, modelId: entry.id});
      else if (message.prepare !== undefined) reportState('preparing', {fraction: message.prepare, modelId: entry.id});
      else if (typeof message.status === 'string' && message.status.startsWith('Preparing')) reportState('preparing', {fraction: 0, modelId: entry.id});
      if (message.device === 'lost' || message.device === 'rebound') {
        if (p === active) {
          if (message.device === 'lost') { deviceRecovery = true; stall.disarm(); }
          else {
            deviceRecovery = false;
            if (live) stall.arm();
            // The rebound compositor starts empty. Put the logo and props back on the new device.
            if (overlay) overlayTo(p).catch(error => overlayError(error));
            if (props.size || !propsEnabled) propsTo(p).catch(error => propError(error));
          }
          onEvent({type: 'device', phase: message.device, message: message.message});
        }
        return;
      }
      if (message.log) { const {level, message: text, data} = message.log; log.log(level, p === active || !active ? text : `(loading ${entry.id}) ${text}`, data); return; }
      if (message.fatal) {
        if (p === active) {
          if (status !== 'ready') {
            const fatal = message.fatal;
            emitStatus('error', {message: fatal});
            onEvent({type: 'error', phase: 'init', message: fatal});
            rejectReady(new Error(fatal));
            return;
          }
          onEvent({type: 'fatal', message: message.fatal}); stop();
        }
        else p.fail?.(new Error(message.fatal));
        return;
      }
      if (p !== active) {
        if (message.mask !== undefined) p.masks++;
        if (message.compositeMs !== undefined && message.advanced && p.masks > 0) p.resolveFirst();
        return;
      }
      if (message.download !== undefined) onEvent({type: 'download', fraction: message.download, status: message.status});
      else if (message.status) onEvent({type: 'status', status: message.status});
      if (message.overlay) stats.overlay = {...stats.overlay, ...(message.overlay.enabled ? message.overlay : {enabled: false, encodeMs: 0})};
      if (message.props) stats.props = {...stats.props, ...message.props};
      if (message.compositeMs !== undefined) {
        stats.compositeMs = message.compositeMs;
        pushRoll(roll.composite, {ms: message.compositeMs});
        if (message.advanced) { stall.note('composite'); stats.outputFrames++; pushRoll(roll.output, {}); present(p); noteOutputDelay(); markReady(entry.id); reportState('live', {modelId: entry.id}); }
        onEvent({type: 'composite', ...message});
      }
      if (message.mask !== undefined) { stall.note('inference'); stats.mask = message.mask; pushRoll(roll.mask, {ms: message.mask}); onEvent({type: 'mask', ms: message.mask}); }
    };
    if (adopted) { p.client = adopted.client; adopted.setListener(onWorkerMessage); }
    else p.client = new GpuClient(onWorkerMessage);
    holder.client = p.client;   // lets a newer setModel or stop() cancel this load mid-init
    if (holder.initial) active = p;
    if (f16 && !offersF16(entry)) log.warn(`${entry.name}: fp16 is ${entry.manifest?.features?.fp16 ?? 'unsupported'} for this model (models.json); the f16 request is ignored`);
    p.prepared = await p.client.request('init', {canvas: offscreen, model: entry.id, ratio: 'auto', f16: offersF16(entry) && f16, cooperative, sharedDevice: resolvedCompositor === 'webgl2' ? false : (sharedDevice ?? sharesDeviceByDefault(entry)), knobs, compositorBackend: resolvedCompositor}, [offscreen], 180000);
    await backgroundTo(p);
    if (holdsUncertainMask(entry) && !opts.hold) await p.client.request('hold', {enabled: false});
    if (overlay) await overlayTo(p).catch(error => overlayError(error));
    if (props.size || !propsEnabled) await propsTo(p).catch(error => propError(error));
    const b = await buildInfo();
    log.info(`Loaded ${entry.name} (${entry.id}): ${p.prepared.ops} GPU ops, f16 ${p.prepared.f16}, shared device ${p.prepared.sharedDevice} · ${versionLine(b)}`, {model: entry.id, version: VERSION, build: b});
    return p;
  }
  let reported = null;
  const reportState = (state, extra = {}) => {
    const mark = `${state}:${extra.fraction ?? ''}`;
    if (state !== 'downloading' && state !== 'preparing' && state === reported) return;
    if ((state === 'downloading' || state === 'preparing') && mark === reported) return;
    reported = mark;
    onEvent({type: 'state', state, ...extra});
  };
  const present = p => { if (blit && p === active) blit.drawImage(p.surface, 0, 0, output.width, output.height); };
  const refineFor = entry => (explicit.refine ? opts.refine : optionDefaults(entry).refine);
  const backgroundTo = async p => {
    if (bg.mode === 'video') {
      // The current video frame through PixelLab's image path (with its ambient colour); the pump sends the rest.
      await waitForBackgroundVideo(bg.video);
      const frame = await createImageBitmap(bg.video);
      await p.client.request('background', {mode: 'image', bitmap: frame, harmonize}, [frame]);
    } else if (bg.mode === 'image') {
      if (!bg.bitmap) { await p.client.request('harmonize', {enabled: harmonize}); return; }
      const copy = await createImageBitmap(bg.bitmap);
      await p.client.request('background', {mode: 'image', bitmap: copy, harmonize}, [copy]);
    } else await p.client.request('background', {mode: bg.mode, colour: bg.colour, blur: bg.blur, strength: bg.strength, harmonize});
  };
  // Video background: the page plays a looping muted <video>; each new video frame (requestVideoFrameCallback) is sent
  // to the worker as 'backgroundFrame'. Drop-if-busy: while a frame is still on its way, newer video frames are skipped.
  const stopVideoPump = () => { if (bgPump) { bgPump.video.cancelVideoFrameCallback?.(bgPump.cb); bgPump = null; } };
  const startVideoPump = video => {
    stopVideoPump();
    const pump = {video, cb: 0, busy: false, first: true};
    const onBackgroundFrame = () => {
      if (bgPump !== pump || !live) return;
      pump.cb = video.requestVideoFrameCallback(onBackgroundFrame);
      if (pump.busy) { stats.backgroundDrops++; return; }
      const targets = [active, pending].filter(p => p?.prepared);
      if (!targets.length) return;
      pump.busy = true;
      (async () => {
        const frame = await createImageBitmap(video);
        await Promise.all(targets.map(async (p, i) => {
          const bitmap = i === targets.length - 1 ? frame : await createImageBitmap(frame);
          await p.client.request('backgroundFrame', {bitmap, first: pump.first}, [bitmap]);
        }));
        pump.first = false;
        stats.backgroundFrames++;
      })().catch(error => { if (live) log.warn(`video background frame skipped: ${error.message || error}`); }).finally(() => { pump.busy = false; });
    };
    pump.cb = video.requestVideoFrameCallback(onBackgroundFrame);
    bgPump = pump;
  };
  const overlayTo = async p => {
    const copy = overlay.bitmap ? await createImageBitmap(overlay.bitmap) : undefined;
    return p.client.request('overlay', {...overlay.opts, enabled: overlay.enabled, bitmap: copy}, copy ? [copy] : []);
  };
  // Props: copy every prop (and the on/off flag) into a worker, e.g. a new one after setModel.
  const propPayload = async entry => ({...entry.opts, bitmap: entry.bitmap ? await createImageBitmap(entry.bitmap) : undefined, glb: entry.glb ? entry.glb.slice(0) : undefined});
  // Load-time pass (1 Dec 2026): the first 'props' request builds the prop pass in the worker (shader fetch + 9 pipelines). Props
  // loading in parallel must not each race to build it, so every pipeline gets one init promise that all 'props' requests await;
  // warmProps() builds it ahead of time (disabled, so the compositor still skips unchanged frames) and the first real request
  // flips the enabled flag to propsEnabled. worker.js is unchanged.
  const propsInit = new WeakMap();
  const ensureProps = (p, enabled = propsEnabled) => {
    let i = propsInit.get(p);
    if (!i) { i = {enabled, promise: p.client.request('props', {op: 'enabled', enabled, canonical})}; propsInit.set(p, i); i.promise.catch(() => propsInit.delete(p)); }
    return i;
  };
  const propsRequest = async (p, payload, transfer) => {
    const i = ensureProps(p); await i.promise;
    if (i.enabled !== propsEnabled) { i.enabled = propsEnabled; await p.client.request('props', {op: 'enabled', enabled: propsEnabled, canonical}); }
    return p.client.request('props', payload, transfer);
  };
  const propsTo = async p => {
    const i = ensureProps(p); await i.promise;
    if (i.enabled !== propsEnabled) { i.enabled = propsEnabled; await p.client.request('props', {op: 'enabled', enabled: propsEnabled, canonical}); }
    for (const entry of props.values()) {
      const prop = await propPayload(entry);
      await p.client.request('props', {op: 'set', prop}, [prop.bitmap, prop.glb].filter(Boolean));
    }
    if (reactiveProps()) await propsRequest(p, {op: 'set', prop: {level: audioLevel.level}});
  };
  function propError(error) {
    const message = `Props: ${error?.message || error}. The video continues without that prop.`;
    log.error(message);
    onEvent({type: 'properror', message});
    return error;
  }
  const wantsFace = () => faceDebug || weather.cloud || (propsEnabled && [...props.values()].some(e => e.opts.enabled));
  // Clown batch: a facepaint prop needs all landmarks every tracked frame (the face worker drops them unless asked: its
  // 'debug' flag), smoothed here (props.mjs smoothLandmarks) and sent with the head to the video worker.
  // The mood cloud uses the same points (mouth corners, lip opening, brow centres, upper lids). No second model.
  const wantsPaint = () => propsEnabled && [...props.values()].some(e => e.opts.enabled && e.opts.type === 'facepaint');
  const wantsMood = () => weather.cloud;
  const wantsLandmarks = () => faceDebug || wantsPaint() || wantsMood();
  let paintLandmarks = null;
  const sendHead = head => Promise.all([active, pending].filter(p => p?.prepared).map(p => p.client.request('propHead', {head}))).catch(() => {});
  function startFace() {
    if (faceTracker) return faceTracker.ready;
    const variant = FACE_LANDMARKERS[faceLandmarker];
    faceTracker = createFaceTracker({
      // face.urls.landmarkerUrl overrides the variant's file; then set face.options.session.landmarkerSize to match its input.
      urls: {...FACE_ASSETS, landmarkerUrl: faceUrl(variant.file), ...(face.urls ?? {})},
      options: {...(face.options ?? {}), session: {landmarkerSize: variant.size, ...(face.options?.session ?? {})}, debug: wantsLandmarks()}, log,
      onHead: (head, dims) => {
        const mapped = mapHeadToOutput(head, {...dims, videoW: video.videoWidth, videoH: video.videoHeight, outW: size.width, outH: size.height});
        if (mapped.tracked !== tracked) { tracked = mapped.tracked; onEvent({type: 'proptracking', tracked}); }
        const lm = mapped.tracked && (wantsPaint() || wantsMood()) ? mapLandmarksToOutput(head, {...dims, videoW: video.videoWidth, videoH: video.videoHeight, outW: size.width, outH: size.height}) : null;
        paintLandmarks = lm ? smoothLandmarks(paintLandmarks, lm.landmarks, mapped.frame.faceWidth) : null;
        if (paintLandmarks && wantsPaint()) mapped.landmarks = paintLandmarks;
        if (wantsMood()) {
          if (!mapped.tracked) moodMem = {mood: 'idle'};
          else if (paintLandmarks) {
            const signals = expressionSignals(paintLandmarks, mapped.frame);
            if (signals) moodMem = stepMood(moodMem, signals);
          }
          mapped.mood = weather.preview === 'live' ? moodMem.mood : weather.preview;
        }
        sendHead(mapped);
        if (faceDebug) onEvent({type: 'facedebug', face: mapLandmarksToOutput(head, {...dims, videoW: video.videoWidth, videoH: video.videoHeight, outW: size.width, outH: size.height})});
      },
      onError: error => propError(new Error(`face tracking: ${error.message || error}`)),
    });
    return faceTracker.start().then(async info => {
      canonical = info.canonical;
      await Promise.all([active, pending].filter(p => p?.prepared).map(p => propsRequest(p, {op: 'state', canonical})));
      return info;
    });
  }
  function overlayError(error) {
    const message = `Overlay: ${error?.message || error}. The video continues without the logo.`;
    log.error(message);
    onEvent({type: 'overlayerror', message});
    return error;
  }
  const ingestFor = p => resolveIngest({
    requested: opts.ingest,
    devicesImport: p?.prepared?.videoFrames === true,
    runFrame: p?.prepared?.runFrame === true,
  });
  const sendFrame = async (p, bitmap) => p.client.request('frame', {bitmap, refine: refineFor(p.entry), hold: holdsUncertainMask(p.entry) && opts.hold, view: opts.view, motion: opts.motion}, [bitmap], 15000);
  const captureFor = async p => {
    const plan = ingestFor(p);
    if (plan.effective === 'videoframe' && typeof VideoFrame === 'function') {
      try { return new VideoFrame(video); }
      catch { /* a browser that advertised import and then refused the frame uses the bitmap path */ }
    }
    return grabCameraFrame();
  };

  let status = 'passthrough';
  let resolveReady, rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  ready.catch(() => {});
  const emitStatus = (next, extra = {}) => { status = next; onEvent({type: 'status', status: next, ...extra}); };
  const markReady = modelId => {
    if (status === 'ready') return;
    emitStatus('ready', {modelId});
    resolveReady();
  };
  const outputCtx = output.getContext('2d');
  const drawCamera = () => { if (status !== 'passthrough' || !live || !outputCtx) return; try { outputCtx.drawImage(video, 0, 0, output.width, output.height); pushRoll(roll.output, {}); } catch { /* a frame that is not drawable yet stays on the previous picture */ } };
  let passRaf = 0;
  const pumpPassthrough = () => {
    if (!live || status !== 'passthrough') { passRaf = 0; return; }
    drawCamera();
    passRaf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(pumpPassthrough) : 0;
  };
  emitStatus('passthrough', {modelId: selection.id});
  let adopted = null;
  if (preloaded) {
    try { adopted = preloaded.claim(); }
    catch (error) {
      document.removeEventListener('visibilitychange', onVisibility);
      track.removeEventListener('ended', onEnded);
      video.srcObject = null; video.remove?.();
      throw error;
    }
  }
  const opening = openPipeline(selection, {initial: true}, adopted);
  if (stallMs > 0) {
    stallTimer = setInterval(publishStall, Math.min(1000, stallMs));
    stallTimer.unref?.();
  }
  opening.then(pipeline => {
    if (!live) { shutdownClient(pipeline.client, pipeline, new Error('stopped')); return; }
    active = pipeline;
    opts.refine = refineFor(pipeline.entry);
    info = infoFor(pipeline);
    stall.arm();
    kickSend();
  }).catch(error => {
    if (!live) return;
    const message = error?.message || String(error);
    log.warn(`Segmenter failed to start; the camera stays on the output track: ${message}`);
    emitStatus('error', {message});
    onEvent({type: 'error', phase: 'init', message});
    rejectReady(error);
  });

  // The loading model gets camera frames too (one at a time), so it can produce its first mask and frame before the swap.
  // A briefly unusable source (for example the 50 fps sample looping) must not abort the switch.
  const frameUnusable = error => error?.name === 'InvalidStateError' || /not usable/i.test(String(error?.message || error));
  const grabCameraFrame = async () => {
    let last;
    for (let attempt = 1; attempt <= PENDING_GRAB_ATTEMPTS; attempt++) {
      try { return await createImageBitmap(video); }
      catch (error) {
        last = error;
        if (!frameUnusable(error) || attempt === PENDING_GRAB_ATTEMPTS) throw error;
        await new Promise(r => setTimeout(r, PENDING_GRAB_RETRY_MS));
      }
    }
    throw last;
  };
  const feedPending = async () => {
    const p = pending;
    if (!p?.prepared || p.busy || !live) return;
    p.busy = true;
    try { const bitmap = await captureFor(p); if (p === pending && live) await sendFrame(p, bitmap); else bitmap.close(); }
    catch (error) {
      // Transient "image source is not usable": leave the switch pending; launch() retries on the next camera frame.
      // Genuine errors (worker/model failure, anything else) still fail the switch.
      if (!frameUnusable(error)) p.fail?.(error);
    }
    finally { p.busy = false; }
  };
  let sawFrame = false;
  const kickSend = () => {
    // startSend treats a missing presentedFrames value as new every time. Wait for a
    // real camera callback so init cannot start an endless send loop.
    if (!live || document.hidden || !active?.prepared || !sawFrame) return;
    const step = startSend(pump); pump = step.pump; if (step.start) launch();
  };
  const launch = () => {
    // A camera frame can arrive while the model is still loading. startSend marks the
    // pump busy first, so returning here without finishSend would drop every later frame.
    if (!active?.prepared) { pump = finishSend(pump); return; }
    (async () => {
      const p = active, stamp = lastMeta;
      try {
        const bitmap = await captureFor(p);
        if (!live) return bitmap.close();
        if (faceTracker && wantsFace()) { faceTracker.setDebug(faceDebug || wantsPaint()); faceTracker.offer(video, video.videoWidth, video.videoHeight); }   // props: drop-if-busy, every 2nd frame
        const reply = await sendFrame(p, bitmap);
        if (p === active) {
          stats.sent++; stats.gpuFrames = reply.gpuFrames;
          if (reply.dropped) stats.drops++;
          else { stall.note('composite'); if (stamp) shownMeta = stamp; }
        }
      } catch (error) { if (live && p === active) { onEvent({type: 'fatal', message: `Stopped: ${error.message || error}`}); stop(); return; } }
      pump = finishSend(pump);
      if (!live || document.hidden) return;
      feedPending();
      kickSend();
    })();
  };
  const onFrame = (_now, metadata) => {
    if (!live) return;
    cb = video.requestVideoFrameCallback(onFrame);
    lastMeta = Number.isFinite(metadata.captureTime) ? {t: metadata.captureTime, basis: 'captureTime'} : {t: _now, basis: 'frame-callback'};
    pushRoll(roll.input, {presented: Number.isFinite(metadata?.presentedFrames) ? metadata.presentedFrames : null});
    drawCamera();
    pump = rememberFrame(pump, metadata.presentedFrames).pump;
    sawFrame = true;
    if (document.hidden) return;
    kickSend();
  };
  cb = video.requestVideoFrameCallback(onFrame);
  drawCamera();
  pumpPassthrough();
  // Start the background pump at init too: setBackground is not required to get the first frames flowing.
  if (bg.mode === 'video') startVideoPump(bg.video);

  outTrack = output.captureStream(frameRate).getVideoTracks()[0];
  function stop() {
    if (!live) return;
    live = false;
    reportState('idle');
    clearInterval(stallTimer);
    stall.disarm();
    video.cancelVideoFrameCallback?.(cb);
    if (passRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(passRaf);
    passRaf = 0;
    stopVideoPump();
    overlay?.bitmap?.close?.(); overlay = null;
    faceTracker?.stop(); faceTracker = null;
    stopFollow();
    for (const entry of props.values()) entry.bitmap?.close?.();
    props.clear();
    shutdownClient(active?.client, active, new Error('stopped'));
    if (pending) { shutdownClient(pending.client, pending, new Error('stopped')); pending.fail?.(abortError('stopped')); }
    pending = null;
    video.srcObject = null;
    video.remove?.();
    outTrack?.stop();
    document.removeEventListener('visibilitychange', onVisibility);
    track.removeEventListener('ended', onEnded);
  }
  const abortError = message => Object.assign(new Error(message), {name: 'AbortError'});
  const infoFor = p => Object.freeze({
    modelId: p.entry.id, modelName: p.entry.name, family: p.selection.family, families: Object.freeze(p.selection.families.map(f => Object.freeze({family: f.family, ids: Object.freeze([...f.ids])}))), ops: p.prepared.ops, f16: p.prepared.f16, sharedDevice: p.prepared.sharedDevice, cooperative: p.prepared.cooperative,
    width: size.width, height: size.height, ratio: currentRatio(p.entry, size.width, size.height, p.prepared.ratio),
    defaults: Object.freeze(optionDefaults(p.entry)), supportsHold: holdsUncertainMask(p.entry),
  });
  let info = Object.freeze({
    modelId: selection.id, modelName: modelEntry(selection.id).name, family: selection.family,
    families: Object.freeze(selection.families.map(f => Object.freeze({family: f.family, ids: Object.freeze([...f.ids])}))),
    ops: preloaded?.ops ?? null, f16: preloaded ? preloaded.f16 : null, sharedDevice: preloaded ? preloaded.sharedDevice : null, cooperative: Boolean(cooperative), width: size.width, height: size.height,
    ratio: currentRatio(modelEntry(selection.id), size.width, size.height, preloaded?.ratio),
    defaults: Object.freeze(optionDefaults(modelEntry(selection.id))), supportsHold: holdsUncertainMask(modelEntry(selection.id)),
  });

  /** Load another model (id or family, resolved like createVideoEffects) in a second PixelLab worker while the current one keeps
   * producing frames into the same output track; swap once the new one has composited its first masked frame, then free the old one.
   * Resolves to the new info. The latest call wins: an earlier pending switch rejects with AbortError. On failure the old model keeps running. */
  async function setModel(request) {
    if (!switchable) throw new Error('setModel needs createVideoEffects({switchable: true}) (the default)');
    if (!live) throw new Error('setModel: effects are stopped');
    await opening;
    if (!active?.prepared) throw new Error('setModel: the first model failed to start');
    const sel = selectModel({width: size.width, height: size.height, model: request, shaderF16: gpuF16});
    const mine = ++generation;
    if (pending) { shutdownClient(pending.client, pending, abortError('superseded')); pending.fail?.(abortError('superseded by a newer setModel')); pending = null; }
    if (sel.id === active.entry.id) { onEvent({type: 'model', phase: 'switched', modelId: sel.id, unchanged: true}); return info; }
    onEvent({type: 'model', phase: 'switching', modelId: sel.id, from: active.entry.id});
    let p, failed;
    const failure = new Promise((_, reject) => { failed = reject; });
    failure.catch(() => {});
    const stand = {fail: error => failed(error), client: null};
    pending = stand;
    try {
      p = await Promise.race([openPipeline(sel, stand), failure]);
      if (mine !== generation || !live) { shutdownClient(p.client, p, abortError('superseded')); throw abortError('superseded by a newer setModel'); }
      p.fail = stand.fail; pending = p;
      feedPending();
      let firstTimer;
      const firstTimeout = new Promise((_, reject) => {
        firstTimer = setTimeout(() => reject(new Error(`Timed out waiting for the first frame from ${modelEntry(sel.id).name}`)), SWITCH_FIRST_FRAME_MS);
      });
      try { await Promise.race([p.firstFrame, failure, firstTimeout]); }
      finally { clearTimeout(firstTimer); }
      if (mine !== generation || !live) throw abortError('superseded by a newer setModel');
    } catch (error) {
      if (p && p !== active) shutdownClient(p.client, p, error);
      if (pending === stand || pending === p) pending = null;
      if (error.name !== 'AbortError') {
        log.warn(`Model switch to ${modelEntry(sel.id).name} failed; ${active?.entry.name} keeps running: ${error.message || error}`, {modelId: sel.id});
        onEvent({type: 'error', phase: 'switch', modelId: sel.id, message: error.message || String(error)});
      }
      throw error;
    }
    const old = active;
    // Keep the previous model's last picture on the output canvas until the new frame is copied.
    // The old worker stays alive until that copy, so a blank new surface cannot replace it.
    if (blit) blit.drawImage(p.surface, 0, 0, output.width, output.height);
    active = p; pending = null;
    if (!explicit.refine) opts.refine = optionDefaults(p.entry).refine;
    info = infoFor(p);
    resetStats();
    stall.arm();
    present(p);
    shutdownClient(old.client, old, new Error('replaced'));   // terminates the old worker: its segmenter, device and textures go with it
    log.info(`Switched to ${p.entry.name} (${p.entry.id}) from ${old.entry.name}; same output track`, {modelId: p.entry.id, from: old.entry.id});
    onEvent({type: 'model', phase: 'switched', modelId: p.entry.id, from: old.entry.id, info});
    reportState('live', {modelId: p.entry.id});
    return info;
  }

  /** Restart the segmenter worker after a stall. The output track stays the same. */
  let recovering = false;
  async function recover() {
    if (!live) throw new Error('recover: effects are stopped');
    if (recovering) throw new Error('recover: a restart is already running');
    try { await opening; }
    catch (error) { if (!active?.client) throw error; }
    if (!active?.client) throw new Error('recover: the pipeline is not running');
    recovering = true;
    generation++;
    if (pending) { shutdownClient(pending.client, pending, abortError('recovered')); pending.fail?.(abortError('recovered')); pending = null; }
    const sel = active.selection;
    onEvent({type: 'recover', phase: 'restarting', modelId: sel.id});
    const old = active;
    let next;
    try {
      next = await openPipeline(sel, {});
      if (!live) { shutdownClient(next.client, next, new Error('stopped')); throw new Error('recover: effects are stopped'); }
    } catch (error) {
      recovering = false;
      if (error?.message !== 'recover: effects are stopped' && live) onEvent({type: 'error', phase: 'recover', message: error?.message || String(error)});
      throw error;
    }
    active = next;
    info = infoFor(next);
    shutdownClient(old.client, old, new Error('recovered'));
    resetStats();
    stall.arm();
    recovering = false;
    onEvent({type: 'recover', phase: 'ready', modelId: next.entry.id});
    reportState('live', {modelId: next.entry.id});
    return info;
  }

  return {
    track: outTrack, stop, setModel, recover, ready,
    get modelId() { return active?.entry.id ?? selection.id; },
    get family() { return active?.selection.family ?? selection.family; },
    get info() { return info; },
    /** The model id being loaded by setModel, or null. */
    get switching() { return pending?.entry?.id ?? (pending ? 'loading' : null); },
    /** A frozen copy: {sent, drops, mask, compositeMs, outputFrames, gpuFrames, liveSince, delay}. delay = {n, last, mean, min, max (ms), basis}:
     *  age of the camera frame when its composite reached the output canvas (basis 'captureTime' or 'frame-callback', see above). */
    get status() { return status; },
    getStats() {
      const now = performance.now();
      for (const arr of Object.values(roll)) prune(arr, now);
      const inputSamples = roll.input.filter(sample => sample.presented != null);
      let inputFps = null;
      if (inputSamples.length >= 2) {
        const elapsed = (inputSamples.at(-1).t - inputSamples[0].t) / 1000;
        const frames = inputSamples.at(-1).presented - inputSamples[0].presented;
        if (elapsed > 0 && frames >= 0) inputFps = frames / elapsed;
      }
      if (inputFps == null) {
        const setting = track.getSettings?.().frameRate;
        if (typeof setting === 'number' && setting > 0) inputFps = setting;
      }
      return Object.freeze({
        ...stats, status, modelId: active?.entry.id ?? selection.id, props: propStats(),
        ingest: ingestFor(active),
        delay: {...delayStat.summary(), basis: delayStat.basis},
        fps: roll.output.length, modelFps: roll.mask.length, modelMs: meanOf(roll.mask), compositeMsMean: meanOf(roll.composite), inputFps,
      });
    },
    get running() { return live; },
    /** The models API for this source size: {camera, recommended, models: [...]} from models.json (see listModels). */
    models: () => listModels({width: size.width, height: size.height, shaderF16: gpuF16}),
    /** {sdk, sdkCommit, tract, tractCommit} */
    buildInfo,
    /** {mode: 'blur', blur: 'low'|'high'|'custom', strength: 0..100} | {mode: 'colour', colour} | {mode: 'image', bitmap}
     *  | {mode: 'video', video: HTMLVideoElement} (the page plays it, looping and muted; frames are pumped drop-if-busy). */
    setBackground: async next => {
      await opening;
      if (next?.mode === 'video' && !isBackgroundVideo(next.video)) throw new TypeError(VIDEO_ELEMENT_ERROR);
      if (next?.mode && !['blur', 'colour', 'image', 'video', 'none'].includes(next.mode)) throw new RangeError('background mode must be blur, colour, image, video, or none');
      if (next?.mode === 'blur' && next.blur !== undefined && !BLUR_LEVELS.includes(next.blur)) throw new RangeError(`blur must be one of ${BLUR_LEVELS.join(', ')}`);
      if (next?.mode && next.mode !== 'video') stopVideoPump();
      if (next && Object.prototype.hasOwnProperty.call(next, 'harmonize')) harmonize = Boolean(next.harmonize);
      bg = {...bg, ...next};
      if (bg.mode !== 'video') delete bg.video;
      await backgroundTo(active); if (pending?.prepared) await backgroundTo(pending);
      if (bg.mode === 'video') startVideoPump(bg.video);
    },
    setOptions(next) {
      checkOptions(next);
      if ('refine' in next) explicit.refine = true;
      if (next.hold === true && !supports(active.entry, 'holdUncertain')) log.warn(`${active.entry.name}: holdUncertain is unsupported (models.json); hold is ignored`);
      opts = {...opts, ...next};
    },
    /** Logo overlay (pulsefx-compositor/DESIGN.md): {bitmap | url | src, anchor, offset, size, opacity, blend, enabled}. With no
     *  source, updates the placement of the logo already set. Resolves once the logo is resident; on a failed load it emits
     *  {type: 'overlayerror'}, logs an error, rejects, and the video keeps running. */
    async setOverlay({bitmap, url, src, enabled = true, ...rest} = {}) {
      let opts, source;
      try {
        opts = normaliseOverlay(rest, overlay?.opts);
        source = await decodeLogo(bitmap ?? src ?? url);
        if (!source && !overlay?.bitmap) throw new Error('setOverlay needs bitmap, url or src the first time');
      } catch (error) { throw overlayError(error); }
      if (source) overlay?.bitmap?.close?.();
      overlay = {bitmap: source ?? overlay.bitmap, opts, enabled: Boolean(enabled)};
      const sendBitmap = Boolean(source);
      try {
        await Promise.all([active, pending].filter(p => p?.prepared).map(async p => {
          const copy = sendBitmap ? await createImageBitmap(overlay.bitmap) : undefined;
          return p.client.request('overlay', {...overlay.opts, enabled: overlay.enabled, bitmap: copy}, copy ? [copy] : []);
        }));
      } catch (error) { overlay.enabled = false; throw overlayError(error); }
      log.info(`overlay ${sendBitmap ? 'set' : 'updated'}: ${opts.anchor}, ${JSON.stringify(opts.size)}, opacity ${opts.opacity}, ${opts.blend}${overlay.enabled ? '' : ' (disabled)'}`);
      return {...opts, enabled: overlay.enabled};
    },
    async clearOverlay() {
      overlay?.bitmap?.close?.(); overlay = null;
      await Promise.all([active, pending].filter(p => p?.prepared).map(p => p.client.request('overlay', {clear: true})));
    },
    /** Head-locked prop (props-proposal/PROPOSAL.md section 3): {id, type: 'sticker' | 'mesh', src | url | bitmap, anchor,
     *  offset, scale, tilt, rotate, opacity, blend, occludeByMask, order, enabled}. Built-in ids (PROPS) need no source.
     *  The first call starts face tracking (tract wasm CPU worker). A failed load emits {type: 'properror'}, logs, rejects,
     *  and the video keeps running. Resolves to the normalised options. */
    async setProp(spec = {}) {
      await opening;
      let opts, bitmap, glb;
      try {
        const prev = props.get(spec?.id);
        opts = normaliseProp(spec, prev?.opts);
        const source = spec.bitmap ?? spec.src ?? spec.url ?? (prev ? undefined : BUILTIN_PROPS[opts.id]?.src);
        if (source === undefined && !prev) throw new Error(`setProp "${opts.id}" needs bitmap, url or src the first time`);
        if (opts.enabled && propsEnabled) startFace().catch(() => {});   // load-time pass: the tracker (models + wasm) loads while the assets download, not after
        if (source !== undefined) {
          if (opts.type === 'mesh') {
            const url = propAsset(source);
            performance.mark(`fx-prop-start:${opts.id}`);
            const response = await fetch(url).catch(error => { throw new Error(`could not fetch ${url}: ${error.message || error}`); });
            if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
            glb = await response.arrayBuffer();
            performance.measure(`fx-prop-fetch:${opts.id}`, `fx-prop-start:${opts.id}`);   // load timing (download), read by the perf harness
          } else bitmap = await decodeLogo(propAsset(source));
        }
        const entry = {opts, bitmap: bitmap ?? (source === undefined ? prev?.bitmap : undefined), glb: glb ?? (source === undefined ? prev?.glb : undefined)};
        if (bitmap && prev?.bitmap) prev.bitmap.close?.();
        props.set(opts.id, entry);
        const send = source !== undefined;
        await Promise.all([active, pending].filter(p => p?.prepared).map(async p => {
          const prop = send ? await propPayload(entry) : {...opts};
          return propsRequest(p, {op: 'set', prop, canonical}, send ? [prop.bitmap, prop.glb].filter(Boolean) : []);
        }));
      } catch (error) { throw propError(error); }
      log.info(`prop ${opts.id} set: ${opts.type}, ${opts.anchor}, scale ${opts.scale}${opts.render === 'flame' ? ', render flame (WGSL shader, sheet fallback)' : ''}${opts.animation ? `, sheet ${opts.animation.cols}x${opts.animation.rows} @ ${opts.animation.fps} fps` : ''}${opts.audioReactive?.enabled ? `, follows audio level (sensitivity ${opts.audioReactive.sensitivity})` : ''}${opts.enabled ? '' : ' (disabled)'}`);
      if (opts.audioReactive?.enabled) sendLevel(audioLevel.level, true);
      if (wantsFace()) startFace().catch(() => {});
      return opts;
    },
    /** Remove one prop, or all with no id. */
    async clearProp(id) {
      if (id === undefined || id === null) { for (const e of props.values()) e.bitmap?.close?.(); props.clear(); }
      else { props.get(id)?.bitmap?.close?.(); props.delete(id); }
      await Promise.all([active, pending].filter(p => p?.prepared).map(p => propsRequest(p, {op: 'clear', id: id ?? undefined})));
    },
    /** Audio-reactive props: set the live level by hand (0..1, already smoothed). Flame props with audioReactive.enabled use
     *  it; others ignore it. Stops followAudioLevel. */
    setPropLevel(level) {
      stopFollow();
      const v = Number(level);
      sendLevel(Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0, true);
    },
    /** Audio-reactive props: follow an audio MediaStreamTrack (normally the processed pulsefx-audio output, or the call's mic track).
     *  Read-only tap: an AnalyserNode that is not connected to the speakers, so the audio pipeline is unchanged (track in,
     *  track out). opts: {context (AudioContext to reuse), attackMs 40, releaseMs 350, floorDb -50, ceilDb -12, intervalMs 33,
     *  label}. null stops following and returns the flame to its idle loop. Resolves to the follower options. */
    followAudioLevel(track, opts = {}) {
      stopFollow();
      if (!track) { sendLevel(0, true); log.info('audio level: stopped'); return null; }
      const o = normaliseLevelOptions(opts);
      audioLevel.follower = createAudioLevel(track, {...o, context: opts.context});
      audioLevel.source = opts.label ?? track.label ?? 'audio track';
      audioLevel.timer = setInterval(() => {
        if (track.readyState === 'ended') { stopFollow(); sendLevel(0, true); return; }
        const r = audioLevel.follower.read(performance.now()); audioLevel.db = r.db; sendLevel(r.level);
      }, Math.max(10, opts.intervalMs ?? 33));
      log.info(`audio level: following ${audioLevel.source} (attack ${o.attackMs} ms, release ${o.releaseMs} ms, ${o.floorDb}..${o.ceilDb} dBFS)`);
      return o;
    },
    /** Debug: emit {type: 'facedebug', face: {landmarks (xy, output px), box, crop, width, height} | null} for every face run,
     *  so the page can draw the landmarks over the output. Starts the face tracker even with no prop set. */
    setFaceDebug(on) {
      faceDebug = Boolean(on);
      faceTracker?.setDebug(wantsLandmarks());
      if (faceDebug) startFace().catch(() => {}); else onEvent({type: 'facedebug', face: null});
    },
    /** Mood cloud and seasonal background. `season` is off | snow | autumn-leaves | cherry-blossom | summer | auto (local month).
     *  `preview` forces the cloud's picture; `live` uses the landmarker (mouth-corner drop and brow lowering, with hysteresis).
     *  Not a prop, so it does not take a MAX_PROPS slot. The particles ride the existing props message. */
    async setWeather(next = {}) {
      weather = normaliseWeather(next, weather);
      const weatherActive = weather.cloud || weather.season !== 'off';
      if (weatherActive) propsEnabled = true;
      await opening;
      faceTracker?.setDebug(wantsLandmarks());
      if (weather.cloud) startFace().catch(() => {});
      await Promise.all([active, pending].filter(p => p?.prepared).map(p => propsRequest(p, {op: 'set', prop: {weather}})));
      log.info(`weather: cloud ${weather.cloud ? 'on' : 'off'} (${weather.preview}), season ${weather.season}, density ${weather.density}`);
      return weather;
    },
    /** Switch the landmarker live ('fast' | 'accurate', see FACE_LANDMARKERS): the face worker is replaced (its models reload,
     *  about a second) and the props keep their last head until the new tracker reports. Resolves to the kind in use. */
    async setFaceModel(kind) {
      if (!FACE_LANDMARKERS[kind]) throw new Error(`setFaceModel: unknown landmarker "${kind}" (use ${Object.keys(FACE_LANDMARKERS).join(' or ')})`);
      if (kind === faceLandmarker) return kind;
      faceLandmarker = kind;
      if (faceTracker) { faceTracker.stop(); faceTracker = null; if (wantsFace()) await startFace().catch(() => {}); }
      onEvent({type: 'facemodel', model: kind});
      log.info(`face landmarker: ${FACE_LANDMARKERS[kind].label}`);
      return kind;
    },
    /** Load-time pass: build the prop pass in the video worker ahead of the first setProp (shader fetch + pipeline compile, ~30 ms
     *  on a desktop, more on a phone), disabled until a prop is set. {face: true} also starts the face tracker (models + wasm) now.
     *  Safe to call any time, any number of times; resolves when ready, never rejects (a failure surfaces on the first setProp). */
    async warmProps({face: withFace = false} = {}) {
      try {
        await opening;
        await Promise.all([active, pending].filter(p => p?.prepared).map(p => ensureProps(p, false).promise));
        if (withFace) await startFace();
      } catch { /* the first setProp reports it */ }
    },
    /** The props set with setProp (normalised options). */
    get props() { return [...props.values()].map(e => e.opts); },
    /** Flip a pass on or off on the next frame, with no re-upload and no rebuild. Passes: 'overlay', 'props'. */
    async setEnabled(pass, enabled) {
      if (!PASSES.includes(pass)) throw new RangeError(`setEnabled: unknown pass "${pass}" (known: ${PASSES.join(', ')})`);
      if (pass === 'props') {
        propsEnabled = Boolean(enabled);
        await Promise.all([active, pending].filter(p => p?.prepared).map(p => propsRequest(p, {op: 'enabled', enabled: propsEnabled, canonical})));
        if (wantsFace()) startFace().catch(() => {});
        return;
      }
      if (!overlay) { if (enabled) log.warn("setEnabled('overlay', true) before setOverlay: nothing to show"); return; }
      overlay.enabled = Boolean(enabled);
      await Promise.all([active, pending].filter(p => p?.prepared).map(p => p.client.request('overlay', {...overlay.opts, enabled: overlay.enabled})));
    },
    setHarmonize(enabled) { harmonize = Boolean(enabled); return Promise.all([active, pending].filter(p => p?.prepared).map(p => p.client.request('harmonize', {enabled: harmonize}))); },
    setHold(enabled) { opts.hold = Boolean(enabled); return Promise.all([active, pending].filter(p => p?.prepared).map(p => p.client.request('hold', {enabled: opts.hold}))); },
  };
}
