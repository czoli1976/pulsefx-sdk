import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolveIngest} from './ingest.mjs';

test('auto uses a video frame only when both devices can import one and the segmenter can read it', () => {
  assert.equal(resolveIngest({devicesImport: true, runFrame: true}).effective, 'videoframe');
  assert.equal(resolveIngest({devicesImport: false, runFrame: true}).effective, 'canvas');
  assert.equal(resolveIngest({devicesImport: true, runFrame: false}).effective, 'canvas');
  assert.match(resolveIngest({devicesImport: false, runFrame: true}).reason, /cannot import/);
  assert.match(resolveIngest({devicesImport: true, runFrame: false}).reason, /no video-frame/);
});

test('canvas forces the bitmap path and videoframe falls back when import is missing', () => {
  assert.deepEqual(resolveIngest({requested: 'canvas', devicesImport: true, runFrame: true}), {
    requested: 'canvas', effective: 'canvas', reason: 'forced',
  });
  const fallback = resolveIngest({requested: 'videoframe', devicesImport: false, runFrame: true});
  assert.equal(fallback.effective, 'canvas');
  assert.equal(fallback.requested, 'videoframe');
  assert.throws(() => resolveIngest({requested: 'external'}), /ingest must be/);
});
