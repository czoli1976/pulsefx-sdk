@group(0) @binding(0) var dataTex: texture_2d<f32>;
@group(0) @binding(1) var est: texture_2d<f32>;
@group(0) @binding(2) var dst: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i(textureDimensions(dst));
  let pix = vec2i(id.xy);
  if (any(pix >= size)) { return; }
  let sample = textureLoad(dataTex, pix, 0);
  var sum = vec2f(0.0);
  var n = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      if (x == 0 && y == 0) { continue; }
      sum += textureLoad(est, clamp(pix + vec2i(x, y), vec2i(0), size - 1), 0).xy;
      n += 1.0;
    }
  }
  // A textured cell keeps its own measurement. Bare skin takes the cells around it,
  // which is the body motion the field was filled with.
  let w = sample.z;
  let flow = (w * sample.xy + sum) / (w + n);
  textureStore(dst, pix, vec4f(flow, w, 1.0));
}
