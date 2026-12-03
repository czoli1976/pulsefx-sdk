import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import * as FT from './face-track.mjs';

const root = new URL('../../', import.meta.url);
const objText = () => readFileSync(new URL('samples/playground/weights/face/canonical_face_model.obj', root), 'utf8');

test('BlazeFace anchors: 896 centres, 16x16x2 then 8x8x6', () => {
  const a = FT.blazeAnchors();
  assert.equal(a.length, 1792);
  assert.deepEqual([a[0], a[1], a[2], a[3]], [1 / 32, 1 / 32, 1 / 32, 1 / 32]);
  assert.deepEqual([a[1024], a[1025]], [1 / 16, 1 / 16]);
  assert.deepEqual([a[1790], a[1791]], [15 / 16, 15 / 16]);
});

test('decodeBest picks the best score above threshold; crop maps back through the letterbox', () => {
  const reg = new Float32Array(896 * 16), sc = new Float32Array(896).fill(-10);
  sc[5] = 3; reg.set([12.8, -6.4, 32, 32], 5 * 16); sc[9] = 1;
  const anchors = FT.blazeAnchors();
  const d = FT.decodeBest(reg, sc, anchors);
  assert.ok(Math.abs(d.cx - (anchors[10] + 0.1)) < 1e-6 && Math.abs(d.w - 0.25) < 1e-6 && d.score > 0.95, JSON.stringify(d));
  const lb = FT.letterbox(640, 360);
  assert.equal(lb.scale, 0.2); assert.equal(lb.padY, 28);
  const c = FT.cropFromDetection({cx: 0.5, cy: 0.5, w: 0.25, h: 0.25, score: 1}, lb);
  assert.ok(Math.abs(c.size - 0.25 * 128 / 0.2 * 1.5) < 1e-9 && Math.abs(c.x + c.size / 2 - 320) < 1e-9 && Math.abs(c.y + c.size / 2 - 180) < 1e-9);
  assert.equal(FT.decodeBest(reg, new Float32Array(896).fill(-10), anchors), null);
});

test('parseObj: canonical face model is 468 vertices / 898 triangles', {skip: !existsSync(new URL('samples/playground/weights/face/canonical_face_model.obj', root))}, () => {
  const m = FT.parseObj(objText());
  assert.equal(m.vertices.length, 468 * 3); assert.equal(m.triangles.length, 898 * 3);
  assert.ok(m.vertices[1 * 3 + 2] > 7, 'nose tip is in front (z toward the camera)');
});

test('solvePnP recovers a known head pose from projected canonical landmarks (frontal start, and warm start)', {skip: !existsSync(new URL('samples/playground/weights/face/canonical_face_model.obj', root))}, () => {
  const m = FT.parseObj(objText());
  const pts = FT.posePoints(m.vertices);
  const truth = [Math.PI + 0.15, 0.3, -0.1, 3, -2, 70];
  const R = FT.rodrigues(truth), f = 640, cx = 320, cy = 180, obs = new Float32Array(pts.length / 3 * 2);
  for (let i = 0; i < pts.length / 3; i++) {
    const [x, y, z] = [0, 1, 2].map(r => R[r * 3] * pts[i * 3] + R[r * 3 + 1] * pts[i * 3 + 1] + R[r * 3 + 2] * pts[i * 3 + 2] + truth[3 + r]);
    obs[i * 2] = f * x / z + cx; obs[i * 2 + 1] = f * y / z + cy;
  }
  const {pose, rmsPx} = FT.solvePnP(pts, obs, f, cx, cy);
  assert.ok(rmsPx < 1e-3, `rms ${rmsPx}`);
  const Rs = FT.rodrigues(pose);
  for (let i = 0; i < 9; i++) assert.ok(Math.abs(Rs[i] - R[i]) < 1e-4);
  for (let k = 3; k < 6; k++) assert.ok(Math.abs(pose[k] - truth[k]) < 1e-3);
  const warm = FT.solvePnP(pts, obs, f, cx, cy, {start: pose, iterations: 2});
  assert.ok(warm.rmsPx < 1e-3);
});

test('One Euro: a still value stays put, jitter is damped, a jump is followed', () => {
  const f = new FT.OneEuro({minCutoff: 1, beta: 0.05});
  assert.equal(f.filter(10, 0), 10);
  let y;
  for (let i = 1; i <= 30; i++) y = f.filter(10 + (i % 2 ? 1 : -1), i * 33);
  assert.ok(Math.abs(y - 10) < 0.6, `jitter +-1 -> ${y}`);
  for (let i = 31; i <= 60; i++) y = f.filter(50, i * 33);
  assert.ok(Math.abs(y - 50) < 1, `jump followed -> ${y}`);
  const v = new FT.VectorFilter(1, {}, [0]);
  v.filter([Math.PI - 0.01], 0);
  const wrapped = v.filter([-Math.PI + 0.01], 33)[0];
  assert.ok(wrapped > 3, `angles unwrap: ${wrapped}`);
});

test('quaternion round trip', () => {
  const R = FT.rodrigues([0.3, -1.2, 2.0]);
  const back = FT.quatToRotation(FT.rotationToQuat(R));
  for (let i = 0; i < 9; i++) assert.ok(Math.abs(back[i] - R[i]) < 1e-9);
});

test('props speed: rgbaToTensorInto writes the same values as rgbaToTensor, in place, for both normalisations', () => {
  const px = new Uint8ClampedArray(16 * 4).map((_, i) => (i * 37) & 255);
  for (const norm of ['mesh', 'blaze']) {
    const ref = new Float32Array(16 * 3);
    for (let i = 0; i < 16; i++) for (let c = 0; c < 3; c++) ref[i * 3 + c] = norm === 'blaze' ? px[i * 4 + c] / 255 * 2 - 1 : px[i * 4 + c] / 255;
    const into = new Float32Array(16 * 3), ret = FT.rgbaToTensorInto(into, px, 4, 4, norm);
    assert.equal(ret, into, 'returns the buffer it filled');
    for (let i = 0; i < ref.length; i++) assert.ok(Math.abs(into[i] - ref[i]) < 1e-6, `${norm}[${i}]`);
    assert.deepEqual(FT.rgbaToTensor(px, 4, 4, norm), into);
  }
  const bigger = new Float32Array(100).fill(7); FT.rgbaToTensorInto(bigger, px, 4, 4, 'mesh');   // a larger view (wasm memory) is only written up to w*h*3
  assert.equal(bigger[48], 7);
});

test('props speed: rotationAngleBetween gives the rotation angle; landmarksToImage handles a 192 crop and 468 points', () => {
  const rz = a => [Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a), 0, 0, 0, 1];
  const I = rz(0);
  assert.equal(FT.rotationAngleBetween(I, I), 0);
  assert.ok(Math.abs(FT.rotationAngleBetween(rz(0.2), rz(0.5)) - 0.3) < 1e-9);
  assert.ok(Math.abs(FT.rotationAngleBetween(I, rz(Math.PI)) - Math.PI) < 1e-6);
  const raw = new Float32Array(468 * 3); raw[0] = 96; raw[1] = 48; raw[2] = 10;   // 192-px crop units
  const pts = FT.landmarksToImage(raw, {x: 100, y: 200, size: 384}, 192);
  assert.equal(pts.length, 468 * 3);
  assert.deepEqual([pts[0], pts[1], pts[2]], [292, 296, 20], 'x, y scaled by crop.size/192 (2x) and offset; z scaled like x');
});
