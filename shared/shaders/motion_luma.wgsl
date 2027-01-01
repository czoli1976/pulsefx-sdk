@group(0) @binding(0) var samp: sampler;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var dst: texture_storage_2d<rgba16float, write>;
fn centre(id: vec3u) -> vec2f { return (vec2f(id.xy) + 0.5) / vec2f(textureDimensions(dst)); }
@compute @workgroup_size(8, 8) fn luma(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= textureDimensions(dst))) { return; }
  let c = textureSampleLevel(src, samp, centre(id), 0.0).rgb;
  textureStore(dst, id.xy, vec4f(dot(c, vec3f(0.299, 0.587, 0.114)), 0.0, 0.0, 1.0));
}
@compute @workgroup_size(8, 8) fn down(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= textureDimensions(dst))) { return; }
  textureStore(dst, id.xy, vec4f(textureSampleLevel(src, samp, centre(id), 0.0).r, 0.0, 0.0, 1.0));
}
