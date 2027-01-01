import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ANCHORS, BLENDS, OVERLAY_DEFAULTS, normaliseOverlay, overlayRect} from './overlay.mjs';

const frame = {frameWidth: 1280, frameHeight: 720, logoWidth: 200, logoHeight: 100};
test('placeholder defaults are the earlier mockup values', () => {
  assert.deepEqual(OVERLAY_DEFAULTS, {anchor: 'bottom-left', offset: {x: 16, y: 16}, size: {heightPx: 48}, opacity: 1, blend: 'alpha'});
  assert.deepEqual(overlayRect({...frame, ...OVERLAY_DEFAULTS}), {x: 16, y: 720 - 48 - 16, width: 96, height: 48});
});
test('anchors place the rect at the edges and the centre', () => {
  const at = anchor => overlayRect({...frame, anchor, offset: {x: 16, y: 16}, size: {width: 0.12}});
  assert.deepEqual(at('top-left'), {x: 16, y: 16, width: 154, height: 77});
  assert.deepEqual(at('bottom-right'), {x: 1280 - 154 - 16, y: 720 - 77 - 16, width: 154, height: 77});
  assert.deepEqual(at('center'), {x: 563, y: 322, width: 154, height: 77});
  assert.equal(at('top').x, 563); assert.equal(at('right').y, 322);
  assert.equal(ANCHORS.length, 9);
});
test('fraction offsets, relativeTo, clamps', () => {
  assert.deepEqual(overlayRect({...frame, anchor: 'top-left', offset: {x: 0.02, y: 0.02}, size: {width: 0.1, relativeTo: 'shorter'}}), {x: 26, y: 14, width: 72, height: 36});
  const huge = overlayRect({...frame, anchor: 'top-left', offset: {x: 0, y: 0}, size: {widthPx: 5000}});
  assert.ok(huge.width <= 1280 && huge.height <= 720);
  assert.equal(overlayRect({...frame, anchor: 'top-left', offset: {x: 0, y: 0}, size: {widthPx: 1}}).width, 8);
});
test('normaliseOverlay validates and merges', () => {
  assert.equal(normaliseOverlay({opacity: 0.5}).anchor, 'bottom-left');
  assert.equal(normaliseOverlay({blend: 'soft-light'}).blend, 'soft-light');
  assert.deepEqual(Object.keys(BLENDS), ['alpha', 'multiply', 'soft-light']);
  assert.throws(() => normaliseOverlay({anchor: 'middle'}), RangeError);
  assert.throws(() => normaliseOverlay({opacity: 2}), RangeError);
  assert.throws(() => normaliseOverlay({blend: 'screen'}), RangeError);
  assert.throws(() => normaliseOverlay({size: {width: 0.1, heightPx: 3}}), RangeError);
});
test('overlay.wgsl keeps main\'s three blends and adds opacity and the logo rect', () => {
  const w = readFileSync(new URL('./shaders/overlay.wgsl', import.meta.url), 'utf8');
  for (const s of ['fn softlight', 'over.blend == 1u', 'over.blend == 2u', 'over.opacity', 'over.rect', '@vertex fn vs', '@fragment fn fs']) assert.ok(w.includes(s), s);
});
