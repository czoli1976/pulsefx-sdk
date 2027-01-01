// Masked background downsample for separable Gaussian blur.
// Stores premultiplied background RGB in rgb and background weight (1 - mask) in alpha.
struct VsOut { @builtin(position) position: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  let xy = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var out: VsOut;
  out.position = vec4f(xy * 2.0 - 1.0, 0.0, 1.0);
  out.uv = vec2f(xy.x, 1.0 - xy.y);
  return out;
}

struct Down { window: vec2f, pad0: f32, pad1: f32 };
@group(0) @binding(0) var linearSampler: sampler;
@group(0) @binding(1) var source: texture_2d<f32>;
@group(0) @binding(2) var maskTex: texture_2d<f32>;
@group(0) @binding(3) var<uniform> down: Down;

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
      let p = clamp((start + vec2f(f32(x), f32(y)) + 0.5) / srcSize, vec2f(0.0), vec2f(1.0));
      let coverage = textureSampleLevel(maskTex, linearSampler, p, 0.0).r;
      let w = 1.0 - coverage;
      sum += textureSampleLevel(source, linearSampler, p, 0.0).rgb * w;
      weight += w;
      count += 1.0;
    }
  }
  let n = max(count, 1e-6);
  return vec4f(sum / n, weight / n);
}
