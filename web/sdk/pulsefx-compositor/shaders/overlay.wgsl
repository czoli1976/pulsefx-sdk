// Logo overlay, drawn as the compositor's final pass over the logo's rectangle only.
// Ported from fx-sdk main fx-compositor/shaders/overlay.wgsl (alpha / multiply / soft-light, same maths), changed to:
//  - draw a quad covering `over.rect` (pixels, top-left origin) instead of a full-screen triangle, so only logo pixels run;
//  - read the scene under the logo from `scene_tex`, a copy of just that rectangle of the composited frame
//    (a render pass cannot sample its own target), not from a full-frame texture;
//  - scale the logo's straight (non-premultiplied) alpha by `over.opacity`.
// blend: 0 alpha, 1 multiply, 2 soft-light.
struct VsOut { @builtin(position) position: vec4f, @location(0) uv: vec2f };
struct Over { rect: vec4f, frame: vec2f, blend: u32, opacity: f32 };
@group(0) @binding(0) var samp: sampler;
@group(0) @binding(1) var scene_tex: texture_2d<f32>;
@group(0) @binding(2) var over_tex: texture_2d<f32>;
@group(0) @binding(3) var<uniform> over: Over;
@vertex fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  var corners = array<vec2f, 6>(vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0), vec2f(0.0, 1.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0));
  let c = corners[i];
  let px = over.rect.xy + c * over.rect.zw;
  let ndc = px / over.frame * 2.0 - 1.0;
  var out: VsOut;
  out.position = vec4f(ndc.x, -ndc.y, 0.0, 1.0);
  out.uv = c;
  return out;
}
fn softlight(a: f32, b: f32) -> f32 {
  if (b <= 0.5) { return a - (1.0 - 2.0 * b) * a * (1.0 - a); }
  let d = select(sqrt(a), ((16.0 * a - 12.0) * a + 4.0) * a, a <= 0.25);
  return a + (2.0 * b - 1.0) * (d - a);
}
@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let base = textureSampleLevel(scene_tex, samp, in.uv, 0.0).rgb;
  let o = textureSampleLevel(over_tex, samp, in.uv, 0.0);
  let a = o.a * over.opacity;
  var rgb = mix(base, o.rgb, a);
  if (over.blend == 1u) { rgb = base * mix(vec3f(1.0), o.rgb, a); }
  if (over.blend == 2u) {
    let s = vec3f(softlight(base.r, o.r), softlight(base.g, o.g), softlight(base.b, o.b));
    rgb = mix(base, s, a);
  }
  return vec4f(rgb, 1.0);
}
