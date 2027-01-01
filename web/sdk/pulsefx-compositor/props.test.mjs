import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {normaliseProp, coverMap, mapHeadToOutput, stickerPlacement, projection, project, mat4FromRt, mat4Mul, meshModel, BUILTIN_PROPS, PROP_DEFAULTS} from './props.mjs';
import {parseGlb} from './glb.mjs';
import {rodrigues} from '../fx-inference/face-track.mjs';

test('normaliseProp: built-in defaults, patches keep earlier values, clear errors for unbuilt options', () => {
  const crown = normaliseProp({id: 'crown'});
  assert.equal(crown.type, 'mesh'); assert.equal(crown.anchor, 'forehead'); assert.equal(crown.offset.z, BUILTIN_PROPS.crown.offset.z);
  const patched = normaliseProp({id: 'crown', scale: 2}, crown);
  assert.equal(patched.scale, 2); assert.equal(patched.offset.z, BUILTIN_PROPS.crown.offset.z);
  const custom = normaliseProp({id: 'mine', anchor: 'chin'});
  assert.equal(custom.type, PROP_DEFAULTS.type); assert.equal(custom.scale, 1); assert.deepEqual({...custom.offset}, {x: 0, y: 0, z: 0});
  assert.throws(() => normaliseProp({}), TypeError);
  assert.throws(() => normaliseProp({id: 'x', anchor: 'ear'}), RangeError);
  assert.throws(() => normaliseProp({id: 'x', blend: 'soft-light'}), /not built yet/);
  assert.throws(() => normaliseProp({id: 'x', blend: 'multiply'}), /not built yet/);   // stickers: not built
  assert.equal(normaliseProp({id: 'clown-face', blend: 'multiply'}).blend, 'multiply');
  assert.equal(normaliseProp({id: 'crown', blend: 'multiply'}).blend, 'multiply');
  assert.throws(() => normaliseProp({id: 'clown-wig', blend: 'multiply'}), /fur/);
  assert.throws(() => normaliseProp({id: 'x', occludeByMask: 'behind'}), /3D \(mesh\) props only/);   // built for 3D props (clown batch)
  assert.throws(() => normaliseProp({id: 'x', occludeByMask: 'front'}), /not built yet/);
  assert.throws(() => normaliseProp({id: 'x', opacity: 2}), RangeError);
  assert.throws(() => normaliseProp({id: 'x', scale: 0}), RangeError);
  assert.throws(() => normaliseProp({id: 'x', offset: {x: NaN}}), RangeError);
  assert.ok(Object.isFrozen(crown) && Object.isFrozen(crown.offset));
  for (const id of Object.keys(BUILTIN_PROPS)) assert.doesNotThrow(() => normaliseProp({id}));
});

test('coverMap / mapHeadToOutput match worker.js cover crop (4:3 camera into a 16:9 output)', () => {
  const c = coverMap(640, 480, 1280, 720);   // scale 2, crop 60 px top and bottom of the source
  assert.deepEqual(c, {scale: 2, x0: 0, y0: 60});
  const head = {tracked: true, frame: {anchors: {forehead: [320, 100], eyes: [320, 240], nose: [0, 0], chin: [640, 480]}, roll: 0.2, eyeSpan: 50, faceWidth: 100},
    pose: {R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 50]}, camera: {focal: 320, cx: 160, cy: 120}};
  // face image 320x240 (half of the 640x480 video)
  const out = mapHeadToOutput(head, {faceW: 320, faceH: 240, videoW: 640, videoH: 480, outW: 1280, outH: 720});
  assert.deepEqual(out.frame.anchors.forehead, [1280, 280]);
  assert.deepEqual(out.frame.anchors.chin, [2560, 1800]);
  assert.equal(out.frame.faceWidth, 400); assert.equal(out.frame.roll, 0.2);
  assert.deepEqual(out.camera, {focal: 1280, cx: 640, cy: 360});
  assert.deepEqual(mapHeadToOutput({tracked: false}, {}), {tracked: false});
});

test('stickerPlacement: centre on the anchor plus a head-local offset that turns with the roll', () => {
  const frame = {anchors: {forehead: [100, 100], eyes: [0, 0], nose: [0, 0], chin: [0, 0]}, roll: Math.PI / 2, faceWidth: 200};
  const p = normaliseProp({id: 'x', anchor: 'forehead', offset: {x: 0, y: -0.5}, scale: 1});
  const s = stickerPlacement(p, frame, 2);
  assert.ok(Math.abs(s.cx - 200) < 1e-9 && Math.abs(s.cy - 100) < 1e-9, `rolled 90 deg: up becomes +x, got ${s.cx},${s.cy}`);
  assert.equal(s.halfW, 100); assert.equal(s.halfH, 50);
  const flat = stickerPlacement(normaliseProp({id: 'x', rotate: 0, offset: {y: -0.5}}), frame, 1);
  assert.equal(flat.cos, 1); assert.equal(flat.cy, 0);
});

test('projection: a camera-space point lands on the same pixel as u = f x/z + cx, v = f y/z + cy (depth in 0..1)', () => {
  const W = 1280, H = 720, f = 1000, cx = 600, cy = 380;
  const P = projection(f, cx, cy, W, H);
  for (const pt of [[0, 0, 60], [5, -3, 50], [-7, 4, 80]]) {
    const [nx, ny, nz] = project(P, pt);
    const u = (nx + 1) / 2 * W, v = (1 - ny) / 2 * H;
    assert.ok(Math.abs(u - (f * pt[0] / pt[2] + cx)) < 1e-3 && Math.abs(v - (f * pt[1] / pt[2] + cy)) < 1e-3);
    assert.ok(nz > 0 && nz < 1);
  }
});

test('meshModel: the crown and glasses sit on the head (glb metres -> canonical cm, anchored, frontal pose)', () => {
  const obj = readFileSync(new URL('../../samples/playground/weights/face/canonical_face_model.obj', import.meta.url), 'utf8').split('\n').filter(l => l.startsWith('v ')).map(l => l.split(/\s+/).slice(1, 4).map(Number));
  const pose = {R: rodrigues([Math.PI, 0, 0]), t: [0, 0, 60]};
  const glasses = parseGlb(readFileSync(new URL('../public/props/glasses.glb', import.meta.url)));
  const M = meshModel(normaliseProp({id: 'glasses'}), pose, obj[168]);
  const lens = glasses.parts.find(p => p.blend).vertices;
  const centre = mat4Mul(M, new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, lens[0], lens[1], lens[2], 1])).slice(12, 15);
  // in front of the eyes (camera z smaller than the eye corners' 60 - 3.17 cm) and at eye height (y = -2.66 in camera)
  assert.ok(centre[2] < 60 - 3.17, `lens z ${centre[2]}`); assert.ok(Math.abs(centre[1] + 2.7) < 2, `lens y ${centre[1]}`);
  const C = meshModel(normaliseProp({id: 'crown'}), pose, obj[10]);
  const base = mat4Mul(C, mat4FromRt([1, 0, 0, 0, 1, 0, 0, 0, 1], [0, 0, 0])).slice(12, 15);
  assert.ok(base[1] < -8.26, `crown base above the forehead top (camera y up is negative), got ${base[1]}`);
});

test('parseGlb reads the fx-sdk placeholders (crown: gold band with ruby and sapphire; glasses: frame + blended lens)', () => {
  const crown = parseGlb(readFileSync(new URL('../public/props/crown.glb', import.meta.url)));
  assert.deepEqual(crown.parts.map(p => p.name), ['gold', 'ruby', 'sapphire']);
  assert.ok(crown.parts.every(p => !p.blend && !p.occluder && p.indices.length > 0));
  assert.ok(crown.parts[0].color[0] > 0.95 && crown.parts[0].color[1] > 0.75, 'crown gold stays bright');
  const g = parseGlb(readFileSync(new URL('../public/props/glasses.glb', import.meta.url)));
  assert.deepEqual(g.parts.map(p => [p.name, p.blend]), [['frame', false], ['lens', true]]);
  assert.throws(() => parseGlb(new Uint8Array(16)), /magic/);
});

test('multiply shaders write mix(1, colour, alpha) for a src*dst pipeline (white and zero alpha leave the picture unchanged)', () => {
  const read = name => readFileSync(new URL(`./shaders/${name}`, import.meta.url), 'utf8');
  const paint = read('face-paint.wgsl');
  assert.match(paint, /fn fs_multiply[\s\S]*mix\(vec3f\(1\.0\), t\.rgb, a\)/);
  assert.match(paint, /let a = t\.a \* paint\.opacity/);
  const mesh = read('prop.wgsl');
  assert.match(mesh, /fn fs_multiply[\s\S]*mix\(vec3f\(1\.0\), base, alpha\)/);
  assert.match(mesh, /let base = tex\.rgb \* prop_u\.color\.rgb/);
  const behind = read('prop-behind.wgsl');
  assert.match(behind, /fn fs_behind_multiply[\s\S]*behindKeep\(in\.position\.xy\)/);
  assert.match(behind, /mix\(vec3f\(1\.0\), base, alpha\)/);
  assert.equal(normaliseProp({id: 'angine-white-face'}).blend, 'alpha');
  assert.equal(normaliseProp({id: 'angine-white-braids'}).blend, 'multiply');
  assert.equal(normaliseProp({id: 'angine-white-braids-back'}).blend, 'multiply');
  assert.equal(normaliseProp({id: 'angine-white-hat'}).blend, 'alpha');
});

test('GLB JSON accepts alternating whitespace and NUL padding', () => {
  const model = {meshes: [{primitives: [{attributes: {POSITION: 0}}]}], accessors: [{bufferView: 0, count: 3, type: 'VEC3', componentType: 5126}], bufferViews: [{byteOffset: 0, byteLength: 36}]};
  const text = JSON.stringify(model) + ' \0\t\0\n';
  const json = new TextEncoder().encode(text.padEnd(Math.ceil(text.length / 4) * 4));
  const bytes = new Uint8Array(12 + 8 + json.length + 8 + 36);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, bytes.length, true);
  view.setUint32(12, json.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  bytes.set(json, 20);
  view.setUint32(20 + json.length, 36, true);
  view.setUint32(24 + json.length, 0x004e4942, true);
  assert.equal(parseGlb(bytes).parts[0].vertices.length, 24);
});
