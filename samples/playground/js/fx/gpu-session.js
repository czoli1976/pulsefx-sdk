// WebGL2 and WebGPU sessions. Pipelines and textures are created in start().
// draw() only binds, uploads into those textures, and submits one encoding.
import {createResourcePool, createVideoUploadGate, planGpuFrame, pooledBlurScale} from '/pulsefx-compositor/gpu-plan.mjs';
import {blurPlan} from '/pulsefx-compositor/blur-plan.mjs';
// PROTOTYPE PATCH of fx-sdk main demo/gpu-session.js (bdb8cf8). See PATCHES.md. Page-side, not SDK.
// Ports of PixelLab's compositor.js (vendor/pixellab/compositor.js) to GLSL ES 3.00:
//   COMPOSITE.refinedAlpha, DOWNSAMPLE, separableBlur ping-pong. Orientation fix for FBO passes.

const VERT = await fetch('/pulsefx-compositor/glsl/mask-mix.vert.glsl').then(r => r.text());
const MIX = await fetch('/pulsefx-compositor/glsl/mask-mix.frag.glsl').then(r => r.text());
const FADE = await fetch('/pulsefx-compositor/glsl/crossfade.frag.glsl').then(r => r.text());
// PATCH 1 (orientation): main's session uses one vertex shader that flips V for every pass. A pass that renders
// into a framebuffer texture must not flip again, or sampling that texture later shows it upside down
// (crossfade) / flips the blurred background. WebGPU has no such mismatch (PixelLab compositor.js FULLSCREEN).
const VERT_FBO = VERT.replace('1.0 - xy.y', 'xy.y');
if (VERT_FBO === VERT) throw new Error('mask-mix.vert.glsl changed; PATCH 1 needs review');
// PATCH 2 (PixelLab DOWNSAMPLE): average the source pixels covered by one reduced pixel (<= 9 taps per axis).
const DOWN = `#version 300 es
precision highp float;
uniform sampler2D source;
uniform vec2 window;
in vec2 uv;
out vec4 outColor;
void main() {
  vec2 srcSize = vec2(textureSize(source, 0));
  vec2 start = uv * srcSize - window * 0.5;
  vec3 sum = vec3(0.0);
  float total = 0.0;
  for (int y = 0; y < 9; y++) {
    if (float(y) + 0.5 >= window.y) continue;
    for (int x = 0; x < 9; x++) {
      if (float(x) + 0.5 >= window.x) continue;
      sum += textureLod(source, (start + vec2(float(x), float(y)) + 0.5) / srcSize, 0.0).rgb;
      total += 1.0;
    }
  }
  outColor = vec4(sum / max(total, 1e-6), 1.0);
}`;
// PATCH 3 (PixelLab COMPOSITE.refinedAlpha): 5x5 mask-texel taps weighted by distance and by how close the camera
// colour is to the centre colour, so the matte edge follows the image, not the low-res mask grid. Soft average.
const MIX_REFINE = `#version 300 es
precision highp float;
uniform sampler2D cameraTex;
uniform sampler2D maskTex;
uniform sampler2D bgTex;
uniform vec4 colour;
uniform int mode;
uniform int refine;
uniform vec2 maskTexel;
in vec2 uv;
out vec4 outColor;
float refinedAlpha(vec2 uv, vec3 centre) {
  float sum = 0.0;
  float total = 0.0;
  for (int y = -2; y <= 2; y++) {
    for (int x = -2; x <= 2; x++) {
      vec2 offset = vec2(float(x), float(y));
      vec2 p = uv + offset * maskTexel;
      vec3 d = texture(cameraTex, p).rgb - centre;
      float w = exp(-dot(offset, offset) / 4.5 - dot(d, d) / 0.02);
      sum += w * texture(maskTex, p).r;
      total += w;
    }
  }
  return sum / total;
}
void main() {
  vec3 cam = texture(cameraTex, uv).rgb;
  float m = refine != 0 ? refinedAlpha(uv, cam) : texture(maskTex, uv).r;
  vec3 bg = mode == 0 ? colour.rgb : texture(bgTex, uv).rgb;
  outColor = vec4(mix(bg, cam, m), 1.0);
}`;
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

function program(gl, fragment, vert = VERT) {
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, vert));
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

export function createWebGL2Session(canvas, width, height, {maskW = 160, maskH = 160} = {}) {
  const gl = canvas.getContext('webgl2', {antialias: false, preserveDrawingBuffer: true});
  if (!gl) return null;
  const pool = createResourcePool(width, height);
  let allocations = 0;
  const track = (fn) => { allocations += 1; return fn(); };
  const programs = {
    mix: track(() => program(gl, MIX_REFINE)),
    mixFbo: track(() => program(gl, MIX_REFINE, VERT_FBO)),
    downFbo: track(() => program(gl, DOWN, VERT_FBO)),
    blurFbo: track(() => program(gl, BLUR, VERT_FBO)),
    fade: track(() => program(gl, FADE)),
    blur: track(() => program(gl, BLUR)),
    present: track(() => program(gl, PRESENT)),
  };
  const tex = {
    camera: track(() => texture(gl, width, height)),
    mask: track(() => texture(gl, maskW, maskH)),
    image: track(() => texture(gl, width, height)),
    video: track(() => texture(gl, pool.textures.video[0], pool.textures.video[1])),
    blur: {},
    blur2: {},
    size: [width, height],
    compositeA: track(() => target(gl, width, height)),
    compositeB: track(() => target(gl, width, height)),
  };
  for (const scale of [4, 5, 6, 7, 8]) {
    const [w, h] = pool.textures[`blur${scale}`];
    tex.blur[scale] = track(() => target(gl, w, h));
    tex.blur2[scale] = track(() => target(gl, w, h));
  }
  programs.refine = 1; programs.maskTexel = [1 / maskW, 1 / maskH];
  const frozenAllocations = allocations;
  const videoGate = createVideoUploadGate();
  let videoStorage = false;
  const api = {
    kind: 'webgl2',
    setRefine(on) { programs.refine = on ? 1 : 0; },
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
  blit(gl, fb ? programs.mixFbo : programs.mix, tex.camera, tex.mask, bg.tex, bg.mode, bg.colour, fb, programs);
}

function blurOf(gl, programs, tex, config) {
  if (!config || config.background === 'color') return {tex: tex.image, mode: 0, colour: [0.42, 0.61, 0.94, 1]};
  if (config.background === 'image') return {tex: tex.image, mode: 1, colour: [0, 0, 0, 1]};
  if (config.background === 'video') return {tex: tex.video, mode: 1, colour: [0, 0, 0, 1]};
  const plan = blurPlan(config.strength ?? 48);          // main's mapping; endpoints equal PixelLab LOW (4x, r10, s5) / HIGH (8x, r12, s6)
  const scale = pooledBlurScale(plan.scale);
  const a = tex.blur[scale], b = tex.blur2[scale];
  if (/^(localhost|127\.0\.0\.1|\[?::1\]?)$/.test(globalThis.location?.hostname || '')) {
    globalThis.__fxBlurLast = {requested: config.strength, outputSigma: plan.outputSigma, reducedSigma: plan.sigma, radius: plan.radius, plannedScale: plan.scale, pooledScale: scale, targetW: a.w, targetH: a.h};
  }
  const run = (prog, dest, bindings, setup) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, dest.fb);
    gl.viewport(0, 0, dest.w, dest.h);
    gl.useProgram(prog);
    bindings.forEach(([name, t], i) => bind(gl, prog, name, t, i));
    setup(prog);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  // PixelLab order: shrink fills the first target, horizontal pass the second, vertical pass the first again.
  run(programs.downFbo, a, [['source', tex.camera]], p => gl.uniform2f(gl.getUniformLocation(p, 'window'), tex.size[0] / a.w, tex.size[1] / a.h));
  const blurU = (sx, sy) => p => { gl.uniform2f(gl.getUniformLocation(p, 'step'), sx, sy); gl.uniform1f(gl.getUniformLocation(p, 'sigma'), plan.sigma); gl.uniform1f(gl.getUniformLocation(p, 'radius'), plan.radius); };
  run(programs.blurFbo, b, [['source', a.tex]], blurU(1 / a.w, 0));
  run(programs.blurFbo, a, [['source', b.tex]], blurU(0, 1 / a.h));
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return {tex: a.tex, mode: 1, colour: [0, 0, 0, 1]};
}

function presentTex(gl, prog, tex, framebuffer) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
  gl.useProgram(prog);
  bind(gl, prog, 'cameraTex', tex, 0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

function blit(gl, prog, camera, mask, bg, mode, colour, framebuffer, programs) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  const w = framebuffer ? gl.drawingBufferWidth : gl.drawingBufferWidth;
  gl.viewport(0, 0, w, gl.drawingBufferHeight);
  gl.useProgram(prog);
  bind(gl, prog, 'cameraTex', camera, 0);
  bind(gl, prog, 'maskTex', mask, 1);
  bind(gl, prog, 'bgTex', bg, 2);
  gl.uniform4fv(gl.getUniformLocation(prog, 'colour'), colour);
  gl.uniform1i(gl.getUniformLocation(prog, 'mode'), mode);
  gl.uniform1i(gl.getUniformLocation(prog, 'refine'), programs.refine);
  gl.uniform2f(gl.getUniformLocation(prog, 'maskTexel'), programs.maskTexel[0], programs.maskTexel[1]);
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

export async function createWebGPUSession(canvas, width, height, {maskW = 160, maskH = 160} = {}) {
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
    mask: make(maskW, maskH),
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
