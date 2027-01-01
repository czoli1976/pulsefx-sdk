struct Step { scale: f32, lambda: f32, maxStep: f32, pad: f32 };
@group(0) @binding(0) var samp: sampler;
@group(0) @binding(1) var tmpl: texture_2d<f32>;
@group(0) @binding(2) var key: texture_2d<f32>;
@group(0) @binding(3) var flowIn: texture_2d<f32>;
@group(0) @binding(4) var flowOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(5) var<uniform> step: Step;
fn at(q: vec2i, size: vec2i) -> f32 { return textureLoad(tmpl, clamp(q, vec2i(0), size - 1), 0).r; }
@compute @workgroup_size(8, 8) fn lk(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i(textureDimensions(flowOut));
  let pix = vec2i(id.xy);
  if (any(pix >= size)) { return; }
  let fsize = vec2f(size);
  let d = textureSampleLevel(flowIn, samp, (vec2f(pix) + 0.5) / fsize, 0.0).xy * step.scale;
  var h = vec3f(0.0);
  var b = vec2f(0.0);
  var err = 0.0;
  for (var y = -3; y <= 3; y++) {
    for (var x = -3; x <= 3; x++) {
      let q = pix + vec2i(x, y);
      let g = 0.5 * vec2f(at(q + vec2i(1, 0), size) - at(q - vec2i(1, 0), size),
                          at(q + vec2i(0, 1), size) - at(q - vec2i(0, 1), size));
      let e = at(q, size) - textureSampleLevel(key, samp, (vec2f(q) + 0.5 + d) / fsize, 0.0).r;
      h += vec3f(g.x * g.x, g.x * g.y, g.y * g.y);
      b += g * e;
      err += abs(e);
    }
  }
  // Smallest eigenvalue of the gradient outer product, before the damper. Flat skin is near 0.
  let det = h.x * h.z - h.y * h.y;
  let trace = h.x + h.z;
  let minEig = 0.5 * trace - sqrt(max(0.25 * trace * trace - det, 0.0));
  h.x += step.lambda;
  h.z += step.lambda;
  var delta = vec2f(h.z * b.x - h.y * b.y, h.x * b.y - h.y * b.x) / (h.x * h.z - h.y * h.y);
  let len = length(delta);
  if (len > step.maxStep) { delta *= step.maxStep / len; }
  // Mean absolute luma error in the window. Under 0.06 the shift is trusted; over 0.22 it is
  // dropped. A fast hand is motion-blurred and sits between those, so it still has to move.
  let confidence = 1.0 - smoothstep(0.06, 0.22, err / 49.0);
  // No texture in both directions: do not invent a step. A straight edge and bare skin keep
  // the coarser motion when the colours still match, which is what stops the face tearing.
  if (minEig < 0.02) { delta = vec2f(0.0); }
  // .w is the corner strength. The body fit uses it and ignores flat skin and straight edges.
  textureStore(flowOut, id.xy, vec4f(d + delta, confidence, minEig));
}
