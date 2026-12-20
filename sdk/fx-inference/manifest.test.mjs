import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {MODELS, MANIFEST, MANIFEST_DEFAULT_ID, validateManifest, entryFromManifest, cacheKey, holdsUncertainMask, offersF16, sharesDeviceByDefault, runsF16} from './models.mjs';
import {MODELS as PIXELLAB} from '../vendor/pixellab/models.mjs';
import {refinesByDefault, listModels, DEFAULT_MODEL_ID, selectModel} from './model-select.mjs';

const raw = JSON.parse(readFileSync(new URL('./models.json', import.meta.url), 'utf8'));
const plain = x => JSON.parse(JSON.stringify(x));

test('models.json rebuilds the vendor MODELS table; fixed-size weights are the committed NNEF archives', () => {
  const want = plain(PIXELLAB);
  // Served bytes are the Tract NNEF archives, not the vendor table's ONNX sizes.
  const nnef = {
    'mediapipe': {url: 'models/mediapipe_selfie_256.nnef.tgz', bytes: 276022, sha256: 'c3fd01e3eab474e0f18d7cb6914f50f1b597683352bd9737ca34a99f3ece1eb2', source: 'https://huggingface.co/onnx-community/mediapipe_selfie_segmentation/resolve/be49485c8e027524be38591817fc5cd31bd9d00e/onnx/model.onnx'},
    'mediapipe-landscape': {url: 'models/mediapipe_selfie_landscape.nnef.tgz', bytes: 273727, sha256: 'f88978a5775887441a0ebf591d4fda6778ae7c13269236c537ac2c8ac27c5349', source: 'https://huggingface.co/onnx-community/mediapipe_selfie_segmentation_landscape/resolve/2497d5bec26c626c7b3c4edc6e1fefc21b64f6c3/onnx/model.onnx'},
    'pp-humanseg-v2': {url: 'models/pp_humanseg_v2.nnef.tgz', bytes: 3460633, sha256: '18c88429f85aa069a7efdf04408261766b22901f39b6c84d1e6b6dd033147791'},
    'modnet': {url: 'models/modnet_webcam.nnef.tgz', bytes: 23959034, sha256: '2ac9551a9dffd2440fedbe91be6379dcb562c5ed5be40e73d9ca6c4d7b6ed6c6'},
    'lp-xs': {url: 'models/lp_xs.nnef.tgz', bytes: 3284830, sha256: 'af58f6840f779189d873431d8a2c9e208fbc2c704505f860f435812dcd9dd886'},
    'lp-small': {url: 'models/lp_small.nnef.tgz', bytes: 3285294, sha256: '1997ced731f6489a66dcd69bb55453d65988389b69367ccbbca1d7dff51a35a7'},
    'lp-medium': {url: 'models/lp_medium.nnef.tgz', bytes: 11944168, sha256: '6c000da23c3ae003fd6a18c57190709f105ed19e4eba5a788bc05f2130193d8c'},
    'lp-large': {url: 'models/lp_large.nnef.tgz', bytes: 11945408, sha256: 'f8da4ed537f2ef1f52999fc27f72231d35e6443cb08e7b7136ffae1ecd0c53c9'},
    'lp-xl': {url: 'models/lp_xl.nnef.tgz', bytes: 27027088, sha256: '1fca932b385b251d128789f9bfadc5a068b8fabf58c269db17793f7a816f1c65'},
    'rvm': {url: 'models/rvm_mobilenetv3_fp16.nnef.tgz', bytes: 6881548, sha256: '110fded975d3c95ff760caf93eb0c29769a8829955958f91de156caea62c9e8b'},
    'rvm-fp32': {url: 'models/rvm_mobilenetv3_fp32.nnef.tgz', bytes: 13957770, sha256: '4422b24d3d292936e0c974596314c45c6045f8eb16cca2280afad7a619c8d98c'},
    'selfie-multiclass': {url: 'models/selfie_multiclass.nnef.tgz', bytes: 15153380, sha256: 'c32c3c7d3faab729537b7883cf4615cb6d81684d6392d70b142cccd55f94fd22', note: 'everything but the background class; the frame is stretched to a square'},
  };
  for (const entry of want) {
    const patch = nnef[entry.id];
    if (!patch) continue;
    delete entry.repo;
    delete entry.revision;
    delete entry.file;
    Object.assign(entry, patch);
  }
  assert.deepEqual(plain(MODELS), want);
  const multi = plain(MODELS).find(m => m.id === 'selfie-multiclass');
  assert.equal(multi.anyShape, true);
  assert.equal(multi.bytes, 15153380);
  assert.equal(multi.sha256, 'c32c3c7d3faab729537b7883cf4615cb6d81684d6392d70b142cccd55f94fd22');
  assert.equal(multi.url, 'models/selfie_multiclass.nnef.tgz');
  // Every shipped model is a local NNEF archive. ONNX stays the provenance source.
  assert.equal(MODELS.find(m => m.id === 'mediapipe').url, 'models/mediapipe_selfie_256.nnef.tgz');
  assert.equal(MODELS.find(m => m.id === 'mediapipe-landscape').url, 'models/mediapipe_selfie_landscape.nnef.tgz');
  assert.equal(MODELS.find(m => m.id === 'rvm-fp32').url, 'models/rvm_mobilenetv3_fp32.nnef.tgz');
});
test('manifest shape: schema 1, data only, unique ids and files, one default (rvm)', () => {
  assert.equal(raw.schema, 1);
  assert.equal(new Set(raw.models.map(e => e.file)).size, raw.models.length);
  assert.deepEqual(raw.models.filter(e => e.default).map(e => e.id), ['rvm']);
  assert.equal(MANIFEST_DEFAULT_ID, 'rvm'); assert.equal(DEFAULT_MODEL_ID, 'rvm');
  assert.equal(raw.models.find(e => e.id === 'mediapipe').file, 'mediapipe_selfie_256.nnef.tgz');
  assert.equal(raw.models.find(e => e.id === 'mediapipe-landscape').file, 'mediapipe_selfie_landscape.nnef.tgz');
  for (const e of raw.models) assert.match(e.file, /\.nnef\.tgz$/);
  for (const e of raw.models) {
    assert.deepEqual(Object.keys(e.performance), ['msPerFrame', 'measuredOn']);
    assert.equal(e.performance.msPerFrame, null, 'no invented numbers');
    assert.ok(['fixed', 'camera'].includes(e.inputMode));
  }
  assert.equal(new Set(MODELS.map(m => cacheKey(m, 'http://x'))).size, MODELS.length, 'cache keys never clash');
});
test('features agree with the code rules they replace', () => {
  for (const m of MODELS) {
    const f = m.manifest.features;
    assert.equal(f.maskRefinement === 'on', refinesByDefault(m));
    assert.equal(f.maskRefinement, m.kind === 'rvm' ? 'off' : 'on');
    assert.equal(f.holdUncertain === 'unsupported', !holdsUncertainMask(m));
    assert.equal(f.fp16 === 'optional', offersF16(m));
    assert.equal(f.fp16 === 'always', runsF16(m, false));
    assert.equal(f.sharedDevice === 'on', sharesDeviceByDefault(m));
    assert.equal(f.scale, m.kind === 'rvm' ? 'auto' : 'unsupported');
  }
});
test('validateManifest rejects bad data with every problem listed', () => {
  const bad = structuredClone(raw);
  bad.models[1].file = bad.models[0].file; bad.models[2].default = true; bad.models[3].inputMode = 'rvm'; bad.models[4].features.fp16 = 'maybe';
  assert.throws(() => validateManifest(bad), e => /duplicate file/.test(e.message) && /exactly one model/.test(e.message) && /inputMode/.test(e.message) && /fp16 must be/.test(e.message));
  assert.throws(() => validateManifest({models: []}), /schema/);
});
test('adding a model is appending an entry: it appears in MODELS shape and in listModels', () => {
  const e = {...structuredClone(raw.models.find(x => x.id === 'lp-xs')), id: 'lp-test', name: 'Longpipe test 384 × 240', file: 'lp_test.onnx', url: 'https://example.com/lp_test.onnx', default: false};
  validateManifest({schema: 1, models: [...raw.models, e]});
  const m = entryFromManifest(e);
  assert.equal(m.url, 'https://example.com/lp_test.onnx'); assert.equal(m.width, 384); assert.equal(m.f16Body, true);
});
test('listModels at 1280x720: 10 fit, square MediaPipe does not, recommended follows selectModel', () => {
  const l = listModels({width: 1280, height: 720, shaderF16: true});
  assert.equal(l.models.filter(m => m.fits).length, 11);
  assert.equal(l.models.find(m => m.id === 'mediapipe').fits, false);
  assert.equal(l.recommended, selectModel({width: 1280, height: 720, shaderF16: true}).id);
  assert.equal(listModels({width: 1280, height: 720, shaderF16: false}).recommended, 'rvm-fp32');
  const lm = l.models.find(m => m.id === 'lp-medium');
  assert.deepEqual({input: lm.input, precision: lm.precision, downloadMB: lm.downloadMB, quality: lm.quality}, {input: {width: 512, height: 320}, precision: 'f16-body', downloadMB: 11.9, quality: 'static matte, fixed canvas'});
});
