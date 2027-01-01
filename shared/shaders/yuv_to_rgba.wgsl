// BT.601 limited-range I420 (three R8Unorm textures) -> RGBA.
struct VsOut { @builtin(position) position: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  let xy = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var out: VsOut;
  out.position = vec4f(xy * 2.0 - 1.0, 0.0, 1.0);
  out.uv = vec2f(xy.x, 1.0 - xy.y);
  return out;
}

@group(0) @binding(0) var linearSampler: sampler;
@group(0) @binding(1) var yTex: texture_2d<f32>;
@group(0) @binding(2) var uTex: texture_2d<f32>;
@group(0) @binding(3) var vTex: texture_2d<f32>;

@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let y = textureSampleLevel(yTex, linearSampler, in.uv, 0.0).r;
  let u = textureSampleLevel(uTex, linearSampler, in.uv, 0.0).r - 128.0 / 255.0;
  let v = textureSampleLevel(vTex, linearSampler, in.uv, 0.0).r - 128.0 / 255.0;
  // BT.601 full/video-friendly standard conversion matching libyuv I420ToABGR closely.
  let yc = 1.16438356 * (y - 16.0 / 255.0);
  let r = yc + 1.59602678 * v;
  let g = yc - 0.39176229 * u - 0.81296764 * v;
  let b = yc + 2.01723214 * u;
  return vec4f(clamp(vec3f(r, g, b), vec3f(0.0), vec3f(1.0)), 1.0);
}
