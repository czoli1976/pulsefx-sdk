// Compute shader: resize RGBA texture to NCHW f32 tensor buffer with mean/std normalization.
struct PrepParams {
  out_w: u32,
  out_h: u32,
  pad0: u32,
  pad1: u32,
  mean: vec4f,
  inv_std: vec4f,
};

@group(0) @binding(0) var linearSampler: sampler;
@group(0) @binding(1) var srcTex: texture_2d<f32>;
@group(0) @binding(2) var<storage, read_write> outBuf: array<f32>;
@group(0) @binding(3) var<uniform> params: PrepParams;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= params.out_w || gid.y >= params.out_h) { return; }
  let uv = (vec2f(f32(gid.x), f32(gid.y)) + 0.5) / vec2f(f32(params.out_w), f32(params.out_h));
  let c = textureSampleLevel(srcTex, linearSampler, uv, 0.0).rgb;
  let plane = params.out_w * params.out_h;
  let idx = gid.y * params.out_w + gid.x;
  outBuf[idx] = (c.r - params.mean.r) * params.inv_std.r;
  outBuf[plane + idx] = (c.g - params.mean.g) * params.inv_std.g;
  outBuf[plane * 2u + idx] = (c.b - params.mean.b) * params.inv_std.b;
}
