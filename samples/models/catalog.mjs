// Cards for the PulseFX 1.0.0-rc.1 models page.
// The list is the shipping manifests (video MODELS, audio type "ns") plus the face
// files video-effects.mjs actually fetches. sha256 and bytes are copied from those
// manifests when the card is built. This file does not keep its own copy of either.
// Licences are the text in MODEL-LICENCES.md, the audio manifest `licence` field,
// and samples/playground/weights/face/PROVENANCE.md.
// A licence that those sources do not state is "unclear". Nothing here is a new legal opinion.
// Cache names and keys match pulsefx-video/worker.js, pulsefx-audio-worker.mjs, and face-worker.js.

export const VIDEO_CACHE = 'pixel-lab-models';
export const AUDIO_CACHE = 'pulsefx-audio-weights';
export const FACE_CACHE = 'pulsefx-face-weights';
export const AUDIO_WEIGHTS_BASE = '/samples/playground/weights/audio/';
export const WORKER_PATH = '/pulsefx-video/worker.js';

// MODEL-LICENCES.md "Video segmentation" licence column, keyed by manifest id.
const VIDEO_LICENCE = {
  mediapipe: 'Apache-2.0',
  'mediapipe-landscape': 'Apache-2.0',
  'selfie-multiclass': 'Apache-2.0',
  'pp-humanseg-v2': 'Apache-2.0',
  modnet: 'Apache-2.0',
  'lp-xs': 'MIT',
  'lp-small': 'MIT',
  'lp-medium': 'MIT',
  'lp-large': 'MIT',
  'lp-xl': 'MIT',
  rvm: 'GPL-3.0',
  'rvm-fp32': 'GPL-3.0',
};

// Files named by FACE_ASSETS and FACE_LANDMARKERS in sdk/pulsefx-video/video-effects.mjs.
// Licences: MODEL-LICENCES.md "Face (props)" and PROVENANCE.md.
const FACE_SPECS = [
  {
    id: 'blaze-face-short-range',
    file: 'blaze_face_short_range.nnef.tgz',
    name: 'BlazeFace short range',
    task: 'Face detection',
    licence: 'Apache-2.0',
    description: 'Finds a face in the camera frame so the landmarker can crop it. Loaded when a head-locked prop is on.',
  },
  {
    id: 'face-landmark-192',
    file: 'face_landmark_192.nnef.tgz',
    name: 'Face landmarker 192',
    task: 'Face landmarks',
    licence: 'Apache-2.0 for MediaPipe as a project. The model card for this legacy file was not re-read.',
    description: 'Default face landmarker for head-locked props. 192 px input, 468 points. The model card for this legacy file was not re-read.',
    default: true,
  },
  {
    id: 'face-landmarks',
    // accurate / setFaceModel('accurate') loads this NNEF archive.
    // FETCH.json pins the ONNX (path ending in face_landmarks.onnx). NNEF bytes
    // vary per export, so that pin is provenance and is not a download check.
    file: 'face_landmarks.nnef.tgz',
    name: 'Face landmarker 256',
    task: 'Face landmarks',
    licence: 'Apache-2.0',
    description: 'Accurate face landmarker for head-locked props. 256 px input, 478 points.',
  },
  {
    id: 'canonical-face-model',
    file: 'canonical_face_model.obj',
    name: 'Canonical face model',
    task: 'Face mesh',
    licence: 'Apache-2.0',
    description: 'MediaPipe canonical face mesh. The prop pass aligns a head-locked prop to it. It is a mesh, not a neural network.',
  },
];

export function licenceView(text) {
  const raw = typeof text === 'string' ? text.trim() : '';
  if (!raw || /not stated|not re-read|unclear/i.test(raw)) return {unclear: true, label: 'unclear', source: raw};
  return {unclear: false, label: raw, source: raw};
}

function sentence(text) {
  if (!text) return '';
  const trimmed = text.trim();
  const capped = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  return /[.!?]$/.test(capped) ? capped : `${capped}.`;
}

export function describeVideo(man) {
  const bits = ['Cuts a person out of the camera frame so a page can blur or replace the background.'];
  if (man.quality) bits.push(sentence(man.quality));
  if (man.inputMode === 'camera' || man.input === 'camera') bits.push('The input follows the camera.');
  else if (man.input?.width && man.input?.height) bits.push(`Fixed input ${man.input.width}×${man.input.height}.`);
  if (man.default) bits.push('Default video model.');
  if (man.id === 'rvm-fp32') bits.push('Used when the adapter reports that shader-f16 is absent.');
  if (man.precision === 'f16-body') bits.push('The network body is f16 and needs shader-f16.');
  return bits.join(' ');
}

export function describeAudio(entry) {
  const bits = [`Suppresses noise on a microphone. The graph runs at ${entry.rate} Hz.`];
  if (entry.default) bits.push('Default noise-suppression model.');
  if (entry.heavy) bits.push('Marked heavy in the manifest, so execution defaults to the worker.');
  if (entry.runtime === 'tract-pulse') bits.push('Runs on the pulsed Tract audio runtime.');
  if (entry.files?.length > 1) bits.push(`${entry.files.length} weight files.`);
  if (entry.files?.length && entry.files.every(name => String(name).endsWith('.nnef.tgz'))) bits.push('Weight files are NNEF.');
  if (String(entry.id).startsWith('fastenhancer')) bits.push('The manifest says the code is MIT and the weights licence is not stated.');
  if (String(entry.id).startsWith('dpdfnet')) bits.push('Training-data provenance is not stated on the model card.');
  return bits.join(' ');
}

// Same rule as pulsefx-audio-worker.mjs directUrl / archiveUrl.
export function directUrl(def, i) {
  const list = Array.isArray(def?.url) ? def.url : [];
  const u = list[i];
  return typeof u === 'string' && /^https:\/\//i.test(u) && !/\.tar\.gz($|\?)/i.test(u) ? u : null;
}
export function archiveUrl(def) {
  const list = Array.isArray(def?.url) ? def.url : [];
  return list.length === 1 && /\.tar\.gz($|\?)/i.test(list[0]) && def.files?.length > 1 ? list[0] : null;
}

function audioKey(origin, sha) {
  return sha ? new URL(`/__pulsefx-audio/${sha}`, origin).href : null;
}

export function videoCards(models, {modelUrl, cacheKey, origin}) {
  const worker = new URL(WORKER_PATH, origin).href;
  return models.map(m => {
    const man = m.manifest ?? m;
    const url = new URL(modelUrl(m), worker).href;
    const licence = licenceView(VIDEO_LICENCE[man.id]);
    return {
      id: man.id,
      name: man.name,
      group: 'Segmentation',
      task: 'Segmentation',
      description: describeVideo(man),
      licence,
      precision: typeof man.precision === 'string' ? man.precision : null,
      bytes: Number.isInteger(man.bytes) ? man.bytes : null,
      default: man.default === true,
      archiveUrl: null,
      files: [{
        name: man.file,
        urls: [url],
        cacheName: VIDEO_CACHE,
        cacheKey: cacheKey(m, origin),
        sha256: man.sha256 || null,
        bytes: Number.isInteger(man.bytes) ? man.bytes : null,
      }],
    };
  });
}

export function audioCards(entries, {origin, weightsBase = AUDIO_WEIGHTS_BASE} = {}) {
  const base = new URL(weightsBase, origin).href;
  return entries.filter(entry => entry && entry.type === 'ns' && entry.enabled !== false).map(entry => {
    // dfn3-48k's manifest url is the published ONNX tar.gz. The runtime loads the
    // local NNEF files named in `files` (pulsefx-audio-worker.mjs loadLocalFiles).
    const localNnef = entry.id === 'dfn3-48k';
    const archive = localNnef ? null : archiveUrl(entry);
    const files = (entry.files || []).map((name, i) => {
      const local = new URL(name, base).href;
      const remote = localNnef ? null : directUrl(entry, i);
      return {
        name,
        urls: archive ? [] : [local, remote].filter(Boolean),
        cacheName: AUDIO_CACHE,
        cacheKey: audioKey(origin, entry.sha256?.[i]),
        sha256: entry.sha256?.[i] || null,
        bytes: null,
      };
    });
    return {
      id: entry.id,
      name: entry.label || entry.id,
      group: 'Noise suppression',
      task: 'Noise suppression',
      description: describeAudio(entry),
      licence: licenceView(entry.licence),
      precision: null,
      bytes: null,
      default: entry.default === true,
      archiveUrl: archive,
      files,
    };
  });
}

const SHA256 = /^[0-9a-f]{64}$/;

/** ONNX pin for the 256 landmarker, from a FETCH.json list. Null when the entry is absent or incomplete. */
export function onnxPin(entries, file = 'face_landmarks.onnx') {
  if (!Array.isArray(entries)) return null;
  const entry = entries.find(item => typeof item?.path === 'string' && item.path.endsWith(`/${file}`));
  if (!entry || !SHA256.test(entry.sha256) || !(Number.isInteger(entry.size) && entry.size > 0)) return null;
  const pin = {file, sha256: entry.sha256, bytes: entry.size};
  if (typeof entry.url === 'string' && entry.url) pin.source = entry.url;
  if (SHA256.test(entry.upstreamSha256)) pin.upstreamSha256 = entry.upstreamSha256;
  return pin;
}

function describeAccurate(base, pin) {
  const bits = [`${base.replace(/\.\s*$/, '')}. The download is the NNEF archive.`];
  if (pin) bits.push(`FETCH.json pins the ONNX ${pin.file} at ${pin.bytes.toLocaleString('en-GB')} bytes, sha256 ${pin.sha256}.`);
  return bits.join(' ');
}

export function faceCards(origin, fetchEntries = []) {
  const pin = onnxPin(fetchEntries);
  return FACE_SPECS.map(spec => {
    const url = new URL(`/pulsefx-video/models/face/${spec.file}`, origin).href;
    const provenance = spec.id === 'face-landmarks' ? pin : null;
    return {
      id: spec.id,
      name: spec.name,
      group: 'Face',
      task: spec.task,
      description: spec.id === 'face-landmarks' ? describeAccurate(spec.description, provenance) : spec.description,
      licence: licenceView(spec.licence),
      precision: null,
      bytes: null,
      default: spec.default === true,
      archiveUrl: null,
      provenance,
      files: [{
        name: spec.file,
        urls: [url],
        cacheName: FACE_CACHE,
        cacheKey: url,
        // The 256 download is NNEF. Its bytes are not the ONNX pin, so this stays empty.
        sha256: null,
        bytes: null,
      }],
    };
  });
}

export function allCards({videoModels, audioEntries, modelUrl, cacheKey, origin, fetchEntries = []}) {
  const cards = [
    ...videoCards(videoModels, {modelUrl, cacheKey, origin}),
    ...audioCards(audioEntries, {origin}),
    ...faceCards(origin, fetchEntries),
  ];
  return cards.filter(card => card.task !== 'Voice activity' && !/earshot/i.test(card.id));
}

/** Counts and the byte total taken only from manifest `bytes` fields. Entries with no byte count are not guessed. */
export function tally(cards) {
  const files = cards.reduce((n, card) => n + card.files.length, 0);
  const sized = cards.filter(card => Number.isInteger(card.bytes));
  const bytes = sized.reduce((n, card) => n + card.bytes, 0);
  return {models: cards.length, files, bytes, sized: sized.length};
}
