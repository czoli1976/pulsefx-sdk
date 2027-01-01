// Background replacement on the compositor device: the camera frame, tract's
// mask texture and the background are blended in one render pass per frame.
// With motion on, the mask is sampled at x + flow(x), where flow runs from the
// displayed frame back to the frame the mask was inferred on (motion.js).
// A poor match does not move that pixel. Copied mask whose surface no longer
// matches the live frame is dropped, so a closed hand does not keep its outline.
const stamp = new URL(import.meta.url).searchParams.get('stamp') || Date.now();
const {MotionWarp} = await import(`./motion.js?stamp=${stamp}`);
const {presentationKey, ringSlot, shownPicture} = await import(`../pulsefx-compositor/pairing.mjs?stamp=${stamp}`);
const {BLEND_KEEP, CURVE_BIAS, CURVE_END, CURVE_START} = await import(`../pulsefx-compositor/mask-hold.mjs?stamp=${stamp}`);
// fx-sdk adaptation (listed): logo overlay placement/options and its WGSL (pulsefx-compositor/overlay.mjs, shaders/overlay.wgsl).
const {BLENDS, MAX_SIDE, OVERLAY_DEFAULTS, normaliseOverlay, overlayRect} = await import(`../pulsefx-compositor/overlay.mjs?stamp=${stamp}`);
const OVERLAY = await (await fetch(new URL('../pulsefx-compositor/shaders/overlay.wgsl', import.meta.url))).text();
const FULLSCREEN = `
struct VsOut { @builtin(position) position: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  let xy = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var out: VsOut;
  out.position = vec4f(xy * 2.0 - 1.0, 0.0, 1.0);
  out.uv = vec2f(xy.x, 1.0 - xy.y);
  return out;
}`;

// Separable gaussian on the reduced frame. Low is radius 10 (sigma 5) after a
// 4× shrink, about 20 camera pixels. High is radius 12 (sigma 6) after an 8× shrink.
// Separable gaussian on the reduced frame. The source carries premultiplied
// background colour in rgb and the background weight in alpha. The vertical
// pass divides colour by weight, so only background pixels are averaged.
function separableBlur(radius, sigma) {
  const denom = 2 * sigma * sigma;
  return FULLSCREEN + `
struct Blur { step: vec2f, divide: f32, pad: f32 };
@group(0) @binding(0) var linearSampler: sampler;
@group(0) @binding(1) var source: texture_2d<f32>;
@group(0) @binding(2) var<uniform> blur: Blur;
@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  var num = vec3f(0.0);
  var den = 0.0;
  var kern = 0.0;
  for (var i = -${radius}; i <= ${radius}; i++) {
    let w = exp(-f32(i * i) / ${denom});
    let s = textureSampleLevel(source, linearSampler, in.uv + f32(i) * blur.step, 0.0);
    num += w * s.rgb;
    den += w * s.a;
    kern += w;
  }
  let scale = max(kern, 1e-6);
  let colour = num / scale;
  let weight = den / scale;
  if (blur.divide > 0.0) {
    if (weight <= 1e-4) { return vec4f(0.0, 0.0, 0.0, 1.0); }
    return vec4f(colour / weight, 1.0);
  }
  return vec4f(colour, weight);
}`;
}
const BLUR_LOW = separableBlur(10, 5);
const BLUR_HIGH = separableBlur(12, 6);

// Average the camera frame into the smaller blur target. Each source pixel is
// scaled by how much of it is background, and that weight is stored in alpha.
const DOWNSAMPLE = FULLSCREEN + `
struct Down { window: vec2f, motion: f32, pad: f32 };
@group(0) @binding(0) var linearSampler: sampler;
@group(0) @binding(1) var source: texture_2d<f32>;
@group(0) @binding(2) var<uniform> down: Down;
@group(0) @binding(3) var maskTex: texture_2d<f32>;
@group(0) @binding(4) var flowTex: texture_2d<f32>;
fn shift(uv: vec2f) -> vec2f {
  if (down.motion == 0.0) { return vec2f(0.0); }
  let flow = textureSampleLevel(flowTex, linearSampler, uv, 0.0);
  return select(vec2f(0.0), flow.xy / vec2f(textureDimensions(flowTex)), flow.z >= 0.35);
}
@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let srcSize = vec2f(textureDimensions(source));
  let centre = in.uv * srcSize;
  let start = centre - down.window * 0.5;
  var sum = vec3f(0.0);
  var weight = 0.0;
  var count = 0.0;
  for (var y = 0; y < 9; y++) {
    if (f32(y) + 0.5 >= down.window.y) { continue; }
    for (var x = 0; x < 9; x++) {
      if (f32(x) + 0.5 >= down.window.x) { continue; }
      let p = (start + vec2f(f32(x), f32(y)) + 0.5) / srcSize;
      let coverage = textureSampleLevel(maskTex, linearSampler, p + shift(p), 0.0).r;
      let w = 1.0 - coverage;
      sum += textureSampleLevel(source, linearSampler, p, 0.0).rgb * w;
      weight += w;
      count += 1.0;
    }
  }
  let n = max(count, 1e-6);
  return vec4f(sum / n, weight / n);
}`;

// Soft coverage is nudged toward the person on the final mix. A hard 0 or 1
// is unchanged, so the background is not veiled. Refine stays off unless requested;
// this bias still applies to a soft mask.
const FOREGROUND_BIAS = 0.035;
// 11×11 colour-weighted resample, used only when refine is on.
const BILATERAL_RADIUS = 5;
const BILATERAL_SPACE = 4.5 * (BILATERAL_RADIUS / 2) ** 2;
const BILATERAL_COLOR = 0.02;

// The mask arrives at model resolution. Refinement resamples it on an 11×11
// mask-texel neighbourhood, weighting each tap by how close the frame colour
// there is to the frame colour at the output pixel, so the edge follows the
// image rather than the low-resolution mask grid.
const COMPOSITE = FULLSCREEN + `
struct Params { colour: vec4f, maskTexel: vec2f, mode: u32, refine: u32, motion: u32, haveKey: u32, held: u32, pad: u32, harmon: vec4f };
fn lumaOf(color: vec3f) -> f32 { return dot(color, vec3f(0.299, 0.587, 0.114)); }
// Shift chroma toward the background colour and put the original brightness back.
fn harmonized(color: vec3f) -> vec3f {
  let strength = params.harmon.w;
  if (strength <= 0.0) { return color; }
  let ambient = params.harmon.rgb;
  let fgLuma = lumaOf(color);
  let ambientLuma = lumaOf(ambient);
  var shifted = vec3f(fgLuma) + mix(color - vec3f(fgLuma), ambient - vec3f(ambientLuma), strength);
  return clamp(shifted + vec3f(fgLuma - lumaOf(shifted)), vec3f(0.0), vec3f(1.0));
}
@group(0) @binding(0) var linearSampler: sampler;
@group(0) @binding(1) var frameTex: texture_2d<f32>;
@group(0) @binding(2) var maskTex: texture_2d<f32>;
@group(0) @binding(3) var blurTex: texture_2d<f32>;
@group(0) @binding(4) var<uniform> params: Params;
@group(0) @binding(5) var flowTex: texture_2d<f32>;
@group(0) @binding(6) var currentLuma: texture_2d<f32>;
@group(0) @binding(7) var keyLuma: texture_2d<f32>;
@group(0) @binding(8) var keyFrame: texture_2d<f32>;
fn maskShift(uv: vec2f) -> vec2f {
  if (params.motion == 0u) { return vec2f(0.0); }
  // Move the whole measured step, or none of it. Scaling the step by a middling
  // confidence leaves the mask a fraction behind the person. 0.35 still drops a bad
  // match, and it keeps a fast hand whose blur would have fallen under 0.5.
  let flow = textureSampleLevel(flowTex, linearSampler, uv, 0.0);
  return select(vec2f(0.0), flow.xy / vec2f(textureDimensions(flowTex)), flow.z >= 0.35);
}
// 1 when this pixel still looks like the pixel the mask was copied from, else 0.
// A partial fade would mix in the flat background colour, which is the fringe and the
// leftover hand. The cut is wide enough for a motion-blurred edge and still short of
// skin sitting on a different surface.
fn localAgrees(uv: vec2f, shift: vec2f) -> f32 {
  if (params.motion == 0u) { return 1.0; }
  if (params.haveKey == 1u) {
    let live = textureSampleLevel(frameTex, linearSampler, uv, 0.0).rgb;
    let source = textureSampleLevel(keyFrame, linearSampler, uv + shift, 0.0).rgb;
    return select(0.0, 1.0, distance(live, source) < 0.30);
  }
  let difference = abs(textureSampleLevel(currentLuma, linearSampler, uv, 0.0).r
    - textureSampleLevel(keyLuma, linearSampler, uv + shift, 0.0).r);
  return select(0.0, 1.0, difference < 0.22);
}
// The colour test is only for the silhouette. Interior skin, eyes and mouth stay.
// A leftover finger is thin, so a tap 8 or 16 pixels away lands on the background.
fn nearEdge(uv: vec2f) -> bool {
  let texel = 1.0 / vec2f(textureDimensions(frameTex));
  for (var ring = 1; ring <= 2; ring++) {
    let radius = f32(ring) * 8.0;
    for (var i = 0; i < 8; i++) {
      let angle = f32(i) * 0.78539816;
      let p = uv + vec2f(cos(angle), sin(angle)) * radius * texel;
      if (textureSampleLevel(maskTex, linearSampler, p + maskShift(p), 0.0).r < 0.5) { return true; }
    }
  }
  return false;
}
fn regionAgrees(uv: vec2f, shift: vec2f) -> f32 {
  if (params.motion == 0u || !nearEdge(uv)) { return 1.0; }
  return localAgrees(uv, shift);
}
fn maskAt(uv: vec2f, shift: vec2f) -> f32 {
  return textureSampleLevel(maskTex, linearSampler, uv + shift, 0.0).r;
}
fn refinedAlpha(uv: vec2f, centre: vec3f, shift: vec2f) -> f32 {
  var sum = 0.0;
  var total = 0.0;
  for (var y = -${BILATERAL_RADIUS}; y <= ${BILATERAL_RADIUS}; y++) {
    for (var x = -${BILATERAL_RADIUS}; x <= ${BILATERAL_RADIUS}; x++) {
      let offset = vec2f(f32(x), f32(y));
      let p = uv + offset * params.maskTexel;
      let d = textureSampleLevel(frameTex, linearSampler, p, 0.0).rgb - centre;
      let w = exp(-dot(offset, offset) / ${BILATERAL_SPACE} - dot(d, d) / ${BILATERAL_COLOR});
      sum += w * maskAt(p, shift);
      total += w;
    }
  }
  // Leave the average soft. A steep ramp here turns a one-column mask
  // change into a sparkling fringe, and this pass has no previous frame.
  return sum / total;
}
fn shaped(alpha: f32) -> f32 {
  if (params.held == 0u) { return alpha; }
  return smoothstep(${CURVE_START}, ${CURVE_END}, alpha + ${CURVE_BIAS});
}
@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let fg = textureSampleLevel(frameTex, linearSampler, in.uv, 0.0).rgb;
  let shift = maskShift(in.uv);
  // The mask before the match test. The crack fill below runs only where this
  // coverage existed, so the background does not pay for it and the silhouette
  // does not grow outward.
  let copied = textureSampleLevel(maskTex, linearSampler, in.uv + shift, 0.0).r;
  var alpha = copied;
  if (params.refine != 0u) { alpha = refinedAlpha(in.uv, fg, shift); }
  alpha = shaped(alpha);
  let agree = regionAgrees(in.uv, shift);
  alpha *= agree;
  // A one-pixel crack would show the flat colour as a line. Fill it only inside a
  // patch that matched, so a removed ghost is not painted back.
  if (params.motion == 1u && agree == 1.0 && alpha == 0.0 && copied > 0.5) {
    let texel = 1.0 / vec2f(textureDimensions(frameTex));
    var kept = 0;
    var nearby = 0.0;
    for (var y = -1; y <= 1; y++) {
      for (var x = -1; x <= 1; x++) {
        if (x == 0 && y == 0) { continue; }
        let p = in.uv + vec2f(f32(x), f32(y)) * texel;
        let a = maskAt(p, maskShift(p));
        if (a > 0.5) { kept += 1; nearby = max(nearby, a); }
      }
    }
    if (kept >= 5) { alpha = shaped(nearby); }
  }
  var bg = params.colour.rgb;
  // Blur and a still image both come through blurTex. The bind group points that
  // binding at the blurred frame or at the chosen background.
  if (params.mode == 1u || params.mode == 3u) {
    bg = textureSampleLevel(blurTex, linearSampler, in.uv, 0.0).rgb;
  }
  if (params.mode == 2u) { return vec4f(vec3f(alpha), 1.0); }
  // Mode 4 is the camera with no background replacement. Props and the logo still draw after this pass.
  if (params.mode == 4u) { return vec4f(fg, 1.0); }
  let soft = alpha > 0.0 && alpha < 1.0;
  let coverage = select(alpha, clamp(alpha + ${FOREGROUND_BIAS}, 0.0, 1.0), soft);
  return vec4f(mix(bg, harmonized(fg), coverage), 1.0);
}`;

// One decision per new mask, at the mask's own resolution. The same rule as
// mask-hold.mjs. The composite draws this mix, and the next mask blends against it.
const HOLD = FULLSCREEN + `
struct HoldParams { seed: u32, pad0: u32, pad1: u32, pad2: u32 };
@group(0) @binding(0) var currentMask: texture_2d<f32>;
@group(0) @binding(1) var previousMask: texture_2d<f32>;
@group(0) @binding(2) var<uniform> holdParams: HoldParams;
fn uncertainty_of(v: f32) -> f32 {
  let centered = min(abs(v - 0.5) * 2.0, 1.0);
  return 1.0 - centered * centered;
}
@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let coord = vec2i(in.position.xy);
  let raw = textureLoad(currentMask, coord, 0).r;
  let stored = textureLoad(previousMask, coord, 0).r;
  let history = select(stored, raw, holdParams.seed == 1u);
  let blended = raw + (history - raw) * uncertainty_of(raw) * ${BLEND_KEEP};
  return vec4f(blended, 0.0, 0.0, 1.0);
}`;

const MODES={colour:0,blur:1,mask:2,image:3,none:4};
const LOW_SCALE=4;
const HIGH_SCALE=8;
// Medium strength from the replacement harmonization pass: chroma only.
const HARMONIZE_STRENGTH=0.14;
// A camera VideoFrame, read in place, resampled into a ring slot. crop is the shown part of the
// frame, as an origin and size in [0, 1].
const VIDEO_UPLOAD = FULLSCREEN + `
@group(0) @binding(0) var src: texture_external;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var<uniform> crop: vec4f;
@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  return vec4f(textureSampleBaseClampToEdge(src, smp, crop.xy + in.uv * crop.zw).rgb, 1.0);
}`;
const RING=8;
const SAMPLED=GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST|GPUTextureUsage.RENDER_ATTACHMENT;
const RING_USAGE=SAMPLED|GPUTextureUsage.COPY_SRC;

function averageColour(source) {
  const sample = new OffscreenCanvas(4, 4);
  const ctx = sample.getContext('2d', {willReadFrequently: true});
  ctx.drawImage(source, 0, 0, 4, 4);
  const data = ctx.getImageData(0, 0, 4, 4).data;
  let red = 0, green = 0, blue = 0;
  for (let i = 0; i < data.length; i += 4) {
    red += data[i];
    green += data[i + 1];
    blue += data[i + 2];
  }
  const scale = 1 / (16 * 255);
  return [red * scale, green * scale, blue * scale];
}

function bytesEqual(a, b) {
  const aa = a instanceof ArrayBuffer ? new Uint8Array(a) : new Uint8Array(a);
  const bb = b instanceof ArrayBuffer ? new Uint8Array(b) : (b instanceof ArrayBuffer ? new Uint8Array(b) : new Uint8Array(b));
  const x = aa, y = new Uint8Array(b);
  if (x.byteLength !== y.byteLength) return false;
  for (let i = 0; i < x.byteLength; i++) if (x[i] !== y[i]) return false;
  return true;
}
export class Compositor {
  static async create(device,maskTexture,canvas) {
    const format=navigator.gpu.getPreferredCanvasFormat();
    const context=canvas.getContext('webgpu');
    if(!context) throw new Error('This browser cannot draw WebGPU output to an OffscreenCanvas.');
    // fx-sdk adaptation (listed): + COPY_SRC, so the overlay pass can copy the logo's rectangle of the composited frame.
    // P4: COPY_SRC only when overlay needs a under-copy of the canvas.
    context.configure({device,format,alphaMode:'opaque',usage:GPUTextureUsage.RENDER_ATTACHMENT});
    const pipeline=async(code,target)=>{
      const module=device.createShaderModule({code});
      return device.createRenderPipelineAsync({layout:'auto',vertex:{module,entryPoint:'vs'},fragment:{module,entryPoint:'fs',targets:[{format:target}]},primitive:{topology:'triangle-list'}});
    };
    const [composite,blurLow,blurHigh,downsample,hold,videoUpload]=await Promise.all([
      pipeline(COMPOSITE,format),pipeline(BLUR_LOW,'rgba8unorm'),pipeline(BLUR_HIGH,'rgba8unorm'),pipeline(DOWNSAMPLE,'rgba8unorm'),pipeline(HOLD,'rgba8unorm'),pipeline(VIDEO_UPLOAD,'rgba8unorm'),
    ]);
    const compositor = new Compositor(device,maskTexture,canvas,context,composite,blurLow,blurHigh,downsample,hold,videoUpload);
    Object.assign(compositor, {format, overlayPipeline: await pipeline(OVERLAY, format), canvasCopySrc: false});   // fx-sdk: overlay pass; P4 COPY_SRC lazy
    return compositor;
  }

  constructor(device,maskTexture,canvas,context,composite,blurLow,blurHigh,downsample,holdPipeline,videoUpload) {
    Object.assign(this,{device,maskTexture,context,composite,blurLow,blurHigh,downsample,holdPipeline,videoUpload});
    this.videoCrop=device.createBuffer({size:16,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    this.videoCropKey='';
    this.ringViews=new WeakMap();
    this.width=canvas.width;this.height=canvas.height;
    this.sampler=device.createSampler({magFilter:'linear',minFilter:'linear',addressModeU:'clamp-to-edge',addressModeV:'clamp-to-edge'});
    this.frame=device.createTexture({size:[this.width,this.height],format:'rgba8unorm',usage:SAMPLED});
    this.downCache=new WeakMap();
    this.reducedCache=new WeakMap();
    this.compositeCache=new WeakMap();
    this.textureSerial=new WeakMap();
    this.nextTextureSerial=1;
    this.params=device.createBuffer({size:64,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    this.lastParamsBytes = null; // P6: skip writeBuffer when unchanged
    this.blurViewCache = new WeakMap(); // P6: reuse texture views
    this.outputView = null;
    this.outputTex = null;
    this.harmonize=false;
    this.imageAmbient=[0.5,0.5,0.5];
    this.noFlow=device.createTexture({size:[1,1],format:'rgba8unorm',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
    device.queue.writeTexture({texture:this.noFlow},new Uint8Array(4),{bytesPerRow:4},[1,1]);
    this.colour=[0.27,0.48,0.46];
    this.setBlur('high');
    this.motion=null;
    this.maskFrameId=-1;
    this.hold=true;
    this.holdRead=null;
    this.smoothedMaskId=-1;
    this.holdParams=device.createBuffer({size:16,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    this.inferenceFrameId=-1;
    this.heldFrameId=-1;
    this.heldSource=null;
    // Recent camera frames, plus the frame on screen and the frame inference is
    // running on. Those two are not recycled, so a slow mask still has its picture.
    this.ring = Array.from({length: RING}, () => ({frameId: -1, texture: this.device.createTexture({size: [this.width, this.height], format: 'rgba8unorm', usage: RING_USAGE})}));
  }

  async ensureMotion() {
    if (!this.motion) this.motion = await MotionWarp.create(this.device);
  }

  ringTexture(frameId) {
    return this.ring?.find(slot => slot.frameId === frameId)?.texture;
  }

  setNone() {
    this.mode = 'none';
  }

  setColour(hex) {
    const value=Number.parseInt(hex.slice(1),16);
    this.colour=[(value>>16&255)/255,(value>>8&255)/255,(value&255)/255];
    this.mode='colour';
  }

  // fx-sdk adaptation (listed): `video: true` (a video background frame) reads the ambient colour back only every 15th frame.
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
    if (!this.imageTexture) {
      this.imageTexture = this.device.createTexture({
        size: [this.width, this.height],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
    }
    this.device.queue.copyExternalImageToTexture(
      {source: this.imageCanvas},
      {texture: this.imageTexture},
      [this.width, this.height],
    );
    if (readAmbient) this.imageAmbient = averageColour(this.imageCanvas);
  }

  setHarmonize(enabled) {
    this.harmonize = Boolean(enabled);
  }

  setHold(enabled) {
    this.hold = Boolean(enabled);
    if (!this.hold) {
      this.holdRead = null;
      this.smoothedMaskId = -1;
      this.holdBindCache = new Map();
      this.holdMaskView = null;
    }
  }

  // Textures match the mask. A model change replaces the compositor, so a new
  // size always starts without a previous mask.
  ensureHoldTextures() {
    const width = this.maskTexture.width;
    const height = this.maskTexture.height;
    if (this.holdTextures && this.holdWidth === width && this.holdHeight === height) return;
    this.holdTextures?.forEach(texture => texture.destroy());
    const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST;
    this.holdTextures = [0, 1].map(() => this.device.createTexture({
      size: [width, height], format: 'rgba8unorm', usage, label: 'held mask',
    }));
    this.holdWidth = width;
    this.holdHeight = height;
    this.holdRead = null;
    this.smoothedMaskId = -1;
    this.holdBindCache = new Map();
    this.holdMaskView = null;
  }

  drawHold(encoder, destination, previous, seed) {
    this.device.queue.writeBuffer(this.holdParams, 0, new Uint32Array([seed ? 1 : 0, 0, 0, 0]));
    if (!this.holdMaskView) this.holdMaskView = this.maskTexture.createView();
    const key = `${this.textureId(previous)}:${seed ? 1 : 0}`;
    let group = this.holdBindCache.get(key);
    if (!group) {
      group = this.device.createBindGroup({layout: this.holdPipeline.getBindGroupLayout(0), entries: [
        {binding: 0, resource: this.holdMaskView},
        {binding: 1, resource: previous.createView()},
        {binding: 2, resource: {buffer: this.holdParams}},
      ]});
      this.holdBindCache.set(key, group);
    }
    const pass = encoder.beginRenderPass({colorAttachments: [{
      view: destination.createView(), loadOp: 'clear', storeOp: 'store',
    }]});
    pass.setPipeline(this.holdPipeline);
    pass.setBindGroup(0, group);
    pass.draw(3);
    pass.end();
  }

  // Blend this mask once. Camera frames that reuse it sample the stored result.
  settleHold(encoder) {
    if (!this.hold || this.maskFrameId < 0) return null;
    this.ensureHoldTextures();
    if (this.smoothedMaskId === this.maskFrameId && this.holdRead) return this.holdRead;
    const [first, second] = this.holdTextures;
    if (!this.holdRead) {
      // The mask texture can be sampled, not copied. Binding it as both inputs
      // makes the blend a copy of the current mask.
      this.drawHold(encoder, first, this.maskTexture, true);
      this.holdRead = first;
    } else {
      const destination = this.holdRead === first ? second : first;
      this.drawHold(encoder, destination, this.holdRead, false);
      this.holdRead = destination;
    }
    this.smoothedMaskId = this.maskFrameId;
    return this.holdRead;
  }

  // fx-sdk adaptation (listed): 'custom' runs the High blur (8× shrink, same kernel) with its sample spacing scaled by
  // strength / 50, strength 0 to 100 (50 = High exactly, 0 = shrink only, 100 = twice High's spacing).
  setBlur(level = 'high', strength = 50) {
    this.mode='blur';
    this.blurLevel = level === 'low' ? 'low' : level === 'custom' ? 'custom' : 'high';
    const spacing = this.blurLevel === 'custom' ? Math.max(0, Math.min(100, Number(strength) || 0)) / 50 : 1;
    const scale = this.blurLevel === 'low' ? LOW_SCALE : HIGH_SCALE;
    this.activeBlur = this.blurLevel === 'low' ? this.blurLow : this.blurHigh;
    const [width, height] = this.ensureReduced(scale);
    const write = (buffer, step, divide) => this.device.queue.writeBuffer(buffer, 0, new Float32Array([step[0], step[1], divide, 0]));
    write(this.reducedStep, [spacing / width, 0], 0);
    write(this.reducedDown, [0, spacing / height], 1);
  }

  // Both levels blur a shrunk frame. The two textures trade places: the shrink
  // fills the first, the horizontal pass the second, the vertical pass the first again.
  ensureReduced(scale) {
    const width = Math.max(1, Math.floor(this.width / scale));
    const height = Math.max(1, Math.floor(this.height / scale));
    if (!this.reducedStep) {
      const uniform = () => this.device.createBuffer({size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
      this.reducedStep = uniform();
      this.reducedDown = uniform();
      this.downWindow = uniform();
    }
    if (!this.reduced || this.reducedScale !== scale) {
      this.reduced?.forEach(texture => texture.destroy());
      const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT;
      this.reduced = [0, 1].map(() => this.device.createTexture({size: [width, height], format: 'rgba8unorm', usage}));
      this.reducedCache = new WeakMap();
      this.blurViewCache = new WeakMap();
      this.reducedScale = scale;
    }
    this.device.queue.writeBuffer(this.downWindow, 0, new Float32Array([this.width / width, this.height / height, 0, 0]));
    return [width, height];
  }

  // The frame inference has just started on. uploadFrame will not recycle it.
  setInferenceFrame(frameId) {
    this.inferenceFrameId = frameId;
  }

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
    if (slot) this.device.queue.copyExternalImageToTexture({source}, {texture: slot.texture}, [this.width, this.height]);
  }

  // Resample crop ([x, y, width, height] in source pixels) of a VideoFrame into the ring.
  // The frame is read in place, so the caller may close it once this returns.
  uploadVideoFrame(frame, crop, frameId = 0) {
    const slot = this.claimSlot(frameId);
    if (!slot) return;
    const uv = new Float32Array([crop[0] / frame.displayWidth, crop[1] / frame.displayHeight, crop[2] / frame.displayWidth, crop[3] / frame.displayHeight]);
    const key = uv.join();
    if (key !== this.videoCropKey) {
      this.device.queue.writeBuffer(this.videoCrop, 0, uv);
      this.videoCropKey = key;
    }
    const group = this.device.createBindGroup({layout: this.videoUpload.getBindGroupLayout(0), entries: [
      {binding: 0, resource: this.device.importExternalTexture({source: frame})},
      {binding: 1, resource: this.sampler},
      {binding: 2, resource: {buffer: this.videoCrop}},
    ]});
    const encoder = this.device.createCommandEncoder({label: 'camera upload'});
    const view = this.cached(this.ringViews, slot.texture, () => slot.texture.createView());
    const pass = encoder.beginRenderPass({colorAttachments: [{view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1]}]});
    pass.setPipeline(this.videoUpload);
    pass.setBindGroup(0, group);
    pass.draw(3);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  // The frame an inference has just started on. Its pyramid is what later frames warp from.
  captureKey(frameId) {
    this.motion?.captureKey(frameId, this.ringTexture(frameId));
  }

  setMaskFrame(frameId) {
    this.maskFrameId = frameId;
    this.motion?.setMaskFrame(frameId);
  }

  textureId(texture) {
    let id = this.textureSerial.get(texture);
    if (id === undefined) this.textureSerial.set(texture, id = this.nextTextureSerial++);
    return id;
  }

  cached(map, key, make) {
    let value = map.get(key);
    if (!value) {
      value = make();
      map.set(key, value);
    }
    return value;
  }

  downFrom(source, mask, flow) {
    let cache = this.downCache.get(source);
    if (!cache) {
      cache = new Map();
      this.downCache.set(source, cache);
    }
    const key = this.textureId(mask) + ':' + this.textureId(flow);
    return this.cached(cache, key, () => this.device.createBindGroup({layout: this.downsample.getBindGroupLayout(0), entries: [
      {binding: 0, resource: this.sampler},
      {binding: 1, resource: source.createView()},
      {binding: 2, resource: {buffer: this.downWindow}},
      {binding: 3, resource: mask.createView()},
      {binding: 4, resource: flow.createView()}]}));
  }

  reducedFrom(texture, axis) {
    let cache = this.reducedCache.get(texture);
    if (!cache) {
      cache = new Map();
      this.reducedCache.set(texture, cache);
    }
    const buffer = axis === 'h' ? this.reducedStep : this.reducedDown;
    return this.cached(cache, axis, () => this.device.createBindGroup({layout: this.activeBlur.getBindGroupLayout(0), entries: [
      {binding: 0, resource: this.sampler}, {binding: 1, resource: texture.createView()}, {binding: 2, resource: {buffer}}]}));
  }

  compositeFrom(source, flow, currentLuma, keyLuma, keyFrame, blurTexture, maskTexture) {
    let cache = this.compositeCache.get(source);
    if (!cache) {
      cache = new Map();
      this.compositeCache.set(source, cache);
    }
    const background = this.mode === 'image' && this.imageTexture ? this.imageTexture : blurTexture;
    const key = `${this.textureId(maskTexture)}:${this.textureId(background)}:${this.textureId(flow)}:${this.textureId(currentLuma)}:${this.textureId(keyLuma)}:${this.textureId(keyFrame)}`;
    return this.cached(cache, key, () => this.device.createBindGroup({layout: this.composite.getBindGroupLayout(0), entries: [
      {binding: 0, resource: this.sampler}, {binding: 1, resource: source.createView()}, {binding: 2, resource: maskTexture.createView()},
      {binding: 3, resource: background.createView()}, {binding: 4, resource: {buffer: this.params}}, {binding: 5, resource: flow.createView()},
      {binding: 6, resource: currentLuma.createView()}, {binding: 7, resource: keyLuma.createView()},
      {binding: 8, resource: keyFrame.createView()}]}));
  }

  draw(refine, view, {frameId = -1, motion = false, hold = this.hold} = {}) {
    if (Boolean(hold) !== this.hold) this.setHold(hold);
    const maskTexel=[1/this.maskTexture.width,1/this.maskTexture.height];
    const encoder=this.device.createCommandEncoder({label:'pixel-lab composite'});
    const steadied = this.settleHold(encoder);
    const maskSource = steadied ?? this.maskTexture;
    const live = this.ringTexture(frameId);
    const matched = this.maskFrameId >= 0 ? this.ringTexture(this.maskFrameId) : null;
    // Warp only when it can take the mask from its own frame onto this newer one.
    // Otherwise show the camera frame the mask was measured on. The newest frame
    // with an older mask is the lag, so a missing match repeats the last pair.
    const warped = Boolean(motion && live && this.motion?.encode(encoder, frameId, live));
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
    const keyLuma = warped ? this.motion.keyLuma(this.motion.maskFrameId) : null;
    const keyFrame = warped ? this.ringTexture(this.motion.maskFrameId) : null;
    const params=new ArrayBuffer(64);
    new Float32Array(params,0,6).set([...this.colour,1,...maskTexel]);
    new Uint32Array(params,24,6).set([MODES[view==='mask'?'mask':this.mode],refine?1:0,warped?1:0,keyFrame?1:0,steadied?1:0,0]);
    const replacement = this.harmonize && view !== 'mask' && (this.mode === 'colour' || this.mode === 'image');
    const ambient = this.mode === 'colour' ? this.colour : this.imageAmbient;
    new Float32Array(params,48,4).set([...ambient, replacement ? HARMONIZE_STRENGTH : 0]);
    const paramsBytes = new Uint8Array(params);
    if (!this.lastParamsBytes || !bytesEqual(this.lastParamsBytes, paramsBytes)) {
      this.device.queue.writeBuffer(this.params,0,params);
      this.lastParamsBytes = paramsBytes.slice();
    }
    const flow = warped ? this.motion.flowTexture : this.noFlow;
    const currentLuma = keyLuma ? this.motion.currentLuma : this.noFlow;
    const boundKey = keyLuma ?? this.noFlow;
    const boundFrame = keyFrame ?? source;
    const viewOf = (tex) => {
      let v = this.blurViewCache.get(tex);
      if (!v) { v = tex.createView(); this.blurViewCache.set(tex, v); }
      return v;
    };
    const pass=(attachmentView,pipeline,bind)=>{
      const render=encoder.beginRenderPass({colorAttachments:[{view:attachmentView,loadOp:'clear',storeOp:'store',clearValue:[0,0,0,1]}]});
      render.setPipeline(pipeline);render.setBindGroup(0,bind);render.draw(3);render.end();
    };
    let blurTexture = this.noFlow;
    if(this.mode==='blur'&&view!=='mask') {
      const [shrunk, horizontal] = this.reduced;
      this.device.queue.writeBuffer(this.downWindow, 0, new Float32Array([this.width / shrunk.width, this.height / shrunk.height, warped ? 1 : 0, 0]));
      pass(viewOf(shrunk), this.downsample, this.downFrom(source, maskSource, flow));
      pass(viewOf(horizontal), this.activeBlur, this.reducedFrom(shrunk, 'h'));
      pass(viewOf(shrunk), this.activeBlur, this.reducedFrom(horizontal, 'v'));
      blurTexture = shrunk;
    }
    const outTex = this.context.getCurrentTexture();
    if (this.outputTex !== outTex) { this.outputTex = outTex; this.outputView = outTex.createView(); }
    pass(this.outputView,this.composite,this.compositeFrom(source, flow, currentLuma, boundKey, boundFrame, blurTexture, maskSource));
    const props = view === 'mask' || !this.props ? {enabled: false} : this.props.encode(encoder, this.context.getCurrentTexture(), maskSource);   // fx-sdk: head-locked props pass (pulsefx-compositor/prop-pass.mjs), before the logo; maskSource: 'behind the person' props
    const overlay = this.encodeOverlay(encoder);   // fx-sdk: final pass, on every drawn frame (live, held, warped, mask view)
    this.device.queue.submit([encoder.finish()]);
    return {warped, held, synced, presented: presentationKey(picture), overlay, props};
  }

  // ---- fx-sdk adaptation (listed): logo overlay, pulsefx-compositor/DESIGN.md. One logo, uploaded once; toggling only flips
  // a flag (no re-upload, no pipeline rebuild). The pass copies the logo's rectangle of the frame just composited
  // (a pass cannot sample its own target) and draws a quad over that rectangle only.
  ensureCanvasCopySrc() {
    if (this.canvasCopySrc) return;
    this.context.configure({device: this.device, format: this.format, alphaMode: 'opaque', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC});
    this.canvasCopySrc = true;
  }

  setOverlay({bitmap, anchor, offset, size, opacity, blend, enabled} = {}) {
    this.ensureCanvasCopySrc();
    const opts = normaliseOverlay({anchor, offset, size, opacity, blend}, this.overlay?.opts ?? OVERLAY_DEFAULTS);
    if (bitmap) {
      if (!(bitmap.width > 0 && bitmap.height > 0)) throw new Error('The logo has no pixels.');
      if (Math.max(bitmap.width, bitmap.height) > MAX_SIDE) throw new RangeError(`The logo is ${bitmap.width}×${bitmap.height}; its longer side is capped at ${MAX_SIDE} px.`);
      this.overlayTexture?.destroy();
      this.overlayTexture = this.device.createTexture({size: [bitmap.width, bitmap.height], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT});
      this.device.queue.copyExternalImageToTexture({source: bitmap}, {texture: this.overlayTexture, premultipliedAlpha: false}, [bitmap.width, bitmap.height]);
      this.overlayLogo = {width: bitmap.width, height: bitmap.height};
      this.overlayBind = null;
    }
    if (!this.overlayTexture) throw new Error('setOverlay needs a logo bitmap first.');
    this.overlay = {opts, enabled: enabled ?? this.overlay?.enabled ?? true};
    const rect = overlayRect({frameWidth: this.width, frameHeight: this.height, logoWidth: this.overlayLogo.width, logoHeight: this.overlayLogo.height, ...opts});
    if (!this.overlayUnder || this.overlayUnder.width !== rect.width || this.overlayUnder.height !== rect.height) {
      this.overlayUnder?.destroy();
      this.overlayUnder = this.device.createTexture({size: [rect.width, rect.height], format: this.format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
      this.overlayBind = null;
    }
    this.overlayRectPx = rect;
    if (!this.overlayParams) this.overlayParams = this.device.createBuffer({size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
    const params = new ArrayBuffer(32);
    new Float32Array(params, 0, 6).set([rect.x, rect.y, rect.width, rect.height, this.width, this.height]);
    new Uint32Array(params, 24, 1)[0] = BLENDS[opts.blend];
    new Float32Array(params, 28, 1)[0] = opts.opacity;
    this.device.queue.writeBuffer(this.overlayParams, 0, params);
    if (!this.overlayBind) this.overlayBind = this.device.createBindGroup({layout: this.overlayPipeline.getBindGroupLayout(0), entries: [
      {binding: 0, resource: this.sampler}, {binding: 1, resource: this.overlayUnder.createView()},
      {binding: 2, resource: this.overlayTexture.createView()}, {binding: 3, resource: {buffer: this.overlayParams}}]});
  }

  clearOverlay() {
    this.overlayTexture?.destroy(); this.overlayUnder?.destroy();
    this.overlayTexture = this.overlayUnder = this.overlayBind = this.overlayLogo = this.overlayRectPx = null;
    this.overlay = null;
  }

  overlayState() {
    return {enabled: Boolean(this.overlay?.enabled && this.overlayTexture), resident: Boolean(this.overlayTexture), blend: this.overlay?.opts.blend ?? null,
      rect: this.overlayRectPx ?? null, logo: this.overlayLogo ?? null, opacity: this.overlay?.opts.opacity ?? null, anchor: this.overlay?.opts.anchor ?? null};
  }

  encodeOverlay(encoder) {
    if (!this.overlay?.enabled || !this.overlayBind) return {enabled: false};
    const started = performance.now();
    const target = this.context.getCurrentTexture(), r = this.overlayRectPx;
    encoder.copyTextureToTexture({texture: target, origin: {x: r.x, y: r.y}}, {texture: this.overlayUnder}, [r.width, r.height]);
    const render = encoder.beginRenderPass({colorAttachments: [{view: target.createView(), loadOp: 'load', storeOp: 'store'}]});
    render.setPipeline(this.overlayPipeline); render.setBindGroup(0, this.overlayBind); render.draw(6); render.end();
    return {enabled: true, blend: this.overlay.opts.blend, width: r.width, height: r.height, encodeMs: performance.now() - started};
  }
}
