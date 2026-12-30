// Head-locked props pass (props-proposal/PROPOSAL.md sections 2-3). New fx-sdk file, not PixelLab code: PixelLab's
// compositor.js only calls `encode()` between its composite pass and the logo overlay (one listed line).
// One render pass on the canvas texture (loadOp 'load') plus a depth buffer: the face occluder (depth only), mesh props
// (Origin fx-sdk shaders/prop.wgsl, unchanged), then 2D stickers (shaders/prop-sticker.wgsl) on top.
// Everything uploads once in setProp; setHead only rewrites small uniforms; toggling only flips a flag.
// Face props batch (29 Nov 2026): sprite-sheet stickers (opts.animation: the frame index is written per encode) and the procedural
// flame (opts.render 'flame'): flame-pass.mjs draws it after this pass, still before the logo (compositor.js unchanged: it already
// calls encode() right before encodeOverlay). The flame pipeline builds on first use; if it fails the sticker's sheet is drawn.
// Audio flame batch (29 Nov 2026): set({level}) with no id stores the live audio level (0..1; it rides the existing 'props' set
// message, so worker.js is unchanged). Flame props with audioReactive.enabled react to it: the shader gets level + gains as
// uniforms; the sheet fallback grows about its base and plays faster. Level 0 = the idle loop.
// Clown batch (1 Dec 2026): (1) type 'facepaint' (shaders/face-paint.wgsl): one UV texture drawn on the live landmark mesh
// (head.landmarks, output px, sent every tracked frame while a facepaint prop is on), first in the pass, no depth; (2)
// occludeByMask 'behind' for 3D props (shaders/prop-behind.wgsl appended to prop.wgsl): encode(encoder, target, mask) receives
// the person mask PixelLab's composite just used (one listed argument in compositor.js); (3) per-prop `specular`.
// Clown wig v2 (1 Dec 2026): mesh props with render 'fur' (shaders/prop-fur.wgsl appended to prop.wgsl + prop-behind.wgsl): the
// glb's base surface is drawn fur.shells times in ONE instanced draw; behind-the-person and the face occluder apply as before.
// Wig sway (3 Dec 2026): fur props with opts.sway (props.mjs swayStep) lag a head turn, then settle. The lag is one
// vec3 in the fur uniform; the vertex shader bends shells by shell height (root stays put). No extra draw.
// Angine batch (1 Dec 2026): (1) glb parts with an embedded baseColorTexture (glb.mjs `image`) are decoded with
// createImageBitmap and bound as the albedo (prop.wgsl already samples binding 1; before this every part got the 1x1 white),
// so set() returns a promise for such glbs; (2) parts named 'occluder*' draw depth only ('props mesh depth'), e.g. a head shape
// that hides braids behind the head; (3) opts.spring (props.mjs springStep): the prop swings about its glb origin on a damped
// spring, stepped once per encode.
// Angine detail pass (1 Dec 2026): glb and face-paint textures are mipmapped (levels made with createImageBitmap resize, so no
// extra pipeline) and sampled with mips + 4x anisotropy (prop.wgsl / prop-behind.wgsl / face-paint.wgsl use textureSample), so
// 2048 px textures stay crisp up close and do not shimmer far away; face paint textures may be 2048 px.
// Multiply blend (3 Dec 2026): face paint and 3D mesh (not stickers, not fur). Extra pipelines blend src*dst
// (srcFactor 'dst', dstFactor 'zero'); the fragment shader writes mix(1, colour, alpha), so white and zero alpha leave the
// framebuffer unchanged and the pass does not copy the scene. Angine yarn hair (front and back) is blend 'multiply'.
const stamp = new URL(import.meta.url).searchParams.get('stamp') || Date.now();
const {normaliseProp, stickerPlacement, meshModel, projection, mat4Mul, mat4FromRt, canonicalAnchor, animationFrame, reactiveLevel, MAX_PROPS, MAX_STICKER_SIDE,
  facePaintTriangles, vertexNormals, facePaintVertices, behindEllipse, PAINT_VERTICES, springStep, springPoints, rotateAbout, swayStep} = await import(`./props.mjs?stamp=${stamp}`);
const {FlamePass} = await import(`./flame-pass.mjs?stamp=${stamp}`);
const {normaliseWeather, resolvedSeason, seasonCount, createSeasonParticles, stepSeason, cloudPlacement, createRain, stepRain, createSparkles, stepSparkles, createSplashes, mulberry32, stepMoodBlend, thunderFlash} = await import(`./weather.mjs?stamp=${stamp}`);
const {parseGlb} = await import(`./glb.mjs?stamp=${stamp}`);
const shader = name => fetch(new URL(`./shaders/${name}?stamp=${stamp}`, import.meta.url)).then(r => { if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`); return r.text(); });
const DEPTH = 'depth24plus';
const MAX_PAINT_SIDE = 2048;   // face paint texture (Angine detail pass; stickers keep MAX_STICKER_SIDE)
const mipLevels = (w, h) => Math.floor(Math.log2(Math.max(w, h))) + 1;
// Light in camera space (x right, y down, z forward): from above-front-left; w = diffuse strength. Assumption.
const LIGHT = [-0.3, -0.6, -0.75, 0.85];

/** Sticker rectangle of a flame's sheet scaled by 1 + sheetScale x L about the flame base (flame.baseAt of the rectangle). Pure. */
export function reactiveSheetPlacement(opts, frame, aspect, L) {
  const s = stickerPlacement(opts, frame, aspect), k = 1 + (opts.audioReactive?.sheetScale ?? 0) * L;
  const v = ((opts.flame?.baseAt ?? 0.5) - 0.5) * 2 * s.halfH;   // head-local, from the centre down to the base
  const bx = s.cx - s.sin * v, by = s.cy + s.cos * v;
  return {...s, cx: bx + s.sin * v * k, cy: by - s.cos * v * k, halfW: s.halfW * k, halfH: s.halfH * k, scale: k};
}

export class PropPass {
  static async create(device, format, width, height, canonical) {
    const t0 = performance.now();
    const [stickerCode, propCode, occCode, paintCode, behindCode, furCode] = await Promise.all([shader('prop-sticker.wgsl'), shader('prop.wgsl'), shader('prop-occluder.wgsl'), shader('face-paint.wgsl'), shader('prop-behind.wgsl'), shader('prop-fur.wgsl')]);
    const depthStencil = write => ({format: DEPTH, depthWriteEnabled: write, depthCompare: write === null ? 'always' : 'less'});
    const blend = {color: {srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add'}, alpha: {srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add'}};
    // src.rgb * dst.rgb. The multiply fragment entry writes mix(1, colour, alpha); the alpha channel stays the framebuffer's.
    const multiply = {color: {srcFactor: 'dst', dstFactor: 'zero', operation: 'add'}, alpha: {srcFactor: 'zero', dstFactor: 'one', operation: 'add'}};
    const sticker = device.createShaderModule({code: stickerCode}), prop = device.createShaderModule({code: propCode}), occ = device.createShaderModule({code: occCode});
    const meshVertex = {module: prop, entryPoint: 'vs', buffers: [{arrayStride: 32, attributes: [{shaderLocation: 0, offset: 0, format: 'float32x3'}, {shaderLocation: 1, offset: 12, format: 'float32x3'}, {shaderLocation: 2, offset: 24, format: 'float32x2'}]}]};
    const behind = device.createShaderModule({code: `${propCode}\n${behindCode}`}), paint = device.createShaderModule({code: paintCode});
    const behindVertex = {...meshVertex, module: behind};
    const furModule = device.createShaderModule({code: `${propCode}\n${behindCode}\n${furCode}`});
    const paintVertex = {module: paint, entryPoint: 'vs', buffers: [
      {arrayStride: 12, attributes: [{shaderLocation: 0, offset: 0, format: 'float32x2'}, {shaderLocation: 1, offset: 8, format: 'float32'}]},
      {arrayStride: 8, attributes: [{shaderLocation: 2, offset: 0, format: 'float32x2'}]}]};
    const paintPrim = {topology: 'triangle-list', cullMode: 'none'};
    const paintDepth = {format: DEPTH, depthWriteEnabled: false, depthCompare: 'always'};
    const [stickerPipe, meshOpaque, meshBlend, meshMultiply, occPipe, meshBehind, meshBehindBlend, meshBehindMultiply, paintPipe, paintMultiply, furPipe, meshDepth] = await Promise.all([
      device.createRenderPipelineAsync({label: 'props sticker', layout: 'auto', vertex: {module: sticker, entryPoint: 'vs'}, fragment: {module: sticker, entryPoint: 'fs', targets: [{format, blend}]}, primitive: {topology: 'triangle-list'}, depthStencil: {format: DEPTH, depthWriteEnabled: false, depthCompare: 'always'}}),
      device.createRenderPipelineAsync({label: 'props mesh opaque', layout: 'auto', vertex: meshVertex, fragment: {module: prop, entryPoint: 'fs', targets: [{format, blend}]}, primitive: {topology: 'triangle-list', cullMode: 'none'}, depthStencil: depthStencil(true)}),
      device.createRenderPipelineAsync({label: 'props mesh blend', layout: 'auto', vertex: meshVertex, fragment: {module: prop, entryPoint: 'fs', targets: [{format, blend}]}, primitive: {topology: 'triangle-list', cullMode: 'none'}, depthStencil: depthStencil(false)}),
      device.createRenderPipelineAsync({label: 'props mesh multiply', layout: 'auto', vertex: meshVertex, fragment: {module: prop, entryPoint: 'fs_multiply', targets: [{format, blend: multiply}]}, primitive: {topology: 'triangle-list', cullMode: 'none'}, depthStencil: depthStencil(true)}),
      device.createRenderPipelineAsync({label: 'props face occluder', layout: 'auto', vertex: {module: occ, entryPoint: 'vs', buffers: [{arrayStride: 12, attributes: [{shaderLocation: 0, offset: 0, format: 'float32x3'}]}]}, fragment: {module: occ, entryPoint: 'fs', targets: [{format, writeMask: 0}]}, primitive: {topology: 'triangle-list', cullMode: 'none'}, depthStencil: depthStencil(true)}),
      device.createRenderPipelineAsync({label: 'props mesh behind person', layout: 'auto', vertex: behindVertex, fragment: {module: behind, entryPoint: 'fs_behind', targets: [{format, blend}]}, primitive: {topology: 'triangle-list', cullMode: 'none'}, depthStencil: depthStencil(true)}),
      device.createRenderPipelineAsync({label: 'props mesh behind person blend', layout: 'auto', vertex: behindVertex, fragment: {module: behind, entryPoint: 'fs_behind', targets: [{format, blend}]}, primitive: {topology: 'triangle-list', cullMode: 'none'}, depthStencil: depthStencil(false)}),
      device.createRenderPipelineAsync({label: 'props mesh behind multiply', layout: 'auto', vertex: behindVertex, fragment: {module: behind, entryPoint: 'fs_behind_multiply', targets: [{format, blend: multiply}]}, primitive: {topology: 'triangle-list', cullMode: 'none'}, depthStencil: depthStencil(true)}),
      device.createRenderPipelineAsync({label: 'props face paint', layout: 'auto', vertex: paintVertex, fragment: {module: paint, entryPoint: 'fs', targets: [{format, blend}]}, primitive: paintPrim, depthStencil: paintDepth}),
      device.createRenderPipelineAsync({label: 'props face paint multiply', layout: 'auto', vertex: paintVertex, fragment: {module: paint, entryPoint: 'fs_multiply', targets: [{format, blend: multiply}]}, primitive: paintPrim, depthStencil: paintDepth}),
      device.createRenderPipelineAsync({label: 'props fur', layout: 'auto', vertex: {...meshVertex, module: furModule, entryPoint: 'vs_fur'}, fragment: {module: furModule, entryPoint: 'fs_fur', targets: [{format, blend}]}, primitive: {topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw'}, depthStencil: depthStencil(true)}),
      device.createRenderPipelineAsync({label: 'props mesh depth', layout: 'auto', vertex: meshVertex, fragment: {module: prop, entryPoint: 'fs', targets: [{format, writeMask: 0}]}, primitive: {topology: 'triangle-list', cullMode: 'none'}, depthStencil: depthStencil(true)}),
    ]);
    const tShaders = performance.now();
    const pass = new PropPass(device, {stickerPipe, meshOpaque, meshBlend, meshMultiply, occPipe, meshBehind, meshBehindBlend, meshBehindMultiply, paintPipe, paintMultiply, furPipe, meshDepth}, width, height, canonical);
    pass.format = format;
    pass.load.createMs = Math.round((performance.now() - t0) * 10) / 10;   // shader fetch + 12 pipelines
    return pass;
  }

  constructor(device, pipes, width, height, canonical) {
    Object.assign(this, {device, pipes, width, height});
    this.props = new Map();   // id -> {opts, kind, gpu...}
    this.load = {createMs: 0, sets: {}};   // load timings (ms), surfaced in encode()'s result as `load`
    this.enabled = true;
    this.head = null;
    this.sampler = device.createSampler({magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: 4, addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge'});
    this.white = device.createTexture({size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
    device.queue.writeTexture({texture: this.white}, new Uint8Array([255, 255, 255, 255]), {bytesPerRow: 4}, [1, 1]);
    this.depth = device.createTexture({size: [width, height], format: DEPTH, usage: GPUTextureUsage.RENDER_ATTACHMENT});
    this.canonical = null;
    this.clock0 = performance.now();
    this.flame = null; this.flameError = null; this.flameBuild = null;   // FlamePass, built on the first flame prop
    this.level = 0; this.levelUpdates = 0;                                // live audio level (set({level}))
    // Mood cloud and seasonal particles. Not props: they do not take a MAX_PROPS slot. The pass builds on first use.
    this.weatherSpec = null; this.weatherPass = null; this.weatherError = null; this.weatherBuild = null;
    this.seasonParts = null; this.rainParts = null; this.sparkleParts = null; this.splashes = null; this.weatherT = null;
    this.moodShown = 0;
    // Behind the person: one uniform (the head ellipse, shared by every 'behind' prop) and a bind group per mask texture.
    this.behindUniform = device.createBuffer({size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
    this.behindBinds = new WeakMap();
    this.behindOn = 0;
    this.behindOffUniform = device.createBuffer({size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});   // zeros: 'on' 0 (fur props without 'behind')
    this.behindOffBinds = new WeakMap();
    if (canonical) this.setCanonical(canonical);
  }

  /** The canonical face mesh ({vertices, triangles}, cm): mesh-prop anchors and the depth occluder. */
  setCanonical(canonical) {
    if (this.canonical) return;
    this.canonical = canonical;
    this.occVertices = this.buffer(canonical.vertices, GPUBufferUsage.VERTEX);
    this.occIndices = this.buffer(canonical.triangles, GPUBufferUsage.INDEX);
    this.occCount = canonical.triangles.length;
    this.occUniform = this.device.createBuffer({size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
    this.occBind = this.device.createBindGroup({layout: this.pipes.occPipe.getBindGroupLayout(0), entries: [{binding: 0, resource: {buffer: this.occUniform}}]});
    this.place();
  }

  /** Face paint mesh (clown batch): canonical UVs + normals and the triangles without the eye / mouth fill, built once. */
  paintMesh() {
    if (this.paint !== undefined) return this.paint;
    const c = this.canonical;
    if (!c?.uvs?.length || c.vertices.length < PAINT_VERTICES * 3) return null;   // no canonical yet (or an obj without vt): retry later
    const indices = facePaintTriangles(c.triangles);
    this.paint = {uvBuf: this.buffer(c.uvs.subarray(0, PAINT_VERTICES * 2), GPUBufferUsage.VERTEX), idxBuf: this.buffer(indices, GPUBufferUsage.INDEX), count: indices.length,
      normals: vertexNormals(c.vertices.subarray(0, PAINT_VERTICES * 3), c.triangles), triangles: indices.length / 3};
    return this.paint;
  }

  buffer(data, usage) {
    const size = Math.ceil(data.byteLength / 4) * 4;
    const buf = this.device.createBuffer({size, usage: usage | GPUBufferUsage.COPY_DST});
    const padded = new Uint8Array(size); padded.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    this.device.queue.writeBuffer(buf, 0, padded);
    return buf;
  }

  /** {id, type, bitmap (sticker) | glb (ArrayBuffer, mesh), ...options}. Without a bitmap/glb it patches the options. */
  set({bitmap, glb, ...rest}) {
    if (rest.id === undefined && 'level' in rest) return this.setLevel(rest.level);
    if (rest.id === undefined && rest.weather !== undefined) return this.setWeather(rest.weather);
    const t0 = performance.now(), prev = this.props.get(rest.id);
    const opts = normaliseProp(rest, prev?.opts);
    if (!prev && this.props.size >= MAX_PROPS) throw new RangeError(`at most ${MAX_PROPS} props at once`);
    const entry = prev && !bitmap && !glb ? prev : {opts, kind: opts.type};
    if (opts.type === 'sticker' && bitmap) {
      if (!(bitmap.width > 0 && bitmap.height > 0)) throw new Error('The sticker has no pixels.');
      if (Math.max(bitmap.width, bitmap.height) > MAX_STICKER_SIDE) throw new RangeError(`The sticker is ${bitmap.width}x${bitmap.height}; its longer side is capped at ${MAX_STICKER_SIDE} px.`);
      this.release(prev);
      entry.texture = this.device.createTexture({size: [bitmap.width, bitmap.height], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT});
      this.device.queue.copyExternalImageToTexture({source: bitmap}, {texture: entry.texture, premultipliedAlpha: false}, [bitmap.width, bitmap.height]);
      const a = opts.animation;
      entry.aspect = a ? (bitmap.width / a.cols) / (bitmap.height / a.rows) : bitmap.width / bitmap.height;   // per sheet cell
      entry.uniform = this.device.createBuffer({size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
      entry.bind = this.device.createBindGroup({layout: this.pipes.stickerPipe.getBindGroupLayout(0), entries: [
        {binding: 0, resource: this.sampler}, {binding: 1, resource: entry.texture.createView()}, {binding: 2, resource: {buffer: entry.uniform}}]});
    } else if (opts.type === 'mesh' && glb) {
      const model = parseGlb(glb);
      const tParsed = performance.now();
      this.release(prev);
      entry.parts = model.parts.map(part => {
        const uniform = this.device.createBuffer({size: 176, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
        const pipe = part.occluder ? this.pipes.meshDepth : opts.blend === 'multiply' ? this.pipes.meshMultiply : part.blend ? this.pipes.meshBlend : this.pipes.meshOpaque;
        const p = {...part, pipe, uniform, count: part.indices.length, indexFormat: part.indices instanceof Uint16Array ? 'uint16' : 'uint32',
          vbuf: this.buffer(part.vertices, GPUBufferUsage.VERTEX), ibuf: this.buffer(part.indices, GPUBufferUsage.INDEX)};
        p.bind = this.meshBind(pipe, p);
        return p;
      });
      entry.spring = null;
      this.load.sets[opts.id] = {parseMs: Math.round((tParsed - t0) * 10) / 10, uploadMs: Math.round((performance.now() - tParsed) * 10) / 10, texMs: null, bytes: glb.byteLength};
      // Embedded textures (Angine batch): decoded off the main path; the part draws white until its texture is up.
      const images = entry.parts.filter(p => p.image && !p.occluder);
      if (images.length) entry.textures = Promise.all(images.map(p => createImageBitmap(new Blob([p.image.bytes], {type: p.image.mimeType})).then(bmp => {
        if (Math.max(bmp.width, bmp.height) > 2048) throw new RangeError(`glb texture ${bmp.width}x${bmp.height}: the longer side is capped at 2048 px`);
        return this.uploadMipmapped(bmp).then(tex => { p.tex = tex; if (this.load.sets[opts.id]) this.load.sets[opts.id].texMs = Math.round((performance.now() - t0) * 10) / 10; bmp.close?.(); p.bind = this.meshBind(p.pipe, p); p.bindBehind = undefined; });
      })));
    } else if (opts.type === 'facepaint' && bitmap) {
      if (!(bitmap.width > 0 && bitmap.height > 0)) throw new Error('The face paint texture has no pixels.');
      if (Math.max(bitmap.width, bitmap.height) > MAX_PAINT_SIDE) throw new RangeError(`The face paint texture is ${bitmap.width}x${bitmap.height}; its longer side is capped at ${MAX_PAINT_SIDE} px.`);
      this.release(prev);
      // level 0 now (the caller closes the bitmap after set returns); the smaller levels are made from a copy, then bound
      const levels = typeof createImageBitmap === 'function' ? mipLevels(bitmap.width, bitmap.height) : 1;
      entry.texture = this.device.createTexture({size: [bitmap.width, bitmap.height], mipLevelCount: levels, format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT});
      this.device.queue.copyExternalImageToTexture({source: bitmap}, {texture: entry.texture, premultipliedAlpha: false}, [bitmap.width, bitmap.height]);
      if (levels > 1) entry.textures = createImageBitmap(bitmap).then(copy => this.fillMips(entry.texture, copy, levels).finally(() => copy.close?.())).then(() => {
        entry.mipsReady = true;
        this.bindPaint(entry);
      });
      entry.uniform = this.device.createBuffer({size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
      entry.posBuf = this.device.createBuffer({size: PAINT_VERTICES * 12, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST});
      entry.data = new Float32Array(PAINT_VERTICES * 3);
      entry.opts = opts;
      entry.mipsReady = levels <= 1;
      this.bindPaint(entry);
    } else if (!prev) throw new Error(`setProp "${opts.id}" needs a ${opts.type === 'mesh' ? '.glb' : 'bitmap'} the first time`);
    if (!bitmap && entry.texture && opts.animation !== prev?.opts.animation) {
      const a = opts.animation, t = entry.texture;
      entry.aspect = a ? (t.width / a.cols) / (t.height / a.rows) : t.width / t.height;
    }
    entry.opts = opts;
    if (prev && entry.parts && opts.blend !== prev.opts.blend) {
      for (const p of entry.parts) {
        if (p.occluder) continue;
        p.pipe = opts.blend === 'multiply' ? this.pipes.meshMultiply : p.blend ? this.pipes.meshBlend : this.pipes.meshOpaque;
        p.bind = this.meshBind(p.pipe, p);
        p.bindBehind = undefined;
      }
    }
    if (prev && entry.kind === 'facepaint' && entry.texture && entry.uniform && opts.blend !== prev.opts.blend) this.bindPaint(entry);
    if (!opts.spring) entry.spring = null;
    if (!opts.sway?.enabled) entry.sway = null;
    if (entry.kind !== opts.type) throw new Error(`prop "${opts.id}" is a ${entry.kind}; clear it before changing its type`);
    this.props.set(opts.id, entry);
    this.place();
    if (opts.render === 'flame' && !this.flame && !this.flameError) {
      // The sheet is already on the GPU (the caller may close the bitmap now); the flame pipeline builds asynchronously.
      return (this.flameBuild ??= FlamePass.create(this.device, this.format ?? 'bgra8unorm')
        .then(f => { this.flame = f; }, error => { this.flameError = error?.message || String(error); })
        .finally(() => { this.flameBuild = null; })).then(() => this.state());
    }
    if ((glb || (bitmap && opts.type === 'facepaint')) && entry.textures) return entry.textures.then(() => this.state());
    return this.state();
  }

  /** Live audio level 0..1 (smoothed by the caller). Only flame props with audioReactive.enabled use it. */
  setLevel(level) {
    const v = Number(level);
    this.level = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
    this.levelUpdates++;
    return {level: this.level};
  }

  /** Mood cloud and seasonal particles. Not a prop: `this.props` is unchanged, so MAX_PROPS still applies only to props. */
  setWeather(spec) {
    this.weatherSpec = normaliseWeather(spec, this.weatherSpec);
    this.seasonParts = null; this.rainParts = null; this.sparkleParts = null; this.splashes = null; this.moodShown = 0;
    const active = this.weatherSpec.cloud || this.weatherSpec.season !== 'off';
    if (active && !this.weatherPass && !this.weatherError) {
      return (this.weatherBuild ??= import(`./weather-pass.mjs?stamp=${stamp}`).then(m => m.WeatherPass.create(this.device, this.format ?? 'bgra8unorm'))
        .then(pass => { this.weatherPass = pass; }, error => { this.weatherError = error?.message || String(error); })
        .finally(() => { this.weatherBuild = null; })).then(() => this.weatherState());
    }
    return this.weatherState();
  }

  weatherState() {
    const spec = this.weatherSpec;
    if (!spec) return null;
    return {cloud: spec.cloud, season: spec.season, density: spec.density, preview: spec.preview,
      render: this.weatherPass ? 'shader' : this.weatherError ? 'error' : 'building', error: this.weatherError};
  }

  release(entry) {
    entry?.texture?.destroy();
    entry?.uniform?.destroy?.();
    entry?.posBuf?.destroy?.();
    entry?.furUniform?.destroy?.();
    for (const p of entry?.parts ?? []) { p.vbuf.destroy(); p.ibuf.destroy(); p.uniform.destroy(); p.tex?.destroy(); }
  }

  clear(id) {
    if (id === undefined || id === null) { for (const e of this.props.values()) this.release(e); this.props.clear(); }
    else { this.release(this.props.get(id)); this.props.delete(id); }
    return this.state();
  }

  setEnabled(enabled) { this.enabled = Boolean(enabled); return this.state(); }

  /** Head in output pixels (props.mjs mapHeadToOutput) or null when no face is tracked. */
  setHead(head) { this.head = head?.tracked ? head : null; this.place(); }

  place() {
    const head = this.head;
    if (!head) return;
    const q = this.device.queue;
    let mvpBase = null, proj = null;
    if (head.pose && head.camera) {
      proj = projection(head.camera.focal, head.camera.cx, head.camera.cy, this.width, this.height);
      mvpBase = mat4Mul(proj, mat4FromRt(head.pose.R, head.pose.t));
      if (this.occUniform) q.writeBuffer(this.occUniform, 0, mvpBase);
      if ([...this.props.values()].some(e => e.opts.occludeByMask === 'behind')) {
        const b = behindEllipse(mvpBase, head.frame, this.width, this.height, undefined, head.camera.focal);
        q.writeBuffer(this.behindUniform, 0, new Float32Array([b.cx, b.cy, b.rx, b.ry, b.cos, b.sin, this.width, this.height, b.soft, this.behindOn, 0, 0]));
        this.behindPlace = b;
      }
    }
    for (const e of this.props.values()) {
      if (e.kind === 'sticker' && e.uniform) {
        const s = stickerPlacement(e.opts, head.frame, e.aspect);
        const a = e.opts.animation;
        q.writeBuffer(e.uniform, 0, new Float32Array([s.cx, s.cy, s.halfW, s.halfH, s.cos, s.sin, this.width, this.height, e.opts.opacity, a ? a.cols : 0, a ? a.rows : 0, 0]));
      } else if (e.kind === 'mesh' && e.parts && proj && this.canonical) {
        const model = meshModel(e.opts, head.pose, canonicalAnchor(this.canonical.vertices, e.opts.anchor));
        e.rigid = model; e.proj = proj;
        if (e.opts.fur) this.writeFur(e);
        this.writeMesh(e, e.spring?.model ?? model);
      } else if (e.kind === 'facepaint' && e.uniform && head.landmarks?.length >= PAINT_VERTICES * 2 && this.paintMesh()) {
        facePaintVertices(head.landmarks, this.paint.normals, head.pose?.R, LIGHT, e.data);
        q.writeBuffer(e.posBuf, 0, e.data);
        q.writeBuffer(e.uniform, 0, new Float32Array([this.width, this.height, e.opts.opacity, 1.06]));
        e.painted = true;
      }
    }
  }

  /** Texture with a full mip chain from an ImageBitmap (level 0 copied, smaller levels resized by createImageBitmap). */
  async uploadMipmapped(bmp) {
    const levels = mipLevels(bmp.width, bmp.height);
    const tex = this.device.createTexture({size: [bmp.width, bmp.height], mipLevelCount: levels, format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT});
    this.device.queue.copyExternalImageToTexture({source: bmp}, {texture: tex, premultipliedAlpha: false}, [bmp.width, bmp.height]);
    await this.fillMips(tex, bmp, levels);
    return tex;
  }
  async fillMips(tex, source, levels) {
    // all levels resized at once (same sizes and quality as before, just not one after another: the decodes run in parallel)
    await Promise.all(Array.from({length: levels - 1}, async (_, i) => {
      const l = i + 1, w = Math.max(1, source.width >> l), h = Math.max(1, source.height >> l);
      const b = await createImageBitmap(source, {resizeWidth: w, resizeHeight: h, resizeQuality: 'high', premultiplyAlpha: 'none', colorSpaceConversion: 'none'});
      this.device.queue.copyExternalImageToTexture({source: b}, {texture: tex, mipLevel: l, premultipliedAlpha: false}, [w, h]);
      b.close?.();
    }));
  }

  /** Bind group 0 of a face-paint prop on the pipeline for its blend. Until the mip chain is filled, only level 0 is visible. */
  bindPaint(entry) {
    const pipe = entry.opts.blend === 'multiply' ? this.pipes.paintMultiply : this.pipes.paintPipe;
    const resource = entry.mipsReady ? entry.texture.createView() : entry.texture.createView({baseMipLevel: 0, mipLevelCount: 1});
    entry.bind = this.device.createBindGroup({layout: pipe.getBindGroupLayout(0), entries: [
      {binding: 0, resource: this.sampler}, {binding: 1, resource}, {binding: 2, resource: {buffer: entry.uniform}}]});
  }

  /** Bind group 0 of a mesh part on `pipe`: its embedded texture once decoded, else the 1x1 white. */
  meshBind(pipe, p) {
    return this.device.createBindGroup({layout: pipe.getBindGroupLayout(0), entries: [
      {binding: 0, resource: this.sampler}, {binding: 1, resource: (p.tex ?? this.white).createView()}, {binding: 2, resource: {buffer: p.uniform}}]});
  }

  /** Fur uniform: shell params plus the sway lag (radians, model space). 48 bytes. Written on place and on each sway step. */
  writeFur(e) {
    const f = e.opts.fur, a = e.sway?.state?.angle ?? [0, 0, 0];
    e.furUniform ??= this.device.createBuffer({size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
    this.device.queue.writeBuffer(e.furUniform, 0, new Float32Array([f.shells, f.curlCm, f.coilCm, f.turns, f.fibre, f.droop, f.rim, f.length, a[0], a[1], a[2], 0]));
  }

  /** Mesh uniforms (44 floats per part) for a model matrix. */
  writeMesh(e, model) {
    const mvp = mat4Mul(e.proj, model);
    for (const p of e.parts) {
      const data = new Float32Array(44);
      data.set(mvp, 0); data.set(model, 16);
      data.set([p.color[0], p.color[1], p.color[2], p.color[3]], 32);
      data.set(LIGHT, 36);
      data.set([0, e.opts.specular ?? 0.25, e.opts.opacity, 0], 40);   // misc: toon off, specular (default 0.25, an assumption), opacity, outline push 0
      this.device.queue.writeBuffer(p.uniform, 0, data);
    }
  }

  /** Spring props (Angine batch): step the tip toward the rigid pose once per encode and draw the prop rotated about its root. */
  stepSpring(e, seconds) {
    const sp = e.opts.spring, {root, rigidTip} = springPoints(e.rigid, sp);
    const prev = e.spring;
    const state = springStep(prev?.state ?? null, root, rigidTip, prev ? seconds - prev.t : 0, sp);
    const a = [rigidTip[0] - root[0], rigidTip[1] - root[1], rigidTip[2] - root[2]], b = [state.tip[0] - root[0], state.tip[1] - root[1], state.tip[2] - root[2]];
    const model = mat4Mul(rotateAbout(root, a, b), e.rigid);
    const cos = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(...a) * Math.hypot(...b) || 1);
    e.spring = {state, t: seconds, model, deg: Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI};
    this.writeMesh(e, model);
    return e.spring.deg;
  }

  /** Fur sway: step the lag toward rest once per encode and rewrite the fur uniform the shader reads.
   *  Does not rewrite the mesh model. The wig body stays on the rigid head pose from place(). */
  stepSway(e, seconds) {
    const prev = e.sway;
    const state = swayStep(prev?.state ?? null, this.head.pose.R, prev ? seconds - prev.t : 0, e.opts.sway);
    e.sway = {state, t: seconds, deg: Math.hypot(state.angle[0], state.angle[1], state.angle[2]) * 180 / Math.PI};
    this.writeFur(e);
    return e.sway.deg;
  }

  /** Encode the props pass on `target` (the canvas texture). Returns stats for the composite message. */
  encode(encoder, target, mask) {
    const visible = [...this.props.values()].filter(e => e.opts.enabled && (e.bind || e.parts));
    const flameState = this.flameState();
    const weatherOn = Boolean(this.weatherSpec && (this.weatherSpec.cloud || this.weatherSpec.season !== 'off'));
    if (!this.enabled || (!visible.length && !weatherOn)) return {enabled: this.enabled, count: visible.length, drawCalls: 0, encodeMs: 0, tracked: Boolean(this.head), flame: flameState, sways: null, load: this.load, weather: this.weatherState()};
    const started = performance.now(), seconds = (started - this.clock0) / 1000;
    const weatherDt = this.weatherT == null ? 0 : Math.min(0.1, Math.max(0, seconds - this.weatherT));
    this.weatherT = seconds;
    const weather = this.encodeWeather(encoder, target, mask, weatherDt, 'behind');
    if (!this.head || !visible.length) {
      const front = this.head ? this.encodeWeather(encoder, target, mask, weatherDt, 'front') : null;
      const draws = (weather?.draws ?? 0) + (front?.draws ?? 0);
      return {enabled: true, count: visible.length, drawCalls: draws, encodeMs: performance.now() - started, tracked: Boolean(this.head), flame: flameState, sways: null, load: this.load,
        weather: {...(weather ?? {}), ...(front ?? {}), draws}};
    }
    visible.sort((a, b) => (a.kind === b.kind ? a.opts.order - b.opts.order : a.kind === 'mesh' ? -1 : 1));
    // One flame per frame (one FlamePass uniform): the first visible flame prop uses the shader; any other flame prop draws its sheet.
    const flameProp = this.flame ? visible.find(e => e.opts.render === 'flame') : null;
    const stickers = visible.filter(e => e.kind === 'sticker' && e !== flameProp);
    for (const e of stickers) {
      if (e.opts.render === 'flame' && e.opts.audioReactive?.enabled) this.writeReactiveSheet(e, seconds);
      else if (e.opts.animation) this.device.queue.writeBuffer(e.uniform, 44, new Float32Array([animationFrame(e.opts.animation, seconds)]));
    }
    const meshes = visible.filter(e => e.kind === 'mesh');
    let springs = null, sways = null;
    if (this.head.pose) for (const e of meshes) {
      if (e.opts.spring && e.rigid) (springs ??= []).push({id: e.opts.id, deg: Math.round(this.stepSpring(e, seconds) * 10) / 10});
      if (e.opts.sway?.enabled && e.opts.fur && e.rigid) (sways ??= []).push({id: e.opts.id, deg: Math.round(this.stepSway(e, seconds) * 10) / 10});
    }
    // Face paint needs this frame's landmarks; a head without them (tracker still starting) skips the paint, not the frame.
    const paints = this.head.landmarks?.length >= PAINT_VERTICES * 2 && this.paintMesh() ? visible.filter(e => e.kind === 'facepaint' && e.painted) : [];
    const behindBind = meshes.some(e => e.opts.occludeByMask === 'behind') ? this.behindBindFor(mask, this.pipes.meshBehind) : null;
    let draws = 0, fur = null;
    if (meshes.length || stickers.length || paints.length) {
      const pass = encoder.beginRenderPass({label: 'fx-sdk props',
        colorAttachments: [{view: target.createView(), loadOp: 'load', storeOp: 'store'}],
        depthStencilAttachment: {view: this.depth.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard'}});
      for (const e of paints) {
        pass.setPipeline(e.opts.blend === 'multiply' ? this.pipes.paintMultiply : this.pipes.paintPipe); pass.setBindGroup(0, e.bind);
        pass.setVertexBuffer(0, e.posBuf); pass.setVertexBuffer(1, this.paint.uvBuf); pass.setIndexBuffer(this.paint.idxBuf, 'uint16'); pass.drawIndexed(this.paint.count); draws++;
      }
      if (meshes.length && this.head.pose && this.occBind) {
        pass.setPipeline(this.pipes.occPipe); pass.setBindGroup(0, this.occBind);
        pass.setVertexBuffer(0, this.occVertices); pass.setIndexBuffer(this.occIndices, 'uint16'); pass.drawIndexed(this.occCount); draws++;
      }
      if (this.head.pose) for (const e of meshes) for (const p of e.parts) {
        if (e.opts.fur && e.furUniform) {
          const pipe = this.pipes.furPipe;
          p.bindFur ??= this.device.createBindGroup({layout: pipe.getBindGroupLayout(0), entries: [{binding: 2, resource: {buffer: p.uniform}}, {binding: 3, resource: {buffer: e.furUniform}}]});
          pass.setPipeline(pipe); pass.setBindGroup(0, p.bindFur);
          pass.setBindGroup(1, e.opts.occludeByMask === 'behind' ? this.behindBindFor(mask, pipe) : this.behindOffBind(pipe));
          pass.setVertexBuffer(0, p.vbuf); pass.setIndexBuffer(p.ibuf, p.indexFormat); pass.drawIndexed(p.count, e.opts.fur.shells); draws++;
          fur = {shells: e.opts.fur.shells, baseTriangles: (fur?.baseTriangles ?? 0) + p.count / 3, triangles: (fur?.triangles ?? 0) + p.count / 3 * e.opts.fur.shells};
          continue;
        }
        if (p.occluder) { pass.setPipeline(p.pipe); pass.setBindGroup(0, p.bind); }
        else if (e.opts.occludeByMask === 'behind' && behindBind) {
          const pipe = e.opts.blend === 'multiply' ? this.pipes.meshBehindMultiply : p.blend ? this.pipes.meshBehindBlend : this.pipes.meshBehind;
          p.bindBehind ??= this.meshBind(pipe, p);
          pass.setPipeline(pipe); pass.setBindGroup(0, p.bindBehind); pass.setBindGroup(1, (e.opts.blend === 'multiply' || p.blend) ? this.behindBindFor(mask, pipe) : behindBind);
        } else { pass.setPipeline(p.pipe); pass.setBindGroup(0, p.bind); }
        pass.setVertexBuffer(0, p.vbuf); pass.setIndexBuffer(p.ibuf, p.indexFormat); pass.drawIndexed(p.count); draws++;
      }
      for (const e of stickers) { pass.setPipeline(this.pipes.stickerPipe); pass.setBindGroup(0, e.bind); pass.draw(6); draws++; }
      pass.end();
    }
    let flame = flameState;
    if (flameProp) {
      const r = this.encodeFlame(encoder, target, flameProp, seconds);
      if (r.drawn) draws++;
      flame = {...flameState, drawn: r.drawn, quadPx: r.quad ? `${r.quad.w}x${r.quad.h}` : null};
    }
    if (flame) {
      const fp = flameProp ?? visible.find(e => e.opts.render === 'flame');
      if (fp) flame = {...flame, audio: Boolean(fp.opts.audioReactive?.enabled), level: Math.round(reactiveLevel(fp.opts.audioReactive, this.level) * 1000) / 1000};
    }
    const front = this.encodeWeather(encoder, target, mask, weatherDt, 'front');
    draws += (weather?.draws ?? 0) + (front?.draws ?? 0);
    return {enabled: true, count: visible.length, drawCalls: draws, encodeMs: performance.now() - started, tracked: true, flame,
      paint: paints.length ? {triangles: this.paint.triangles} : null, fur, springs, sways, load: this.load, behind: behindBind ? {mask: Boolean(mask), ellipse: this.behindPlace ?? null} : null,
      weather: weather || front ? {...(weather ?? {}), ...(front ?? {}), draws: (weather?.draws ?? 0) + (front?.draws ?? 0)} : this.weatherState()};
  }

  /** phase 'behind' is the seasonal field (needs the person mask). phase 'front' is the cloud, rain and sparkles. */
  encodeWeather(encoder, target, mask, dt, phase) {
    const spec = this.weatherSpec;
    const pass = this.weatherPass;
    if (!spec || !pass) return null;
    const mode = resolvedSeason(spec.season, new Date());
    let draws = 0;
    const out = {season: mode, density: spec.density, mask: Boolean(mask)};
    if (phase === 'behind' && mode !== 'off') {
      const count = seasonCount(spec.density);
      if (!this.seasonParts || this.seasonParts.count !== count) this.seasonParts = createSeasonParticles(count, target.width, target.height, mulberry32(1));
      stepSeason(this.seasonParts, dt, target.width, target.height, mode);
      const drawn = pass.encodeSeason(encoder, target, mask, this.seasonParts.data, count, mode);
      if (drawn.drawn) draws++;
      out.particles = count;
      out.seasonDrawn = drawn.drawn;
    }
    if (phase === 'front' && spec.cloud && this.head?.frame) {
      const place = cloudPlacement(this.head.frame);
      const mood = this.head.mood === 'rain' || this.head.mood === 'rainbow' ? this.head.mood : 'idle';
      this.moodShown = stepMoodBlend(this.moodShown, mood, dt);
      const flash = thunderFlash(this.weatherT ?? 0, this.moodShown > 0.45 && this.moodShown < 1.55);
      const cloud = pass.encodeCloud(encoder, target, place, this.moodShown, 1, this.weatherT ?? 0, flash);
      if (cloud.drawn) draws++;
      out.mood = mood;
      out.moodShown = this.moodShown;
      out.flash = flash;
      out.cloudDrawn = cloud.drawn;
      const raining = this.moodShown > 0.35 && this.moodShown < 1.65;
      const smiling = this.moodShown > 1.15;
      if (raining && place) {
        if (!this.rainParts) this.rainParts = createRain(this.head.frame, place, mulberry32(2));
        if (!this.splashes) this.splashes = createSplashes();
        stepRain(this.rainParts, dt, this.head.frame, place, this.splashes);
        const rain = pass.encodeFront(encoder, target, this.rainParts.data, this.rainParts.count, 'rain');
        if (rain.drawn) draws++;
        const live = this.splashes.count;
        if (live) {
          const splash = pass.encodeFront(encoder, target, this.splashes.data, live, 'splash');
          if (splash.drawn) draws++;
        }
        out.rain = this.rainParts.count;
      } else { this.rainParts = null; this.splashes = null; }
      if (smiling && place) {
        if (!this.sparkleParts) this.sparkleParts = createSparkles(this.head.frame, place, mulberry32(3));
        stepSparkles(this.sparkleParts, dt, this.head.frame, place);
        const spark = pass.encodeFront(encoder, target, this.sparkleParts.data, this.sparkleParts.count, 'sparkle');
        if (spark.drawn) draws++;
        out.sparkles = this.sparkleParts.count;
      } else this.sparkleParts = null;
    }
    out.draws = draws;
    return out;
  }

  /** Group 1 of the 'behind' pipeline for this frame's person mask (cached per texture). Without a mask (none composited
   *  yet) the uniform's on flag is 0 and a 1x1 placeholder is bound, so the prop draws as if occludeByMask were 'none'. */
  behindBindFor(mask, pipe) {
    const on = mask ? 1 : 0;
    if (on !== this.behindOn) { this.behindOn = on; this.device.queue.writeBuffer(this.behindUniform, 36, new Float32Array([on])); }
    const tex = mask ?? this.white;
    // 'auto' layouts are per pipeline, so the cache is per (pipeline, texture).
    let perPipe = this.behindBinds.get(pipe);
    if (!perPipe) { perPipe = new WeakMap(); this.behindBinds.set(pipe, perPipe); }
    let bind = perPipe.get(tex);
    if (!bind) {
      bind = this.device.createBindGroup({layout: pipe.getBindGroupLayout(1), entries: [
        {binding: 0, resource: this.sampler}, {binding: 1, resource: tex.createView()}, {binding: 2, resource: {buffer: this.behindUniform}}]});
      perPipe.set(tex, bind);
    }
    return bind;
  }

  /** Group 1 for fur props without 'behind': the zero uniform ('on' 0) and the 1x1 placeholder, cached per pipeline. */
  behindOffBind(pipe) {
    let bind = this.behindOffBinds.get(pipe);
    if (!bind) {
      bind = this.device.createBindGroup({layout: pipe.getBindGroupLayout(1), entries: [
        {binding: 0, resource: this.sampler}, {binding: 1, resource: this.white.createView()}, {binding: 2, resource: {buffer: this.behindOffUniform}}]});
      this.behindOffBinds.set(pipe, bind);
    }
    return bind;
  }

  /** Flame placement from the prop's sticker rectangle (the sheet cell), so the shader flame and the sheet fallback match:
   *  base at flame.baseAt of the rectangle's height (rotated with the head roll), height flame.height x the rectangle. */
  flamePlace(e) {
    const s = stickerPlacement(e.opts, this.head.frame, e.aspect), f = e.opts.flame;
    const v = (f.baseAt - 0.5) * 2 * s.halfH;   // head-local, down from the centre
    return {bx: s.cx - s.sin * v, by: s.cy + s.cos * v, h: f.height * 2 * s.halfH};
  }

  encodeFlame(encoder, target, e, seconds) {
    const f = e.opts.flame;
    this.flame.set({heat: f.heat, embers: f.embers, loopSeconds: f.loopSeconds, seed: f.seed});
    const ar = e.opts.audioReactive, level = reactiveLevel(ar, this.level);
    return this.flame.encode(encoder, target, {time: seconds % f.loopSeconds, place: this.flamePlace(e), alpha: e.opts.opacity, intensity: f.intensity, level, gains: ar});
  }

  /** Sheet fallback of an audio-reactive flame: size x (1 + sheetScale x L) about the flame base, playback rate x (1 + sheetRate x L)
   *  (its own clock, so the animation speeds up and slows down without jumping). Rewrites the 48-byte sticker uniform. */
  writeReactiveSheet(e, seconds) {
    const ar = e.opts.audioReactive, L = reactiveLevel(ar, this.level), a = e.opts.animation;
    const dt = e.sheetLast === undefined ? 0 : Math.max(0, seconds - e.sheetLast);
    e.sheetLast = seconds; e.sheetClock = (e.sheetClock ?? seconds) + dt * (1 + ar.sheetRate * L);
    const s = reactiveSheetPlacement(e.opts, this.head.frame, e.aspect, L);
    this.device.queue.writeBuffer(e.uniform, 0, new Float32Array([s.cx, s.cy, s.halfW, s.halfH, s.cos, s.sin, this.width, this.height, e.opts.opacity, a ? a.cols : 0, a ? a.rows : 0, a ? animationFrame(a, e.sheetClock) : 0]));
    return {level: L, scale: s.scale};
  }

  /** null without flame props; otherwise how flames are drawn: 'shader', 'sheet' (pipeline failed: error) or 'building'. */
  flameState() {
    if (![...this.props.values()].some(e => e.opts.render === 'flame')) return null;
    return {render: this.flame ? 'shader' : this.flameError ? 'sheet' : 'building', error: this.flameError, audioLevel: this.level};
  }

  state() {
    return {enabled: this.enabled, props: [...this.props.values()].map(e => ({...e.opts, resident: Boolean(e.bind || e.parts),
      ...(e.opts.render === 'flame' ? {drawnAs: this.flame ? 'shader' : 'sheet'} : {})})), flame: this.flameState()};
  }
}
