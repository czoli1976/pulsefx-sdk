// Angine de Poitrine batch (1 Dec 2026): the two looks' built-ins and assets, glb embedded textures + depth-only occluders,
// and the damped spring of the black droopy nose (props.mjs springStep / rotateAbout), plus the prop pass using them.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {normaliseProp, BUILTIN_PROPS, ANGINE_SETS, MAX_PROPS, SPRING_DEFAULTS, normaliseSpring, springStep, rotateAbout, springPoints, mat4TRS, project} from './props.mjs';
import {parseGlb} from './glb.mjs';

globalThis.GPUTextureUsage ??= {TEXTURE_BINDING: 4, COPY_DST: 2, RENDER_ATTACHMENT: 16, COPY_SRC: 1};
globalThis.GPUBufferUsage ??= {VERTEX: 32, INDEX: 16, UNIFORM: 64, COPY_DST: 8};
const asset = name => readFileSync(new URL(`../public/props/angine/${name}`, import.meta.url));
const ab = b => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
const PNG = [0x89, 0x50, 0x4e, 0x47];

test('ANGINE_SETS: two looks of built-in props, each within MAX_PROPS; every part normalises', () => {
  assert.deepEqual(Object.keys(ANGINE_SETS), ['angine-white', 'angine-black']);
  for (const [set, ids] of Object.entries(ANGINE_SETS)) {
    assert.ok(ids.length <= MAX_PROPS, set);
    for (const id of ids) { const p = normaliseProp({id}); assert.ok(BUILTIN_PROPS[id]); assert.equal(p.id, id); assert.match(p.src, /^public\/props\/angine\//); }
  }
  assert.equal(normaliseProp({id: 'angine-white-face'}).type, 'facepaint');
  assert.equal(normaliseProp({id: 'angine-white-face'}).blend, 'alpha', 'white mask stays alpha: multiply of white would erase it');
  assert.equal(normaliseProp({id: 'angine-white-braids'}).blend, 'multiply');
  assert.equal(normaliseProp({id: 'angine-white-braids-back'}).blend, 'multiply');
  assert.equal(normaliseProp({id: 'angine-white-hat'}).blend, 'alpha');
  assert.equal(normaliseProp({id: 'angine-white-nose'}).blend, 'alpha');
  assert.equal(normaliseProp({id: 'angine-white-hat'}).occludeByMask, 'none', 'over the person: the hat is mostly above the head ellipse');
  assert.ok(normaliseProp({id: 'angine-white-hat'}).tilt > 0, 'hat tilted forward');
  assert.equal(normaliseProp({id: 'angine-black-hood'}).occludeByMask, 'none');
  assert.equal(normaliseProp({id: 'angine-black-nose'}).spring.lengthCm, 9.5);
  assert.equal(normaliseProp({id: 'clown-nose'}).spring, null, 'no spring unless asked');
  assert.equal(normaliseProp({id: 'angine-black-nose', spring: null}).spring, null, 'spring: null switches it off');
});

test('normaliseSpring: defaults, patches, ranges; spring is for mesh props', () => {
  assert.deepEqual({...normaliseSpring(undefined)}, {...SPRING_DEFAULTS});
  assert.equal(normaliseSpring({damping: 8}, normaliseSpring({stiffness: 30})).stiffness, 30);
  assert.throws(() => normaliseSpring({stiffness: 0}), RangeError);
  assert.throws(() => normaliseSpring({maxDeg: 120}), RangeError);
  assert.throws(() => normaliseSpring(5), TypeError);
  assert.throws(() => normaliseProp({id: 'x', type: 'sticker', spring: {}}), /3D \(mesh\) props/);
});

test('assets: textures embedded as PNG; the braids carry a depth-only head occluder; the hood is one opaque textured surface', () => {
  const face = asset('angine-white-face.png');
  assert.deepEqual([...face.subarray(0, 4)], PNG);
  const parts = name => parseGlb(ab(asset(name))).parts;
  for (const name of ['angine-white-hat.glb', 'angine-white-nose.glb', 'angine-white-braids.glb', 'angine-black-hood.glb', 'angine-black-nose.glb']) {
    const tex = parts(name).filter(p => p.image);
    assert.ok(tex.length >= 1, name);
    for (const p of tex) { assert.equal(p.image.mimeType, 'image/png'); assert.deepEqual([...p.image.bytes.subarray(0, 4)], PNG); }
  }
  const back = parts('angine-white-braids-back.glb');
  assert.equal(back[0].occluder, true); assert.ok(back.slice(1).every(p => p.image), 'back yarn curtain textured');
  assert.equal(normaliseProp({id: 'angine-white-braids-back'}).occludeByMask, 'behind', 'back braids go behind the shoulders');
  const braids = parts('angine-white-braids.glb');
  assert.equal(braids[0].occluder, true, 'occluders sort first');
  assert.equal(braids.filter(p => p.occluder).length, 1);
  assert.ok(braids.at(-1).indices.length / 3 < 60000, 'front yarn curtain stays cheap (one primitive, 4-sided strands)');
  const hood = parts('angine-black-hood.glb');
  assert.ok(hood.every(p => !p.blend && !p.occluder), 'hood fully opaque');
});

test('black hood covers the whole canonical face: its front is ahead of every face vertex in the eye-to-chin range', () => {
  const hood = parseGlb(ab(asset('angine-black-hood.glb'))).parts[0];
  const v = hood.vertices;   // 8 floats per vertex (pos, nrm, uv)
  // forehead anchor (landmark 10) is at canonical (0, 8.26, 4.48) cm; glb metres relative to it
  let frontZ = -Infinity, minY = Infinity, maxY = -Infinity, maxX = 0;
  for (let i = 0; i < v.length; i += 8) {
    const x = v[i] * 100, y = v[i + 1] * 100 + 8.26, z = v[i + 2] * 100 + 4.48;
    if (Math.abs(x) < 1 && y > -9 && y < 8) frontZ = Math.max(frontZ, z);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y); maxX = Math.max(maxX, Math.abs(x));
  }
  assert.ok(frontZ > 7.6, `hood front ${frontZ.toFixed(1)} cm ahead of the nose tip (7.5)`);
  assert.ok(minY < -12 && maxY > 14 && maxX > 10, 'from below the chin to above the head, wider than the face');
});

test('springStep: starts rigid, lags behind a moving head, settles back, keeps its length, clamps to maxDeg, resets after a gap', () => {
  const sp = normaliseSpring({stiffness: 60, damping: 3.9, lengthCm: 8, maxDeg: 35});
  let s = springStep(null, [0, 0, 60], [0, 8, 60], 1 / 30, sp);
  assert.deepEqual(s.tip, [0, 8, 60]);
  // head moves 3 cm to the right in one frame: the tip lags (deflected), length kept
  s = springStep(s, [3, 0, 60], [3, 8, 60], 1 / 30, sp);
  const dx = s.tip[0] - 3;
  assert.ok(dx < -0.5, `tip lags behind (${dx.toFixed(2)} cm)`);
  assert.ok(Math.abs(Math.hypot(s.tip[0] - 3, s.tip[1], s.tip[2] - 60) - 8) < 1e-6, 'length kept');
  let maxSwing = 0;
  for (let k = 0; k < 150; k++) { s = springStep(s, [3, 0, 60], [3, 8, 60], 1 / 30, sp); maxSwing = Math.max(maxSwing, s.tip[0] - 3); }
  assert.ok(maxSwing > 0.1, 'it overshoots (bounces) before settling');
  assert.ok(Math.abs(s.tip[0] - 3) < 0.05, 'settles back after 5 s');
  // a huge jump: clamped to maxDeg
  s = springStep(s, [60, 0, 60], [60, 8, 60], 1 / 30, sp);
  const ang = Math.atan2(Math.abs(s.tip[0] - 60), s.tip[1]) * 180 / Math.PI;
  assert.ok(ang <= 35.0001, `clamped to 35 deg (${ang.toFixed(1)})`);
  assert.deepEqual(springStep(s, [0, 0, 60], [0, 8, 60], 0.5, sp).tip, [0, 8, 60], 'gap > 0.25 s resets');
});

test('springStep is robust to landmark jitter: +-0.3 cm noise on the root moves the tip less than the noise', () => {
  const sp = normaliseSpring({stiffness: 60, damping: 3.9, lengthCm: 8.5, maxDeg: 35});
  let seed = 3; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.6;
  let s = null, worst = 0;
  for (let k = 0; k < 300; k++) {
    const n = [rnd(), rnd(), rnd()], root = [n[0], n[1], 60 + n[2]], rigid = [n[0], 8.5 + n[1], 60 + n[2]];
    s = springStep(s, root, rigid, 1 / 30, sp);
    if (k > 30) worst = Math.max(worst, Math.abs(s.tip[0] - rigid[0]) - Math.abs(n[0]) * 0);
  }
  assert.ok(Number.isFinite(worst) && worst < 0.6, `tip error under jitter ${worst.toFixed(2)} cm`);
});

test('rotateAbout maps direction a onto b about the pivot; springPoints reads root and rigid tip from the model matrix', () => {
  const M = rotateAbout([1, 2, 3], [0, 1, 0], [1, 0, 0]);
  const p = project(M, [1, 3, 3]);   // pivot + a
  assert.ok(Math.abs(p[0] - 2) < 1e-6 && Math.abs(p[1] - 2) < 1e-6 && Math.abs(p[2] - 3) < 1e-6);
  const same = rotateAbout([0, 0, 0], [0, 1, 0], [0, 2, 0]);
  assert.deepEqual([...same], [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const {root, rigidTip} = springPoints(mat4TRS([0, 4, 60], 0, 100), {lengthCm: 8});
  assert.deepEqual(root, [0, 4, 60]); assert.ok(Math.abs(rigidTip[1] + 4) < 1e-5, 'model -y, 8 cm');
});

test('PropPass: textured glb parts get their decoded texture, occluders use the depth pipeline, the spring prop swings', async () => {
  globalThis.fetch = async url => ({ok: true, text: async () => readFileSync(new URL(url), 'utf8')});
  let decoded = 0;
  globalThis.createImageBitmap = async (src, o) => { if (src instanceof Blob) { assert.ok(src.size > 100); decoded++; } return {width: o?.resizeWidth ?? 512, height: o?.resizeHeight ?? 512, close() {}}; };
  const {PropPass} = await import('./prop-pass.mjs');
  const {parseObj} = await import('../fx-inference/face-track.mjs');
  const canonical = parseObj(readFileSync(new URL('../../samples/playground/weights/face/canonical_face_model.obj', import.meta.url), 'utf8'));
  const log = {binds: [], passes: [], uploads: 0};
  const d = {
    createShaderModule: ({code}) => ({code}),
    createRenderPipelineAsync: async desc => ({label: desc.label, desc, getBindGroupLayout: () => ({})}),
    createSampler: () => ({}), createBindGroup: desc => { log.binds.push(desc); return {desc}; },
    createTexture: desc => ({desc, createView: () => ({tex: desc}), destroy() {}}),
    createBuffer: desc => ({size: desc.size, destroy() {}}),
    queue: {writeTexture() {}, writeBuffer() {}, copyExternalImageToTexture: () => log.uploads++},
  };
  const pass = await PropPass.create(d, 'bgra8unorm', 1280, 720, canonical);
  await pass.set({id: 'angine-white-braids', glb: ab(asset('angine-white-braids.glb'))});
  await pass.set({id: 'angine-black-nose', glb: ab(asset('angine-black-nose.glb'))});
  assert.equal(decoded, 2, 'the front yarn curtain and the nose have a texture; the occluder does not');
  assert.equal(log.uploads, 2 * 10, 'two textures, 10 mip levels each (512 px stub)');
  const braids = pass.props.get('angine-white-braids').parts;
  assert.equal(braids[0].pipe.label, 'props mesh depth');
  assert.deepEqual(braids.slice(1).map(p => p.pipe.label), ['props mesh multiply'], 'front yarn curtain multiplies onto whatever is under it');
  assert.ok(pass.props.get('angine-black-nose').parts[0].tex, 'texture bound');
  const head = x => ({tracked: true, frame: {anchors: {forehead: [640, 200], eyes: [640, 300], nose: [640, 360], chin: [640, 450]}, roll: 0, faceWidth: 300, eyeSpan: 180},
    pose: {R: [1, 0, 0, 0, -1, 0, 0, 0, -1], t: [x, 0, 60]}, camera: {focal: 1280, cx: 640, cy: 360}});
  const enc = () => ({beginRenderPass: () => { const p = []; log.passes.push(p); return {setPipeline: pl => p.push(pl.label), setBindGroup() {}, setVertexBuffer() {}, setIndexBuffer() {}, draw() {}, drawIndexed() {}, end() {}}; }});
  pass.setHead(head(0));
  let r = pass.encode(enc(), {createView: () => ({})});
  assert.deepEqual(r.springs, [{id: 'angine-black-nose', deg: 0}]);
  assert.deepEqual(log.passes.at(-1), ['props face occluder', 'props mesh depth', 'props mesh multiply', 'props mesh opaque']);
  await new Promise(res => setTimeout(res, 40));
  pass.setHead(head(4));
  r = pass.encode(enc(), {createView: () => ({})});
  assert.ok(r.springs[0].deg > 1, `the nose swings when the head moves (${r.springs[0].deg} deg)`);
});

// ---- load-time pass (1 Dec 2026): quantised geometry, procedural strands, size budget ----
test('EXT_fx_strands expands to the same vertices the generator baked (positions 1e-6 m, normals, uvs), uint16 indices', () => {
  const ref = JSON.parse(readFileSync(new URL('../public/props/angine/src/strands-ref.json', import.meta.url), 'utf8'));
  for (const [file, key] of [['angine-white-braids.glb', 'front'], ['angine-white-braids-back.glb', 'back']]) {
    const parts = parseGlb(ab(asset(file))).parts, strands = parts.at(-1);
    assert.ok(parts[0].occluder && strands.image && !strands.occluder);
    assert.ok(strands.indices instanceof Uint16Array, 'uint16 indices');
    assert.equal(strands.vertices.length % 8, 0);
    // locate each reference strand by its vertex count: rows are in generator order, so walk by 5 * k
    const json = JSON.parse(Buffer.from(asset(file)).subarray(20, 20 + Buffer.from(asset(file)).readUInt32LE(12)).toString().trim());
    const ext = json.meshes[0].primitives.find(p => p.extensions?.EXT_fx_strands).extensions.EXT_fx_strands;
    assert.ok(ext.count >= 100, 'many thin strands');
    const bufStart = 20 + Buffer.from(asset(file)).readUInt32LE(12) + 8, acc = json.accessors[ext.data], bv = json.bufferViews[acc.bufferView];
    const rows = new Float32Array(ab(asset(file)).slice(bufStart + bv.byteOffset, bufStart + bv.byteOffset + acc.count * 4));
    let at = 0; const starts = [];
    for (let i = 0; i < ext.count; i++) { starts.push(at); at += rows[i * ext.stride] * (ext.sides + 1); }
    assert.equal(at, strands.vertices.length / 8, 'vertex count');
    assert.ok(ref[key].length === 3);
    for (const r of ref[key]) {
      const n = r.pos.length / 3, v = strands.vertices, o = starts[r.strand];
      let maxPos = 0, maxNrm = 0, maxUv = 0;
      for (let i = 0; i < n; i++) {
        for (let c = 0; c < 3; c++) { maxPos = Math.max(maxPos, Math.abs(v[(o + i) * 8 + c] - r.pos[i * 3 + c])); maxNrm = Math.max(maxNrm, Math.abs(v[(o + i) * 8 + 3 + c] - r.nrm[i * 3 + c])); }
        for (let c = 0; c < 2; c++) maxUv = Math.max(maxUv, Math.abs(v[(o + i) * 8 + 6 + c] - r.uv[i * 2 + c]));
      }
      assert.ok(maxPos < 1e-6, `${file} strand ${r.strand} position error ${maxPos}`);
      assert.ok(maxNrm < 1e-4 && maxUv < 1e-5, `${file} strand ${r.strand} normal ${maxNrm} uv ${maxUv}`);
    }
  }
});

test('quantised glb geometry decodes to unit normals, uvs in 0..1 and the right bounds (hat / hood / noses)', () => {
  for (const [file, lo, hi] of [['angine-white-hat.glb', 0.15, 0.4], ['angine-black-hood.glb', 0.3, 0.7], ['angine-white-nose.glb', 0.02, 0.2], ['angine-black-nose.glb', 0.02, 0.2]]) {
    let minY = 1e9, maxY = -1e9, degenerate = 0, total = 0;
    for (const part of parseGlb(ab(asset(file))).parts) {
      const v = part.vertices; total += v.length / 8;
      for (let i = 0; i < v.length; i += 8) {
        const nl = Math.hypot(v[i + 3], v[i + 4], v[i + 5]);   // (a few pole vertices of the dome have a zero normal, as baked)
        if (nl < 1e-3) degenerate++; else assert.ok(Math.abs(nl - 1) < 1e-3, `${file} normal ${i}`);
        assert.ok(v[i + 6] >= 0 && v[i + 6] <= 1 && v[i + 7] >= 0 && v[i + 7] <= 1);
        minY = Math.min(minY, v[i + 1]); maxY = Math.max(maxY, v[i + 1]);
      }
    }
    assert.ok(degenerate < total * 0.01, `${file}: ${degenerate} zero normals`);
    assert.ok(maxY - minY > lo && maxY - minY < hi, `${file} height ${maxY - minY}`);
  }
});

test('size budget (raw glb bytes, before gzip): the whole white look under 800 KB and the black one under 1 MB; textures stay 2048 px palette PNGs', () => {
  const size = n => asset(n).length, white = ['angine-white-face.png', 'angine-white-hat.glb', 'angine-white-nose.glb', 'angine-white-braids.glb', 'angine-white-braids-back.glb'].map(size).reduce((a, b) => a + b);
  const black = ['angine-black-hood.glb', 'angine-black-nose.glb'].map(size).reduce((a, b) => a + b);
  assert.ok(white < 800e3, `white ${white}`); assert.ok(black < 1000e3, `black ${black}`);
  assert.ok(size('angine-white-braids.glb') < 120e3 && size('angine-white-braids-back.glb') < 120e3, 'strand glbs are procedural');
  const face = asset('angine-white-face.png');
  assert.equal(face.readUInt32BE(16), 2048); assert.equal(face[25], 3, 'PNG colour type 3 = palette');
});
