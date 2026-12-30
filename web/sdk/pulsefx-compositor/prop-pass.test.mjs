// PropPass against a recording WebGPU device: pipelines once, upload once, toggles are flags, one render pass with the
// occluder first, mesh parts, then stickers; nothing drawn without a tracked head.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

globalThis.GPUTextureUsage ??= {TEXTURE_BINDING: 4, COPY_DST: 2, RENDER_ATTACHMENT: 16, COPY_SRC: 1};
globalThis.GPUBufferUsage ??= {VERTEX: 32, INDEX: 16, UNIFORM: 64, COPY_DST: 8};

globalThis.fetch = async url => ({ok: true, text: async () => readFileSync(new URL(url), 'utf8')});
const {PropPass} = await import('./prop-pass.mjs');
const {parseObj} = await import('../fx-inference/face-track.mjs');


function device() {
  const log = {pipelines: [], textures: 0, uploads: 0, writes: 0, passes: []};
  const d = {
    log,
    createShaderModule: ({code}) => ({code}),
    createRenderPipelineAsync: async desc => { log.pipelines.push(desc.label); return {label: desc.label, desc, getBindGroupLayout: () => ({})}; },
    createSampler: () => ({}), createBindGroup: () => ({}),
    createTexture: desc => { log.textures++; return {desc, createView: () => ({}), destroy() { log.destroyed = (log.destroyed ?? 0) + 1; }}; },
    createBuffer: desc => ({size: desc.size, destroy() {}}),
    queue: {writeTexture() {}, writeBuffer: () => log.writes++, copyExternalImageToTexture: () => log.uploads++},
  };
  d.encoder = () => ({beginRenderPass: desc => { const p = {desc, draws: []}; log.passes.push(p); return {setPipeline: pl => p.draws.push(pl.label), setBindGroup() {}, setVertexBuffer() {}, setIndexBuffer() {}, draw() {}, drawIndexed() {}, end() {}}; }});
  return d;
}
const canonical = parseObj(readFileSync(new URL('../../samples/playground/weights/face/canonical_face_model.obj', import.meta.url), 'utf8'));
const head = {tracked: true, frame: {anchors: {forehead: [640, 200], eyes: [640, 300], nose: [640, 360], chin: [640, 450]}, roll: 0, faceWidth: 300, eyeSpan: 180},
  pose: {R: [1, 0, 0, 0, -1, 0, 0, 0, -1], t: [0, 0, 60]}, camera: {focal: 1280, cx: 640, cy: 360}};
const glb = name => readFileSync(new URL(`../public/props/${name}.glb`, import.meta.url));

test('twelve pipelines at create (multiply for face paint, mesh, and behind-the-person mesh); a sticker uploads once; patches and toggles do not re-upload', async () => {
  const d = device();
  const pass = await PropPass.create(d, 'bgra8unorm', 1280, 720);
  assert.deepEqual(d.log.pipelines, ['props sticker', 'props mesh opaque', 'props mesh blend', 'props mesh multiply', 'props face occluder', 'props mesh behind person', 'props mesh behind person blend', 'props mesh behind multiply', 'props face paint', 'props face paint multiply', 'props fur', 'props mesh depth']);
  for (const label of ['props face paint multiply', 'props mesh multiply', 'props mesh behind multiply']) {
    const pipe = Object.values(pass.pipes).find(p => p.label === label);
    assert.equal(pipe.desc.fragment.targets[0].blend.color.srcFactor, 'dst', label);
    assert.equal(pipe.desc.fragment.targets[0].blend.color.dstFactor, 'zero', label);
    assert.equal(pipe.desc.fragment.targets[0].blend.color.operation, 'add', label);
    assert.equal(pipe.desc.fragment.targets[0].blend.alpha.dstFactor, 'one', label);
  }
  assert.equal(pass.pipes.paintMultiply.desc.fragment.entryPoint, 'fs_multiply');
  assert.equal(pass.pipes.meshBehindMultiply.desc.fragment.entryPoint, 'fs_behind_multiply');
  const st = pass.set({id: 'party-hat', bitmap: {width: 256, height: 320}});
  assert.equal(d.log.uploads, 1); assert.equal(st.props[0].resident, true);
  pass.set({id: 'party-hat', scale: 1.5});
  pass.setEnabled(false); pass.setEnabled(true);
  assert.equal(d.log.uploads, 1, 'no re-upload');
  assert.equal(pass.state().props[0].scale, 1.5);
  assert.throws(() => pass.set({id: 'nope'}), /needs a bitmap/);
  assert.throws(() => pass.set({id: 'big', bitmap: {width: 4096, height: 10}}), /capped at 1024/);
});

test('encode: nothing without a head; occluder, mesh parts then stickers in one pass; disabled and mask-free', async () => {
  const d = device();
  const pass = await PropPass.create(d, 'bgra8unorm', 1280, 720, canonical);
  pass.set({id: 'party-hat', bitmap: {width: 256, height: 320}});
  pass.set({id: 'glasses', glb: glb('glasses')});
  let r = pass.encode(d.encoder(), {createView: () => ({})});
  assert.deepEqual([r.drawCalls, r.tracked], [0, false]); assert.equal(d.log.passes.length, 0, 'no pass without a head');
  pass.setHead(head);
  r = pass.encode(d.encoder(), {createView: () => ({})});
  assert.equal(d.log.passes.length, 1);
  const p = d.log.passes[0];
  assert.equal(p.desc.colorAttachments[0].loadOp, 'load'); assert.equal(p.desc.depthStencilAttachment.depthLoadOp, 'clear');
  assert.deepEqual(p.draws, ['props face occluder', 'props mesh opaque', 'props mesh blend', 'props sticker']);
  assert.deepEqual([r.count, r.drawCalls, r.tracked, r.enabled], [2, 4, true, true]);
  pass.setEnabled(false);
  r = pass.encode(d.encoder(), {createView: () => ({})});
  assert.equal(r.drawCalls, 0); assert.equal(d.log.passes.length, 1);
  pass.setEnabled(true); pass.set({id: 'glasses', enabled: false});
  pass.encode(d.encoder(), {createView: () => ({})});
  assert.deepEqual(d.log.passes[1].draws, ['props sticker'], 'a disabled mesh is skipped, and so is the occluder');
  pass.setHead({tracked: false});
  assert.equal(pass.encode(d.encoder(), {createView: () => ({})}).tracked, false);
  pass.clear('glasses'); assert.equal(pass.state().props.length, 1);
  pass.clear(); assert.equal(pass.state().props.length, 0);
});

test('mesh props wait for the canonical mesh (anchors and occluder) before drawing', async () => {
  const d = device();
  const pass = await PropPass.create(d, 'bgra8unorm', 640, 360);
  pass.set({id: 'crown', glb: glb('crown')});
  pass.setHead(head);
  pass.encode(d.encoder(), {createView: () => ({})});
  assert.deepEqual(d.log.passes[0].draws, ['props mesh opaque', 'props mesh opaque', 'props mesh opaque'], 'gold, ruby, and sapphire draw before the occluder');
  const writes = d.log.writes;
  pass.setCanonical(canonical);
  assert.ok(d.log.writes > writes, 'placement uniforms written once the canonical mesh arrives');
  pass.encode(d.encoder(), {createView: () => ({})});
  assert.deepEqual(d.log.passes[1].draws, ['props face occluder', 'props mesh opaque', 'props mesh opaque', 'props mesh opaque']);
});

test('multiply: face paint swaps pipeline without a re-upload; Angine back yarn uses the behind multiply pipeline', async () => {
  globalThis.createImageBitmap = async (src, o) => ({width: o?.resizeWidth ?? src?.width ?? 8, height: o?.resizeHeight ?? src?.height ?? 8, close() {}});
  const d = device();
  const pass = await PropPass.create(d, 'bgra8unorm', 1280, 720, canonical);
  await pass.set({id: 'clown-face', blend: 'multiply', bitmap: {width: 64, height: 64}});
  const paintHead = {...head, landmarks: new Float32Array(468 * 2)};
  pass.setHead(paintHead);
  pass.encode(d.encoder(), {createView: () => ({})});
  assert.deepEqual(d.log.passes.at(-1).draws, ['props face paint multiply']);
  const uploads = d.log.uploads;
  await pass.set({id: 'clown-face', blend: 'alpha'});
  assert.equal(d.log.uploads, uploads, 'a blend patch does not re-upload the texture');
  pass.encode(d.encoder(), {createView: () => ({})});
  assert.deepEqual(d.log.passes.at(-1).draws, ['props face paint']);
  await pass.set({id: 'angine-white-braids-back', glb: readFileSync(new URL('../public/props/angine/angine-white-braids-back.glb', import.meta.url))});
  pass.encode(d.encoder(), {createView: () => ({})});
  const draws = d.log.passes.at(-1).draws;
  assert.ok(draws.includes('props mesh behind multiply'), draws.join(', '));
  assert.ok(draws.includes('props mesh depth'), draws.join(', '));
  assert.equal(pass.props.get('angine-white-braids-back').opts.blend, 'multiply');
});
