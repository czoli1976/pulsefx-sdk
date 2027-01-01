struct Sim { a: f32, b: f32, tx: f32, ty: f32, confidence: f32, pad0: f32, pad1: f32, pad2: f32 };
struct Grid { size: vec2f, pad: vec2f };
fn body(sim: Sim, p: vec2f) -> vec2f {
  let k = vec2f(sim.a * p.x - sim.b * p.y + sim.tx, sim.b * p.x + sim.a * p.y + sim.ty);
  return k - p;
}
@group(0) @binding(0) var<storage, read> sim: Sim;
@group(0) @binding(1) var<uniform> grid: Grid;
@group(0) @binding(2) var dst: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let coarse = vec2f(textureDimensions(dst));
  if (any(id.xy >= vec2u(textureDimensions(dst)))) { return; }
  let p = (vec2f(id.xy) + 0.5) / coarse * grid.size;
  let flow = body(sim, p) * coarse / grid.size;
  textureStore(dst, id.xy, vec4f(flow, 0.0, 1.0));
}
