import {createPresenter} from '../pulsefx-compositor/present.mjs';
import {blurPlan, BLUR_SIGMA_RANGE} from '../pulsefx-compositor/blur-plan.mjs';
import {BackgroundSource} from '../pulsefx-core/background-source.js';
import {compositeFrame} from './draw.js';
import {createWebGL2Session, createWebGPUSession} from './gpu-session.js';
import {createBackendPicker, browserProbe} from '../pulsefx-core/backend-picker.mjs';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const canvas = $('out');
const camera = $('camera');
const loop = $('loop');
let ctx = null;
let gl = null;
let gpu = null;
const sample = document.createElement('canvas');
sample.width = 160;
sample.height = 160;
const sampleCtx = sample.getContext('2d', {willReadFrequently: true});
const presenter = createPresenter({
  privacy: {cover: 'blur'},
  config: {background: 'blur', strength: 48, passes: {}},
});
presenter.setReadiness({pipelines: true});

let masks = null;
let maskW = 160;
let maskH = 160;
let frameCount = 72;
let fps = 12;
let imageBg = null;
let videoPixels = null;
let frozen = null;
let backendName = 'cpu';
let session = null;
let imageUploaded = false;
let videoPresented = 0;

const backgrounds = new BackgroundSource({
  createVideo: () => loop,
  requestFrame: (video, cb) => video.requestVideoFrameCallback ? video.requestVideoFrameCallback(cb) : 0,
  sink(event) {
    if (event.kind === 'video-frame') videoPixels = grab(loop);
    presenter.setReadiness({source: true});
  },
});

async function loadAssets() {
  const manifest = await (await fetch('/public/fixtures/manifest.json')).json();
  frameCount = manifest.frameCount;
  fps = manifest.fps;
  maskW = manifest.maskWidth;
  maskH = manifest.maskHeight;
  masks = new Uint8Array(await (await fetch('/public/fixtures/masks.bin')).arrayBuffer());
  const img = new Image();
  img.src = '/public/backgrounds/beach.jpg';
  await img.decode();
  imageBg = grab(img);
  const full = document.createElement('canvas');
  full.width = 480;
  full.height = 480;
  full.getContext('2d').drawImage(img, 0, 0, 480, 480);
  window.__image = full;
  presenter.setReadiness({source: true});
}

function grab(source) {
  sampleCtx.drawImage(source, 0, 0, 160, 160);
  return sampleCtx.getImageData(0, 0, 160, 160);
}

function maskFor(time) {
  if (!masks) return null;
  const index = Math.min(frameCount - 1, Math.max(0, Math.floor(time * fps)));
  const start = index * maskW * maskH;
  return masks.subarray(start, start + maskW * maskH);
}

const picker = createBackendPicker(browserProbe(), {
  onEvent(name) { window.__backendEvent = name; },
});

async function chooseBackend(choice) {
  const compositor = choice === 'gpu' || choice === 'auto' ? 'auto' : choice;
  const chosen = await picker.select({
    inference: {backend: 'auto'},
    compositor: {backend: compositor},
  });
  return chosen.compositor.resolved === 'webgpu' ? 'webgpu' : chosen.compositor.resolved;
}

let shownBackground = '';
function applyConfig() {
  const background = $('background').value;
  const strength = Number($('strength').value);
  $('sigma').textContent = String(strength);
  presenter.requestConfig({
    background,
    strength,
    passes: {grade: $('grade').checked},
  });
  presenter.markPendingReady();
  presenter.setReadiness({source: true});
  if (background === shownBackground) return;
  shownBackground = background;
  if (background === 'video') {
    loop.play().catch(() => {});
    backgrounds.setSource({video: loop, loop: true, muted: true, sync: 'realtime'});
  } else {
    backgrounds.stop();
  }
}

function paint(decision, pixels) {
  const image = new ImageData(pixels, 160, 160);
  if (backendName === 'webgl2') return paintGL(image);
  if (backendName === 'webgpu') return paintGPU(image);
  if (!ctx) ctx = canvas.getContext('2d', {willReadFrequently: true});
  ctx.imageSmoothingEnabled = false;
  const hold = document.createElement('canvas');
  hold.width = 160;
  hold.height = 160;
  hold.getContext('2d').putImageData(image, 0, 0);
  ctx.drawImage(hold, 0, 0, 480, 480);
  return 'cpu';
}

function paintGL(image) {
  if (!gl) {
    gl = canvas.getContext('webgl2', {antialias: false});
    if (!gl) return 'webgl2-unavailable';
    const vs = gl.createShader(gl.VERTEX_SHADER);
    gl.shaderSource(vs, `#version 300 es
      void main(){vec2 p=vec2((gl_VertexID<<1)&2, gl_VertexID&2); gl_Position=vec4(p*2.-1.,0,1.);}`);
    const fs = gl.createShader(gl.FRAGMENT_SHADER);
    gl.shaderSource(fs, `#version 300 es
      precision mediump float; uniform sampler2D t; out vec4 o;
      void main(){o=texture(t, vec2(gl_FragCoord.x/480., 1.-gl_FragCoord.y/480.));}`);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog); gl.useProgram(prog);
    gl._tex = gl.createTexture();
  }
  gl.bindTexture(gl.TEXTURE_2D, gl._tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, imageDataCanvas(image));
  gl.viewport(0, 0, 480, 480);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  return 'webgl2';
}

function imageDataCanvas(image) {
  const c = document.createElement('canvas');
  c.width = 160; c.height = 160;
  c.getContext('2d').putImageData(image, 0, 0);
  return c;
}

async function paintGPU(image) {
  if (!navigator.gpu) return 'webgpu-unavailable';
  if (!gpu) {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return 'webgpu-unavailable';
    const device = await adapter.requestDevice();
    const format = navigator.gpu.getPreferredCanvasFormat();
    const context = canvas.getContext('webgpu');
    context.configure({device, format, alphaMode: 'opaque'});
    gpu = {device, context, format};
  }
  const blob = imageDataCanvas(image);
  const tex = gpu.device.createTexture({size: [160, 160], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT});
  gpu.device.queue.copyExternalImageToTexture({source: blob}, {texture: tex}, [160, 160]);
  return 'webgpu';
}

function sourceFrame() {
  if (camera.readyState >= 2 && camera.videoWidth > 0) return camera;
  return window.__still || null;
}

function tick() {
  const source = sourceFrame();
  if (!source) {
    if (!params.get('shot')) requestAnimationFrame(tick);
    return;
  }
  const mask = maskFor(camera.currentTime || 0);
  if (mask) presenter.setReadiness({mask: true});
  const cameraPx = grab(source);
  if ($('background').value === 'video' && !videoPixels) videoPixels = grab(loop);
  if ($('fail').checked) presenter.failClosed();
  else presenter.recover();
  const decision = presenter.present({
    id: Math.round((camera.currentTime || 0) * fps),
    timeMs: performance.now(),
    maskId: mask ? 1 : 0,
  });
  if (session && mask) {
    session.uploadCamera(source);
    session.uploadMask(mask, maskW, maskH);
    if (!imageUploaded && window.__image) {
      session.uploadImage(window.__image);
      imageUploaded = true;
    }
    if ($('background').value === 'video') {
      videoPresented = Math.round((loop.currentTime || 0) * 12);
      session.uploadVideo(loop, videoPresented);
    }
    const plan = session.draw(decision);
    $('live').textContent = `${session.kind} · ${plan.passes.map(pass => pass.name).join('+') || 'idle'}`;
    writeStats(decision, plan);
    if (params.get('shot')) document.body.dataset.ready = '1';
    else requestAnimationFrame(tick);
    return;
  }
  const pixels = compositeFrame({
    camera: cameraPx,
    background: {image: imageBg, video: videoPixels},
    mask,
    decision: decision.kind === 'cover' && decision.cover === 'freeze' ? {...decision, frozen} : decision,
  });
  if (decision.kind === 'composite' || decision.kind === 'crossfade') frozen = pixels;
  const used = paint(decision, pixels);
  $('live').textContent = used;
  writeStats(decision, null);
  if (params.get('shot')) document.body.dataset.ready = '1';
  else requestAnimationFrame(tick);
}

function writeStats(decision, plan) {
  const blur = blurPlan(Number($('strength').value));
  const stats = presenter.stats;
  $('stats').textContent = [
    `backend ${backendName}${plan ? ` · ${plan.passes.length} passes / 1 submit` : ''}`,
    `kind ${decision.kind}${decision.kind === 'crossfade' ? ` w ${decision.weight.toFixed(2)}` : ''}`,
    `sigma ${blur.outputSigma} · shrink ${blur.scale.toFixed(2)}× · radius ${blur.radius}`,
    `range ${BLUR_SIGMA_RANGE.min}–${BLUR_SIGMA_RANGE.max}`,
    `rawFramesPresented ${stats.rawFramesPresented}`,
    `switchGapFrames ${stats.switchGapFrames}`,
    `outputs ${stats.outputs} · effects ${$('effects').checked}`,
    plan ? `gpu passes ${plan.passes.map(pass => pass.name).join(' ')}` : 'cpu composite',
  ].join('\n');
}

async function readControls() {
  try {
    backendName = await chooseBackend($('backend').value);
  } catch (error) {
    $('stats').textContent = error.message;
    return;
  }
  presenter.setEffectsEnabled($('effects').checked);
  applyConfig();
}

$('background').addEventListener('change', readControls);
$('effects').addEventListener('change', readControls);
$('grade').addEventListener('change', readControls);
$('fail').addEventListener('change', readControls);
$('strength').addEventListener('input', readControls);
$('backend').addEventListener('change', () => {
  const next = new URL(location.href);
  next.searchParams.set('backend', $('backend').value);
  location.assign(next);
});
$('shot').onclick = () => { camera.pause(); };
if (params.get('backend')) $('backend').value = params.get('backend');
if (params.get('bg')) $('background').value = params.get('bg');
if (params.get('effects') === '0') $('effects').checked = false;
if (params.get('sigma')) $('strength').value = params.get('sigma');

$('stats').textContent = 'Starting…';
loadAssets().then(async () => {
  await readControls();
  if (backendName === 'webgpu') session = await createWebGPUSession(canvas, 480, 480);
  if (!session && backendName !== 'cpu') session = createWebGL2Session(canvas, 480, 480);
  if (session) backendName = session.kind;
  const still = new Image();
  still.src = '/public/fixtures/still.jpg';
  try { await still.decode(); window.__still = still; } catch {}
  tick();
  try {
    await camera.play();
    if (params.get('frame')) {
      camera.currentTime = Number(params.get('frame')) / fps;
      await new Promise(resolve => camera.addEventListener('seeked', resolve, {once: true}));
    }
  } catch (error) {
    $('stats').textContent = error.message;
  }
  tick();
});
