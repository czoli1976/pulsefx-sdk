import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPresenter} from './present.mjs';
import {createResourcePool, createVideoUploadGate, planGpuFrame, pooledBlurScale, PIPELINES} from './gpu-plan.mjs';

test('a crossfade is two composites of one frame and one blend, with no allocation', () => {
  const presenter = createPresenter({crossfadeMs: 200, config: {background: 'image', image: 'a'}});
  presenter.setReadiness({pipelines: true, source: true, mask: true});
  presenter.present({id: 1, timeMs: 0, maskId: 4});
  presenter.requestConfig({background: 'video'});
  presenter.markPendingReady();
  const decision = presenter.present({id: 2, timeMs: 40, maskId: 4});
  const pool = createResourcePool(480, 480);
  const before = Object.keys(pool.textures).length;
  const plan = planGpuFrame(decision);
  assert.equal(plan.singleSubmission, true);
  assert.equal(plan.allocations, 0);
  assert.deepEqual(plan.passes.map(pass => pass.name), ['composite', 'composite', 'crossfade']);
  assert.equal(plan.passes[0].cameraId, plan.passes[1].cameraId);
  assert.equal(plan.passes[0].maskId, plan.passes[1].maskId);
  assert.equal(plan.passes[0].target, 'compositeA');
  assert.equal(plan.passes[1].target, 'compositeB');
  assert.equal(plan.passes[2].weight, decision.weight);
  assert.equal(Object.keys(pool.textures).length, before);
  assert.deepEqual(pool.pipelines, PIPELINES);
});

test('blur strength picks a pooled shrink and does not grow the pool', () => {
  assert.equal(pooledBlurScale(4), 4);
  assert.equal(pooledBlurScale(8), 8);
  assert.equal(pooledBlurScale(6.181818), 6);
  const pool = createResourcePool(480, 480);
  assert.ok(pool.textures.blur4);
  assert.ok(pool.textures.blur8);
  const names = Object.keys(pool.textures);
  pooledBlurScale(6.181818);
  assert.deepEqual(Object.keys(pool.textures), names);
});

test('video upload follows presentedFrames and does not repeat a frame', () => {
  const gate = createVideoUploadGate();
  const sent = [];
  assert.equal(gate.upload(3, () => sent.push('texImage2D')), true);
  assert.equal(gate.upload(3, () => sent.push('again')), false);
  assert.equal(gate.upload(4, () => sent.push('copyExternalImageToTexture')), true);
  assert.deepEqual(sent, ['texImage2D', 'copyExternalImageToTexture']);
  assert.equal(gate.uploads, 2);
});
