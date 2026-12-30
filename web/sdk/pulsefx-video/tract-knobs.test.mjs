import {test} from 'node:test';
import assert from 'node:assert/strict';
import {TRACT_KNOBS, resolveTractKnobs, tractKnob} from './tract-knobs.mjs';

test('disable knobs default off so the optimised path stays on', () => {
  for (const entry of TRACT_KNOBS) {
    if (entry.name.startsWith('TRACT_DISABLE_')) assert.equal(entry.default, false, entry.name);
  }
  assert.equal(tractKnob('TRACT_WGPU_ALLOW_F16_ACCUMULATION').default, false);
  assert.equal(tractKnob('TRACT_WGPU_FRAME_BUDGET_MB').default, 256);
  assert.equal(tractKnob('TRACT_DISABLE_WGPU_SUBGROUPS').when, 'global');
});

test('wasm config omits the native-only parallel-compile knob and an unset pool size', () => {
  const knobs = resolveTractKnobs();
  assert.equal(knobs.TRACT_DISABLE_WGPU_SUBGROUPS, 'false');
  assert.equal(knobs.TRACT_DISABLE_WGPU_COPY_VEC4, 'false');
  assert.equal(knobs.TRACT_WGPU_ALLOW_F16_ACCUMULATION, 'false');
  assert.equal(knobs.TRACT_WGPU_FRAME_BUDGET_MB, '256');
  assert.equal('TRACT_DISABLE_WGPU_PARALLEL_COMPILE' in knobs, false);
  assert.equal('TRACT_POOL_WORKERS' in knobs, false);
});

test('an override replaces one default and rejects an unknown name', () => {
  const knobs = resolveTractKnobs({TRACT_DISABLE_WGPU_FLASH: true, TRACT_POOL_WORKERS: 2});
  assert.equal(knobs.TRACT_DISABLE_WGPU_FLASH, 'true');
  assert.equal(knobs.TRACT_POOL_WORKERS, '2');
  assert.throws(() => resolveTractKnobs({TRACT_WGPU_SUBGROUPS: true}), /Unknown tract knob/);
  assert.throws(() => resolveTractKnobs({TRACT_WGPU_FRAME_BUDGET_MB: -1}), /non-negative/);
});
