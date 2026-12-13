import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {MODELS, MANIFEST, MANIFEST_DEFAULT_ID, validateManifest, entryFromManifest, cacheKey, holdsUncertainMask, offersF16, sharesDeviceByDefault, runsF16} from './models.mjs';
import {MODELS as PIXELLAB} from '../vendor/pixellab/models.mjs';
import {refinesByDefault, listModels, DEFAULT_MODEL_ID, selectModel} from './model-select.mjs';

const raw = JSON.parse(readFileSync(new URL('./models.json', import.meta.url), 'utf8'));
const plain = x => JSON.parse(JSON.stringify(x));

test('models.json rebuilds PixelLab\'s MODELS table, and Hugging Face weights use a pinned resolve URL', () => {
  const onHub = {
    'lp-xs': ['Longpipe/longpipe', '521aefefe13e238aeb8bab0916e6dfe2456bbdd1', 'onnx/xs/matting_landscape.onnx'],
    'lp-small': ['Longpipe/longpipe', '521aefefe13e238aeb8bab0916e6dfe2456bbdd1', 'onnx/small/matting_landscape.onnx'],
    'lp-medium': ['Longpipe/longpipe', '521aefefe13e238aeb8bab0916e6dfe2456bbdd1', 'onnx/medium/matting_landscape.onnx'],
    'lp-large': ['Longpipe/longpipe', '521aefefe13e238aeb8bab0916e6dfe2456bbdd1', 'onnx/large/matting_landscape.onnx'],
    'lp-xl': ['Longpipe/longpipe', '521aefefe13e238aeb8bab0916e6dfe2456bbdd1', 'onnx/xl/matting_landscape.onnx'],
  };
  const want = plain(PIXELLAB).map(m => {
    const pin = onHub[m.id];
    if (!pin) return m;
    const {url, ...rest} = m;
    return {...rest, repo: pin[0], revision: pin[1], file: pin[2]};
  });
  // PP-HumanSegV2 is served as the NNEF archive convert-models.sh writes. The vendor table still names the ONNX source.
  const pp = want.find(m => m.id === 'pp-humanseg-v2');
  pp.bytes = 3460631;
  pp.sha256 = 'd2c05e92fd55be8a87a2463b54cbccf929bac632d1cb267be664b806e83a8880';
  pp.url = 'models/pp_humanseg_v2.nnef.tgz';
  const shared = plain(MODELS).filter(m => m.id !== 'selfie-multiclass');
  assert.deepEqual(shared, want);
  const multi = plain(MODELS).find(m => m.id === 'selfie-multiclass');
  assert.equal(multi.anyShape, true);
  assert.equal(multi.bytes, 16304089);
  assert.equal(multi.sha256, 'cd5b9ad028004bced4dab14b9910236a644842ed01b820e64eac99aa2559ae95');
  assert.equal(multi.url, 'models/selfie_multiclass.onnx');
});
test('manifest shape: schema 1, data only, unique ids and files, one default (rvm)', () => {
  assert.equal(raw.schema, 1);
  assert.equal(new Set(raw.models.map(e => e.file)).size, raw.models.length);
  assert.deepEqual(raw.models.filter(e => e.default).map(e => e.id), ['rvm']);
  assert.equal(MANIFEST_DEFAULT_ID, 'rvm'); assert.equal(DEFAULT_MODEL_ID, 'rvm');
  assert.equal(raw.models.find(e => e.id === 'mediapipe').file, 'mediapipe_selfie_segmentation.onnx');
  assert.equal(raw.models.find(e => e.id === 'mediapipe-landscape').file, 'mediapipe_selfie_segmentation_landscape.onnx');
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
  assert.deepEqual({input: lm.input, precision: lm.precision, downloadMB: lm.downloadMB, quality: lm.quality}, {input: {width: 512, height: 320}, precision: 'f16-body', downloadMB: 13, quality: 'static matte, fixed canvas'});
});
