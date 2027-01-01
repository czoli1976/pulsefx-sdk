import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {create, resolvePlan, support, defaultNsModel, PulseFX, formatR, rvmNetworkSize, cooperativeSupport, inspectorView, FrameRate, createLogger, setLogLevel, getLogLevel, addLogSink, listModels, CAPTURES, listAudioModels, minLatencySamples, AV_WINDOW} from './index.mjs';
import {videoBackends, audioBackends, defaultVideoBackend, defaultAudioBackend} from './index.mjs';
import {parsePropPack, PACK_SCHEMA} from '../pulsefx-compositor/prop-pack.mjs';

test('cooperative matrices are the only opt-in, and they start off', () => {
  const plan = resolvePlan({});
  assert.equal(plan.cooperative, false);
  assert.equal(plan.audio.enabled, false);
  assert.equal(plan.video, false);
  assert.equal(plan.model, 'rvm');
  assert.equal(resolvePlan({cooperative: true}).cooperative, true);
  assert.equal(resolvePlan({subgroupMatrices: true}).cooperative, true);
  assert.equal(plan.vad, undefined);
});

test('denoise selects the models.json default, which is DeepFilterNet3', () => {
  assert.equal(defaultNsModel(), 'dfn3-48k');
  assert.equal(resolvePlan({audio: 'denoise'}).audio.model, 'dfn3-48k');
  assert.equal(resolvePlan({audio: {model: 'gtcrn-16k'}}).audio.model, 'gtcrn-16k');
});

test('the voice gate is not in this release', () => {
  assert.throws(() => resolvePlan({vad: true}), /voice gate is not in this release/);
  assert.throws(() => resolvePlan({audio: 'denoise', vad: 'silero-v6.3-16k'}), /voice gate is not in this release/);
  assert.equal(typeof PulseFX.setVad, 'undefined');
});

test('unknown models name the JSON file and are not registered at runtime', () => {
  assert.throws(() => resolvePlan({model: 'made-up'}), /fx-inference\/models\.json/);
  assert.throws(() => resolvePlan({audio: {model: 'made-up'}}), /pulsefx-audio\/models\.json/);
  assert.equal(typeof PulseFX.addModel, 'undefined');
  assert.equal(typeof PulseFX.removeModel, 'undefined');
});

test('a new prop is a props.json pack, not a new runtime id', () => {
  assert.throws(() => resolvePlan({props: 'not-a-prop'}), /fx-props\/1/);
  assert.equal(resolvePlan({props: 'party-hat'}).prop.id, 'party-hat');
  const pack = parsePropPack({
    schema: PACK_SCHEMA,
    name: 'example',
    version: '1.0.0',
    license: 'CC0-1.0',
    props: [{id: 'halo', type: 'sticker', file: 'halo.png', anchor: 'forehead', offset: {x: 0, y: -0.4}, scale: 0.8, label: 'Halo'}],
  }, '/props/example/');
  assert.equal(pack.skipped.length, 0);
  assert.equal(pack.spec('halo').src, '/props/example/halo.png');
  assert.equal(resolvePlan({props: pack.spec('halo')}).prop.id, 'halo');
});

test('the umbrella re-exports the ratio, cooperative and meter helpers', () => {
  assert.equal(formatR(0.8), '0.8');
  assert.deepEqual(rvmNetworkSize(640, 360), {ratio: 0.8, width: 512, height: 288});
  assert.equal(cooperativeSupport(null), false);
  assert.equal(typeof inspectorView, 'function');
  assert.equal(new FrameRate().fps(), null);
  const dts = readFileSync(new URL('./index.d.ts', import.meta.url), 'utf8');
  for (const name of ['formatR', 'rvmNetworkSize', 'cooperativeSupport', 'inspectorView', 'class FrameRate', 'createLogger', 'setLogLevel', 'addLogSink', 'listModels', 'listAudioModels', 'minLatencySamples', 'loadPropPack']) assert.ok(dts.includes(name), name);
});

test('a prop does not imply a background, and none clears one', () => {
  assert.equal(resolvePlan({props: 'party-hat'}).background, null);
  assert.equal(resolvePlan({props: 'party-hat'}).video, true);
  assert.equal(resolvePlan({background: 'none'}).background, null);
});

test('passthrough does not require WebGPU; a video effect does', async () => {
  const video = {kind: 'video', stop() { video.stopped = true; }};
  const audio = {kind: 'audio', stop() { audio.stopped = true; }};
  const stream = {
    getVideoTracks: () => [video],
    getAudioTracks: () => [audio],
  };
  const fx = await create(stream, {});
  assert.equal(fx.getStats().cooperative.requested, false);
  assert.equal(fx.getStats().vad, undefined);
  assert.equal(fx.stream.getVideoTracks().length, 1);
  assert.equal(fx.video, null);
  assert.equal(fx.audio, null);
  await fx.setBackground('none');
  fx.setEnabled(false);
  assert.equal(fx.getStats().enabled, false);
  await fx.destroy();
  assert.equal(fx.stream.getVideoTracks()[0], video);
  assert.equal(fx.stream.getAudioTracks()[0], audio);
  assert.equal(video.stopped, undefined);
  assert.equal(audio.stopped, undefined);
  await assert.rejects(create(stream, {background: 'blur'}), /WebGPU/);
  assert.ok(support());
  const idle = await create(stream, {});
  await assert.rejects(idle.setAudioModel('dfn3-48k'), /running audio session/);
  await assert.rejects(idle.replaceAudioInput({kind: 'audio'}), /running audio session/);
  await idle.destroy();
});

test('PulseFX exports catalogue, overlay and audio helpers the playground needs', () => {
  assert.equal(typeof listModels, 'function');
  assert.ok(CAPTURES.some(entry => entry.id === '1280x720'));
  assert.ok(listAudioModels({type: 'ns'}).some(entry => entry.id === 'dfn3-48k'));
  assert.equal(minLatencySamples({rate: 48000, N: 960, H: 480}), 959);
  assert.equal(AV_WINDOW.audioAheadMs > 0, true);
});

test('PulseFX exports the SDK logger', () => {
  const seen = [];
  const off = addLogSink(entry => seen.push(entry));
  const previous = getLogLevel();
  setLogLevel('info');
  createLogger('pulsefx-test').info('logger export');
  setLogLevel(previous);
  off();
  assert.equal(seen.at(-1)?.message, 'logger export');
  assert.equal(seen.at(-1)?.scope, 'pulsefx-test');
});

function browser(gpu) {
  return {
    navigator: {gpu}, Worker: class {}, WebAssembly,
    HTMLCanvasElement: {prototype: {transferControlToOffscreen() {}}},
    HTMLVideoElement: {prototype: {requestVideoFrameCallback() {}}},
  };
}

test('each effect lists its own backends and default', async () => {
  const win = browser({requestAdapter: async () => ({info: {vendor: 'apple', architecture: 'metal-3'}})});
  assert.deepEqual(await videoBackends(win), [{backend: 'webgpu', available: true, isDefault: true, device: 'apple metal-3', unavailableReason: null}]);
  assert.deepEqual((await audioBackends(win)).map(info => info.backend), ['wasm']);
  assert.equal(await defaultVideoBackend(win), 'webgpu');
  assert.equal(await defaultAudioBackend(win), 'wasm');
});

test('a backend that cannot run is listed with the reason and is not the default', async () => {
  for (const [gpu, reason] of [
    [undefined, /no WebGPU/],
    [{requestAdapter: async () => null}, /found no GPU/],
    [{requestAdapter: async () => { throw new Error('lost'); }}, /failed to start: lost/],
  ]) {
    const [info] = await videoBackends(browser(gpu));
    assert.equal(info.available, false);
    assert.equal(info.isDefault, false);
    assert.match(info.unavailableReason, reason);
    await assert.rejects(defaultVideoBackend(browser(gpu)), reason);
    assert.equal(await defaultAudioBackend(browser(gpu)), 'wasm');
  }
});

test('backends are chosen apart, and an unknown one throws', () => {
  assert.deepEqual(resolvePlan({}).backends, {video: 'webgpu', audio: 'wasm'});
  assert.deepEqual(resolvePlan({backends: {video: 'webgpu', audio: 'auto'}}).backends, {video: 'webgpu', audio: 'wasm'});
  assert.throws(() => resolvePlan({backends: {video: 'webgl'}}), /Unknown video backend "webgl"/);
  assert.throws(() => resolvePlan({backends: {audio: 'webgpu'}}), /Unknown audio backend/);
  assert.throws(() => resolvePlan({backends: {vidoe: 'webgpu'}}), /has no "vidoe"/);
  assert.throws(() => resolvePlan({backends: 'webgpu'}), TypeError);
});
