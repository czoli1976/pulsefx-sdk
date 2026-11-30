// One separable gaussian. Radius and sigma are uniforms; the loop is a fixed 12 taps.
// PixelLab baked this into two shaders: low is radius 10 / sigma 5, high is radius 12 / sigma 6.
// Taps outside `radius` weigh 0, so those presets match the baked loops.
struct VsOut { @builtin(position) position: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  let xy = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var out: VsOut;
  out.position = vec4f(xy * 2.0 - 1.0, 0.0, 1.0);
  out.uv = vec2f(xy.x, 1.0 - xy.y);
  return out;
}
struct Blur { step: vec2f, sigma: f32, radius: f32 };
@group(0) @binding(0) var linearSampler: sampler;
@group(0) @binding(1) var source: texture_2d<f32>;
@group(0) @binding(2) var<uniform> blur: Blur;
@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  var sum = vec3f(0.0);
  var total = 0.0;
  let denom = max(2.0 * blur.sigma * blur.sigma, 1e-6);
  for (var i = -12; i <= 12; i++) {
    let r = f32(i);
    let w = select(0.0, exp(-r * r / denom), abs(r) <= blur.radius);
    sum += w * textureSampleLevel(source, linearSampler, in.uv + r * blur.step, 0.0).rgb;
    total += w;
  }
  return vec4f(sum / max(total, 1e-6), 1.0);
}
