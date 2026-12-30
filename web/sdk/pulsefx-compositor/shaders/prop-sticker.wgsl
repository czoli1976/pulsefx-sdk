// Head-anchored 2D sticker (props increment 1). One rotated quad in output pixels (top-left origin), straight alpha
// scaled by opacity; the pipeline blends src-alpha / one-minus-src-alpha over the composited frame.
struct VsOut { @builtin(position) position: vec4f, @location(0) uv: vec2f };
// Sprite sheets (face props batch): `cols`, `rows`, `cell` are scalars (a vec3f would realign the struct to 64 bytes). cols = 0 is a
// still image (the old layout, whose three pad floats were zero); otherwise the quad samples cell `cell` (row-major) of a cols x rows sheet.
struct Sticker { centre: vec2f, half: vec2f, rot: vec2f, frame: vec2f, opacity: f32, cols: f32, rows: f32, cell: f32 };
@group(0) @binding(0) var samp: sampler;
@group(0) @binding(1) var tex: texture_2d<f32>;
@group(0) @binding(2) var<uniform> st: Sticker;
@vertex fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  var corners = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0), vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0));
  let c = corners[i];
  let local = c * st.half;
  let px = st.centre + vec2f(st.rot.x * local.x - st.rot.y * local.y, st.rot.y * local.x + st.rot.x * local.y);
  let ndc = px / st.frame * 2.0 - 1.0;
  var out: VsOut;
  out.position = vec4f(ndc.x, -ndc.y, 0.0, 1.0);
  out.uv = c * 0.5 + 0.5;
  return out;
}
@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  var uv = in.uv;
  if (st.cols >= 1.0) {
    let grid = vec2f(st.cols, st.rows);
    let f = floor(st.cell + 0.5);
    let rc = vec2f(f - floor(f / grid.x) * grid.x, floor(f / grid.x));
    // keep half a texel inside the cell so linear filtering does not bleed from the neighbour
    let size = vec2f(textureDimensions(tex)) / grid;
    let inner = clamp(uv * size, vec2f(0.5), size - vec2f(0.5)) / size;
    uv = (rc + inner) / grid;
  }
  let t = textureSampleLevel(tex, samp, uv, 0.0);
  return vec4f(t.rgb, t.a * st.opacity);
}
