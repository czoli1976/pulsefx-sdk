// Canonical PulseFX compositor pass (colour / blur / mask / image / none).
// Matches web/sdk/pulsefx-video/compositor.js (FOREGROUND_BIAS, bilateral refine, colour harmonization).
struct VsOut { @builtin(position) position: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  let xy = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var out: VsOut;
  out.position = vec4f(xy * 2.0 - 1.0, 0.0, 1.0);
  out.uv = vec2f(xy.x, 1.0 - xy.y);
  return out;
}

const FOREGROUND_BIAS: f32 = 0.035;
const BILATERAL_RADIUS: i32 = 5;
const BILATERAL_SPACE: f32 = 28.125; // 4.5 * (5/2)^2
const BILATERAL_COLOR: f32 = 0.02;

struct Params {
  colour: vec4f,
  maskTexel: vec2f,
  mode: u32,    // 0 = colour, 1 = blur, 2 = mask, 3 = image, 4 = none
  refine: u32,
  held: u32,
  pad0: u32,
  pad1: u32,
  harmon: vec4f, // rgb = ambient bg colour, w = strength [0..1]
};

@group(0) @binding(0) var linearSampler: sampler;
@group(0) @binding(1) var frameTex: texture_2d<f32>;
@group(0) @binding(2) var maskTex: texture_2d<f32>;
@group(0) @binding(3) var bgTex: texture_2d<f32>;
@group(0) @binding(4) var<uniform> params: Params;

fn lumaOf(color: vec3f) -> f32 {
  return dot(color, vec3f(0.299, 0.587, 0.114));
}

fn harmonized(color: vec3f) -> vec3f {
  let strength = params.harmon.w;
  if (strength <= 0.0) { return color; }
  let ambient = params.harmon.rgb;
  let fgLuma = lumaOf(color);
  let ambientLuma = lumaOf(ambient);
  let shifted = vec3f(fgLuma) + mix(color - vec3f(fgLuma), ambient - vec3f(ambientLuma), strength);
  return clamp(shifted + vec3f(fgLuma - lumaOf(shifted)), vec3f(0.0), vec3f(1.0));
}

fn refinedAlpha(uv: vec2f, centre: vec3f) -> f32 {
  var sum = 0.0;
  var total = 0.0;
  for (var y = -BILATERAL_RADIUS; y <= BILATERAL_RADIUS; y++) {
    for (var x = -BILATERAL_RADIUS; x <= BILATERAL_RADIUS; x++) {
      let offset = vec2f(f32(x), f32(y));
      let p = clamp(uv + offset * params.maskTexel, vec2f(0.0), vec2f(1.0));
      let d = textureSampleLevel(frameTex, linearSampler, p, 0.0).rgb - centre;
      let w = exp(-dot(offset, offset) / BILATERAL_SPACE - dot(d, d) / BILATERAL_COLOR);
      sum += w * textureSampleLevel(maskTex, linearSampler, p, 0.0).r;
      total += w;
    }
  }
  return sum / max(total, 1e-6);
}

@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let fg = textureSampleLevel(frameTex, linearSampler, in.uv, 0.0).rgb;
  if (params.mode == 4u) { return vec4f(fg, 1.0); }

  var alpha = textureSampleLevel(maskTex, linearSampler, in.uv, 0.0).r;
  if (params.refine != 0u) { alpha = refinedAlpha(in.uv, fg); }
  if (params.held != 0u) { alpha = smoothstep(0.26, 0.72, alpha + 0.035); }
  if (params.mode == 2u) { return vec4f(vec3f(alpha), 1.0); }

  var bg = params.colour.rgb;
  if (params.mode == 1u) {
    bg = textureSampleLevel(bgTex, linearSampler, in.uv, 0.0).rgb;
  } else if (params.mode == 3u) {
    let frameSize = vec2f(textureDimensions(frameTex));
    let imageSize = vec2f(textureDimensions(bgTex));
    let coverScale = max(frameSize.x / imageSize.x, frameSize.y / imageSize.y);
    let uvScale = frameSize / (imageSize * coverScale);
    let imageUv = (in.uv - vec2f(0.5)) * uvScale + vec2f(0.5);
    bg = textureSampleLevel(bgTex, linearSampler, imageUv, 0.0).rgb;
  }
  let soft = alpha > 0.0 && alpha < 1.0;
  let coverage = select(alpha, clamp(alpha + FOREGROUND_BIAS, 0.0, 1.0), soft);
  return vec4f(mix(bg, harmonized(fg), coverage), 1.0);
}
