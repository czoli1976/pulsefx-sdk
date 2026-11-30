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
const stamp = new URL(import.meta.url).searchParams.get('stamp') || Date.now();
const {normaliseProp, stickerPlacement, meshModel, projection, mat4Mul, mat4FromRt, canonicalAnchor, animationFrame, reactiveLevel, MAX_PROPS, MAX_STICKER_SIDE} = await import(`./props.mjs?stamp=${stamp}`);
const {FlamePass} = await import(`./flame-pass.mjs?stamp=${stamp}`);
const {parseGlb} = await import(`./glb.mjs?stamp=${stamp}`);
const shader = name => fetch(new URL(`./shaders/${name}`, import.meta.url)).then(r => { if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`); return r.text(); });
const DEPTH = 'depth24plus';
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
    const [stickerCode, propCode, occCode] = await Promise.all([shader('prop-sticker.wgsl'), shader('prop.wgsl'), shader('prop-occluder.wgsl')]);
    const depthStencil = write => ({format: DEPTH, depthWriteEnabled: write, depthCompare: write === null ? 'always' : 'less'});
    const blend = {color: {srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add'}, alpha: {srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add'}};
    const sticker = device.createShaderModule({code: stickerCode}), prop = device.createShaderModule({code: propCode}), occ = device.createShaderModule({code: occCode});
    const meshVertex = {module: prop, entryPoint: 'vs', buffers: [{arrayStride: 32, attributes: [{shaderLocation: 0, offset: 0, format: 'float32x3'}, {shaderLocation: 1, offset: 12, format: 'float32x3'}, {shaderLocation: 2, offset: 24, format: 'float32x2'}]}]};
    const [stickerPipe, meshOpaque, meshBlend, occPipe] = await Promise.all([
      device.createRenderPipelineAsync({label: 'props sticker', layout: 'auto', vertex: {module: sticker, entryPoint: 'vs'}, fragment: {module: sticker, entryPoint: 'fs', targets: [{format, blend}]}, primitive: {topology: 'triangle-list'}, depthStencil: {format: DEPTH, depthWriteEnabled: false, depthCompare: 'always'}}),
      device.createRenderPipelineAsync({label: 'props mesh opaque', layout: 'auto', vertex: meshVertex, fragment: {module: prop, entryPoint: 'fs', targets: [{format, blend}]}, primitive: {topology: 'triangle-list', cullMode: 'none'}, depthStencil: depthStencil(true)}),
      device.createRenderPipelineAsync({label: 'props mesh blend', layout: 'auto', vertex: meshVertex, fragment: {module: prop, entryPoint: 'fs', targets: [{format, blend}]}, primitive: {topology: 'triangle-list', cullMode: 'none'}, depthStencil: depthStencil(false)}),
      device.createRenderPipelineAsync({label: 'props face occluder', layout: 'auto', vertex: {module: occ, entryPoint: 'vs', buffers: [{arrayStride: 12, attributes: [{shaderLocation: 0, offset: 0, format: 'float32x3'}]}]}, fragment: {module: occ, entryPoint: 'fs', targets: [{format, writeMask: 0}]}, primitive: {topology: 'triangle-list', cullMode: 'none'}, depthStencil: depthStencil(true)}),
    ]);
    const pass = new PropPass(device, {stickerPipe, meshOpaque, meshBlend, occPipe}, width, height, canonical);
    pass.format = format;
    return pass;
  }

  constructor(device, pipes, width, height, canonical) {
    Object.assign(this, {device, pipes, width, height});
    this.props = new Map();   // id -> {opts, kind, gpu...}
    this.enabled = true;
    this.head = null;
    this.sampler = device.createSampler({magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge'});
    this.white = device.createTexture({size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
    device.queue.writeTexture({texture: this.white}, new Uint8Array([255, 255, 255, 255]), {bytesPerRow: 4}, [1, 1]);
    this.depth = device.createTexture({size: [width, height], format: DEPTH, usage: GPUTextureUsage.RENDER_ATTACHMENT});
    this.canonical = null;
    this.clock0 = performance.now();
    this.flame = null; this.flameError = null; this.flameBuild = null;   // FlamePass, built on the first flame prop
    this.level = 0; this.levelUpdates = 0;                                // live audio level (set({level}))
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
    const prev = this.props.get(rest.id);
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
      this.release(prev);
      entry.parts = model.parts.map(part => {
        const uniform = this.device.createBuffer({size: 176, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
        const pipe = part.blend ? this.pipes.meshBlend : this.pipes.meshOpaque;
        return {...part, pipe, uniform, count: part.indices.length, indexFormat: part.indices instanceof Uint16Array ? 'uint16' : 'uint32',
          vbuf: this.buffer(part.vertices, GPUBufferUsage.VERTEX), ibuf: this.buffer(part.indices, GPUBufferUsage.INDEX),
          bind: this.device.createBindGroup({layout: pipe.getBindGroupLayout(0), entries: [
            {binding: 0, resource: this.sampler}, {binding: 1, resource: this.white.createView()}, {binding: 2, resource: {buffer: uniform}}]})};
      });
    } else if (!prev) throw new Error(`setProp "${opts.id}" needs a ${opts.type === 'mesh' ? '.glb' : 'bitmap'} the first time`);
    if (!bitmap && entry.texture && opts.animation !== prev?.opts.animation) {
      const a = opts.animation, t = entry.texture;
      entry.aspect = a ? (t.width / a.cols) / (t.height / a.rows) : t.width / t.height;
    }
    entry.opts = opts;
    if (entry.kind !== opts.type) throw new Error(`prop "${opts.id}" is a ${entry.kind}; clear it before changing its type`);
    this.props.set(opts.id, entry);
    this.place();
    if (opts.render === 'flame' && !this.flame && !this.flameError) {
      // The sheet is already on the GPU (the caller may close the bitmap now); the flame pipeline builds asynchronously.
      return (this.flameBuild ??= FlamePass.create(this.device, this.format ?? 'bgra8unorm')
        .then(f => { this.flame = f; }, error => { this.flameError = error?.message || String(error); })
        .finally(() => { this.flameBuild = null; })).then(() => this.state());
    }
    return this.state();
  }

  /** Live audio level 0..1 (smoothed by the caller). Only flame props with audioReactive.enabled use it. */
  setLevel(level) {
    const v = Number(level);
    this.level = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
    this.levelUpdates++;
    return {level: this.level};
  }

  release(entry) {
    entry?.texture?.destroy();
    entry?.uniform?.destroy?.();
    for (const p of entry?.parts ?? []) { p.vbuf.destroy(); p.ibuf.destroy(); p.uniform.destroy(); }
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
    }
    for (const e of this.props.values()) {
      if (e.kind === 'sticker' && e.uniform) {
        const s = stickerPlacement(e.opts, head.frame, e.aspect);
        const a = e.opts.animation;
        q.writeBuffer(e.uniform, 0, new Float32Array([s.cx, s.cy, s.halfW, s.halfH, s.cos, s.sin, this.width, this.height, e.opts.opacity, a ? a.cols : 0, a ? a.rows : 0, 0]));
      } else if (e.kind === 'mesh' && e.parts && proj && this.canonical) {
        const model = meshModel(e.opts, head.pose, canonicalAnchor(this.canonical.vertices, e.opts.anchor));
        const mvp = mat4Mul(proj, model);
        for (const p of e.parts) {
          const data = new Float32Array(44);
          data.set(mvp, 0); data.set(model, 16);
          data.set([p.color[0], p.color[1], p.color[2], p.color[3]], 32);
          data.set(LIGHT, 36);
          data.set([0, 0.25, e.opts.opacity, 0], 40);   // misc: toon off, specular 0.25 (assumption), opacity, outline push 0
          q.writeBuffer(p.uniform, 0, data);
        }
      }
    }
  }

  /** Encode the props pass on `target` (the canvas texture). Returns stats for the composite message. */
  encode(encoder, target) {
    const visible = [...this.props.values()].filter(e => e.opts.enabled && (e.bind || e.parts));
    const flameState = this.flameState();
    if (!this.enabled || !visible.length) return {enabled: this.enabled, count: visible.length, drawCalls: 0, encodeMs: 0, tracked: Boolean(this.head), flame: flameState};
    if (!this.head) return {enabled: true, count: visible.length, drawCalls: 0, encodeMs: 0, tracked: false, flame: flameState};
    const started = performance.now(), seconds = (started - this.clock0) / 1000;
    visible.sort((a, b) => (a.kind === b.kind ? a.opts.order - b.opts.order : a.kind === 'mesh' ? -1 : 1));
    // One flame per frame (one FlamePass uniform): the first visible flame prop uses the shader; any other flame prop draws its sheet.
    const flameProp = this.flame ? visible.find(e => e.opts.render === 'flame') : null;
    const stickers = visible.filter(e => e.kind === 'sticker' && e !== flameProp);
    for (const e of stickers) {
      if (e.opts.render === 'flame' && e.opts.audioReactive?.enabled) this.writeReactiveSheet(e, seconds);
      else if (e.opts.animation) this.device.queue.writeBuffer(e.uniform, 44, new Float32Array([animationFrame(e.opts.animation, seconds)]));
    }
    const meshes = visible.filter(e => e.kind === 'mesh');
    let draws = 0;
    if (meshes.length || stickers.length) {
      const pass = encoder.beginRenderPass({label: 'fx-sdk props',
        colorAttachments: [{view: target.createView(), loadOp: 'load', storeOp: 'store'}],
        depthStencilAttachment: {view: this.depth.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard'}});
      if (meshes.length && this.head.pose && this.occBind) {
        pass.setPipeline(this.pipes.occPipe); pass.setBindGroup(0, this.occBind);
        pass.setVertexBuffer(0, this.occVertices); pass.setIndexBuffer(this.occIndices, 'uint16'); pass.drawIndexed(this.occCount); draws++;
      }
      if (this.head.pose) for (const e of meshes) for (const p of e.parts) {
        pass.setPipeline(p.pipe); pass.setBindGroup(0, p.bind); pass.setVertexBuffer(0, p.vbuf); pass.setIndexBuffer(p.ibuf, p.indexFormat); pass.drawIndexed(p.count); draws++;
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
    return {enabled: true, count: visible.length, drawCalls: draws, encodeMs: performance.now() - started, tracked: true, flame};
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
