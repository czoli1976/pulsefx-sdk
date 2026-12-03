// One submission blends the previous and next composites of the same camera frame.
struct VsOut { @builtin(position) position: vec4f, @location(0) uv: vec2f };
struct Fade { weight: f32, pad0: f32, pad1: f32, pad2: f32 };
@group(0) @binding(0) var samp: sampler;
@group(0) @binding(1) var older: texture_2d<f32>;
@group(0) @binding(2) var newer: texture_2d<f32>;
@group(0) @binding(3) var<uniform> fade: Fade;
@vertex fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  let xy = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var out: VsOut;
  out.position = vec4f(xy * 2.0 - 1.0, 0.0, 1.0);
  out.uv = vec2f(xy.x, 1.0 - xy.y);
  return out;
}
@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let a = textureSampleLevel(older, samp, in.uv, 0.0).rgb;
  let b = textureSampleLevel(newer, samp, in.uv, 0.0).rgb;
  return vec4f(mix(a, b, fade.weight), 1.0);
}
