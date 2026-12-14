import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {MODELS, modelUrl, cacheKey} from '../../sdk/fx-inference/models.mjs';
import {allCards, tally, onnxPin, AUDIO_CACHE, FACE_CACHE, VIDEO_CACHE, licenceView} from './catalog.mjs';

const origin = 'http://127.0.0.1:8745';
const audio = JSON.parse(readFileSync(new URL('../../sdk/pulsefx-audio/models.json', import.meta.url), 'utf8'));
const cards = allCards({videoModels: MODELS, audioEntries: audio.models, modelUrl, cacheKey, origin});
const byId = new Map(cards.map(card => [card.id, card]));

test('every shipping video and noise-suppression model is a card, and nothing else is invented', () => {
  for (const model of MODELS) assert.ok(byId.has(model.id), model.id);
  const ns = audio.models.filter(entry => entry.type === 'ns');
  assert.equal(ns.length, cards.filter(card => card.task === 'Noise suppression').length);
  for (const entry of ns) assert.equal(byId.get(entry.id).name, entry.label);
  assert.equal(audio.models.some(entry => entry.type === 'vad'), false);
  assert.equal(cards.some(card => card.task === 'Voice activity'), false);
  const ids = cards.map(card => card.id).join('\n').toLowerCase();
  assert.equal(ids.includes('mezon'), false);
  assert.equal(ids.includes('earshot'), false);
  assert.equal(ids.includes('silero'), false);
  assert.equal(ids.includes('vonage'), false);
  assert.equal(byId.has('rvm-large'), false);
  assert.equal(cards.some(card => /voice/i.test(card.group) || /voice/i.test(card.task)), false);
});

test('face cards are the files the video session fetches', () => {
  const src = readFileSync(new URL('../../sdk/pulsefx-video/video-effects.mjs', import.meta.url), 'utf8');
  for (const file of ['blaze_face_short_range.nnef.tgz', 'face_landmark_192.nnef.tgz', 'canonical_face_model.obj']) {
    assert.match(src, new RegExp(file.replace(/\./g, '\\.')));
    assert.ok(cards.some(card => card.files.some(item => item.name === file)), file);
  }
  const accurate = byId.get('face-landmarks').files[0];
  assert.equal(accurate.name, 'face_landmarks.nnef.tgz');
  assert.equal(accurate.urls[0], `${origin}/pulsefx-video/models/face/face_landmarks.nnef.tgz`);
});

test('cache keys match the SDK', () => {
  for (const model of MODELS) {
    const card = byId.get(model.id);
    assert.equal(card.files[0].cacheName, VIDEO_CACHE);
    assert.equal(card.files[0].cacheKey, cacheKey(model, origin));
    const url = new URL(modelUrl(model), new URL('/pulsefx-video/worker.js', origin)).href;
    assert.deepEqual(card.files[0].urls, [url]);
  }
  const worker = readFileSync(new URL('../../sdk/pulsefx-audio/pulsefx-audio-worker.mjs', import.meta.url), 'utf8');
  assert.match(worker, new RegExp(`const WEIGHT_CACHE = '${AUDIO_CACHE}'`));
  assert.match(worker, /\/__pulsefx-audio\/\$\{expect\}/);
  for (const card of cards.filter(item => item.task === 'Noise suppression')) {
    const entry = audio.models.find(item => item.id === card.id);
    entry.files.forEach((name, i) => {
      assert.equal(card.files[i].cacheName, AUDIO_CACHE);
      assert.equal(card.files[i].cacheKey, `${origin}/__pulsefx-audio/${entry.sha256[i]}`);
    });
  }
  const face = readFileSync(new URL('../../sdk/pulsefx-video/face-worker.js', import.meta.url), 'utf8');
  assert.match(face, new RegExp(`const FACE_CACHE = '${FACE_CACHE}'`));
  const canonical = byId.get('canonical-face-model').files[0];
  assert.equal(canonical.cacheName, FACE_CACHE);
  assert.equal(canonical.cacheKey, `${origin}/pulsefx-video/models/face/canonical_face_model.obj`);
});

test('licences come from the written sources, and an unstated weight licence stays unclear', () => {
  assert.equal(byId.get('selfie-multiclass').licence.label, 'Apache-2.0');
  assert.equal(byId.get('selfie-multiclass').bytes, MODELS.find(model => model.id === 'selfie-multiclass').manifest.bytes);
  assert.equal(byId.get('rvm').licence.label, 'GPL-3.0');
  assert.equal(byId.get('rvm-fp32').licence.label, 'GPL-3.0');
  assert.equal(byId.get('lp-medium').licence.label, 'MIT');
  assert.equal(byId.get('modnet').licence.label, 'Apache-2.0');
  assert.equal(byId.get('dfn3-48k').licence.label.includes('MIT OR Apache-2.0'), true);
  assert.equal(byId.get('gtcrn-16k').licence.unclear, false);
  assert.deepEqual(byId.get('fastenhancer-t-48k').licence, {unclear: true, label: 'unclear', source: audio.models.find(entry => entry.id === 'fastenhancer-t-48k').licence});
  assert.equal(byId.get('fastenhancer-b-48k').licence.unclear, true);
  assert.equal(byId.get('face-landmark-192').licence.unclear, true);
  assert.equal(byId.get('face-landmarks').licence.label, 'Apache-2.0');
  assert.equal(licenceView('').unclear, true);
  for (const card of cards) {
    assert.ok(card.description.length > 20, card.id);
    assert.equal(JSON.stringify(card).toLowerCase().includes('vonage_selfie'), false);
    assert.equal(JSON.stringify(card).toLowerCase().includes('mezon'), false);
  }
});

test('rvm points at the served file and keeps the manifest size', () => {
  const rvm = byId.get('rvm');
  assert.equal(rvm.files[0].urls[0], `${origin}/pulsefx-video/models/rvm_mobilenetv3_fp16.nnef.tgz`);
  assert.equal(rvm.bytes, MODELS.find(model => model.id === 'rvm').manifest.bytes);
  assert.equal(rvm.precision, 'fp16');
  assert.equal(rvm.default, true);
  assert.equal(byId.get('dfn3-48k').default, true);
  const counts = tally(cards);
  const ns = audio.models.filter(entry => entry.type === 'ns');
  const manifestBytes = MODELS.reduce((n, model) => n + model.manifest.bytes, 0);
  assert.equal(counts.bytes, manifestBytes);
  assert.equal(counts.sized, MODELS.length);
  assert.equal(counts.models, MODELS.length + ns.length + 4);
  assert.equal(counts.files, MODELS.length + ns.reduce((n, entry) => n + entry.files.length, 0) + 4);
  assert.equal(byId.get('dfn3-48k').bytes, null);
  assert.equal(cards.length, 30);
});

test('hashes and sizes are copied from the manifests, and dfn3-48k downloads the local NNEF files', () => {
  for (const model of MODELS) {
    const card = byId.get(model.id);
    const man = model.manifest;
    assert.equal(card.files.length, 1, model.id);
    assert.equal(card.files[0].name, man.file);
    assert.equal(card.files[0].sha256, man.sha256 ?? null);
    assert.equal(card.files[0].bytes, man.bytes);
    assert.equal(card.bytes, man.bytes);
  }
  const ns = audio.models.filter(entry => entry.type === 'ns' && entry.enabled !== false);
  for (const entry of ns) {
    const card = byId.get(entry.id);
    assert.equal(card.files.length, entry.files.length, entry.id);
    entry.files.forEach((name, i) => {
      assert.equal(card.files[i].name, name);
      assert.equal(card.files[i].sha256, entry.sha256[i]);
    });
    assert.equal(card.bytes, null);
  }
  const dfn = byId.get('dfn3-48k');
  assert.equal(dfn.archiveUrl, null);
  assert.match(dfn.description, /NNEF/);
  for (const file of dfn.files) {
    assert.match(file.name, /\.nnef\.tgz$/);
    assert.deepEqual(file.urls, [`${origin}/samples/playground/weights/audio/${file.name}`]);
  }
  const dumped = JSON.stringify(dfn);
  assert.equal(dumped.includes('jsdelivr'), false);
  assert.equal(dumped.includes('DeepFilterNet3_onnx'), false);
});

test('the 256 card downloads NNEF and copies an ONNX pin from FETCH.json when the entry is there', () => {
  const catalog = readFileSync(new URL('./catalog.mjs', import.meta.url), 'utf8');
  assert.equal(catalog.toLowerCase().includes('todo'), false);
  const bare = byId.get('face-landmarks');
  assert.equal(bare.files[0].name, 'face_landmarks.nnef.tgz');
  assert.equal(bare.files[0].sha256, null);
  assert.equal(bare.files[0].bytes, null);
  assert.equal(bare.bytes, null);
  assert.equal(bare.provenance, null);
  assert.match(bare.description, /NNEF/);
  const fetchJson = JSON.parse(readFileSync(new URL('../../FETCH.json', import.meta.url), 'utf8'));
  const raw = fetchJson.find(item => item.path.endsWith('/face_landmarks.onnx'));
  assert.deepEqual(onnxPin(fetchJson), {
    file: 'face_landmarks.onnx',
    sha256: raw.sha256,
    bytes: raw.size,
    source: raw.url,
    upstreamSha256: raw.upstreamSha256,
  });
  const sha = 'a'.repeat(64);
  const upstream = 'b'.repeat(64);
  const entry = {
    path: 'samples/playground/weights/face/face_landmarks.onnx',
    url: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
    sha256: sha,
    size: 12,
    upstreamSha256: upstream,
  };
  const pinned = allCards({
    videoModels: MODELS, audioEntries: audio.models, modelUrl, cacheKey, origin, fetchEntries: [entry],
  }).find(card => card.id === 'face-landmarks');
  assert.equal(pinned.files[0].name, 'face_landmarks.nnef.tgz');
  assert.equal(pinned.files[0].sha256, null);
  assert.equal(pinned.files[0].bytes, null);
  assert.equal(pinned.bytes, null);
  assert.deepEqual(pinned.provenance, {file: 'face_landmarks.onnx', sha256: sha, bytes: 12, source: entry.url, upstreamSha256: upstream});
  assert.match(pinned.description, new RegExp(sha));
  assert.equal(onnxPin([{path: 'samples/playground/weights/face/face_landmarks.onnx', sha256: sha}]), null);
  assert.equal(onnxPin(null), null);
  assert.equal(onnxPin({}), null);
});
