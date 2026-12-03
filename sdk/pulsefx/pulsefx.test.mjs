import test from 'node:test';
import assert from 'node:assert/strict';
import {create, resolvePlan, support, defaultNsModel, PulseFX} from './index.mjs';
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

test('passthrough does not require WebGPU; a video effect does', async () => {
  const stream = {
    getVideoTracks: () => [{kind: 'video', stop() {}}],
    getAudioTracks: () => [{kind: 'audio', stop() {}}],
  };
  const fx = await create(stream, {});
  assert.equal(fx.getStats().cooperative.requested, false);
  assert.equal(fx.getStats().vad, undefined);
  assert.equal(fx.stream.getVideoTracks().length, 1);
  await fx.destroy();
  await assert.rejects(create(stream, {background: 'blur'}), /WebGPU/);
  assert.ok(support());
});
