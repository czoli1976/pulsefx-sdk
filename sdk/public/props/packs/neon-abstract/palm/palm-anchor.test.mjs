import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {palmFrame, fingersExtended, createOpenPalmGate, palmPlacement} from './palm-anchor.mjs';

// 21 landmarks measured by MediaPipe's hand landmarker (run on tract) on a CC0 open-palm photo, 224 px crop (x, y, z).
const OPEN = JSON.parse(readFileSync(new URL('./fixtures/open-palm-224.json', import.meta.url), 'utf8'));
// A synthetic fist: every fingertip folded back to just above its MCP.
const FIST = OPEN.slice(); for (const [mcp, tip] of [[5, 8], [9, 12], [13, 16], [17, 20], [2, 4]]) { FIST[tip * 3] = OPEN[mcp * 3]; FIST[tip * 3 + 1] = OPEN[mcp * 3 + 1] + 2; FIST[(tip - 1) * 3] = OPEN[mcp * 3]; FIST[(tip - 1) * 3 + 1] = OPEN[mcp * 3 + 1] - 6; }

test('palmFrame: centre inside the palm, width = index MCP to pinky MCP, upright hand has roll ~0', () => {
  const f = palmFrame(OPEN);
  assert.ok(f.width > 30 && f.width < 120, `width ${f.width}`);
  const xs = [0, 5, 9, 13, 17].map(i => OPEN[i * 3]), ys = [0, 5, 9, 13, 17].map(i => OPEN[i * 3 + 1]);
  assert.ok(f.centre[0] > Math.min(...xs) && f.centre[0] < Math.max(...xs) && f.centre[1] > Math.min(...ys) && f.centre[1] < Math.max(...ys));
  assert.ok(Math.abs(f.roll) < 0.35, `roll ${f.roll}`);
  assert.ok(Math.abs(Math.hypot(...f.up) - 1) < 1e-9);
});

test('fingersExtended: open palm 5, fist <= 1; 2-D stride works', () => {
  assert.equal(fingersExtended(OPEN), 5);
  assert.ok(fingersExtended(FIST) <= 1, `fist ${fingersExtended(FIST)}`);
  const xy = []; for (let i = 0; i < 21; i++) xy.push(OPEN[i * 3], OPEN[i * 3 + 1]);
  assert.equal(fingersExtended(xy, 2), 5);
});

test('open-palm gate: hysteresis and fade', () => {
  const g = createOpenPalmGate({onFrames: 3, offFrames: 6, fadePerSecond: 4});
  assert.equal(g.update(OPEN, 0.1).visible, false); assert.equal(g.update(OPEN, 0.1).visible, false);
  assert.equal(g.update(OPEN, 0.1).visible, true);
  for (let i = 0; i < 5; i++) g.update(OPEN, 0.1);
  assert.equal(g.alpha, 1);
  for (let i = 0; i < 5; i++) assert.equal(g.update(FIST, 0.1).visible, true, 'one blink of a fist does not hide it');
  assert.equal(g.update(FIST, 0.1).visible, false);
  const a0 = g.alpha; g.update(null, 0.1); assert.ok(g.alpha < a0, 'fades out, lost hand counts as closed');
});

test('palmPlacement: base on the palm centre, height = scale palm widths, upright by default, rotates in hand mode', () => {
  const frame = {centre: [500, 400], width: 100, roll: 0.5};
  const r = palmPlacement({offset: {x: 0, y: 0}, scale: 2.5, baseAt: 1}, frame, 2 / 3);
  assert.equal(r.halfH, 125); assert.ok(Math.abs(r.halfW - 250 / 3) < 1e-9);
  assert.equal(r.cx, 500); assert.equal(r.cy + r.halfH, 400, 'base (bottom edge) on the centre');
  const lifted = palmPlacement({offset: {x: 0, y: -0.3}, scale: 2.5, baseAt: 1}, frame, 2 / 3);
  assert.equal(lifted.cy, r.cy - 30, 'offset in palm widths, negative = up');
  const h = palmPlacement({offset: {x: 0, y: 0}, scale: 2.5, baseAt: 1, orient: 'hand'}, frame, 2 / 3);
  assert.ok(Math.abs(h.cos - Math.cos(0.5)) < 1e-12 && Math.abs(Math.hypot(h.cx - 500, h.cy - 400) - 125) < 1e-9);
});
