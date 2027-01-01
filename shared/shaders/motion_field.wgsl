struct Sim { a: f32, b: f32, tx: f32, ty: f32, confidence: f32, pad0: f32, pad1: f32, pad2: f32 };
struct Grid { size: vec2f, pad: vec2f };
fn body(sim: Sim, p: vec2f) -> vec2f {
  let k = vec2f(sim.a * p.x - sim.b * p.y + sim.tx, sim.b * p.x + sim.a * p.y + sim.ty);
  return k - p;
}
@group(0) @binding(0) var<storage, read> sim: Sim;
@group(0) @binding(1) var measured: texture_2d<f32>;
@group(0) @binding(2) var dst: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8) fn data(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= textureDimensions(dst))) { return; }
  let p = vec2f(id.xy) + 0.5;
  let m = textureLoad(measured, vec2i(id.xy), 0);
  let motion = body(sim, p);
  let local = sim.confidence > 0.5 && m.z >= 0.35 && m.w >= 0.02 && length(m.xy - motion) < 16.0;
  textureStore(dst, id.xy, vec4f(select(motion, m.xy, local), select(0.0, 1.0, local), 1.0));
}
