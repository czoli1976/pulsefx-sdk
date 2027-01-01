struct Sim { a: f32, b: f32, tx: f32, ty: f32, confidence: f32, pad0: f32, pad1: f32, pad2: f32 };
@group(0) @binding(0) var measured: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> sim: Sim;
var<workgroup> part: array<f32, 768>;
@compute @workgroup_size(64) fn main(@builtin(local_invocation_id) lid: vec3u) {
  let size = vec2i(textureDimensions(measured));
  let n = size.x * size.y;
  var sw = 0.0; var sx = 0.0; var sy = 0.0; var su = 0.0; var sv = 0.0;
  var sxx = 0.0; var syy = 0.0; var sxu = 0.0; var syv = 0.0; var sxv = 0.0; var syu = 0.0;
  for (var i = i32(lid.x); i < n; i = i + 64) {
    let pix = vec2i(i % size.x, i / size.x);
    let s = textureLoad(measured, pix, 0);
    let w = select(0.0, s.w, s.z >= 0.35 && s.w >= 0.02);
    if (w == 0.0) { continue; }
    let c = vec2f(pix) + 0.5;
    let k = c + s.xy;
    sw += w; sx += w * c.x; sy += w * c.y; su += w * k.x; sv += w * k.y;
    sxx += w * c.x * c.x; syy += w * c.y * c.y;
    sxu += w * c.x * k.x; syv += w * c.y * k.y; sxv += w * c.x * k.y; syu += w * c.y * k.x;
  }
  let base = lid.x * 12u;
  part[base] = sw; part[base + 1u] = sx; part[base + 2u] = sy; part[base + 3u] = su;
  part[base + 4u] = sv; part[base + 5u] = sxx; part[base + 6u] = syy; part[base + 7u] = sxu;
  part[base + 8u] = syv; part[base + 9u] = sxv; part[base + 10u] = syu;
  workgroupBarrier();
  if (lid.x != 0u) { return; }
  sw = 0.0; sx = 0.0; sy = 0.0; su = 0.0; sv = 0.0;
  sxx = 0.0; syy = 0.0; sxu = 0.0; syv = 0.0; sxv = 0.0; syu = 0.0;
  for (var t = 0u; t < 64u; t = t + 1u) {
    let o = t * 12u;
    sw += part[o]; sx += part[o + 1u]; sy += part[o + 2u]; su += part[o + 3u];
    sv += part[o + 4u]; sxx += part[o + 5u]; syy += part[o + 6u]; sxu += part[o + 7u];
    syv += part[o + 8u]; sxv += part[o + 9u]; syu += part[o + 10u];
  }
  var a = 1.0; var b = 0.0; var tx = 0.0; var ty = 0.0; var confidence = 0.0;
  if (sw >= 6.0) {
    let mx = sx / sw; let my = sy / sw; let mu = su / sw; let mv = sv / sw;
    let den = sxx - sw * mx * mx + syy - sw * my * my;
    if (den >= 4.0) {
      a = (sxu + syv - sw * (mx * mu + my * mv)) / den;
      b = (sxv - syu - sw * (mx * mv - my * mu)) / den;
      tx = mu - a * mx + b * my;
      ty = mv - b * mx - a * my;
      let scale = length(vec2f(a, b));
      let shift = length(vec2f(tx, ty));
      if (scale > 0.8 && scale < 1.25 && shift < 40.0) { confidence = 1.0; }
    }
  }
  if (confidence == 0.0) { a = 1.0; b = 0.0; tx = 0.0; ty = 0.0; }
  sim.a = a; sim.b = b; sim.tx = tx; sim.ty = ty; sim.confidence = confidence;
}
