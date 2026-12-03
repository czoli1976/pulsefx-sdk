import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BLUR_SIGMA_RANGE, blurPlan, kernelWeights, bakedWeights, PRESET_LOW, PRESET_HIGH} from './blur-plan.mjs';
import {createPipeline} from './pipeline.mjs';

test('low and high are PixelLab’s presets at 20 and 48', () => {
  const low = blurPlan('low');
  const high = blurPlan('high');
  assert.deepEqual(BLUR_SIGMA_RANGE, {min: 20, max: 48});
  assert.equal(low.outputSigma, 20);
  assert.equal(low.scale, 4);
  assert.equal(low.sigma, 5);
  assert.equal(low.radius, 10);
  assert.equal(low.clamped, false);
  assert.equal(high.outputSigma, 48);
  assert.equal(high.scale, 8);
  assert.equal(high.sigma, 6);
  assert.equal(high.radius, 12);
  assert.equal(high.clamped, false);
  assert.deepEqual(
    {scale: low.scale, sigma: low.sigma, radius: low.radius, outputSigma: low.outputSigma},
    PRESET_LOW,
  );
  assert.deepEqual(
    {scale: high.scale, sigma: high.sigma, radius: high.radius, outputSigma: high.outputSigma},
    PRESET_HIGH,
  );
});

test('the fixed 12-tap kernel matches the baked PixelLab loop on both presets', () => {
  for (const plan of [blurPlan('low'), blurPlan('high')]) {
    const fixed = kernelWeights(plan.radius, plan.sigma);
    const baked = bakedWeights(plan.radius, plan.sigma);
    const used = fixed.filter(weight => weight !== 0);
    assert.equal(used.length, baked.length);
    for (let i = 0; i < baked.length; i++) assert.ok(Math.abs(used[i] - baked[i]) < 1e-12);
    assert.ok(plan.radius <= 12);
  }
});

test('intermediate sigma interpolates shrink from 4× to 8× with radius ≤ 12', () => {
  const mid = blurPlan(34);
  assert.equal(mid.outputSigma, 34);
  assert.equal(mid.clamped, false);
  assert.ok(mid.scale > 4 && mid.scale < 8);
  assert.ok(mid.sigma > 5 && mid.sigma < 6);
  assert.ok(Math.abs(mid.sigma * mid.scale - 34) < 1e-9);
  assert.ok(mid.radius <= 12);
  assert.ok(mid.radius >= 10);
});

test('19.9, 48.1, 0, and 1000 clamp to [20, 48]', () => {
  assert.equal(blurPlan(19.9).outputSigma, 20);
  assert.equal(blurPlan(19.9).clamped, true);
  assert.equal(blurPlan(48.1).outputSigma, 48);
  assert.equal(blurPlan(48.1).clamped, true);
  assert.equal(blurPlan(0).outputSigma, 20);
  assert.equal(blurPlan(0).clamped, true);
  assert.equal(blurPlan(1000).outputSigma, 48);
  assert.equal(blurPlan(1000).clamped, true);
  assert.equal(blurPlan(20).clamped, false);
  assert.equal(blurPlan(48).clamped, false);
  const pipeline = createPipeline({warnings: false});
  pipeline.update('backgroundBlur', {strength: 19.9});
  assert.equal(pipeline.getStats().backgroundBlur.effectiveSigma, 20);
  assert.equal(pipeline.config.backgroundBlur.effectiveSigma, 20);
  assert.equal(pipeline.config.backgroundBlur.clamped, true);
  pipeline.update('backgroundBlur', {strength: 1000});
  assert.equal(pipeline.getStats().backgroundBlur.effectiveSigma, 48);
  assert.deepEqual(pipeline.capabilities.blurSigmaRange, BLUR_SIGMA_RANGE);
});

test('NaN, Infinity, and a non-preset string throw TypeError', () => {
  for (const bad of [NaN, Infinity, -Infinity, 'medium', '20', '', null, undefined]) {
    assert.throws(() => blurPlan(bad), TypeError);
  }
  const pipeline = createPipeline({warnings: false});
  pipeline.update('backgroundBlur', {strength: 'low'});
  assert.throws(() => pipeline.update('backgroundBlur', {strength: NaN}), TypeError);
  assert.equal(pipeline.getStats().backgroundBlur.effectiveSigma, 20);
});

test('the clamp warning fires once per pipeline and can be suppressed', () => {
  const messages = [];
  const pipeline = createPipeline({warn: message => messages.push(message)});
  pipeline.update('backgroundBlur', {strength: 19.9});
  pipeline.update('backgroundBlur', {strength: 0});
  pipeline.update('backgroundBlur', {strength: 1000});
  pipeline.update('backgroundBlur', {strength: 48.1});
  assert.equal(messages.length, 1);
  assert.match(messages[0], /clamped to 20/);
  const other = createPipeline({warn: message => messages.push(message)});
  other.update('backgroundBlur', {strength: 48.1});
  assert.equal(messages.length, 2);
  assert.match(messages[1], /clamped to 48/);
  const quiet = [];
  const silent = createPipeline({warnings: false, warn: message => quiet.push(message)});
  silent.update('backgroundBlur', {strength: 1000});
  const debugOff = createPipeline({debug: {warnings: false}, warn: message => quiet.push(message)});
  debugOff.update('backgroundBlur', {strength: 0});
  assert.equal(quiet.length, 0);
  assert.equal(silent.getStats().backgroundBlur.effectiveSigma, 48);
});

test('updating strength does not rebuild the pipeline', () => {
  const pipeline = createPipeline({warnings: false});
  pipeline.update('backgroundBlur', {strength: 34});
  assert.equal(pipeline.getStats().backgroundBlur.built, 1);
  assert.equal(pipeline.getStats().backgroundBlur.effectiveSigma, 34);
  assert.ok(pipeline.config.backgroundBlur.scale > 4 && pipeline.config.backgroundBlur.scale < 8);
  pipeline.update('backgroundBlur', {strength: 'low'});
  assert.equal(pipeline.getStats().backgroundBlur.built, 1);
  assert.equal(pipeline.config.backgroundBlur.radius, 10);
  assert.equal(pipeline.config.backgroundBlur.scale, 4);
  assert.equal(pipeline.config.backgroundBlur.effectiveSigma, 20);
});
