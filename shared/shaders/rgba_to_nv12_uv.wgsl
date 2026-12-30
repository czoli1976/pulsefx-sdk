// Renders an RGBA texture directly into an NV12 interleaved UV plane (Rg8Unorm, BT.601 limited range).
// Uses hardware bilinear filtering on the half-resolution target for a 2x2 box average.
struct VsOut { @builtin(position) position: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  let xy = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var out: VsOut;
  out.position = vec4f(xy * 2.0 - 1.0, 0.0, 1.0);
  out.uv = vec2f(xy.x, 1.0 - xy.y);
  return out;
}

@group(0) @binding(0) var linearSampler: sampler;
@group(0) @binding(1) var rgbaTex: texture_2d<f32>;

@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let c = textureSampleLevel(rgbaTex, linearSampler, in.uv, 0.0).rgb;
  let u = (128.0 - 37.797 * c.r - 74.203 * c.g + 112.0 * c.b) / 255.0;
  let v = (128.0 + 112.0 * c.r - 93.786 * c.g - 18.214 * c.b) / 255.0;
  return vec4f(clamp(u, 0.0, 1.0), clamp(v, 0.0, 1.0), 0.0, 1.0);
}
