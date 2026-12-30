// Clown batch (1 Dec 2026): face paint on the live landmark mesh, 3D nose and wig, 'behind the person'. Pure parts only (the GPU
// pass is checked in the browser). Thresholds are the design's own numbers, not camera measurements.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {BUILTIN_PROPS, FUR_DEFAULTS, CLOWN_PARTS, normaliseProp, facePaintTriangles, vertexNormals, facePaintVertices, smoothLandmarks, behindEllipse,
  PAINT_HOLES, PAINT_VERTICES, BEHIND_HEAD, CANONICAL_FACE_WIDTH_CM, projection, mat4Mul, mat4FromRt, canonicalAnchor, project} from './props.mjs';
import {parseGlb} from './glb.mjs';
import {parseObj} from '../fx-inference/face-track.mjs';

const root = new URL('../../', import.meta.url);
const mesh = parseObj(readFileSync(new URL('samples/playground/weights/face/canonical_face_model.obj', root), 'utf8'));
const V = mesh.vertices;

test('parseObj maps the obj texture coordinates to every vertex', () => {
  assert.equal(mesh.uvs.length, 468 * 2);
  for (const v of mesh.uvs) assert.ok(v >= 0 && v <= 1);
  // forehead top (10) is high in the texture, chin (152) low, nose tip (1) between, all on the centre line
  const uv = i => [mesh.uvs[i * 2], mesh.uvs[i * 2 + 1]];
  assert.ok(uv(10)[1] > uv(1)[1] && uv(1)[1] > uv(152)[1]);
  for (const i of [10, 1, 152]) assert.ok(Math.abs(uv(i)[0] - 0.5) < 0.01);
  assert.ok(uv(234)[0] < 0.1 && uv(454)[0] > 0.9);
});

test('face paint leaves the mouth and both eyes open', () => {
  const t = facePaintTriangles(mesh.triangles);
  assert.equal(t.length % 3, 0);
  const removed = mesh.triangles.length / 3 - t.length / 3;
  assert.ok(removed > 0 && removed < 60, `${removed} triangles removed`);
  const rings = Object.values(PAINT_HOLES).map(r => new Set(r));
  for (let i = 0; i < t.length; i += 3) assert.ok(!rings.some(r => r.has(t[i]) && r.has(t[i + 1]) && r.has(t[i + 2])));
  // the upper and lower inner lip (13, 14) no longer share a triangle: the mouth can open
  for (let i = 0; i < t.length; i += 3) { const s = new Set([t[i], t[i + 1], t[i + 2]]); assert.ok(!(s.has(13) && s.has(14))); }
});

test('vertex normals face the viewer on the front of the face', () => {
  const n = vertexNormals(V, mesh.triangles);
  for (const i of [1, 4, 10, 152, 0]) assert.ok(n[i * 3 + 2] > 0.4, `landmark ${i} normal z ${n[i * 3 + 2]}`);
  assert.ok(n[234 * 3] < 0 && n[454 * 3] > 0);   // the sides face outwards
});

test('facePaintVertices: positions pass through, shade follows the posed normal', () => {
  const n = vertexNormals(V, mesh.triangles), lm = new Float32Array(478 * 2).map((_, i) => i);
  const flat = facePaintVertices(lm, n, null, [0, 0, -1]);
  assert.equal(flat.length, PAINT_VERTICES * 3);
  assert.deepEqual([flat[3], flat[4], flat[5]], [2, 3, 1]);   // no pose: shade 0.62 + 0.38
  // frontal pose (canonical y up / z to the viewer -> camera y down / z forward): R = diag(1, -1, -1); light from the camera
  const lit = facePaintVertices(lm, n, [1, 0, 0, 0, -1, 0, 0, 0, -1], [0, 0, -1]);
  assert.ok(lit[1 * 3 + 2] > 0.95, `nose tip shade ${lit[5]}`);
  assert.ok(lit[234 * 3 + 2] < lit[1 * 3 + 2]);
});

test('smoothLandmarks: holds jitter, follows real moves', () => {
  const a = new Float32Array([100, 100, 200, 200]);
  const jitter = smoothLandmarks(a, new Float32Array([100.5, 100, 200, 200]), 200);   // 0.5 px of a 200 px face
  assert.ok(jitter[0] > 100 && jitter[0] < 100.4);
  const moved = smoothLandmarks(a, new Float32Array([110, 100, 200, 200]), 200);     // 10 px = 0.05 face widths
  assert.equal(moved[0], 110);
  assert.deepEqual(Array.from(smoothLandmarks(null, a, 200)), Array.from(a));
});

test('behindEllipse: centred above the eyes, sized by the face width, rotated with the roll', () => {
  const W = 1280, H = 720, R = [1, 0, 0, 0, -1, 0, 0, 0, -1], t = [0, 0, 60];
  const mvp = mat4Mul(projection(900, W / 2, H / 2, W, H), mat4FromRt(R, t));
  const e = behindEllipse(mvp, {faceWidth: 230, roll: 0.2}, W, H);
  assert.ok(Math.abs(e.cx - W / 2) < 1);
  assert.ok(e.cy < H / 2, 'head centre is above the image centre (canonical y 4 cm up)');
  assert.ok(Math.abs(e.rx - BEHIND_HEAD.halfWidth * 230 / CANONICAL_FACE_WIDTH_CM) < 1e-6 && Math.abs(e.ry - BEHIND_HEAD.halfHeight * 230 / CANONICAL_FACE_WIDTH_CM) < 1e-6);
  assert.ok(Math.abs(e.cos - Math.cos(0.2)) < 1e-9 && Math.abs(e.sin - Math.sin(0.2)) < 1e-9);
  // with the focal: px per cm = focal / depth of the centre (60 + 3 cm here), whatever the landmark face width says
  const f = behindEllipse(mvp, {faceWidth: 120, roll: 0}, W, H, undefined, 900);
  assert.ok(Math.abs(f.rx - BEHIND_HEAD.halfWidth * 900 / (60 - BEHIND_HEAD.centre[2])) < 1e-6, `rx ${f.rx}`);
});

test('clown props: options validate; behind is for 3D props only', () => {
  for (const id of Object.values(CLOWN_PARTS)) assert.doesNotThrow(() => normaliseProp({id}));
  assert.equal(normaliseProp({id: 'clown-face'}).type, 'facepaint');
  assert.equal(normaliseProp({id: 'clown-wig'}).occludeByMask, 'behind');
  assert.equal(normaliseProp({id: 'clown-nose'}).specular, BUILTIN_PROPS['clown-nose'].specular);
  assert.equal(normaliseProp({id: 'crown', occludeByMask: 'behind'}).occludeByMask, 'behind');
  assert.throws(() => normaliseProp({id: 'party-hat', occludeByMask: 'behind'}), /3D/);
  assert.throws(() => normaliseProp({id: 'clown-face', render: 'flame'}));
  assert.throws(() => normaliseProp({id: 'clown-nose', specular: -1}), /specular/);
});

const glb = name => parseGlb(readFileSync(new URL(`public/props/clown/${name}`, new URL('../', import.meta.url))));
const box = parts => { const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) for (let i = 0; i < p.vertices.length; i += 8) for (let d = 0; d < 3; d++) { lo[d] = Math.min(lo[d], p.vertices[i + d]); hi[d] = Math.max(hi[d], p.vertices[i + d]); }
  return {lo, hi}; };

test('clown nose: a red ball in front of the nose tip', () => {
  const m = glb('clown-nose.glb'), b = box(m.parts);
  assert.equal(m.parts.length, 1);
  const c = m.parts[0].color; assert.ok(c[0] > 0.8 && c[1] < 0.1 && c[2] < 0.1);
  const r = (b.hi[0] - b.lo[0]) / 2 * 100;            // cm
  assert.ok(r > 1.8 && r < 2.8, `radius ${r} cm`);
  assert.ok((b.lo[2] + b.hi[2]) / 2 * 100 > 0.5, 'centre in front of the nose tip');
});

test('clown wig v2: one fur-shell surface around the head, hairline on the forehead, the face left open', () => {
  const m = glb('clown-wig.glb');
  assert.equal(m.parts.length, 1, 'one base surface (the rainbow is per vertex)');
  const fh = canonicalAnchor(V, 'forehead'), v = m.parts[0].vertices;
  let face = 0, hairy = 0, nearHairline = 0, lo = Infinity, hi = -Infinity, maxLen = 0;
  for (let i = 0; i < v.length; i += 8) {
    const len = Math.hypot(v[i + 3], v[i + 4], v[i + 5]) * 100, hue = v[i + 6], dens = v[i + 7];
    assert.ok(hue >= 0 && hue <= 1 && dens >= 0 && dens <= 1, 'uv = (rainbow 0..1, density 0..1)');
    maxLen = Math.max(maxLen, len);
    if (dens < 0.05) continue;
    hairy++;
    for (const k of [0, 1]) {   // root and tip
      const x = (v[i] + k * v[i + 3]) * 100 + fh[0], y = (v[i + 1] + k * v[i + 4]) * 100 + fh[1], z = (v[i + 2] + k * v[i + 5]) * 100 + fh[2];
      if (z > 2 && Math.abs(x) < 6.5 && y < (k ? 5.0 : 6.5) && y > -9.4) face++;   // in front of the eyes / nose / mouth (tips: a short fringe may hang over the forehead)
      lo = Math.min(lo, x); hi = Math.max(hi, x);
      if (k === 0 && Math.abs(x) < 3 && z > 3 && Math.abs(y - fh[1]) < 1.5) nearHairline++;
    }
  }
  assert.equal(face, 0, `${face} wig points in front of the face`);
  assert.ok(nearHairline > 0, 'the wig starts at the forehead top (no gap)');
  assert.ok(maxLen > 1.5 && maxLen < 4, `hair length ${maxLen} cm`);
  assert.ok(hi - lo > 28, `a big afro: ${hi - lo} cm wide`);
});

test('clown wig renders as fur; fur options validate', () => {
  const w = normaliseProp({id: 'clown-wig'});
  assert.equal(w.render, 'fur'); assert.equal(w.fur.shells, FUR_DEFAULTS.shells);
  assert.equal(normaliseProp({id: 'clown-wig', fur: {shells: 12}}).fur.shells, 12);
  assert.throws(() => normaliseProp({id: 'clown-wig', fur: {shells: 100}}), /fur.shells/);
  assert.throws(() => normaliseProp({id: 'party-hat', render: 'fur'}), /mesh/);
  assert.throws(() => normaliseProp({id: 'crown', fur: {shells: 8}}), /render 'fur'/);
  assert.equal(normaliseProp({id: 'crown'}).fur, null);
});

test('clown face texture is a 512 px PNG', () => {
  const png = readFileSync(new URL('public/props/clown/clown-face.png', new URL('../', import.meta.url)));
  assert.equal(png.readUInt32BE(16), 512); assert.equal(png.readUInt32BE(20), 512);
});
