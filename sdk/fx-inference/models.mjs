// From sonos/tract examples/pixel-lab (MIT OR Apache-2.0). Behavior kept.
// The segmenters the page offers. MediaPipe comes from Hugging Face at a pinned
// revision. RVM is a committed Tract NNEF archive. prepare-models.py writes the webcam MODNet, the PP-HumanSegV2 person channel, the five
// Longpipe landscape mattes and the fp16 RVM into dist/models. Longpipe keeps an f32 camera and an
// f32 mask; `f16Body` runs the network in f16. The fp16 RVM file is the official graph with two
// Casts, so the camera and the matte are float32 and the recurrent state stays float16. The
// PP-HumanSegV2 slice is not published upstream, so it is fetched from tract-test-assets.
// `mean` and `std` map RGB in [0, 1] to what each model was trained on.
//
// RVM's downsample ratio follows the camera, using the project's rule of one: the long side of
// the frame its main network sees is 512, and a camera already smaller than that is not shrunk.
// That is `min(512 / max(width, height), 1)`. Auto uses this. A fixed factor in (0, 1] replaces it.
// fx-sdk adaptation (listed): the table below used to be a literal here. It now comes from models.json, the data-only
// manifest next to this file, and is rebuilt into exactly PixelLab's entry shape (same ids, names, notes, URLs, sizes,
// hashes, flags), so every function in this file and in worker.js works unchanged. See MANIFEST.md / models.test.mjs.
import manifest from './models.json' with {type: 'json'};

export const MANIFEST_URL = new URL('./models.json', import.meta.url).href;
const WORKER_DIR = new URL('../pulsefx-video/', import.meta.url).href;   // PixelLab's relative `url`s resolve against worker.js
const HF = /^https:\/\/huggingface\.co\/(.+?)\/resolve\/([0-9a-f]{40})\/(.+)$/;
export const INPUT_MODES = Object.freeze(['fixed', 'camera']);
export const FEATURE_VALUES = Object.freeze({
  maskRefinement: ['on', 'off', 'unsupported'], holdUncertain: ['on', 'off', 'unsupported'],
  fp16: ['always', 'optional', 'unsupported'], sharedDevice: ['on', 'off'], scale: ['auto', 'unsupported'],
});

/** Check a parsed manifest; throws one clear error listing every problem. Pure (used by the tests too). */
export function validateManifest(data) {
  const problems = [];
  if (!data || data.schema !== 1 || !Array.isArray(data.models)) throw new Error('models.json: expected {"schema": 1, "models": [...]}');
  const ids = new Set(), files = new Set();
  for (const [i, e] of data.models.entries()) {
    const at = `models[${i}]${e?.id ? ` (${e.id})` : ''}`;
    for (const key of ['id', 'name', 'file', 'url', 'quality']) if (typeof e[key] !== 'string' || !e[key]) problems.push(`${at}: "${key}" must be a non-empty string`);
    if (ids.has(e.id)) problems.push(`${at}: duplicate id`); ids.add(e.id);
    if (files.has(e.file)) problems.push(`${at}: duplicate file "${e.file}" (file is the cache key, it must be unique)`); files.add(e.file);
    if (!(Number.isInteger(e.bytes) && e.bytes > 0)) problems.push(`${at}: "bytes" must be a positive integer`);
    if (e.sha256 !== undefined && !/^[0-9a-f]{64}$/.test(e.sha256)) problems.push(`${at}: "sha256" must be 64 hex characters`);
    if (!INPUT_MODES.includes(e.inputMode)) problems.push(`${at}: "inputMode" must be "fixed" or "camera"`);
    if (e.inputMode === 'camera' && e.input !== 'camera') problems.push(`${at}: a camera model has "input": "camera"`);
    if (e.inputMode === 'fixed' && !(e.input?.width > 0 && e.input?.height > 0)) problems.push(`${at}: a fixed model needs "input": {"width", "height"}`);
    for (const key of ['mean', 'std']) if (!Array.isArray(e[key]) || e[key].length !== 3) problems.push(`${at}: "${key}" must be 3 numbers`);
    if (typeof e.default !== 'boolean') problems.push(`${at}: "default" must be true or false`);
    for (const [key, value] of Object.entries(e.features ?? {})) {
      if (!FEATURE_VALUES[key]) problems.push(`${at}: unknown feature "${key}"`);
      else if (!FEATURE_VALUES[key].includes(value)) problems.push(`${at}: feature ${key} must be one of ${FEATURE_VALUES[key].join(', ')}`);
    }
  }
  const defaults = data.models.filter(e => e.default === true).length;
  if (defaults !== 1) problems.push(`exactly one model needs "default": true (found ${defaults})`);
  if (problems.length) throw new Error(`models.json is invalid:\n  ${problems.join('\n  ')}`);
  return data;
}

/** One manifest entry -> PixelLab's table entry (same keys and values PixelLab had), plus `manifest` (the raw entry). */
export function entryFromManifest(e, base = MANIFEST_URL, workerDir = WORKER_DIR) {
  const camera = e.inputMode === 'camera';
  const f = e.features ?? {};
  const m = {id: e.id};
  if (camera) m.kind = 'rvm';
  Object.assign(m, {name: e.name, note: e.quality});
  const hf = HF.exec(e.url);
  if (hf) Object.assign(m, {repo: hf[1], revision: hf[2], file: hf[3]});
  else {
    const absolute = new URL(e.url, base).href;
    m.url = absolute.startsWith(workerDir) ? absolute.slice(workerDir.length) : absolute;
  }
  m.bytes = e.bytes;
  if (e.sha256) m.sha256 = e.sha256;
  if (e.source) m.source = e.source;
  if (!camera) Object.assign(m, {width: e.input.width, height: e.input.height});
  Object.assign(m, {mean: e.mean, std: e.std});
  if (f.fp16 === 'optional') m.f16Option = true;
  if (f.fp16 === 'always') m.f16Body = true;
  if (f.sharedDevice === 'on') m.sharedDevice = true;
  if (e.anyShape === true) m.anyShape = true;
  Object.defineProperty(m, 'manifest', {value: Object.freeze({...e, features: Object.freeze({...f})}), enumerable: false});
  return m;
}

export const MANIFEST = validateManifest(manifest);
export const MODELS = MANIFEST.models.map(e => entryFromManifest(e));
/** The manifest's default model (exactly one entry has "default": true). */
export const MANIFEST_DEFAULT_ID = MANIFEST.models.find(e => e.default).id;
/** The Cache API key for a model: its manifest `file`, unique per model. */
export const cacheKey = (m, origin = globalThis.location?.origin ?? 'http://localhost') => new URL(`/__fx-models/${encodeURIComponent(m.manifest?.file ?? m.id)}`, origin).href;

export const CAPTURES = [
  {id: '320x180', width: 320, height: 180},
  {id: '640x360', width: 640, height: 360},
  {id: '960x540', width: 960, height: 540},
  {id: '1280x720', width: 1280, height: 720},
  {id: '1920x1080', width: 1920, height: 1080},
];

export function model(id) {
  const found = MODELS.find(candidate => candidate.id === id);
  if (!found) throw new Error(`Unknown model ${id}`);
  return found;
}

// MediaPipe and MODNet classify each frame on its own. RVM already carries a
// recurrent state, so the uncertain-mask hold is not applied to it.
export function holdsUncertainMask(entry) {
  return entry.kind !== 'rvm';
}

// Models that may run in f16 with f16 accumulation on request, keeping an f32 camera and mask.
export function offersF16(entry) {
  return entry.f16Option === true;
}

// Whether the network runs in f16: always for an f16Body model, on request for an f16Option one.
export function runsF16(entry, requested) {
  return entry.f16Body === true || (offersF16(entry) && requested === true);
}

// A model fast enough to share tract's GPU device with the compositor. Its mask is then sampled
// where tract wrote it. A slower model keeps a device of its own, so the video is not held
// behind each inference on one in-order queue.
export function sharesDeviceByDefault(entry) {
  return entry.sharedDevice === true;
}

export function capture(id) {
  const found = CAPTURES.find(candidate => candidate.id === id);
  if (!found) throw new Error(`Unsupported capture size ${id}`);
  return found;
}

// Square is close to 1. Anything wider is landscape, anything taller is portrait.
export function frameShape(width, height) {
  if (!(width > 0) || !(height > 0)) throw new Error('A frame needs a size');
  const ratio = width / height;
  if (ratio > 0.9 && ratio < 1.1) return 'square';
  return width >= height ? 'landscape' : 'portrait';
}

// RVM reads the camera frame, so it fits every shape. The others are shown only when their
// input shape matches the capture, so a 16:9 camera is not offered a square model.
export function modelsFor(width, height) {
  const shape = frameShape(width, height);
  return MODELS.filter(entry => {
    if (entry.kind === 'rvm' || entry.anyShape === true) return true;
    return frameShape(entry.width, entry.height) === shape;
  });
}

// Official RVM rule: keep the downsampled frame's long side at 512. Below that, use the frame as it is.
export function rvmRatio(width, height) {
  if (!(width > 0) || !(height > 0)) throw new Error('RVM needs a camera size');
  return Math.min(512 / Math.max(width, height), 1);
}

// `choice` is "auto" or a fixed factor in (0, 1]. Auto is the official long-side rule.
export function rvmScale(width, height, choice = 'auto') {
  if (choice === 'auto' || choice == null || choice === '') return rvmRatio(width, height);
  const ratio = Number(choice);
  if (!(ratio > 0) || ratio > 1) throw new Error('RVM scale must be between 0 and 1');
  return ratio;
}

// One decimal when that is the value, so 0.4 stays "0.4" and 1 stays "1.0". Anything else keeps three decimals.
export function formatR(ratio) {
  if (!(ratio > 0) || ratio > 1) throw new Error('RVM scale must be between 0 and 1');
  const one = Number(ratio.toFixed(1));
  if (Math.abs(ratio - one) < 1e-6) return one.toFixed(1);
  return ratio.toFixed(3).replace(/0+$/, '');
}

// The size RVM's main network sees. `ratio` defaults to Auto for this camera size.
export function rvmNetworkSize(width, height, ratio = rvmRatio(width, height)) {
  if (!(ratio > 0) || ratio > 1) throw new Error('RVM scale must be between 0 and 1');
  return {ratio, width: Math.round(width * ratio), height: Math.round(height * ratio)};
}

export const modelUrl = m => m.url ?? `https://huggingface.co/${m.repo}/resolve/${m.revision}/${m.file}`;
