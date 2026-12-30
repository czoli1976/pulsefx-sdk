import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {segmenterCovers} from './prepare.mjs';

const worker = readFileSync(new URL('./worker.js', import.meta.url), 'utf8');

test('a prepare covers init for the same model, and RVM only at the same size', () => {
  const ready = {modelId: 'rvm', kind: 'rvm', width: 640, height: 360};
  assert.equal(segmenterCovers(ready, {modelId: 'rvm', width: 640, height: 360, kind: 'rvm'}), true);
  assert.equal(segmenterCovers(ready, {modelId: 'rvm', width: 1280, height: 720, kind: 'rvm'}), false);
  assert.equal(segmenterCovers(ready, {modelId: 'rvm-fp32', width: 640, height: 360, kind: 'rvm'}), false);
  assert.equal(segmenterCovers(null, {modelId: 'rvm', width: 640, height: 360, kind: 'rvm'}), false);
  const fixed = {modelId: 'mediapipe-landscape', kind: undefined, width: 256, height: 144};
  assert.equal(segmenterCovers(fixed, {modelId: 'mediapipe-landscape', width: 1280, height: 720, kind: undefined}), true);
  assert.equal(segmenterCovers(fixed, {modelId: 'modnet', width: 256, height: 144, kind: undefined}), false);
});

test('init downloads and warms up only when prepare does not already cover the canvas', () => {
  assert.match(worker, /import \{segmenterCovers\} from '\.\/prepare\.mjs'/);
  const prep = worker.slice(worker.indexOf('async function prepareSegmenter'), worker.indexOf('async function command'));
  assert.match(prep, /download\(m\)/);
  assert.match(prep, /compileSegmenter\(segmenter, modelCanvas\)/);
  assert.match(worker, /compile_pipelines/);
  const init = worker.slice(worker.indexOf("if (type === 'init')"), worker.indexOf("if (type === 'ratio')"));
  assert.match(init, /if \(!covered\) await prepareSegmenter/);
  assert.equal(init.includes('download('), false);
  assert.equal(init.includes('warm_up'), false);
  const release = worker.slice(worker.indexOf("if (type === 'release')"), worker.indexOf("if (type === 'init')"));
  assert.match(release, /keepLatest\(null\)/);
});
