struct Sim { a: f32, b: f32, tx: f32, ty: f32, confidence: f32, pad0: f32, pad1: f32, pad2: f32 };
@group(0) @binding(0) var samp: sampler;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var<storage, read> sim: Sim;
@group(0) @binding(3) var dst: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= textureDimensions(dst))) { return; }
  let dstSize = vec2f(textureDimensions(dst));
  let scale = dstSize / vec2f(textureDimensions(src));
  let uv = (vec2f(id.xy) + 0.5) / dstSize;
  let flow = textureSampleLevel(src, samp, uv, 0.0).xy * scale;
  textureStore(dst, id.xy, vec4f(flow, sim.confidence, 1.0));
}
