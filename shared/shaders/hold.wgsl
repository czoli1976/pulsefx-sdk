// Uncertain-mask hold. Same rule as web/sdk/pulsefx-compositor/mask-hold.mjs.
struct VsOut { @builtin(position) position: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  let xy = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var out: VsOut;
  out.position = vec4f(xy * 2.0 - 1.0, 0.0, 1.0);
  out.uv = vec2f(xy.x, 1.0 - xy.y);
  return out;
}

struct HoldParams { seed: u32, pad0: u32, pad1: u32, pad2: u32 };
@group(0) @binding(0) var currentMask: texture_2d<f32>;
@group(0) @binding(1) var previousMask: texture_2d<f32>;
@group(0) @binding(2) var<uniform> holdParams: HoldParams;

fn uncertainty_of(v: f32) -> f32 {
  let centered = min(abs(v - 0.5) * 2.0, 1.0);
  return 1.0 - centered * centered;
}

@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let coord = vec2i(in.position.xy);
  let raw = textureLoad(currentMask, coord, 0).r;
  let stored = textureLoad(previousMask, coord, 0).r;
  let history = select(stored, raw, holdParams.seed == 1u);
  let blended = raw + (history - raw) * uncertainty_of(raw) * 0.7;
  return vec4f(blended, 0.0, 0.0, 1.0);
}
