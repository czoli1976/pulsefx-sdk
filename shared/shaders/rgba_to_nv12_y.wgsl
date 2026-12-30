// Renders an RGBA texture directly into an NV12 Y plane (R8Unorm, BT.601 limited range).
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
  let y = (16.0 + 65.481 * c.r + 128.553 * c.g + 24.966 * c.b) / 255.0;
  return vec4f(clamp(y, 0.0, 1.0), 0.0, 0.0, 1.0);
}
