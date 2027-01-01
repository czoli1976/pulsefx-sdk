// Warp a mask from the inference frame onto the current camera frame.
struct VsOut { @builtin(position) position: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  let xy = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var out: VsOut;
  out.position = vec4f(xy * 2.0 - 1.0, 0.0, 1.0);
  out.uv = vec2f(xy.x, 1.0 - xy.y);
  return out;
}

@group(0) @binding(0) var linearSampler: sampler;
@group(0) @binding(1) var maskTex: texture_2d<f32>;
@group(0) @binding(2) var flowTex: texture_2d<f32>;

@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let flow = textureSampleLevel(flowTex, linearSampler, in.uv, 0.0);
  let shift = select(vec2f(0.0), flow.xy / vec2f(textureDimensions(flowTex)), flow.z >= 0.35);
  let alpha = textureSampleLevel(maskTex, linearSampler, in.uv + shift, 0.0).r;
  return vec4f(alpha, 0.0, 0.0, 1.0);
}
