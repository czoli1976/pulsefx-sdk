import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const entry = readFileSync(new URL('./index.mjs', import.meta.url), 'utf8').split('\n').filter(l => l.startsWith('export')).join('\n');
test('the entry point exports the public API and nothing from PixelLab internals', () => {
  for (const name of ['createVideoEffects', 'preloadVideoEffects', 'videoEffectsSupport', 'VIEWS', 'PASSES', 'selectModel', 'modelsForSize', 'modelFamilies', 'optionDefaults', 'refinesByDefault', 'listModels', 'featuresOf', 'DEFAULT_MODEL_ID', 'MODELS', 'MANIFEST', 'CAPTURES',
    'createLogger', 'setLogLevel', 'getLogLevel', 'addLogSink', 'LOG_LEVELS', 'VERSION', 'BUILD_COMMIT', 'buildInfo', 'OVERLAY_DEFAULTS',
    'formatR', 'rvmNetworkSize', 'cooperativeSupport', 'inspectorView', 'FrameRate']) assert.match(entry, new RegExp(`\\b${name}\\b`));
  assert.doesNotMatch(entry, /\.\/(compositor|worker|motion|gpu-client)\.js/);
});
test('index.d.ts types the preload, stall, harmonize, ingest, tract knobs, and the live video methods', () => {
  const dts = readFileSync(new URL('./index.d.ts', import.meta.url), 'utf8');
  for (const name of ['preloadVideoEffects', 'formatR', 'rvmNetworkSize', 'cooperativeSupport', 'inspectorView', 'class FrameRate', 'setHarmonize', 'recover(', 'stallTimeoutMs', 'tractKnobs', 'ingest?', 'ratio: number | null', 'clearOverlay', 'setFaceModel', 'followAudioLevel', 'setPropLevel', 'warmProps', 'setHold']) {
    assert.ok(dts.includes(name), name);
  }
});
test('VERSION is 1.0.0-rc.1 and the version line names the tract build', async () => {
  const {VERSION, BUILD_COMMIT, versionLine} = await import('./version.mjs');
  assert.equal(VERSION, '1.0.0-rc.1');
  assert.equal(BUILD_COMMIT, 'v1.0.0-rc.1');
  assert.equal(versionLine({tract: '0.23.12-pre', tractCommit: '7585828'}), `PulseFX SDK 1.0.0-rc.1 · ${BUILD_COMMIT} · tract 0.23.12-pre (7585828)`);
  assert.equal(versionLine({}), `PulseFX SDK 1.0.0-rc.1 · ${BUILD_COMMIT} · tract unknown`);
});
