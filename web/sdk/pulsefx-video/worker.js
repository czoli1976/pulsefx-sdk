// Runs the segmenter and the compositor off the page's thread, on one WebGPU device or on two.
import {segmenterCovers} from './prepare.mjs';
const stamp = new URL(import.meta.url).searchParams.get('stamp') || Date.now();
// fx-sdk adaptation: PixelLab's flat file layout mapped onto the SDK packages (same files, different folders).
const PATHS = {'models.mjs': '../fx-inference/models.mjs', 'pairing.mjs': '../pulsefx-compositor/pairing.mjs', 'firefox-poll.mjs': '../pulsefx-core/firefox-poll.mjs', 'cooperative.mjs': '../pulsefx-core/cooperative.mjs', 'compositor.js': './compositor.js', 'compositor-factory.mjs': './compositor-factory.mjs', 'prop-pass.mjs': '../pulsefx-compositor/prop-pass.mjs'};
const stamped = file => import(`${PATHS[file]}?stamp=${stamp}`);
// The page posts the first command as soon as the worker is created. A top-level
// await yields before onmessage exists, and Chrome drops that message, so the
// canvas is transferred and never drawn. Load the modules in the handler instead.
let model, modelUrl, cacheKey, rvmScale, formatR, holdsUncertainMask, runsF16, sharesDeviceByDefault, shouldWarp, isFirefox, createCompletionPoll, usesCooperative;
const modulesReady = Promise.all([
  stamped('models.mjs'), stamped('pairing.mjs'), stamped('firefox-poll.mjs'), stamped('cooperative.mjs'),
]).then(([models, pairing, firefoxPoll, cooperative]) => {
  ({model, modelUrl, cacheKey, rvmScale, formatR, holdsUncertainMask, runsF16, sharesDeviceByDefault} = models);
  shouldWarp = pairing.shouldWarp;
  ({isFirefox, createCompletionPoll} = firefoxPoll);
  ({usesCooperative} = cooperative);
});

let modulePromise, segmenter, tractDevice, composer, device, frameCanvas, frameContext, modelCanvas, modelContext, mask, gpuFrames = 0, framesSeen = 0, inferredFrame = 0, motion = false;
let tractPoll, compositePoll;
let Compositor = null;
let outputCanvas = null;
let sharedDevice = false;
let compositorBackend = 'webgpu';
let segWidth = 0;
let segHeight = 0;
let recovering = null;
let deviceRecovering = false;
let recoveryCount = 0;
// Last background the page asked for. Device loss rebuilds the compositor, then puts this back.
let background = {mode: 'blur', blur: 'high', strength: 50, harmonize: false, colour: null};
// Set while a new R factor is installed, so the in-flight mask can finish and the next one waits.
let holdInference = false;
let canHold = false;
let rvmSize = null;
// Set by `prepare` (and by `init` when the page did not prepare): weights, plan, warm_up.
let segmenterReady = null;
let cooperativeArmed = false;
// How the latest camera frame was drawn. A finished mask is shown with these,
// instead of waiting for the next camera frame.
let shown = null;
// Newest camera VideoFrame, kept open so inference can read it in place. Null on the bitmap path.
let latest = null;
// The picture last counted on the output. Redrawing that same picture is not a new frame.
let lastPresented = null;
// Last mask / view / refine that were actually drawn to the canvas (skip unchanged composites when Motion is off).
let lastPresentedMaskId = -1;
let lastDrawnRefine = null;
let lastDrawnView = null;
// Composited frames submitted and not finished yet. Past this a new frame is dropped rather than
// queued, so latency stays bounded.
const MAX_GPU_FRAMES = 3;
const DOWNLOAD_STALL_MS = 30000;
const post = message => postMessage(message);
// fx-sdk adaptation: diagnostics go to the page's SDK logger (pulsefx-core/logger.mjs) as {log: {level, message, data}}.
const log = (level, message, data) => post({log: {level, message, data}});

async function wasm() {
  if (!modulePromise) modulePromise = (async () => {
    if (!self.navigator.gpu) throw new Error('This browser has no WebGPU in workers.');
    post({status: 'Loading Rust / Wasm…'});
    // fx-sdk adaptation: the wasm is compiled by pulsefx-core/load-wasm.mjs (Cache Storage 'fx-wasm' keyed by models.json wasm sha256,
    // MIME-resilient streaming compile) and handed to the unchanged glue as a WebAssembly.Module.
    const [loaded, {loadWasm}, {MANIFEST}] = await Promise.all([import('./pkg/pulsefx_video.js'), import('../pulsefx-core/load-wasm.mjs'), stamped('models.mjs')]);
    await loaded.default({module_or_path: await loadWasm(new URL('./pkg/pulsefx_video_bg.wasm', import.meta.url), {sha256: MANIFEST.wasm?.['pulsefx_video_bg.wasm']?.sha256, log})});
    return loaded;
  })();
  return modulePromise;
}

// The model file, from this browser's cache when an earlier visit stored it.
// fx-sdk adaptation (listed): same Cache API cache ('pixel-lab-models') and the same streamed download, with
//  - the cache key taken from the manifest's unique `file` (cacheKey), so the two MediaPipe NNEF archives never
//    share a key; an entry PixelLab stored under its URL is found once, verified and moved to the new key;
//  - SHA-256 (crypto.subtle) checked after a download and on every cache hit when the manifest has a sha256: a mismatch
//    logs an error, deletes the cached entry and refuses to load;
//  - diagnostics through the SDK logger.
async function sha256Hex(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
}
async function verified(m, bytes, where) {
  if (!m.sha256) { log('info', `${m.name}: no sha256 in models.json, integrity not checked`, {model: m.id}); return true; }
  const hex = await sha256Hex(bytes);
  if (hex === m.sha256) { log('info', `${m.name}: sha256 ok (${hex.slice(0, 8)}…, ${where})`, {model: m.id}); return true; }
  log('error', `${m.name}: sha256 mismatch (${where}): got ${hex.slice(0, 12)}…, models.json says ${m.sha256.slice(0, 12)}…`, {model: m.id, got: hex, expected: m.sha256});
  return false;
}
async function download(m) {
  const url = modelUrl(m);
  const absolute = new URL(url, self.location.href).href;
  const key = cacheKey(m, self.location.origin);
  log('info', `${m.name}: ${absolute}`, {model: m.id, url: absolute, file: m.manifest?.file, bytes: m.bytes});
  const fail = message => { log('error', message, {model: m.id, url: absolute}); return new Error(message); };
  const cache = await caches.open('pixel-lab-models').catch(error => {
    log('warn', `Cache API unavailable (${error?.message || error}); ${m.name} is downloaded on every load`, {model: m.id});
    return null;
  });
  let cachedKey = key;
  let cached = await cache?.match(key);
  if (!cached && cache) { cached = await cache.match(url); cachedKey = url; }   // PixelLab keyed by URL: migrate once
  if (cached) {
    const bytes = new Uint8Array(await cached.arrayBuffer());
    if (!(await verified(m, bytes, 'cache'))) {
      await cache.delete(cachedKey).catch(() => {});
      throw fail(`${m.name}: the cached file failed the SHA-256 check and was deleted; reload to download it again`);
    }
    if (cachedKey !== key) {
      await cache.put(key, new Response(bytes)).catch(() => {});
      await cache.delete(cachedKey).catch(() => {});
      log('info', `${m.name}: cache hit (moved from the URL key to ${m.manifest?.file})`, {model: m.id, key});
    } else log('info', `${m.name}: cache hit (${m.manifest?.file})`, {model: m.id, key});
    return bytes;
  }
  log('info', `${m.name}: not cached, downloading ${(m.bytes / 1e6).toFixed(1)} MB`, {model: m.id});
  const response = await fetch(url).catch(error => { throw fail(`${m.name}: download failed: ${error?.message || error}`); });
  if (!response.ok) throw fail(`${url}: HTTP ${response.status}`);
  const bytes = new Uint8Array(m.bytes);
  const reader = response.body.getReader();
  let loaded = 0, decile = 0;
  for (;;) {
    let timer;
    const stalled = new Promise((_, reject) => (timer = setTimeout(() => reject(fail(`${m.name}: download stalled at ${(loaded / 1e6).toFixed(1)} MB`)), DOWNLOAD_STALL_MS)));
    const {done, value} = await Promise.race([reader.read(), stalled]).finally(() => clearTimeout(timer));
    if (done) break;
    if (loaded + value.length > bytes.length) throw fail(`${m.name}: more bytes than expected`);
    bytes.set(value, loaded);
    loaded += value.length;
    post({download: loaded / m.bytes, status: `Downloading ${m.name}: ${(loaded / 1e6).toFixed(1)} / ${(m.bytes / 1e6).toFixed(1)} MB`});
    const d = Math.floor((loaded / m.bytes) * 10);
    if (d > decile) { decile = d; log('debug', `${m.name}: ${(loaded / 1e6).toFixed(1)} / ${(m.bytes / 1e6).toFixed(1)} MB (${d * 10}%)`, {model: m.id}); }
  }
  if (loaded !== m.bytes) throw fail(`${m.name}: got ${loaded} bytes, expected ${m.bytes}`);
  log('info', `${m.name}: download complete (${(loaded / 1e6).toFixed(1)} MB)`, {model: m.id});
  if (!(await verified(m, bytes, 'download'))) throw fail(`${m.name}: refusing to load a file that failed the SHA-256 check`);
  await cache?.put(key, new Response(bytes)).catch(error => log('warn', `${m.name}: could not store in the cache: ${error?.message || error}`, {model: m.id}));
  return bytes;
}

function audit(runner) {
  const nodes = JSON.parse(runner.graph()).nodes;
  const glue = new Set(['Source', 'Const', 'DeviceSyncToDevice', 'DeviceSyncToHost']);
  const gpu = op => op.startsWith('Wgpu') || op.startsWith('Gpu');
  const fallback = nodes.filter(node => !gpu(node.op_name) && !glue.has(node.op_name));
  if (fallback.length) throw new Error(`CPU compute fallback: ${fallback.map(node => node.op_name).join(', ')}`);
  return nodes.filter(node => gpu(node.op_name)).length;
}

// Pack an RGBA mask to r8unorm on the tract device before the CPU readback.
const MASK_PACK_WGSL = `
@vertex fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[vi], 0.0, 1.0);
}
@group(0) @binding(0) var src: texture_2d<f32>;
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let dims = vec2i(textureDimensions(src));
  let coord = min(vec2i(pos.xy), dims - vec2i(1, 1));
  let m = textureLoad(src, coord, 0).r;
  return vec4f(m, 0.0, 0.0, 1.0);
}
`;

// The compositor has a GPU device of its own. A device's queue runs in order, so on tract's device
// every composite would wait behind the inference before it; here the camera is composited at its
// own rate with the latest mask, and each finished mask is copied across, once per inference.
class MaskRelay {
  constructor(source, target, width, height) {
    Object.assign(this, {source, target, width, height, busy: false});
    // r8unorm readback: one byte per texel; WebGPU requires bytesPerRow multiple of 256.
    this.bytesPerRow = Math.ceil(width / 256) * 256;
    this.staging = tractDevice.createBuffer({size: this.bytesPerRow * height, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
    this.packed = tractDevice.createTexture({
      size: [width, height], format: 'r8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING,
    });
    const module = tractDevice.createShaderModule({code: MASK_PACK_WGSL});
    this.packPipeline = tractDevice.createRenderPipeline({
      layout: 'auto',
      vertex: {module, entryPoint: 'vs'},
      fragment: {module, entryPoint: 'fs', targets: [{format: 'r8unorm'}]},
      primitive: {topology: 'triangle-list'},
    });
    this.packBindGroup = tractDevice.createBindGroup({
      layout: this.packPipeline.getBindGroupLayout(0),
      entries: [{binding: 0, resource: source.createView()}],
    });
  }

  // Run tract on the latest frame; resolves once the packed r8unorm mask is copied.
  async infer() {
    this.busy = true;
    try {
      const started = performance.now();
      runModel();
      const encoder = tractDevice.createCommandEncoder({label: 'mask pack+readback'});
      const pass = encoder.beginRenderPass({
        colorAttachments: [{
          view: this.packed.createView(),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: {r: 0, g: 0, b: 0, a: 1},
        }],
      });
      pass.setPipeline(this.packPipeline);
      pass.setBindGroup(0, this.packBindGroup);
      pass.draw(3);
      pass.end();
      encoder.copyTextureToBuffer({texture: this.packed}, {buffer: this.staging, bytesPerRow: this.bytesPerRow}, [this.width, this.height]);
      tractDevice.queue.submit([encoder.finish()]);
      await tractPoll.track(this.staging.mapAsync(GPUMapMode.READ));
      const mapped = new Uint8Array(this.staging.getMappedRange());
      mapped.stride = this.bytesPerRow;
      if (compositorBackend === 'webgl2') composer.uploadMask(mapped, this.width, this.height);
      else device.queue.writeTexture({texture: this.target}, mapped, {bytesPerRow: this.bytesPerRow}, [this.width, this.height]);
      this.staging.unmap();
      composer.setMaskFrame(this.frameId);
      post({mask: performance.now() - started});
      // The camera loop only draws on a new video frame. Show this mask on the
      // frame already uploaded, so a fast model is not held for a whole frame.
      showMask();
    } finally {
      this.busy = false;
    }
  }
}

// The compositor runs on tract's device and samples tract's mask texture, so nothing is copied.
// Composites queue behind the inference before them, which a fast model keeps short. Busy until
// the GPU finishes the inference, so inferences never pile up ahead of the composites.
class SharedMask {
  constructor() {
    this.busy = false;
  }

  async infer() {
    this.busy = true;
    try {
      const started = performance.now();
      runModel();
      // Covers what is submitted so far, which is the inference without the composite.
      const inferred = tractPoll.track(tractDevice.queue.onSubmittedWorkDone());
      composer.setMaskFrame(this.frameId);
      showMask();
      await inferred;
      post({mask: performance.now() - started});
    } finally {
      this.busy = false;
    }
  }
}

// Composite the latest uploaded frame again. Skipped when too many draws are
// still on the GPU; the next camera frame shows the mask instead.
// The checkbox asks for the fill. A frame inference is already computing waits
// for that mask. Only a camera frame that will not get one is warped.
function warpNow(frameId) {
  return shouldWarp(motion, frameId, inferredFrame, composer.maskFrameId);
}

function showMask() {
  if (!shown || gpuFrames >= MAX_GPU_FRAMES) return;
  present(composer.draw(shown.refine, shown.view, {frameId: framesSeen, motion: warpNow(framesSeen), hold: shown.hold}));
}

// Count a composited picture once. A held frame is drawn on every camera frame,
// and only the first of those draws is a new output frame.
function present(drawn) {
  const advanced = drawn.presented !== lastPresented;
  lastPresented = drawn.presented;
  lastPresentedMaskId = composer?.maskFrameId ?? lastPresentedMaskId;
  lastDrawnRefine = shown?.refine ?? lastDrawnRefine;
  lastDrawnView = shown?.view ?? lastDrawnView;
  const submitted = performance.now();
  gpuFrames++;
  const done = typeof composer.submitted === 'function' ? composer.submitted() : compositePoll.track(device.queue.onSubmittedWorkDone());
  Promise.resolve(done).then(() => {
    gpuFrames--;
    post({compositeMs: performance.now() - submitted, advanced, warped: drawn.warped, held: drawn.held, synced: drawn.synced, overlay: drawn.overlay, props: drawn.props});
  }, () => { gpuFrames--; });
}

// Motion off: the held mask picture is unchanged until a new mask lands (showMask draws those).
function holdStillBlending() {
  if (!composer?.hold) return false;
  return composer.smoothedMaskId !== composer.maskFrameId || !composer.holdRead;
}
function propsOrOverlayNeedRedraw() {
  // Head-locked props move every frame; a static overlay on an unchanged held picture does not.
  if (composer?.props?.enabled) return true;
  return false;
}
function canSkipRepeatComposite({refine, view}) {
  if (motion) return false;
  if (lastPresented == null || composer.maskFrameId < 0) return false;
  if (composer.maskFrameId !== lastPresentedMaskId) return false;
  if (holdStillBlending()) return false;
  if (propsOrOverlayNeedRedraw()) return false;
  if (refine !== lastDrawnRefine || view !== lastDrawnView) return false;
  return true;
}

function runModel() {
  if (latest && typeof segmenter.run_frame === 'function') segmenter.run_frame(latest.frame, latest.crop);
  else segmenter.run(modelCanvas);
}

// Whether this GPU device can read a VideoFrame in place. A browser without it gets ImageBitmaps.
async function importsVideoFrames(gpu) {
  if (typeof VideoFrame === 'undefined' || typeof gpu.importExternalTexture !== 'function') return false;
  let frame;
  try {
    const canvas = new OffscreenCanvas(2, 2);
    canvas.getContext('2d').fillRect(0, 0, 2, 2);
    frame = new VideoFrame(canvas, {timestamp: 0});
    gpu.pushErrorScope('validation');
    try { gpu.importExternalTexture({source: frame}); }
    finally { if (await gpu.popErrorScope()) return false; }
    return true;
  } catch {
    return false;
  } finally {
    frame?.close();
  }
}

function keepLatest(frame, crop) {
  latest?.frame.close();
  latest = frame && {frame, crop};
}

function applyKnobs(wasmNs, knobs) {
  const set = wasmNs.set_tract_knob;
  if (typeof set !== 'function' || !knobs) return [];
  const applied = [];
  for (const [name, value] of Object.entries(knobs)) {
    set(name, String(value));
    applied.push(name);
  }
  return applied;
}

// Start an inference on the latest camera frame if none is running. When a mask lands and a newer
// frame is already there, the next inference starts at once instead of waiting for the next frame.
function inferLatest() {
  if (holdInference || deviceRecovering || mask.busy || inferredFrame === framesSeen) return;
  inferredFrame = framesSeen;
  mask.frameId = inferredFrame;
  composer.setInferenceFrame(inferredFrame);
  if (motion) composer.captureKey(inferredFrame);
  if (!latest) modelContext.drawImage(frameCanvas, 0, 0, modelCanvas.width, modelCanvas.height);
  mask.infer().then(inferLatest, error => post({fatal: `Inference failed: ${error?.message || error}`}));
}

function makePoll(gpu) {
  return createCompletionPoll({
    firefox: isFirefox(navigator.userAgent),
    device: gpu,
    schedule: (fn, ms) => setTimeout(fn, ms),
    clear: id => clearTimeout(id),
  });
}

function lostReason(reason) {
  return String(reason || '').toLowerCase();
}

function beginRecovery(gpu, info) {
  if (lostReason(info?.reason) === 'destroyed') return;
  recoveryCount++;
  deviceRecovering = true;
  recovering = (recovering || Promise.resolve()).then(() => recoverDevice(gpu, info)).catch(error => {
    post({fatal: `WebGPU device lost: ${error?.message || error}`});
  }).finally(() => {
    recoveryCount--;
    if (recoveryCount === 0) deviceRecovering = false;
  });
}

function watchDevice(gpu) {
  if (!gpu || gpu.__fxWatched) return;
  gpu.__fxWatched = true;
  gpu.addEventListener('uncapturederror', event => post({fatal: `WebGPU: ${event.error.message}`}));
  gpu.lost.then(info => beginRecovery(gpu, info));
}

function watchTractLoss(seg, gpu) {
  if (!seg || typeof seg.on_device_lost !== 'function' || !gpu || gpu.__fxTractLoss) return;
  gpu.__fxTractLoss = true;
  seg.on_device_lost((reason, message) => beginRecovery(gpu, {reason, message}));
}

async function compileSegmenter(seg, canvas) {
  if (!seg || !canvas) return;
  if (typeof seg.compile_pipelines === 'function') {
    await seg.compile_pipelines(canvas);
    return;
  }
  if (typeof seg.warm_up === 'function') seg.warm_up(canvas);
}

function restoreComposer(next, previous) {
  if (!next) return;
  next.setHarmonize(background.harmonize);
  if (background.mode === 'colour' && background.colour) next.setColour(background.colour);
  else if (background.mode === 'image' && previous?.imageCanvas) next.setImage(previous.imageCanvas);
  else if (background.mode === 'none') next.setNone();
  else next.setBlur(background.blur || 'high', background.strength ?? 50);
  next.setHold(previous ? previous.hold : canHold);
}

// segmenter.rebind() replaces the tract device and the mask texture. Pipelines on the
// lost device are dead, so the compositor (and a two-device relay) are built again.
// `device: 'lost'` is posted first so the page can pause its stall watchdog until `rebound`.
async function recoverDevice(gpu, info) {
  if (typeof segmenter?.rebind !== 'function') {
    post({fatal: `WebGPU device lost: ${info.message}`});
    return;
  }
  // A second loss notice for a device this recovery already replaced is ignored.
  if (gpu !== tractDevice && gpu !== device) return;
  const tractLost = gpu === tractDevice;
  const compositeLost = gpu === device;
  post({device: 'lost', message: info.message});
  holdInference = true;
  try {
    while (mask?.busy) await new Promise(resolve => setTimeout(resolve, 5));
    if (tractLost) {
      await segmenter.rebind();
      tractDevice = segmenter.device();
      tractPoll = makePoll(tractDevice);
      watchDevice(tractDevice);
      watchTractLoss(segmenter, tractDevice);
      await compileSegmenter(segmenter, modelCanvas);
    }
    if (sharedDevice || compositorBackend === 'webgl2') device = tractDevice;
    else if (compositeLost) {
      const adapter = await navigator.gpu.requestAdapter({powerPreference: 'high-performance'});
      if (!adapter) throw new Error('no WebGPU adapter after device loss');
      device = await adapter.requestDevice();
    }
    compositePoll = compositorBackend === 'webgl2' ? {track: promise => promise} : (device === tractDevice ? tractPoll : makePoll(device));
    // Loss during prepare, before the output canvas exists: the segmenter is rebound and init builds the compositor.
    if (!composer || !outputCanvas) {
      post({device: 'rebound', message: info.message});
      return;
    }
    const previous = composer;
    if (sharedDevice || compositeLost || tractLost) {
      const target = compositorBackend === 'webgl2'
        ? {width: segWidth, height: segHeight}
        : (sharedDevice || device === tractDevice
          ? segmenter.mask_texture()
          : device.createTexture({size: [segWidth, segHeight], format: 'r8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST}));
      mask = (sharedDevice || (compositorBackend === 'webgpu' && device === tractDevice)) ? new SharedMask() : new MaskRelay(segmenter.mask_texture(), target, segWidth, segHeight);
      const factory = await stamped('compositor-factory.mjs');
      composer = await factory.createLiveCompositor({backend: compositorBackend, device, maskTexture: target, canvas: outputCanvas});
      restoreComposer(composer, previous);
      composer.props = null;
    } else if (tractLost) {
      mask = new MaskRelay(segmenter.mask_texture(), mask.target, segWidth, segHeight);
    }
    watchDevice(tractDevice);
    if (compositorBackend === 'webgpu') watchDevice(device);
    inferredFrame = -1;
    post({device: 'rebound', message: info.message});
  } catch (error) {
    post({fatal: `WebGPU device lost: ${error?.message || error}`});
  } finally {
    holdInference = false;
    if (mask && composer) inferLatest();
  }
}

// Download weights, build the segmenter and warm it up. No canvas: the page can do this
// before the camera exists. `init` calls it only when a previous prepare does not cover the size.
async function prepareSegmenter(payload, size) {
  const m = model(payload.model);
  const [wasmNs, bytes] = await Promise.all([wasm(), download(m)]);
  const {Segmenter, use_cooperative_matrices: useCooperativeMatrices} = wasmNs;
  const width = m.kind === 'rvm' ? size.width : m.width;
  const height = m.kind === 'rvm' ? size.height : m.height;
  const ratio = m.kind === 'rvm' ? rvmScale(width, height, payload.ratio) : undefined;
  post({prepare: 0.1, status: `Preparing ${m.name} on WebGPU…`});
  if (payload.cooperative && !cooperativeArmed) {
    useCooperativeMatrices();
    cooperativeArmed = true;
  }
  const knobsApplied = applyKnobs(wasmNs, payload.knobs);
  segmenter = m.kind === 'rvm'
    ? await Segmenter.create_rvm(bytes, width, height, ratio)
    : await Segmenter.create(bytes, width, height, m.mean, m.std, runsF16(m, payload.f16));
  post({prepare: 0.55, status: `Preparing ${m.name} on WebGPU…`});
  const ops = audit(segmenter);
  tractDevice = segmenter.device();
  watchDevice(tractDevice);
  watchTractLoss(segmenter, tractDevice);
  modelCanvas = new OffscreenCanvas(width, height);
  modelContext = modelCanvas.getContext('2d');
  await compileSegmenter(segmenter, modelCanvas);
  segmenterReady = {modelId: m.id, kind: m.kind, width, height, ratio, ops, knobsApplied};
  return segmenterReady;
}

async function command(type, payload) {
  // Size-only preload. The page later sends `init` with the canvas; that skips download and warm_up
  // when this prepare still covers the model and (for RVM) the size.
  if (type === 'prepare') {
    const size = payload.size;
    if (!(size?.width > 0) || !(size?.height > 0)) throw new Error('prepare needs width and height');
    await prepareSegmenter(payload, size);
    return {ops: segmenterReady.ops, ratio: segmenterReady.ratio, width: segmenterReady.width, height: segmenterReady.height, warmed: true};
  }
  // Close the VideoFrame kept for in-place inference before the page terminates this worker.
  if (type === 'release') {
    keepLatest(null);
    return {};
  }
  if (type === 'init') {
    const m = model(payload.model);
    const canvasSize = {width: payload.canvas.width, height: payload.canvas.height};
    const covered = segmenterCovers(segmenterReady, {modelId: m.id, width: canvasSize.width, height: canvasSize.height, kind: m.kind});
    const compositorP = stamped('compositor-factory.mjs');
    if (!covered) await prepareSegmenter(payload, canvasSize);
    const compositorMod = await compositorP;
    const {width, height, ratio, ops, knobsApplied} = segmenterReady;
    compositorBackend = payload.compositorBackend === 'webgl2' ? 'webgl2' : 'webgpu';
    // WebGL2 cannot share Tract's WebGPU device or sample its mask texture.
    const shared = compositorBackend === 'webgpu' && (payload.sharedDevice ?? sharesDeviceByDefault(m));
    sharedDevice = shared;
    segWidth = width;
    segHeight = height;
    outputCanvas = payload.canvas;
    device = shared
      ? tractDevice
      : compositorBackend === 'webgl2'
        ? tractDevice
        : await (await navigator.gpu.requestAdapter({powerPreference: 'high-performance'})).requestDevice();
    tractPoll = makePoll(tractDevice);
    compositePoll = shared ? tractPoll : (compositorBackend === 'webgl2' ? {track: promise => promise} : makePoll(device));
    watchDevice(tractDevice);
    if (compositorBackend === 'webgpu') watchDevice(device);
    watchTractLoss(segmenter, tractDevice);
    let target;
    if (shared) {
      target = segmenter.mask_texture();
      mask = new SharedMask();
    } else {
      // The compositor samples mask `.r`; the relay packs to r8unorm before readback/upload.
      target = compositorBackend === 'webgl2'
        ? {width, height}
        : device.createTexture({size: [width, height], format: 'r8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
      mask = new MaskRelay(segmenter.mask_texture(), target, width, height);
    }
    post({prepare: 0.8, status: `Preparing ${m.name} on ${compositorBackend === 'webgl2' ? 'WebGL2' : 'WebGPU'}…`});
    composer = await compositorMod.createLiveCompositor({backend: compositorBackend, device, maskTexture: target, canvas: payload.canvas});
    post({prepare: 1, status: `Preparing ${m.name} on ${compositorBackend === 'webgl2' ? 'WebGL2' : 'WebGPU'}…`});
    canHold = holdsUncertainMask(m);
    composer.setHold(canHold);
    frameCanvas = new OffscreenCanvas(payload.canvas.width, payload.canvas.height);
    frameContext = frameCanvas.getContext('2d');
    framesSeen = inferredFrame = 0;
    lastPresented = null;
    lastPresentedMaskId = -1;
    lastDrawnRefine = lastDrawnView = null;
    keepLatest(null);
    rvmSize = m.kind === 'rvm' ? {width, height} : null;
    const videoFrames = compositorBackend === 'webgpu' && await importsVideoFrames(tractDevice) && await importsVideoFrames(device);
    return {
      ops, ratio, f16: runsF16(m, payload.f16), cooperative: usesCooperative(tractDevice), sharedDevice: shared,
      videoFrames, runFrame: typeof segmenter.run_frame === 'function', knobsApplied, compositorBackend,
    };
  }
  if (type === 'ratio') {
    if (!rvmSize) throw new Error('R factor is only for RVM');
    const ratio = rvmScale(rvmSize.width, rvmSize.height, payload.ratio);
    holdInference = true;
    try {
      while (mask?.busy) await new Promise(resolve => setTimeout(resolve, 5));
      post({status: `Preparing R=${formatR(ratio)}…`});
      const applied = segmenter.set_ratio(ratio);
      await compileSegmenter(segmenter, modelCanvas);
      return {ratio: applied, ops: audit(segmenter)};
    } finally {
      holdInference = false;
      inferLatest();
    }
  }
  if (type === 'harmonize') {
    background.harmonize = Boolean(payload.enabled);
    composer.setHarmonize(payload.enabled);
    return {};
  }
  if (type === 'hold') {
    const enabled = canHold && payload.enabled;
    composer.setHold(enabled);
    if (shown) {
      shown.hold = enabled;
      showMask();
    }
    return {};
  }
  if (type === 'background') {
    const bitmap = payload.bitmap;
    try {
      background = {
        mode: payload.mode === 'colour' ? 'colour' : payload.mode === 'image' ? 'image' : payload.mode === 'none' ? 'none' : 'blur',
        blur: payload.blur || 'high',
        strength: payload.strength ?? 50,
        harmonize: Boolean(payload.harmonize),
        colour: payload.colour || null,
      };
      if (payload.mode === 'colour') composer.setColour(payload.colour);
      else if (payload.mode === 'image') composer.setImage(bitmap);
      else if (payload.mode === 'none') composer.setNone();
      else composer.setBlur(payload.blur, payload.strength);
      composer.setHarmonize(payload.harmonize);
    } finally {
      bitmap?.close();
    }
    return {};
  }
  // fx-sdk adaptation (listed): a video background frame goes through PixelLab's image path; setImage({video: true})
  // reads the ambient colour back only every 15th frame.
  if (type === 'backgroundFrame') {
    const bitmap = payload.bitmap;
    try { if (composer.mode === 'image' || payload.first) composer.setImage(bitmap, {video: true}); } finally { bitmap.close(); }
    return {};
  }
  // fx-sdk adaptation (listed): the logo overlay (pulsefx-compositor/DESIGN.md), drawn in the compositor's final pass.
  if (type === 'overlay') {
    const bitmap = payload.bitmap;
    try {
      if (payload.clear) composer.clearOverlay();
      else composer.setOverlay({...payload, bitmap});
    } finally { bitmap?.close(); }
    return composer.overlayState();
  }
  // fx-sdk adaptation (listed): head-locked props (pulsefx-compositor/prop-pass.mjs), drawn by the compositor before the logo.
  // The pass is created on first use. 'propHead' carries the face worker's head, already mapped to output pixels.
  if (type === 'props') {
    if (!composer.props) composer.props = await (await stamped('prop-pass.mjs')).PropPass.create(device, composer.format, composer.width, composer.height);
    if (payload.canonical) composer.props.setCanonical(payload.canonical);
    if (payload.op === 'clear') return composer.props.clear(payload.id);
    if (payload.op === 'enabled') return composer.props.setEnabled(payload.enabled);
    if (payload.op === 'set') { try { return composer.props.set(payload.prop); } finally { payload.prop.bitmap?.close(); } }
    return composer.props.state();
  }
  if (type === 'propHead') {
    composer.props?.setHead(payload.head);
    return {};
  }
  if (type === 'frame') {
    const image = payload.bitmap ?? payload.image;
    if (deviceRecovering || holdInference) {
      image.close();
      return {dropped: true, gpuFrames, inferring: Boolean(mask?.busy)};
    }
    if (gpuFrames >= MAX_GPU_FRAMES) {
      image.close();
      return {dropped: true, gpuFrames, inferring: mask.busy};
    }
    const isFrame = typeof VideoFrame !== 'undefined' && image instanceof VideoFrame && typeof segmenter.run_frame === 'function';
    let kept = false;
    try {
      const imageWidth = isFrame ? image.displayWidth : image.width;
      const imageHeight = isFrame ? image.displayHeight : image.height;
      const scale = Math.max(frameCanvas.width / imageWidth, frameCanvas.height / imageHeight);
      const width = frameCanvas.width / scale, height = frameCanvas.height / scale;
      const crop = [(imageWidth - width) / 2, (imageHeight - height) / 2, width, height];
      const frameId = ++framesSeen;
      motion = Boolean(payload.motion);
      if (motion) await composer.ensureMotion();
      if (isFrame) {
        keepLatest(image, crop);
        kept = true;
        composer.uploadVideoFrame(image, crop, frameId);
      } else {
        keepLatest(null);
        frameContext.drawImage(image, ...crop, 0, 0, frameCanvas.width, frameCanvas.height);
        composer.uploadFrame(frameCanvas, frameId);
      }
      inferLatest();
    } finally { if (!kept) image.close(); }
    const hold = canHold && payload.hold;
    shown = {refine: payload.refine, view: payload.view, motion, hold};
    // With Motion off, skip redrawing an identical held picture; uploadFrame and infer still run.
    if (canSkipRepeatComposite({refine: payload.refine, view: payload.view})) {
      return {gpuFrames, inferring: mask.busy, warped: false, held: true, synced: false, skippedRepeat: true};
    }
    const drawn = composer.draw(payload.refine, payload.view, {frameId: framesSeen, motion: warpNow(framesSeen), hold});
    present(drawn);
    return {gpuFrames, inferring: mask.busy, warped: drawn.warped, held: drawn.held, synced: drawn.synced};
  }
  throw new Error(`Unknown command: ${type}`);
}

let pending = Promise.resolve();
self.onmessage = ({data}) => {
  pending = pending.then(async () => {
    try {
      await modulesReady;
      if (recovering) await recovering;
      postMessage({id: data.id, result: await command(data.type, data.payload)});
    } catch (error) {
      postMessage({id: data.id, error: `${error?.name || 'Error'}: ${error?.message || error}`});
    }
  });
};
