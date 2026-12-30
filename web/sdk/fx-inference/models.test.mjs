import {test} from 'node:test';
import assert from 'node:assert/strict';
import {MODELS, CAPTURES, model, capture, modelUrl, rvmRatio, rvmNetworkSize, rvmScale, formatR, frameShape, modelsFor, holdsUncertainMask, offersF16, runsF16, sharesDeviceByDefault} from './models.mjs';

test('every model is pinned and has a 16-pixel-aligned size', () => {
  assert.equal(new Set(MODELS.map(m => m.id)).size, MODELS.length);
  for (const m of MODELS) {
    assert.equal(m.mean.length, 3);
    assert.ok(m.std.every(s => s > 0));
    if (m.url) {
      assert.match(m.sha256, /^[0-9a-f]{64}$/);
      assert.ok(m.source);
    } else {
      assert.match(m.revision, /^[0-9a-f]{40}$/);
    }
    if (m.kind === 'rvm') continue;
    assert.equal(m.width % 16, 0);
    assert.equal(m.height % 16, 0);
  }
  assert.deepEqual(MODELS.filter(m => m.id.startsWith('mediapipe')).map(m => [m.id, m.width, m.height]), [
    ['mediapipe', 256, 256],
    ['mediapipe-landscape', 256, 144],
  ]);
  assert.deepEqual(MODELS.filter(m => m.id.startsWith('modnet')).map(m => [m.id, m.width, m.height]), [
    ['modnet', 512, 288],
  ]);
  assert.deepEqual(MODELS.filter(m => m.id.startsWith('lp-')).map(m => [m.id, m.width, m.height, m.f16Body, m.bytes, m.sha256]), [
    ['lp-xs', 384, 240, true, 3284830, 'af58f6840f779189d873431d8a2c9e208fbc2c704505f860f435812dcd9dd886'],
    ['lp-small', 384, 224, true, 3285294, '1997ced731f6489a66dcd69bb55453d65988389b69367ccbbca1d7dff51a35a7'],
    ['lp-medium', 512, 320, true, 11944168, '6c000da23c3ae003fd6a18c57190709f105ed19e4eba5a788bc05f2130193d8c'],
    ['lp-large', 640, 400, true, 11945408, 'f8da4ed537f2ef1f52999fc27f72231d35e6443cb08e7b7136ffae1ecd0c53c9'],
    ['lp-xl', 1280, 768, true, 27027088, '1fca932b385b251d128789f9bfadc5a068b8fabf58c269db17793f7a816f1c65'],
  ]);
  assert.equal(MODELS.filter(m => m.f16Body === true).length, 5);
  assert.equal(modelUrl(model('mediapipe')), 'models/mediapipe_selfie_256.nnef.tgz');
  assert.equal(modelUrl(model('mediapipe-landscape')), 'models/mediapipe_selfie_landscape.nnef.tgz');
  assert.equal(modelUrl(model('modnet')), 'models/modnet_webcam.nnef.tgz');
  assert.equal(model('modnet').bytes, 23959034);
  assert.equal(model('modnet').sha256, '2ac9551a9dffd2440fedbe91be6379dcb562c5ed5be40e73d9ca6c4d7b6ed6c6');
  assert.equal(model('pp-humanseg-v2').bytes, 3460633);
  assert.equal(model('pp-humanseg-v2').sha256, '18c88429f85aa069a7efdf04408261766b22901f39b6c84d1e6b6dd033147791');
  assert.equal(modelUrl(model('pp-humanseg-v2')), 'models/pp_humanseg_v2.nnef.tgz');
  assert.equal(model('rvm').name, 'RVM MobileNetV3 fp16');
  assert.equal(model('rvm').bytes, 6881548);
  assert.equal(model('rvm').sha256, '110fded975d3c95ff760caf93eb0c29769a8829955958f91de156caea62c9e8b');
  assert.equal(model('rvm').source, 'https://github.com/PeterL1n/RobustVideoMatting/releases/download/v1.0.0/rvm_mobilenetv3_fp16.onnx');
  assert.equal(modelUrl(model('rvm')), 'models/rvm_mobilenetv3_fp16.nnef.tgz');
  assert.equal(model('rvm-fp32').bytes, 13957770);
  assert.equal(model('rvm-fp32').sha256, '4422b24d3d292936e0c974596314c45c6045f8eb16cca2280afad7a619c8d98c');
  assert.equal(modelUrl(model('rvm-fp32')), 'models/rvm_mobilenetv3_fp32.nnef.tgz');
  assert.equal(modelUrl(model('lp-xs')), 'models/lp_xs.nnef.tgz');
  assert.equal(modelUrl(model('lp-xl')), 'models/lp_xl.nnef.tgz');
  assert.equal(model('lp-xs').source, 'https://huggingface.co/Longpipe/longpipe/blob/main/onnx/xs/matting_landscape.onnx');
  assert.throws(() => model('nope'), /Unknown/);
});

test('the uncertain-mask hold is for the single-frame models', () => {
  for (const id of ['rvm', 'rvm-fp32']) assert.equal(holdsUncertainMask(model(id)), false);
  for (const id of ['mediapipe', 'mediapipe-landscape', 'selfie-multiclass', 'pp-humanseg-v2', 'modnet', 'lp-xs', 'lp-small', 'lp-medium', 'lp-large', 'lp-xl']) {
    assert.equal(holdsUncertainMask(model(id)), true);
  }
});

test('RVM scale keeps a 512 long side and does not enlarge a smaller camera', () => {
  assert.equal(rvmRatio(320, 180), 1);
  assert.equal(rvmNetworkSize(320, 180).width, 320);
  assert.equal(rvmNetworkSize(640, 360).width, 512);
  assert.equal(rvmNetworkSize(640, 360).height, 288);
  assert.equal(rvmNetworkSize(960, 540).width, 512);
  assert.equal(rvmNetworkSize(1280, 720).width, 512);
  assert.equal(rvmNetworkSize(1920, 1080).width, 512);
  assert.equal(rvmNetworkSize(1920, 1080).height, 288);
  assert.ok(Math.abs(rvmRatio(1280, 720) - 0.4) < 1e-12);
  assert.throws(() => rvmRatio(0, 180), /camera/);
});

test('a fixed R factor replaces Auto, and the label shows that factor', () => {
  assert.equal(formatR(rvmRatio(320, 180)), '1.0');
  assert.equal(formatR(rvmRatio(640, 360)), '0.8');
  assert.equal(formatR(rvmRatio(1280, 720)), '0.4');
  assert.equal(formatR(rvmRatio(960, 540)), '0.533');
  assert.equal(formatR(rvmRatio(1920, 1080)), '0.267');
  assert.equal(formatR(0.25), '0.25');
  assert.equal(formatR(0.75), '0.75');
  assert.equal(rvmScale(1280, 720, 'auto'), rvmRatio(1280, 720));
  assert.equal(rvmScale(1280, 720), rvmRatio(1280, 720));
  assert.equal(rvmScale(1280, 720, '0.25'), 0.25);
  assert.equal(rvmScale(1920, 1080, '1'), 1);
  assert.deepEqual(rvmNetworkSize(1280, 720, 0.25), {ratio: 0.25, width: 320, height: 180});
  assert.deepEqual(rvmNetworkSize(1280, 720, 1), {ratio: 1, width: 1280, height: 720});
  assert.throws(() => rvmScale(1280, 720, '2'), /between 0 and 1/);
  assert.throws(() => rvmScale(1280, 720, '0'), /between 0 and 1/);
  assert.throws(() => formatR(0), /between 0 and 1/);
});

test('the model menu follows the capture aspect', () => {
  assert.equal(frameShape(1280, 720), 'landscape');
  assert.equal(frameShape(256, 256), 'square');
  assert.equal(frameShape(180, 320), 'portrait');
  assert.deepEqual(modelsFor(1280, 720).map(entry => entry.id), [
    'mediapipe-landscape', 'selfie-multiclass', 'pp-humanseg-v2', 'modnet',
    'lp-xs', 'lp-small', 'lp-medium', 'lp-large', 'lp-xl',
    'rvm', 'rvm-fp32',
  ]);
  assert.deepEqual(modelsFor(640, 360).map(entry => entry.id), modelsFor(1920, 1080).map(entry => entry.id));
  assert.deepEqual(modelsFor(256, 256).map(entry => entry.id), ['mediapipe', 'selfie-multiclass', 'rvm', 'rvm-fp32']);
  assert.deepEqual(modelsFor(180, 320).map(entry => entry.id), ['selfie-multiclass', 'rvm', 'rvm-fp32']);
  assert.throws(() => frameShape(0, 180), /size/);
});

test('capture sizes are independent of the model size', () => {
  assert.deepEqual(CAPTURES.map(c => [c.width, c.height]), [[320, 180], [640, 360], [960, 540], [1280, 720], [1920, 1080]]);
  assert.equal(capture('640x360').width, 640);
  assert.throws(() => capture('4000x3000'), /Unsupported/);
});

test('f16 is an option for MediaPipe and MODNet and always on for Longpipe', () => {
  assert.deepEqual(MODELS.filter(offersF16).map(m => m.id), ['mediapipe', 'mediapipe-landscape', 'modnet']);
  assert.equal(runsF16(model('modnet'), false), false);
  assert.equal(runsF16(model('modnet'), true), true);
  assert.equal(runsF16(model('mediapipe'), undefined), false);
  assert.equal(runsF16(model('lp-xs'), false), true);
  assert.equal(runsF16(model('pp-humanseg-v2'), true), false);
  assert.equal(runsF16(model('rvm'), true), false);
});

test('only the fast models share the GPU device by default', () => {
  assert.deepEqual(MODELS.filter(sharesDeviceByDefault).map(m => m.id), ['mediapipe', 'mediapipe-landscape']);
});
