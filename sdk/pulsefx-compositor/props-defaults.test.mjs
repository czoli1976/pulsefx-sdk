// Built-in placement defaults against the canonical face mesh and the art itself (props-fix). Defaults are derived from
// landmark geometry, not tuned on a webcam: these tests pin the relations they were derived from.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {BUILTIN_PROPS, ANCHOR_LANDMARK, canonicalAnchor, mapLandmarksToOutput, mapHeadToOutput, PROP_ANCHORS} from './props.mjs';
import {parseGlb} from './glb.mjs';
import {parseObj, ANCHOR_LANDMARKS, headFrame} from '../fx-inference/face-track.mjs';

const root = new URL('../../', import.meta.url);
const mesh = parseObj(readFileSync(new URL('samples/playground/weights/face/canonical_face_model.obj', root), 'utf8'));
const V = mesh.vertices, L = i => [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]];
const mean = ids => [0, 1, 2].map(d => ids.reduce((s, i) => s + L(i)[d], 0) / ids.length);
const faceWidthCm = Math.hypot(...[0, 1, 2].map(d => L(234)[d] - L(454)[d]));
const glbBox = name => {
  const g = parseGlb(new Uint8Array(readFileSync(new URL(`sdk/public/props/${name}.glb`, root))).buffer);
  const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
  for (const p of g.parts) for (let i = 0; i < p.vertices.length; i += 8) for (let d = 0; d < 3; d++) { mn[d] = Math.min(mn[d], p.vertices[i + d]); mx[d] = Math.max(mx[d], p.vertices[i + d]); }
  return {mn, mx};
};

test('anchors: props.mjs and the face tracker use the same landmark sets, every anchor name has one', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(ANCHOR_LANDMARK)), JSON.parse(JSON.stringify(ANCHOR_LANDMARKS)));
  assert.deepEqual([...PROP_ANCHORS].sort(), Object.keys(ANCHOR_LANDMARK).sort());
  for (const p of Object.values(BUILTIN_PROPS)) assert.ok(PROP_ANCHORS.includes(p.anchor));
  const pts = new Float32Array(478 * 3); for (let i = 0; i < pts.length; i++) pts[i] = i % 3 === 2 ? 0 : (i * 7) % 100;
  const f = headFrame(pts);
  assert.deepEqual(Object.keys(f.anchors).sort(), Object.keys(ANCHOR_LANDMARK).sort());
  const lip = [2, 0].map(i => [pts[i * 3], pts[i * 3 + 1]]);
  assert.deepEqual(f.anchors.lip, [(lip[0][0] + lip[1][0]) / 2, (lip[0][1] + lip[1][1]) / 2], 'lip = mean of nose base and upper-lip top');
});

test('moustache default: lip anchor sits between the nose base and the upper lip, art width ~1.15 x the mouth', () => {
  const m = BUILTIN_PROPS.moustache;
  assert.equal(m.anchor, 'lip');
  const lip = canonicalAnchor(V, 'lip');
  assert.ok(lip[1] < L(2)[1] && lip[1] > L(0)[1], 'canonical y (up): below the nose base, above the upper-lip top');
  const mouthW = Math.hypot(L(61)[0] - L(291)[0], L(61)[1] - L(291)[1], L(61)[2] - L(291)[2]) / faceWidthCm;   // in face widths
  const artW = m.scale * (386 / 400);   // sticker art spans 0.965 of the image width (alpha bounds of moustache.png)
  assert.ok(artW / mouthW > 1.05 && artW / mouthW < 1.3, `art ${artW.toFixed(3)} fw vs mouth ${mouthW.toFixed(3)} fw`);
  assert.ok(Math.abs(m.offset.y) < 0.03, 'only a small nudge (art centroid is 0.036 image-heights above the image centre)');
});

test('star glasses default: star centres land on the eye centres', () => {
  const g = BUILTIN_PROPS['star-glasses'];
  const eyeCentres = [[33, 133], [263, 362]].map(ids => mean(ids));
  const eyeSpanFw = Math.abs(eyeCentres[0][0] - eyeCentres[1][0]) / faceWidthCm;
  const starSpanFw = g.scale * 0.438;   // star centroids at 0.28 and 0.718 of the image width (alpha of star-glasses.png)
  assert.ok(Math.abs(starSpanFw - eyeSpanFw) < 0.03, `stars ${starSpanFw.toFixed(3)} fw apart, eyes ${eyeSpanFw.toFixed(3)} fw apart`);
  assert.equal(g.anchor, 'eyes');
});

test('3D glasses default: lens centre on the eye line, frame in front of the nose bridge', () => {
  const g = BUILTIN_PROPS.glasses, box = glbBox('glasses'), eyes = canonicalAnchor(V, 'eyes');
  const lensY = eyes[1] + g.offset.y + 100 * g.scale * (box.mn[1] + box.mx[1]) / 2;
  assert.ok(Math.abs(lensY - mean([159, 145, 386, 374])[1]) < 0.4, `lens centre y ${lensY.toFixed(2)} cm vs eyelid centre ${mean([159, 145, 386, 374])[1].toFixed(2)} cm`);
  const frontZ = eyes[2] + g.offset.z + 100 * g.scale * box.mx[2];
  assert.ok(frontZ > L(168)[2] && frontZ - L(168)[2] < 3, `frame front ${frontZ.toFixed(2)} cm vs bridge ${L(168)[2].toFixed(2)} cm`);
  const widthCm = 100 * g.scale * (box.mx[0] - box.mn[0]);
  assert.ok(widthCm / faceWidthCm > 0.6 && widthCm / faceWidthCm < 0.9, `frame width ${widthCm.toFixed(1)} cm`);
});

test('3D crown default: the rim wraps the head with its base at the forehead top', () => {
  const c = BUILTIN_PROPS.crown, box = glbBox('crown'), fh = canonicalAnchor(V, 'forehead');
  const s = 100 * c.scale, radius = s * (box.mx[0] - box.mn[0]) / 2;
  const baseY = fh[1] + c.offset.y + s * box.mn[1];
  assert.ok(Math.abs(baseY - fh[1]) < 0.8, `crown base ${baseY.toFixed(2)} cm vs forehead top ${fh[1].toFixed(2)} cm`);
  const centreZ = fh[2] + c.offset.z, frontZ = centreZ + radius;
  assert.ok(Math.abs(frontZ - fh[2]) < 1.5, `rim front z ${frontZ.toFixed(2)} cm vs forehead z ${fh[2].toFixed(2)} cm`);
  assert.ok(radius * 2 / faceWidthCm > 0.9 && radius * 2 / faceWidthCm < 1.1, 'rim as wide as the face');
});

test('mapLandmarksToOutput: landmarks, box and crop go through the same cover mapping as the anchors', () => {
  const lm = new Float32Array(478 * 3); for (let i = 0; i < 478; i++) { lm[i * 3] = 100 + i % 50; lm[i * 3 + 1] = 40 + Math.floor(i / 50); }
  const head = {tracked: true, landmarks: lm, crop: {x: 60, y: 10, size: 120}, frame: {anchors: {forehead: [100, 40], eyes: [0, 0], nose: [0, 0], lip: [0, 0], chin: [0, 0]}, roll: 0, eyeSpan: 1, faceWidth: 1}};
  const dims = {faceW: 640, faceH: 360, videoW: 1920, videoH: 1080, outW: 1280, outH: 720};
  const d = mapLandmarksToOutput(head, dims), m = mapHeadToOutput(head, dims);
  assert.equal(d.landmarks.length, 478 * 2);
  assert.ok(Math.abs(d.landmarks[0] - m.frame.anchors.forehead[0]) < 1e-3 && Math.abs(d.landmarks[1] - m.frame.anchors.forehead[1]) < 1e-3);
  assert.ok(Math.abs(d.crop[0] - 120) < 1e-3 && Math.abs(d.crop[2] - 240) < 1e-3, 'crop x and size scale by 2 (640 -> 1280)');
  const sq = mapLandmarksToOutput(head, {faceW: 640, faceH: 480, videoW: 640, videoH: 480, outW: 1280, outH: 720});   // 4:3 camera into 16:9 output: cover crop
  assert.ok(sq.landmarks[0] > 0 && sq.height === 720);
  assert.equal(mapLandmarksToOutput({tracked: false}, dims), null);
});
