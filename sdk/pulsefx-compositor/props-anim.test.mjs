// Face props batch: sprite-sheet animation and the flame render option (props.mjs), and props.json -> setProp (packPropSpec).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {normaliseProp, normaliseAnimation, animationFrame, packPropSpec, FLAME_DEFAULTS, PROP_RENDERS, PROP_DEFAULTS} from './props.mjs';

const pack = JSON.parse(readFileSync(new URL('../public/props/packs/neon-abstract/props.json', import.meta.url), 'utf8'));
const base = '/public/props/packs/neon-abstract/';

test('defaults: render image, no animation, no flame; existing props unchanged', () => {
  assert.deepEqual(PROP_RENDERS, ['image', 'flame', 'fur']);   // 'fur': clown wig v2 (1 Dec 2026)
  const p = normaliseProp({id: 'party-hat'});
  assert.equal(p.render, 'image'); assert.equal(p.animation, null); assert.equal(p.flame, null);
  assert.equal(PROP_DEFAULTS.render, 'image');
});

test('animation: cols x rows sheet, frames default to cols x rows, ranges checked; stickers only; animationFrame loops or holds', () => {
  const a = normaliseAnimation({cols: 8, rows: 6, fps: 24});
  assert.equal(a.frames, 48); assert.equal(a.loop, true);
  assert.equal(normaliseAnimation(null), null);
  assert.throws(() => normaliseAnimation({cols: 0, rows: 2, fps: 1}), RangeError);
  assert.throws(() => normaliseAnimation({cols: 2, rows: 2, frames: 5, fps: 1}), RangeError);
  assert.throws(() => normaliseAnimation({cols: 2, rows: 2, fps: 0}), RangeError);
  assert.throws(() => normaliseProp({id: 'm', type: 'mesh', animation: {cols: 2, rows: 2, fps: 1}}), /stickers/);
  assert.equal(animationFrame(a, 0), 0); assert.equal(animationFrame(a, 1), 24); assert.equal(animationFrame(a, 2.5), 60 % 48);
  assert.equal(animationFrame(normaliseAnimation({cols: 2, rows: 2, fps: 4, loop: false}), 10), 3);
  assert.equal(animationFrame(null, 3), 0);
  const patched = normaliseProp({id: 'x', scale: 2}, normaliseProp({id: 'x', animation: {cols: 2, rows: 1, fps: 5}}));
  assert.equal(patched.animation.cols, 2, 'a patch keeps the animation');
});

test("render 'flame': stickers only, flame defaults merged and checked, patches keep flame options; other renders refused", () => {
  const f = normaliseProp({id: 'fl', render: 'flame', flame: {intensity: 0.8}});
  assert.equal(f.flame.intensity, 0.8); assert.equal(f.flame.embers, FLAME_DEFAULTS.embers); assert.equal(f.flame.baseAt, FLAME_DEFAULTS.baseAt);
  assert.equal(normaliseProp({id: 'fl', scale: 2}, f).flame.intensity, 0.8);
  assert.throws(() => normaliseProp({id: 'm', type: 'mesh', render: 'flame'}), /sticker/);
  assert.throws(() => normaliseProp({id: 'fl', render: 'shader'}), RangeError);
  assert.throws(() => normaliseProp({id: 'fl', render: 'flame', flame: {embers: 99}}), RangeError);
  assert.throws(() => normaliseProp({id: 'fl', render: 'flame', flame: {intensity: -1}}), RangeError);
  assert.equal(normaliseProp({id: 'fl', render: 'image'}, f).flame, null, 'back to image drops the flame options');
});

test('packPropSpec: all 7 neon-abstract entries become valid face props; flame = shader + sheet; tract-logo = animated sheet', () => {
  const specs = Object.fromEntries(pack.props.map(e => [e.id, packPropSpec(e, base)]));
  assert.deepEqual(Object.keys(specs), ['neon-grid-visor', 'glitch-band', 'particle-aura', 'wire-icosphere', 'flow-ribbon', 'flame', 'tract-logo']);
  for (const s of Object.values(specs)) assert.ok(['forehead', 'eyes', 'nose', 'lip', 'chin'].includes(s.anchor), `${s.id} on a face anchor`);
  assert.equal(specs.flame.render, 'flame'); assert.equal(specs.flame.src, `${base}stickers/flame-sheet.png`); assert.deepEqual(specs.flame.animation, {cols: 8, rows: 6, frames: 48, fps: 24, loop: true});
  assert.equal(specs['tract-logo'].render, undefined); assert.equal(specs['tract-logo'].src, `${base}stickers/tract-logo-sheet.png`); assert.equal(specs['tract-logo'].animation.frames, 24);
  assert.equal(specs['wire-icosphere'].type, 'mesh'); assert.equal(specs['wire-icosphere'].tilt, 0.3); assert.equal(specs['wire-icosphere'].src, `${base}meshes/wire-icosphere.glb`);
  assert.equal(specs['neon-grid-visor'].animation, undefined);
  assert.throws(() => packPropSpec({}), TypeError);
  assert.throws(() => packPropSpec({id: 'x', type: 'sticker', file: 'a.png', anchor: 'palm'}), RangeError, 'palm is not a face anchor (no hand tracking)');
});
