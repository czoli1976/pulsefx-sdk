// FlamePass: draws the procedural palm flame (flame.wgsl) over a frame texture, like the SDK's logo overlay pass
// (copy the rectangle under the quad, then draw the quad reading that copy). No textures are uploaded per frame: each
// frame writes one 80-byte uniform. Not wired into the SDK compositor (there is no hand tracker yet; see HAND-TRACKING.md).
// Geometry: the quad is `QUAD_W` flame-heights wide and `QUAD_H` tall, with the flame base `BASE` of the way down.
export const FLAME_GEOMETRY = Object.freeze({QUAD_W: 0.9, QUAD_H: 1.75, BASE: 0.9});

/** Quad (output px) for a flame whose base-centre is (bx, by) and whose nominal height is `h` px. Pure (unit-tested). */
export function flameQuad(bx, by, h, frameW, frameH, g = FLAME_GEOMETRY) {
  const w = g.QUAD_W * h, H = g.QUAD_H * h;
  let x = bx - w / 2, y = by - g.BASE * H;
  // clip to the frame, keeping uv geometry consistent by reporting the clipped quad and its uv window
  const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y)), x1 = Math.min(frameW, Math.ceil(x + w)), y1 = Math.min(frameH, Math.ceil(y + H));
  return {x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0), full: {x, y, w, h: H}};
}

export class FlamePass {
  static async create(device, format, shaderUrl = new URL('./flame.wgsl', import.meta.url)) {
    const code = await (await fetch(shaderUrl)).text();
    const module = device.createShaderModule({code});
    const pipe = await device.createRenderPipelineAsync({label: 'palm flame', layout: 'auto', vertex: {module, entryPoint: 'vs'},
      fragment: {module, entryPoint: 'fs', targets: [{format}]}, primitive: {topology: 'triangle-list'}});
    return new FlamePass(device, format, pipe);
  }
  constructor(device, format, pipe) {
    Object.assign(this, {device, format, pipe});
    this.uniform = device.createBuffer({size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
    this.sampler = device.createSampler({magFilter: 'linear', minFilter: 'linear'});
    this.scratch = null; this.bind = null;
    this.opts = {intensity: 1, heat: 1, embers: 24, loopSeconds: 8, seed: 7};
  }
  set(opts) { Object.assign(this.opts, opts); }
  ensureScratch(w, h) {
    if (this.scratch && this.scratch.width >= w && this.scratch.height >= h) return;
    this.scratch?.destroy();
    this.scratch = this.device.createTexture({size: [Math.max(16, w), Math.max(16, h)], format: this.format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
    this.bind = this.device.createBindGroup({layout: this.pipe.getBindGroupLayout(0), entries: [
      {binding: 0, resource: this.sampler}, {binding: 1, resource: this.scratch.createView()}, {binding: 2, resource: {buffer: this.uniform}}]});
  }
  /** Encode onto `target` (needs COPY_SRC | RENDER_ATTACHMENT). place = {bx, by, h} in output px; alpha = open-palm fade. */
  encode(encoder, target, {time, place, alpha = 1, intensity = this.opts.intensity}) {
    if (!place || alpha <= 0) return {drawn: false};
    const q = flameQuad(place.bx, place.by, place.h, target.width, target.height);
    if (q.w < 2 || q.h < 2) return {drawn: false};
    this.ensureScratch(q.w, q.h);
    encoder.copyTextureToTexture({texture: target, origin: [q.x, q.y]}, {texture: this.scratch}, [q.w, q.h]);
    // uv of the clipped quad maps into the scratch's top-left q.w x q.h; express geometry relative to the clipped quad
    const g = FLAME_GEOMETRY, f = q.full;
    const sw = this.scratch.width, sh = this.scratch.height;
    const base = (place.by - q.y) / q.h, hfrac = place.h / q.h, aspect = q.w / place.h;
    const xCentre = (place.bx - q.x) / q.w;      // != 0.5 when clipped at the frame edge
    const u = new ArrayBuffer(80), F = new Float32Array(u), U = new Uint32Array(u);
    F.set([q.x, q.y, q.w, q.h, target.width, target.height, time, this.opts.loopSeconds, intensity, alpha, this.opts.heat], 0);
    U[11] = this.modeOverride ?? 0; U[12] = this.opts.seed >>> 0;
    F.set([this.opts.embers, aspect, base, hfrac, xCentre, q.w / sw, q.h / sh], 13);
    this.device.queue.writeBuffer(this.uniform, 0, u);
    const pass = encoder.beginRenderPass({label: 'palm flame', colorAttachments: [{view: target.createView(), loadOp: 'load', storeOp: 'store'}]});
    pass.setPipeline(this.pipe); pass.setBindGroup(0, this.bind); pass.draw(6); pass.end();
    return {drawn: true, quad: q};
  }
}
