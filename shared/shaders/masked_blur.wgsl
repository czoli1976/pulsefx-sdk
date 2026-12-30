// Weighted separable Gaussian blur for background targets.
// Expects premultiplied background RGB in rgb and background weight in alpha.
// When `divide > 0.0` (vertical pass), divides colour by accumulated weight.
struct VsOut { @builtin(position) position: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  let xy = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var out: VsOut;
  out.position = vec4f(xy * 2.0 - 1.0, 0.0, 1.0);
  out.uv = vec2f(xy.x, 1.0 - xy.y);
  return out;
}

struct Blur { step: vec2f, sigma: f32, radius: f32, divide: f32, pad0: f32, pad1: f32, pad2: f32 };
@group(0) @binding(0) var linearSampler: sampler;
@group(0) @binding(1) var source: texture_2d<f32>;
@group(0) @binding(2) var<uniform> blur: Blur;

@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  var num = vec3f(0.0);
  var den = 0.0;
  var kern = 0.0;
  let denom = max(2.0 * blur.sigma * blur.sigma, 1e-6);
  for (var i = -12; i <= 12; i++) {
    let r = f32(i);
    let w = select(0.0, exp(-r * r / denom), abs(r) <= blur.radius);
    let s = textureSampleLevel(source, linearSampler, clamp(in.uv + r * blur.step, vec2f(0.0), vec2f(1.0)), 0.0);
    num += w * s.rgb;
    den += w * s.a;
    kern += w;
  }
  let scale = max(kern, 1e-6);
  let colour = num / scale;
  let weight = den / scale;
  if (blur.divide > 0.0) {
    if (weight <= 1e-4) {
      return vec4f(textureSampleLevel(source, linearSampler, in.uv, 0.0).rgb / max(textureSampleLevel(source, linearSampler, in.uv, 0.0).a, 1e-4), 1.0);
    }
    return vec4f(colour / weight, 1.0);
  }
  return vec4f(colour, weight);
}
