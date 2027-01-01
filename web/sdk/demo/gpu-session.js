// WebGL2 and WebGPU sessions. Pipelines and textures are created in start().
// draw() only binds, uploads into those textures, and submits one encoding.
import {createResourcePool, createVideoUploadGate, planGpuFrame, pooledBlurScale} from '../pulsefx-compositor/gpu-plan.mjs';
import {blurPlan} from '../pulsefx-compositor/blur-plan.mjs';

const VERT = await fetch('/pulsefx-compositor/glsl/mask-mix.vert.glsl').then(r => r.text());
const MIX = await fetch('/pulsefx-compositor/glsl/mask-mix.frag.glsl').then(r => r.text());
const FADE = await fetch('/pulsefx-compositor/glsl/crossfade.frag.glsl').then(r => r.text());
const BLUR = await fetch('/pulsefx-compositor/glsl/blur.frag.glsl').then(r => r.text());
const MIX_WGSL = await fetch('/pulsefx-compositor/shaders/mask-mix.wgsl').then(r => r.text());
const FADE_WGSL = await fetch('/pulsefx-compositor/shaders/crossfade.wgsl').then(r => r.text());
const BLUR_WGSL = await fetch('/pulsefx-compositor/shaders/blur.wgsl').then(r => r.text());

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
  return shader;
}

function program(gl, fragment) {
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, fragment));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  return prog;
}

function texture(gl, w, h) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  return tex;
}

function target(gl, w, h) {
  const tex = texture(gl, w, h);
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return {tex, fb, w, h};
}

const PRESENT = `#version 300 es
precision highp float;
uniform sampler2D cameraTex;
in vec2 uv;
out vec4 outColor;
void main() { outColor = vec4(texture(cameraTex, uv).rgb, 1.0); }`;

export function createWebGL2Session(canvas, width, height) {
  const gl = canvas.getContext('webgl2', {antialias: false, preserveDrawingBuffer: true});
  if (!gl) return null;
  const pool = createResourcePool(width, height);
  let allocations = 0;
  const track = (fn) => { allocations += 1; return fn(); };
  const programs = {
    mix: track(() => program(gl, MIX)),
    fade: track(() => program(gl, FADE)),
    blur: track(() => program(gl, BLUR)),
    present: track(() => program(gl, PRESENT)),
  };
  const tex = {
    camera: track(() => texture(gl, width, height)),
    mask: track(() => texture(gl, 160, 160)),
    image: track(() => texture(gl, width, height)),
    video: track(() => texture(gl, pool.textures.video[0], pool.textures.video[1])),
    blur: {},
    compositeA: track(() => target(gl, width, height)),
    compositeB: track(() => target(gl, width, height)),
  };
  for (const scale of [4, 5, 6, 7, 8]) {
    const [w, h] = pool.textures[`blur${scale}`];
    tex.blur[scale] = track(() => target(gl, w, h));
  }
  const frozenAllocations = allocations;
  const videoGate = createVideoUploadGate();
  let videoStorage = false;
  const api = {
    kind: 'webgl2',
    pool,
    get allocations() { return allocations; },
    uploadCamera(source) {
      gl.bindTexture(gl.TEXTURE_2D, tex.camera);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
    },
    uploadMask(data, w, h) {
      const rgba = new Uint8Array(w * h * 4);
      for (let i = 0; i < data.length; i++) rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = data[i];
      gl.bindTexture(gl.TEXTURE_2D, tex.mask);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    },
    uploadImage(source) {
      gl.bindTexture(gl.TEXTURE_2D, tex.image);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
    },
    uploadVideo(source, presentedFrames) {
      return videoGate.upload(presentedFrames, () => {
        gl.bindTexture(gl.TEXTURE_2D, tex.video);
        if (!videoStorage) {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
          videoStorage = true;
        } else {
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
        }
      });
    },
    draw(decision) {
      if (allocations !== frozenAllocations) throw new Error('GPU allocation changed before draw');
      const plan = planGpuFrame(decision);
      const before = allocations;
      for (const pass of plan.passes) encode(gl, programs, tex, pass, decision);
      if (plan.passes.length) gl.flush();
      if (allocations !== before) throw new Error('allocation on the frame path');
      return plan;
    },
  };
  return api;
}

function encode(gl, programs, tex, pass, decision) {
  if (pass.name === 'present') {
    presentTex(gl, programs.present, tex.camera, null);
    return;
  }
  if (pass.name === 'cover') {
    const blurred = blurOf(gl, programs, tex, {background: 'blur', strength: 48});
    presentTex(gl, programs.present, blurred, null);
    return;
  }
  if (pass.name === 'crossfade') {
    blitFade(gl, programs.fade, tex.compositeA.tex, tex.compositeB.tex, pass.weight, null);
    return;
  }
  const config = pass.config || decision.config;
  const fb = pass.target === 'compositeA' ? tex.compositeA.fb : pass.target === 'compositeB' ? tex.compositeB.fb : null;
  const bg = blurOf(gl, programs, tex, config);
  blit(gl, programs.mix, tex.camera, tex.mask, bg.tex, bg.mode, bg.colour, fb);
}

function blurOf(gl, programs, tex, config) {
  if (!config || config.background === 'color') return {tex: tex.image, mode: 0, colour: [0.42, 0.61, 0.94, 1]};
  if (config.background === 'image') return {tex: tex.image, mode: 1, colour: [0, 0, 0, 1]};
  if (config.background === 'video') return {tex: tex.video, mode: 1, colour: [0, 0, 0, 1]};
  const plan = blurPlan(config.strength ?? 48);
  const scale = pooledBlurScale(plan.scale);
  const dest = tex.blur[scale];
  gl.bindFramebuffer(gl.FRAMEBUFFER, dest.fb);
  gl.viewport(0, 0, dest.w, dest.h);
  gl.useProgram(programs.blur);
  bind(gl, programs.blur, 'source', tex.camera, 0);
  gl.uniform2f(gl.getUniformLocation(programs.blur, 'step'), 1 / dest.w, 1 / dest.h);
  gl.uniform1f(gl.getUniformLocation(programs.blur, 'sigma'), plan.sigma);
  gl.uniform1f(gl.getUniformLocation(programs.blur, 'radius'), plan.radius);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return {tex: dest.tex, mode: 1, colour: [0, 0, 0, 1]};
}

function presentTex(gl, prog, tex, framebuffer) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
  gl.useProgram(prog);
  bind(gl, prog, 'cameraTex', tex, 0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

function blit(gl, prog, camera, mask, bg, mode, colour, framebuffer) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  const w = framebuffer ? gl.drawingBufferWidth : gl.drawingBufferWidth;
  gl.viewport(0, 0, w, gl.drawingBufferHeight);
  gl.useProgram(prog);
  bind(gl, prog, 'cameraTex', camera, 0);
  bind(gl, prog, 'maskTex', mask, 1);
  bind(gl, prog, 'bgTex', bg, 2);
  gl.uniform4fv(gl.getUniformLocation(prog, 'colour'), colour);
  gl.uniform1i(gl.getUniformLocation(prog, 'mode'), mode);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

function blitFade(gl, prog, older, newer, weight, framebuffer) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
  gl.useProgram(prog);
  bind(gl, prog, 'older', older, 0);
  bind(gl, prog, 'newer', newer, 1);
  gl.uniform1f(gl.getUniformLocation(prog, 'weight'), weight);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

function bind(gl, prog, name, tex, unit) {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.uniform1i(gl.getUniformLocation(prog, name), unit);
}

export async function createWebGPUSession(canvas, width, height) {
  if (!navigator.gpu) return null;
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) return null;
  const device = await adapter.requestDevice();
  const format = navigator.gpu.getPreferredCanvasFormat();
  const context = canvas.getContext('webgpu');
  if (!context) return null;
  context.configure({device, format, alphaMode: 'opaque'});
  const pool = createResourcePool(width, height);
  let allocations = 0;
  const make = (w, h, extra = 0) => {
    allocations += 1;
    return device.createTexture({
      size: [w, h],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT | extra,
    });
  };
  const tex = {
    camera: make(width, height),
    mask: make(160, 160),
    image: make(width, height),
    video: make(pool.textures.video[0], pool.textures.video[1]),
    compositeA: make(width, height),
    compositeB: make(width, height),
    blur: {},
  };
  for (const scale of [4, 5, 6, 7, 8]) tex.blur[scale] = make(...pool.textures[`blur${scale}`]);
  const frozen = allocations;
  const sampler = device.createSampler({magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge'});
  const mixPipe = await pipe(device, MIX_WGSL, 'rgba8unorm');
  const fadePipe = await pipe(device, FADE_WGSL, 'rgba8unorm');
  const blurPipe = await pipe(device, BLUR_WGSL, 'rgba8unorm');
  const videoGate = createVideoUploadGate();
  const mixParams = device.createBuffer({size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
  const fadeParams = device.createBuffer({size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
  const blurParams = device.createBuffer({size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
  return {
    kind: 'webgpu',
    pool,
    get allocations() { return allocations; },
    uploadCamera(source) {
      device.queue.copyExternalImageToTexture({source}, {texture: tex.camera}, [width, height]);
    },
    uploadMask(data, w, h) {
      const rgba = new Uint8Array(w * h * 4);
      for (let i = 0; i < data.length; i++) rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = data[i];
      device.queue.writeTexture({texture: tex.mask}, rgba, {bytesPerRow: w * 4}, [w, h]);
    },
    uploadImage(source) {
      device.queue.copyExternalImageToTexture({source}, {texture: tex.image}, [width, height]);
    },
    uploadVideo(source, presentedFrames) {
      return videoGate.upload(presentedFrames, () => {
        const vw = source.videoWidth || source.displayWidth || pool.textures.video[0];
        const vh = source.videoHeight || source.displayHeight || pool.textures.video[1];
        device.queue.copyExternalImageToTexture(
          {source},
          {texture: tex.video},
          [Math.min(vw, pool.textures.video[0]), Math.min(vh, pool.textures.video[1])],
        );
      });
    },
    draw(decision) {
      if (allocations !== frozen) throw new Error('GPU allocation changed before draw');
      const plan = planGpuFrame(decision);
      const encoder = device.createCommandEncoder({label: 'fx-composite'});
      for (const pass of plan.passes) {
        encodeGPU(device, encoder, {mixPipe, fadePipe, blurPipe, sampler, tex, mixParams, fadeParams, blurParams, format, context}, pass, decision);
      }
      if (plan.submit) device.queue.submit([encoder.finish()]);
      if (allocations !== frozen) throw new Error('allocation on the frame path');
      return plan;
    },
  };
}

async function pipe(device, code, format) {
  const module = device.createShaderModule({code});
  return device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: {module, entryPoint: 'vs'},
    fragment: {module, entryPoint: 'fs', targets: [{format}]},
    primitive: {topology: 'triangle-list'},
  });
}

function encodeGPU(device, encoder, gpu, pass, decision) {
  const viewOf = (name) => {
    if (name === 'canvas') return gpu.context.getCurrentTexture().createView();
    if (name === 'compositeA') return gpu.tex.compositeA.createView();
    if (name === 'compositeB') return gpu.tex.compositeB.createView();
    return gpu.context.getCurrentTexture().createView();
  };
  if (pass.name === 'crossfade') {
    device.queue.writeBuffer(gpu.fadeParams, 0, new Float32Array([pass.weight, 0, 0, 0]));
    const group = device.createBindGroup({
      layout: gpu.fadePipe.getBindGroupLayout(0),
      entries: [
        {binding: 0, resource: gpu.sampler},
        {binding: 1, resource: gpu.tex.compositeA.createView()},
        {binding: 2, resource: gpu.tex.compositeB.createView()},
        {binding: 3, resource: {buffer: gpu.fadeParams}},
      ],
    });
    const render = encoder.beginRenderPass({colorAttachments: [{view: gpu.context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store'}]});
    render.setPipeline(gpu.fadePipe);
    render.setBindGroup(0, group);
    render.draw(3);
    render.end();
    return;
  }
  const config = pass.config || decision.config || {background: 'blur', strength: 48};
  const mode = config.background === 'color' ? 0 : 1;
  const colour = config.background === 'color' ? [0.42, 0.61, 0.94, 1] : [0, 0, 0, 1];
  device.queue.writeBuffer(gpu.mixParams, 0, new Float32Array([...colour]));
  device.queue.writeBuffer(gpu.mixParams, 16, new Uint32Array([mode, 0, 0, 0]));
  let bg = gpu.tex.image;
  if (config.background === 'video') bg = gpu.tex.video;
  else if (config.background === 'blur' || !config.background) {
    const plan = blurPlan(config.strength ?? 48);
    const scale = pooledBlurScale(plan.scale);
    bg = gpu.tex.blur[scale];
    device.queue.writeBuffer(gpu.blurParams, 0, new Float32Array([1 / bg.width, 1 / bg.height, plan.sigma, plan.radius]));
    const blurGroup = device.createBindGroup({
      layout: gpu.blurPipe.getBindGroupLayout(0),
      entries: [
        {binding: 0, resource: gpu.sampler},
        {binding: 1, resource: gpu.tex.camera.createView()},
        {binding: 2, resource: {buffer: gpu.blurParams}},
      ],
    });
    const blurPass = encoder.beginRenderPass({colorAttachments: [{view: bg.createView(), loadOp: 'clear', storeOp: 'store'}]});
    blurPass.setPipeline(gpu.blurPipe);
    blurPass.setBindGroup(0, blurGroup);
    blurPass.draw(3);
    blurPass.end();
  }
  const group = device.createBindGroup({
    layout: gpu.mixPipe.getBindGroupLayout(0),
    entries: [
      {binding: 0, resource: gpu.sampler},
      {binding: 1, resource: gpu.tex.camera.createView()},
      {binding: 2, resource: gpu.tex.mask.createView()},
      {binding: 3, resource: bg.createView()},
      {binding: 4, resource: {buffer: gpu.mixParams}},
    ],
  });
  const render = encoder.beginRenderPass({colorAttachments: [{view: viewOf(pass.target || 'canvas'), loadOp: 'clear', storeOp: 'store'}]});
  render.setPipeline(gpu.mixPipe);
  render.setBindGroup(0, group);
  render.draw(3);
  render.end();
}
