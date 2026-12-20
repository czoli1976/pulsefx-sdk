// Draws the mood cloud and the seasonal particles. Same shape as flame-pass.mjs: pipelines built once, a small
// uniform rewrite per frame, no texture upload. The season pass samples the person mask the compositor already has.
// Particle positions are computed in weather.mjs and uploaded here; this file does not simulate them.
const shaderText = name => fetch(new URL(`./shaders/${name}`, import.meta.url)).then(r => {
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  return r.text();
});

export const SEASON_HEADER_BYTES = 16;
export const PARTICLE_BYTES = 32;
export const PARTICLE_SLOTS = 400;
export const PARTICLE_UNIFORM_BYTES = PARTICLE_BYTES * PARTICLE_SLOTS;
export const CLOUD_UNIFORM_BYTES = 48;
const SEASON_MODE = Object.freeze({snow: 0, 'autumn-leaves': 1, 'cherry-blossom': 2, rain: 3, sparkle: 4, splash: 5, summer: 6});

const blend = {
  color: {srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add'},
  alpha: {srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add'},
};

export class WeatherPass {
  static async create(device, format) {
    const [particleCode, cloudCode] = await Promise.all([shaderText('season.wgsl'), shaderText('mood-cloud.wgsl')]);
    const particles = device.createShaderModule({code: particleCode});
    const cloud = device.createShaderModule({code: cloudCode});
    const vertex = {module: particles, entryPoint: 'vs'};
    const [behind, front, cloudPipe] = await Promise.all([
      device.createRenderPipelineAsync({label: 'weather season', layout: 'auto', vertex, fragment: {module: particles, entryPoint: 'fs_behind', targets: [{format, blend}]}, primitive: {topology: 'triangle-list'}}),
      device.createRenderPipelineAsync({label: 'weather front', layout: 'auto', vertex, fragment: {module: particles, entryPoint: 'fs_front', targets: [{format, blend}]}, primitive: {topology: 'triangle-list'}}),
      device.createRenderPipelineAsync({label: 'weather cloud', layout: 'auto', vertex: {module: cloud, entryPoint: 'vs'}, fragment: {module: cloud, entryPoint: 'fs', targets: [{format, blend}]}, primitive: {topology: 'triangle-list'}}),
    ]);
    return new WeatherPass(device, {behind, front, cloud: cloudPipe});
  }

  constructor(device, pipes) {
    this.device = device;
    this.pipes = pipes;
    // One buffer pair per draw. A shared pair would let the second writeBuffer land before either draw in the same submit.
    this.slots = {
      season: this.slot(pipes.behind, true),
      rain: this.slot(pipes.front, false),
      sparkle: this.slot(pipes.front, false),
      splash: this.slot(pipes.front, false),
    };
    this.cloudUniform = device.createBuffer({size: CLOUD_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
    this.cloudBind = device.createBindGroup({layout: pipes.cloud.getBindGroupLayout(0), entries: [
      {binding: 0, resource: {buffer: this.cloudUniform}},
    ]});
    this.sampler = device.createSampler({magFilter: 'linear', minFilter: 'linear'});
    this.white = device.createTexture({size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
    device.queue.writeTexture({texture: this.white}, new Uint8Array([255, 255, 255, 255]), {bytesPerRow: 4}, [1, 1]);
    this.behindBinds = new WeakMap();
  }

  slot(pipe, masked) {
    const header = this.device.createBuffer({size: SEASON_HEADER_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
    const particles = this.device.createBuffer({size: PARTICLE_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
    const bind = masked ? null : this.device.createBindGroup({layout: pipe.getBindGroupLayout(0), entries: [
      {binding: 0, resource: {buffer: header}}, {binding: 1, resource: {buffer: particles}},
    ]});
    return {header, particles, bind, masked};
  }

  behindBind(mask) {
    const tex = mask ?? this.white;
    let per = this.behindBinds.get(tex);
    if (!per) {
      const slot = this.slots.season;
      per = this.device.createBindGroup({layout: this.pipes.behind.getBindGroupLayout(0), entries: [
        {binding: 0, resource: {buffer: slot.header}}, {binding: 1, resource: {buffer: slot.particles}},
        {binding: 2, resource: this.sampler}, {binding: 3, resource: tex.createView()},
      ]});
      this.behindBinds.set(tex, per);
    }
    return per;
  }

  writeSlot(slot, frameW, frameH, mode, data) {
    const u = new ArrayBuffer(SEASON_HEADER_BYTES);
    const f = new Float32Array(u), n = new Uint32Array(u);
    f[0] = frameW; f[1] = frameH; n[2] = SEASON_MODE[mode] ?? 0; n[3] = 0;
    this.device.queue.writeBuffer(slot.header, 0, u);
    const bytes = new Uint8Array(PARTICLE_UNIFORM_BYTES);
    bytes.set(new Uint8Array(data.buffer, data.byteOffset, Math.min(data.byteLength, PARTICLE_UNIFORM_BYTES)));
    this.device.queue.writeBuffer(slot.particles, 0, bytes);
  }

  /** Season particles. Without a mask nothing is drawn: an empty mask would paint over the person. */
  encodeSeason(encoder, target, mask, data, count, mode) {
    if (!mask || !(count > 0)) return {drawn: false, count: 0, mask: Boolean(mask)};
    this.writeSlot(this.slots.season, target.width, target.height, mode, data);
    const pass = encoder.beginRenderPass({label: 'weather season', colorAttachments: [{view: target.createView(), loadOp: 'load', storeOp: 'store'}]});
    pass.setPipeline(this.pipes.behind); pass.setBindGroup(0, this.behindBind(mask)); pass.draw(6, count); pass.end();
    return {drawn: true, count, mask: true, mode};
  }

  encodeFront(encoder, target, data, count, mode) {
    if (!(count > 0)) return {drawn: false, count: 0};
    const slot = mode === 'sparkle' ? this.slots.sparkle : mode === 'splash' ? this.slots.splash : this.slots.rain;
    this.writeSlot(slot, target.width, target.height, mode, data);
    const pass = encoder.beginRenderPass({label: 'weather front', colorAttachments: [{view: target.createView(), loadOp: 'load', storeOp: 'store'}]});
    pass.setPipeline(this.pipes.front); pass.setBindGroup(0, slot.bind); pass.draw(6, count); pass.end();
    return {drawn: true, count, mode};
  }

  encodeCloud(encoder, target, place, moodValue = 0, alpha = 1, time = 0, flash = 0) {
    if (!place || !(alpha > 0)) return {drawn: false};
    const moodN = typeof moodValue === 'number' ? moodValue : moodValue === 'rain' ? 1 : moodValue === 'rainbow' ? 2 : 0;
    const u = new ArrayBuffer(CLOUD_UNIFORM_BYTES);
    const f = new Float32Array(u);
    // Taller quad, shifted down, so a thunder bolt has room under the cloud. The shader maps back to the cloud.
    const halfH = place.halfH * 1.75;
    const cy = place.cy + place.halfH * 0.75;
    f.set([place.cx, cy, place.halfW, halfH, place.cos, place.sin, target.width, target.height, moodN, time, alpha, flash]);
    this.device.queue.writeBuffer(this.cloudUniform, 0, u);
    const pass = encoder.beginRenderPass({label: 'weather cloud', colorAttachments: [{view: target.createView(), loadOp: 'load', storeOp: 'store'}]});
    pass.setPipeline(this.pipes.cloud); pass.setBindGroup(0, this.cloudBind); pass.draw(6); pass.end();
    return {drawn: true, mood: moodN};
  }
}
