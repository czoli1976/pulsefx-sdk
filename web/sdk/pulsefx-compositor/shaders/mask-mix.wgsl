// Mask composite used by each side of a crossfade. mode 0 = solid colour, 1 = sampled background.
struct VsOut { @builtin(position) position: vec4f, @location(0) uv: vec2f };
struct Mix { colour: vec4f, mode: u32, pad0: u32, pad1: u32, pad2: u32 };
@group(0) @binding(0) var samp: sampler;
@group(0) @binding(1) var cameraTex: texture_2d<f32>;
@group(0) @binding(2) var maskTex: texture_2d<f32>;
@group(0) @binding(3) var bgTex: texture_2d<f32>;
@group(0) @binding(4) var<uniform> mixp: Mix;
@vertex fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  let xy = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var out: VsOut;
  out.position = vec4f(xy * 2.0 - 1.0, 0.0, 1.0);
  out.uv = vec2f(xy.x, 1.0 - xy.y);
  return out;
}
@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let cam = textureSampleLevel(cameraTex, samp, in.uv, 0.0).rgb;
  let m = textureSampleLevel(maskTex, samp, in.uv, 0.0).r;
  let bg = select(mixp.colour.rgb, textureSampleLevel(bgTex, samp, in.uv, 0.0).rgb, mixp.mode == 1u);
  return vec4f(mix(bg, cam, m), 1.0);
}
