// WebGL2 compositor with the same public surface as the WebGPU Compositor.
// Tract still produces the mask on WebGPU; the worker reads that mask back and
// uploads it here. Shaders are GLSL ports of the live WGSL passes, including
// hold, motion warp, bilateral refine, blur, and the logo overlay.
import {presentationKey, ringSlot, shownPicture} from '../pulsefx-compositor/pairing.mjs';
import {BLEND_KEEP, CURVE_BIAS, CURVE_END, CURVE_START} from '../pulsefx-compositor/mask-hold.mjs';
import {BLENDS, MAX_SIDE, OVERLAY_DEFAULTS, normaliseOverlay, overlayRect} from '../pulsefx-compositor/overlay.mjs';
import {MotionWarpGL} from './motion-webgl2.js';

const VERT = `#version 300 es
out vec2 uv;
void main() {
  vec2 xy = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(xy * 2.0 - 1.0, 0.0, 1.0);
  uv = vec2(xy.x, 1.0 - xy.y);
}`;

const OVERLAY_VERT = `#version 300 es
uniform vec4 rect;
uniform vec2 frame;
out vec2 uv;
void main() {
  vec2 corners[6] = vec2[6](vec2(0.0, 0.0), vec2(1.0, 0.0), vec2(0.0, 1.0), vec2(0.0, 1.0), vec2(1.0, 0.0), vec2(1.0, 1.0));
  vec2 c = corners[gl_VertexID];
  vec2 px = rect.xy + c * rect.zw;
  vec2 ndc = px / frame * 2.0 - 1.0;
  gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);
  uv = c;
}`;

function blurFrag(radius, sigma) {
  const denom = 2 * sigma * sigma;
  return `#version 300 es
precision highp float;
uniform sampler2D source;
uniform vec2 step;
uniform float divide;
in vec2 uv;
out vec4 outColor;
void main() {
  vec3 num = vec3(0.0);
  float den = 0.0;
  float kern = 0.0;
  for (int i = -${radius}; i <= ${radius}; i++) {
    float w = exp(-float(i * i) / ${denom.toFixed(6)});
    vec4 s = texture(source, uv + float(i) * step);
    num += w * s.rgb;
    den += w * s.a;
    kern += w;
  }
  float scale = max(kern, 1e-6);
  vec3 colour = num / scale;
  float weight = den / scale;
  if (divide > 0.0) {
    if (weight <= 1e-4) { outColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
    outColor = vec4(colour / weight, 1.0);
    return;
  }
  outColor = vec4(colour, weight);
}`;
}

const DOWNSAMPLE = `#version 300 es
precision highp float;
uniform sampler2D source;
uniform sampler2D maskTex;
uniform sampler2D flowTex;
uniform vec2 window;
uniform float motion;
in vec2 uv;
out vec4 outColor;
vec2 shift(vec2 p) {
  if (motion == 0.0) return vec2(0.0);
  vec4 flow = texture(flowTex, p);
  return flow.z >= 0.35 ? flow.xy / vec2(textureSize(flowTex, 0)) : vec2(0.0);
}
void main() {
  vec2 srcSize = vec2(textureSize(source, 0));
  vec2 centre = uv * srcSize;
  vec2 start = centre - window * 0.5;
  vec3 sum = vec3(0.0);
  float weight = 0.0;
  float count = 0.0;
  for (int y = 0; y < 9; y++) {
    if (float(y) + 0.5 >= window.y) continue;
    for (int x = 0; x < 9; x++) {
      if (float(x) + 0.5 >= window.x) continue;
      vec2 p = (start + vec2(float(x), float(y)) + 0.5) / srcSize;
      float coverage = texture(maskTex, p + shift(p)).r;
      float w = 1.0 - coverage;
      sum += texture(source, p).rgb * w;
      weight += w;
      count += 1.0;
    }
  }
  float n = max(count, 1e-6);
  outColor = vec4(sum / n, weight / n);
}`;

const COMPOSITE = `#version 300 es
precision highp float;
uniform sampler2D frameTex;
uniform sampler2D maskTex;
uniform sampler2D blurTex;
uniform sampler2D flowTex;
uniform sampler2D currentLuma;
uniform sampler2D keyLuma;
uniform sampler2D keyFrame;
uniform vec4 colour;
uniform vec2 maskTexel;
uniform uint mode;
uniform uint refine;
uniform uint motion;
uniform uint haveKey;
uniform uint held;
uniform vec4 harmon;
in vec2 uv;
out vec4 outColor;
float lumaOf(vec3 color) { return dot(color, vec3(0.299, 0.587, 0.114)); }
vec3 harmonized(vec3 color) {
  float strength = harmon.w;
  if (strength <= 0.0) return color;
  vec3 ambient = harmon.rgb;
  float fgLuma = lumaOf(color);
  float ambientLuma = lumaOf(ambient);
  vec3 shifted = vec3(fgLuma) + mix(color - vec3(fgLuma), ambient - vec3(ambientLuma), strength);
  return clamp(shifted + vec3(fgLuma - lumaOf(shifted)), vec3(0.0), vec3(1.0));
}
vec2 maskShift(vec2 p) {
  if (motion == 0u) return vec2(0.0);
  vec4 flow = texture(flowTex, p);
  return flow.z >= 0.35 ? flow.xy / vec2(textureSize(flowTex, 0)) : vec2(0.0);
}
float localAgrees(vec2 p, vec2 shift) {
  if (motion == 0u) return 1.0;
  if (haveKey == 1u) {
    vec3 live = texture(frameTex, p).rgb;
    vec3 source = texture(keyFrame, p + shift).rgb;
    return distance(live, source) < 0.30 ? 1.0 : 0.0;
  }
  float difference = abs(texture(currentLuma, p).r - texture(keyLuma, p + shift).r);
  return difference < 0.22 ? 1.0 : 0.0;
}
bool nearEdge(vec2 p) {
  vec2 texel = 1.0 / vec2(textureSize(frameTex, 0));
  for (int ring = 1; ring <= 2; ring++) {
    float radius = float(ring) * 8.0;
    for (int i = 0; i < 8; i++) {
      float angle = float(i) * 0.78539816;
      vec2 q = p + vec2(cos(angle), sin(angle)) * radius * texel;
      if (texture(maskTex, q + maskShift(q)).r < 0.5) return true;
    }
  }
  return false;
}
float regionAgrees(vec2 p, vec2 shift) {
  if (motion == 0u || !nearEdge(p)) return 1.0;
  return localAgrees(p, shift);
}
float maskAt(vec2 p, vec2 shift) { return texture(maskTex, p + shift).r; }
float refinedAlpha(vec2 p, vec3 centre, vec2 shift) {
  float sum = 0.0;
  float total = 0.0;
  for (int y = -5; y <= 5; y++) {
    for (int x = -5; x <= 5; x++) {
      vec2 offset = vec2(float(x), float(y));
      vec2 q = p + offset * maskTexel;
      vec3 d = texture(frameTex, q).rgb - centre;
      float w = exp(-dot(offset, offset) / ${(4.5 * (5 / 2) ** 2).toFixed(6)} - dot(d, d) / 0.02);
      sum += w * maskAt(q, shift);
      total += w;
    }
  }
  return sum / total;
}
float shaped(float alpha) {
  if (held == 0u) return alpha;
  return smoothstep(${CURVE_START}, ${CURVE_END}, alpha + ${CURVE_BIAS});
}
void main() {
  vec3 fg = texture(frameTex, uv).rgb;
  vec2 shift = maskShift(uv);
  float copied = texture(maskTex, uv + shift).r;
  float alpha = copied;
  if (refine != 0u) alpha = refinedAlpha(uv, fg, shift);
  alpha = shaped(alpha);
  float agree = regionAgrees(uv, shift);
  alpha *= agree;
  if (motion == 1u && agree == 1.0 && alpha == 0.0 && copied > 0.5) {
    vec2 texel = 1.0 / vec2(textureSize(frameTex, 0));
    int kept = 0;
    float nearby = 0.0;
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        if (x == 0 && y == 0) continue;
        vec2 p = uv + vec2(float(x), float(y)) * texel;
        float a = maskAt(p, maskShift(p));
        if (a > 0.5) { kept += 1; nearby = max(nearby, a); }
      }
    }
    if (kept >= 5) alpha = shaped(nearby);
  }
  vec3 bg = colour.rgb;
  if (mode == 1u || mode == 3u) bg = texture(blurTex, uv).rgb;
  if (mode == 2u) { outColor = vec4(vec3(alpha), 1.0); return; }
  if (mode == 4u) { outColor = vec4(fg, 1.0); return; }
  bool soft = alpha > 0.0 && alpha < 1.0;
  float coverage = soft ? clamp(alpha + 0.035, 0.0, 1.0) : alpha;
  outColor = vec4(mix(bg, harmonized(fg), coverage), 1.0);
}`;

const HOLD = `#version 300 es
precision highp float;
uniform sampler2D currentMask;
uniform sampler2D previousMask;
uniform uint seed;
in vec2 uv;
out vec4 outColor;
float uncertainty_of(float v) {
  float centered = min(abs(v - 0.5) * 2.0, 1.0);
  return 1.0 - centered * centered;
}
void main() {
  ivec2 coord = ivec2(gl_FragCoord.xy);
  float raw = texelFetch(currentMask, coord, 0).r;
  float stored = texelFetch(previousMask, coord, 0).r;
  float history = seed == 1u ? raw : stored;
  float blended = raw + (history - raw) * uncertainty_of(raw) * ${BLEND_KEEP};
  outColor = vec4(blended, 0.0, 0.0, 1.0);
}`;

const OVERLAY = `#version 300 es
precision highp float;
uniform sampler2D sceneTex;
uniform sampler2D overTex;
uniform uint blend;
uniform float opacity;
in vec2 uv;
out vec4 outColor;
float softlight(float a, float b) {
  if (b <= 0.5) return a - (1.0 - 2.0 * b) * a * (1.0 - a);
  float d = a <= 0.25 ? ((16.0 * a - 12.0) * a + 4.0) * a : sqrt(a);
  return a + (2.0 * b - 1.0) * (d - a);
}
void main() {
  vec3 base = texture(sceneTex, uv).rgb;
  vec4 o = texture(overTex, uv);
  float a = o.a * opacity;
  vec3 rgb = mix(base, o.rgb, a);
  if (blend == 1u) rgb = base * mix(vec3(1.0), o.rgb, a);
  if (blend == 2u) {
    vec3 s = vec3(softlight(base.r, o.r), softlight(base.g, o.g), softlight(base.b, o.b));
    rgb = mix(base, s, a);
  }
  outColor = vec4(rgb, 1.0);
}`;

const PRESENT = `#version 300 es
precision highp float;
uniform sampler2D source;
in vec2 uv;
out vec4 outColor;
void main() { outColor = vec4(texture(source, uv).rgb, 1.0); }`;

const MODES = {colour: 0, blur: 1, mask: 2, image: 3, none: 4};
const LOW_SCALE = 4;
const HIGH_SCALE = 8;
const HARMONIZE_STRENGTH = 0.14;
const RING = 8;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader) || 'WebGL2 shader compile failed');
  }
  return shader;
}

function program(gl, vert, frag) {
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, vert));
  gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, frag));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(prog) || 'WebGL2 program link failed');
  }
  return prog;
}

function makeTexture(gl, width, height, {nearest = false} = {}) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  const filter = nearest ? gl.NEAREST : gl.LINEAR;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  tex.width = width;
  tex.height = height;
  return tex;
}

function makeTarget(gl, width, height, opts) {
  const tex = makeTexture(gl, width, height, opts);
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return {tex, fb, width, height};
}

function uploadSource(gl, tex, source, width, height) {
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
  tex.width = width;
  tex.height = height;
}

function averageColour(source) {
  const sample = new OffscreenCanvas(4, 4);
  const ctx = sample.getContext('2d', {willReadFrequently: true});
  ctx.drawImage(source, 0, 0, 4, 4);
  const data = ctx.getImageData(0, 0, 4, 4).data;
  let red = 0, green = 0, blue = 0;
  for (let i = 0; i < data.length; i += 4) {
    red += data[i]; green += data[i + 1]; blue += data[i + 2];
  }
  const scale = 1 / (16 * 255);
  return [red * scale, green * scale, blue * scale];
}

function readRgba(source, width, height) {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', {willReadFrequently: true});
  ctx.drawImage(source, 0, 0, width, height);
  return ctx.getImageData(0, 0, width, height).data;
}

export class WebGL2Compositor {
  static async create(gl, maskTexture, canvas) {
    if (!gl) gl = canvas.getContext('webgl2', {antialias: false, premultipliedAlpha: false});
    if (!gl) throw new Error('This browser cannot draw WebGL2 output to an OffscreenCanvas.');
    // The worker hands over the mask size only. A WebGL2 texture cannot be a WebGPU mask.
    maskTexture = makeTexture(gl, maskTexture?.width ?? canvas.width, maskTexture?.height ?? canvas.height, {nearest: true});
    const compositor = new WebGL2Compositor(gl, maskTexture, canvas);
    compositor.programs = {
      composite: program(gl, VERT, COMPOSITE),
      blurLow: program(gl, VERT, blurFrag(10, 5)),
      blurHigh: program(gl, VERT, blurFrag(12, 6)),
      downsample: program(gl, VERT, DOWNSAMPLE),
      hold: program(gl, VERT, HOLD),
      overlay: program(gl, OVERLAY_VERT, OVERLAY),
      present: program(gl, VERT, PRESENT),
    };
    compositor.composite = compositor.programs.composite;
    compositor.blurLow = compositor.programs.blurLow;
    compositor.blurHigh = compositor.programs.blurHigh;
    compositor.downsample = compositor.programs.downsample;
    compositor.holdPipeline = compositor.programs.hold;
    compositor.overlayPipeline = compositor.programs.overlay;
    compositor.programs.composite.name = 'composite';
    compositor.programs.blurLow.name = 'blur';
    compositor.programs.blurHigh.name = 'blur';
    compositor.programs.downsample.name = 'down';
    compositor.programs.hold.name = 'hold';
    compositor.programs.overlay.name = 'overlay';
    compositor.programs.present.name = 'present';
    return compositor;
  }

  constructor(gl, maskTexture, canvas) {
    this.backend = 'webgl2';
    this.gl = gl;
    this.maskTexture = maskTexture;
    this.canvas = canvas;
    this.width = canvas.width;
    this.height = canvas.height;
    this.colour = [0.27, 0.48, 0.46];
    this.mode = 'blur';
    this.harmonize = false;
    this.imageAmbient = [0.5, 0.5, 0.5];
    this.hold = true;
    this.holdRead = null;
    this.smoothedMaskId = -1;
    this.maskFrameId = -1;
    this.inferenceFrameId = -1;
    this.heldFrameId = -1;
    this.heldSource = null;
    this.motion = null;
    this.props = null;
    this.ring = Array.from({length: RING}, () => ({frameId: -1, ...makeTarget(gl, this.width, this.height), rgba: null}));
    this.output = makeTarget(gl, this.width, this.height);
    this.noFlow = makeTexture(gl, 1, 1, {nearest: true});
    gl.bindTexture(gl.TEXTURE_2D, this.noFlow);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    this.holdTextures = null;
    this.passes = [];
    this.setBlur('high');
  }

  get reducedSize() {
    return this.reduced ? [this.reduced[0].width, this.reduced[0].height] : null;
  }

  async ensureMotion() {
    if (!this.motion) this.motion = new MotionWarpGL();
  }

  ringTexture(frameId) {
    return this.ring.find(slot => slot.frameId === frameId) ?? null;
  }

  setNone() { this.mode = 'none'; }

  setColour(hex) {
    const value = Number.parseInt(hex.slice(1), 16);
    this.colour = [(value >> 16 & 255) / 255, (value >> 8 & 255) / 255, (value & 255) / 255];
    this.mode = 'colour';
  }

  setImage(bitmap, {video = false} = {}) {
    this.mode = 'image';
    const readAmbient = !video || (this.videoFrames = (this.videoFrames ?? -1) + 1) % 15 === 0;
    if (!video) this.videoFrames = -1;
    if (!this.imageCanvas) this.imageCanvas = new OffscreenCanvas(this.width, this.height);
    const ctx = this.imageCanvas.getContext('2d');
    const scale = Math.max(this.width / bitmap.width, this.height / bitmap.height);
    const width = this.width / scale;
    const height = this.height / scale;
    ctx.drawImage(bitmap, (bitmap.width - width) / 2, (bitmap.height - height) / 2, width, height, 0, 0, this.width, this.height);
    if (!this.imageTexture) this.imageTexture = makeTexture(this.gl, this.width, this.height);
    uploadSource(this.gl, this.imageTexture, this.imageCanvas, this.width, this.height);
    if (readAmbient) this.imageAmbient = averageColour(this.imageCanvas);
  }

  setHarmonize(enabled) { this.harmonize = Boolean(enabled); }

  setHold(enabled) {
    this.hold = Boolean(enabled);
    if (!this.hold) {
      this.holdRead = null;
      this.smoothedMaskId = -1;
    }
  }

  ensureHoldTextures() {
    const width = this.maskTexture.width;
    const height = this.maskTexture.height;
    if (this.holdTextures && this.holdWidth === width && this.holdHeight === height) return;
    this.holdTextures = [0, 1].map(() => makeTarget(this.gl, width, height, {nearest: true}));
    this.holdWidth = width;
    this.holdHeight = height;
    this.holdRead = null;
    this.smoothedMaskId = -1;
  }

  drawHold(destination, previous, seed) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, destination.fb);
    gl.viewport(0, 0, destination.width, destination.height);
    gl.useProgram(this.programs.hold);
    this.bind(this.programs.hold, 'currentMask', this.maskTexture, 0);
    this.bind(this.programs.hold, 'previousMask', previous, 1);
    gl.uniform1ui(gl.getUniformLocation(this.programs.hold, 'seed'), seed ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.passes.push('hold');
  }

  settleHold() {
    if (!this.hold || this.maskFrameId < 0) return null;
    this.ensureHoldTextures();
    if (this.smoothedMaskId === this.maskFrameId && this.holdRead) return this.holdRead;
    const [first, second] = this.holdTextures;
    if (!this.holdRead) {
      this.drawHold(first, this.maskTexture, true);
      this.holdRead = first;
    } else {
      const destination = this.holdRead === first ? second : first;
      this.drawHold(destination, this.holdRead.tex, false);
      this.holdRead = destination;
    }
    this.smoothedMaskId = this.maskFrameId;
    return this.holdRead;
  }

  setBlur(level = 'high', strength = 50) {
    this.mode = 'blur';
    this.blurLevel = level === 'low' ? 'low' : level === 'custom' ? 'custom' : 'high';
    this.blurSpacing = this.blurLevel === 'custom' ? Math.max(0, Math.min(100, Number(strength) || 0)) / 50 : 1;
    this.blurScale = this.blurLevel === 'low' ? LOW_SCALE : HIGH_SCALE;
    this.ensureReduced(this.blurScale);
  }

  ensureReduced(scale) {
    const width = Math.max(1, Math.floor(this.width / scale));
    const height = Math.max(1, Math.floor(this.height / scale));
    if (!this.reduced || this.reducedScale !== scale) {
      this.reduced = [0, 1].map(() => makeTarget(this.gl, width, height));
      this.reducedScale = scale;
    }
    return [width, height];
  }

  setInferenceFrame(frameId) { this.inferenceFrameId = frameId; }

  claimSlot(frameId) {
    const keep = new Set([this.maskFrameId, this.inferenceFrameId].filter(id => id >= 0 && id !== frameId));
    const index = ringSlot(this.ring.map(slot => slot.frameId), frameId, keep);
    if (index < 0) return null;
    const slot = this.ring[index];
    slot.frameId = frameId;
    return slot;
  }

  uploadFrame(source, frameId = 0) {
    const slot = this.claimSlot(frameId);
    if (!slot) return;
    uploadSource(this.gl, slot.tex, source, this.width, this.height);
    slot.rgba = readRgba(source, this.width, this.height);
  }

  uploadVideoFrame(frame, crop, frameId = 0) {
    const slot = this.claimSlot(frameId);
    if (!slot) return;
    if (!this.frameCanvas) this.frameCanvas = new OffscreenCanvas(this.width, this.height);
    const ctx = this.frameCanvas.getContext('2d');
    ctx.drawImage(frame, crop[0], crop[1], crop[2], crop[3], 0, 0, this.width, this.height);
    this.uploadFrame(this.frameCanvas, frameId);
  }

  captureKey(frameId) {
    const slot = this.ringTexture(frameId);
    if (slot?.rgba) this.motion?.captureKey(frameId, slot.rgba, this.width, this.height);
  }

  setMaskFrame(frameId) {
    this.maskFrameId = frameId;
    this.motion?.setMaskFrame(frameId);
  }

  uploadMask(bytes, width, height) {
    const rgba = new Uint8Array(width * height * 4);
    const row = bytes.stride || Math.ceil(width / 256) * 256;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const m = bytes[y * row + x];
        const i = (y * width + x) * 4;
        rgba[i] = rgba[i + 1] = rgba[i + 2] = m;
        rgba[i + 3] = 255;
      }
    }
    this.gl.bindTexture(this.gl.TEXTURE_2D, this.maskTexture);
    this.gl.texImage2D(this.gl.TEXTURE_2D, 0, this.gl.RGBA, width, height, 0, this.gl.RGBA, this.gl.UNSIGNED_BYTE, rgba);
    this.maskTexture.width = width;
    this.maskTexture.height = height;
  }

  bind(prog, name, tex, unit) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex.tex ?? tex);
    gl.uniform1i(gl.getUniformLocation(prog, name), unit);
  }

  uploadFlow(flow) {
    if (!flow) return this.noFlow;
    if (!this.flowTexture || this.flowTexture.width !== flow.width || this.flowTexture.height !== flow.height) {
      this.flowTexture = makeTexture(this.gl, flow.width, flow.height, {nearest: true});
    }
    this.gl.bindTexture(this.gl.TEXTURE_2D, this.flowTexture);
    this.gl.texImage2D(this.gl.TEXTURE_2D, 0, this.gl.RGBA32F, flow.width, flow.height, 0, this.gl.RGBA, this.gl.FLOAT, flow.data);
    return this.flowTexture;
  }

  draw(refine, view, {frameId = -1, motion = false, hold = this.hold} = {}) {
    if (Boolean(hold) !== this.hold) this.setHold(hold);
    const gl = this.gl;
    this.passes = [];
    const steadied = this.settleHold();
    const maskSource = steadied ? steadied.tex : this.maskTexture;
    const live = this.ringTexture(frameId);
    const matched = this.maskFrameId >= 0 ? this.ringTexture(this.maskFrameId) : null;
    const warped = Boolean(motion && live?.rgba && this.motion?.encode(frameId, live.rgba, this.width, this.height));
    const picture = shownPicture({
      warped, frameId, maskFrameId: this.maskFrameId, matched: Boolean(matched), heldFrameId: this.heldFrameId,
    });
    const source = picture.live ? live : (matched && picture.id === this.maskFrameId ? matched : this.heldSource);
    if (!source) throw new Error('The camera frame for this composite is gone.');
    if (!picture.live && matched) {
      this.heldSource = matched;
      this.heldFrameId = this.maskFrameId;
    }
    const held = !picture.live && picture.id !== frameId;
    const synced = !warped && !held && this.maskFrameId === frameId;
    const flow = warped ? this.uploadFlow(this.motion.flowTexture) : this.noFlow;
    let blurTexture = this.noFlow;
    if (this.mode === 'blur' && view !== 'mask') {
      const [shrunk, horizontal] = this.reduced;
      this.pass(shrunk, this.programs.downsample, () => {
        this.bind(this.programs.downsample, 'source', source.tex, 0);
        this.bind(this.programs.downsample, 'maskTex', maskSource, 1);
        this.bind(this.programs.downsample, 'flowTex', flow, 2);
        gl.uniform2f(gl.getUniformLocation(this.programs.downsample, 'window'), this.width / shrunk.width, this.height / shrunk.height);
        gl.uniform1f(gl.getUniformLocation(this.programs.downsample, 'motion'), warped ? 1 : 0);
      });
      const blur = this.blurLevel === 'low' ? this.programs.blurLow : this.programs.blurHigh;
      this.pass(horizontal, blur, () => {
        this.bind(blur, 'source', shrunk.tex, 0);
        gl.uniform2f(gl.getUniformLocation(blur, 'step'), this.blurSpacing / shrunk.width, 0);
        gl.uniform1f(gl.getUniformLocation(blur, 'divide'), 0);
      });
      this.pass(shrunk, blur, () => {
        this.bind(blur, 'source', horizontal.tex, 0);
        gl.uniform2f(gl.getUniformLocation(blur, 'step'), 0, this.blurSpacing / shrunk.height);
        gl.uniform1f(gl.getUniformLocation(blur, 'divide'), 1);
      });
      blurTexture = shrunk.tex;
    }
    const background = this.mode === 'image' && this.imageTexture ? this.imageTexture : blurTexture;
    this.pass(this.output, this.programs.composite, () => {
      const prog = this.programs.composite;
      this.bind(prog, 'frameTex', source.tex, 0);
      this.bind(prog, 'maskTex', maskSource, 1);
      this.bind(prog, 'blurTex', background, 2);
      this.bind(prog, 'flowTex', flow, 3);
      this.bind(prog, 'currentLuma', this.noFlow, 4);
      this.bind(prog, 'keyLuma', this.noFlow, 5);
      this.bind(prog, 'keyFrame', source.tex, 6);
      gl.uniform4f(gl.getUniformLocation(prog, 'colour'), this.colour[0], this.colour[1], this.colour[2], 1);
      gl.uniform2f(gl.getUniformLocation(prog, 'maskTexel'), 1 / this.maskTexture.width, 1 / this.maskTexture.height);
      gl.uniform1ui(gl.getUniformLocation(prog, 'mode'), MODES[view === 'mask' ? 'mask' : this.mode]);
      gl.uniform1ui(gl.getUniformLocation(prog, 'refine'), refine ? 1 : 0);
      gl.uniform1ui(gl.getUniformLocation(prog, 'motion'), warped ? 1 : 0);
      gl.uniform1ui(gl.getUniformLocation(prog, 'haveKey'), 0);
      gl.uniform1ui(gl.getUniformLocation(prog, 'held'), steadied ? 1 : 0);
      const replacement = this.harmonize && view !== 'mask' && (this.mode === 'colour' || this.mode === 'image');
      const ambient = this.mode === 'colour' ? this.colour : this.imageAmbient;
      gl.uniform4f(gl.getUniformLocation(prog, 'harmon'), ambient[0], ambient[1], ambient[2], replacement ? HARMONIZE_STRENGTH : 0);
    });
    const overlay = this.encodeOverlay();
    this.pass(null, this.programs.present, () => {
      this.bind(this.programs.present, 'source', this.output.tex, 0);
    }, this.width, this.height);
    gl.flush();
    return {warped, held, synced, presented: presentationKey(picture), overlay, props: {enabled: false}, passes: this.passes.slice()};
  }

  pass(target, prog, setup, width = target?.width, height = target?.height) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null);
    gl.viewport(0, 0, width, height);
    gl.useProgram(prog);
    setup();
    gl.drawArrays(gl.TRIANGLES, 0, prog === this.programs.overlay ? 6 : 3);
    if (prog?.name && prog.name !== 'present') this.passes.push(prog.name);
  }

  setOverlay({bitmap, anchor, offset, size, opacity, blend, enabled} = {}) {
    const opts = normaliseOverlay({anchor, offset, size, opacity, blend}, this.overlay?.opts ?? OVERLAY_DEFAULTS);
    if (bitmap) {
      if (!(bitmap.width > 0 && bitmap.height > 0)) throw new Error('The logo has no pixels.');
      if (Math.max(bitmap.width, bitmap.height) > MAX_SIDE) throw new RangeError(`The logo is ${bitmap.width}×${bitmap.height}; its longer side is capped at ${MAX_SIDE} px.`);
      this.overlayTexture = makeTexture(this.gl, bitmap.width, bitmap.height);
      uploadSource(this.gl, this.overlayTexture, bitmap, bitmap.width, bitmap.height);
      this.overlayLogo = {width: bitmap.width, height: bitmap.height};
    }
    if (!this.overlayTexture) throw new Error('setOverlay needs a logo bitmap first.');
    this.overlay = {opts, enabled: enabled ?? this.overlay?.enabled ?? true};
    const rect = overlayRect({frameWidth: this.width, frameHeight: this.height, logoWidth: this.overlayLogo.width, logoHeight: this.overlayLogo.height, ...opts});
    if (!this.overlayUnder || this.overlayUnder.width !== rect.width || this.overlayUnder.height !== rect.height) {
      this.overlayUnder = makeTarget(this.gl, rect.width, rect.height);
    }
    this.overlayRectPx = rect;
  }

  clearOverlay() {
    this.overlayTexture = this.overlayUnder = this.overlayLogo = this.overlayRectPx = null;
    this.overlay = null;
  }

  overlayState() {
    return {enabled: Boolean(this.overlay?.enabled && this.overlayTexture), resident: Boolean(this.overlayTexture), blend: this.overlay?.opts.blend ?? null,
      rect: this.overlayRectPx ?? null, logo: this.overlayLogo ?? null, opacity: this.overlay?.opts.opacity ?? null, anchor: this.overlay?.opts.anchor ?? null};
  }

  encodeOverlay() {
    if (!this.overlay?.enabled || !this.overlayUnder) return {enabled: false};
    const started = performance.now();
    const gl = this.gl;
    const r = this.overlayRectPx;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.output.fb);
    gl.bindTexture(gl.TEXTURE_2D, this.overlayUnder.tex);
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, r.x, this.height - r.y - r.height, r.width, r.height);
    this.pass(this.output, this.programs.overlay, () => {
      const prog = this.programs.overlay;
      this.bind(prog, 'sceneTex', this.overlayUnder.tex, 0);
      this.bind(prog, 'overTex', this.overlayTexture, 1);
      gl.uniform4f(gl.getUniformLocation(prog, 'rect'), r.x, r.y, r.width, r.height);
      gl.uniform2f(gl.getUniformLocation(prog, 'frame'), this.width, this.height);
      gl.uniform1ui(gl.getUniformLocation(prog, 'blend'), BLENDS[this.overlay.opts.blend]);
      gl.uniform1f(gl.getUniformLocation(prog, 'opacity'), this.overlay.opts.opacity);
    });
    return {enabled: true, blend: this.overlay.opts.blend, width: r.width, height: r.height, encodeMs: performance.now() - started};
  }

  submitted() {
    this.gl.flush();
    return Promise.resolve();
  }
}

export {COMPOSITE, HOLD, DOWNSAMPLE, OVERLAY};
