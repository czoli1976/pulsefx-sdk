// Procedural palm flame (neon-abstract pack). Same shape as fx-compositor/shaders/overlay.wgsl: a quad over `fl.rect`
// (pixels, top-left origin) reading the scene under it from `scene_tex`, a copy of just that rectangle (a render pass
// cannot sample its own target). Three flame layers (outer / mid / core) from periodic value-noise fBm, rising embers,
// a soft glow and a heat shimmer that warps the scene above the flame. Light is added to the scene (additive).
// Everything is periodic in `fl.loop_s` seconds, so the same shader also renders a seamless sprite-sheet loop.
// Audio flame batch (29 Nov 2026, fx-sdk copy only): `level` (0..1, the audio level after sensitivity) scales the height,
// brightness, core and ember count by 1 + gain x level (gains g_*). level 0 gives exactly the idle loop of the pack's shader.
// mode 0: composite over the scene (heat warp on). mode 1: straight-alpha RGBA on transparent (sprite-sheet frames).
struct VsOut { @builtin(position) position: vec4f, @location(0) uv: vec2f };
struct Flame {
  rect: vec4f,        // quad x, y, w, h in output pixels
  frame: vec2f,       // output size
  time: f32,          // seconds
  loop_s: f32,        // loop length in seconds (all motion is periodic in it)
  intensity: f32,     // 0..1.5: height and brightness (audio level drives it when intensityFrom = 'audio-level')
  alpha: f32,         // open-palm fade 0..1
  heat: f32,          // heat-shimmer strength (0 = off)
  mode: u32,
  seed: u32,
  embers: f32,        // number of embers (0..32)
  aspect: f32,        // quad width / flame height (geometry, set by the pass)
  base: f32,          // flame base as a fraction of the quad height from the top
  hfrac: f32,         // flame height / quad height
  x_centre: f32,      // flame axis as a fraction of the quad width (0.5 unless clipped at the frame edge)
  uv_scale: vec2f,    // scratch texels used / scratch size (the scratch may be larger than the quad)
  level: f32,         // audio level 0..1 (0 = idle loop)
  g_height: f32,      // height gain: x (1 + g_height * level)
  g_bright: f32,      // brightness gain
  g_core: f32,        // core brightness / width gain
  g_embers: f32,      // ember count gain (count x (1 + g_embers * level), at most 48)
};
@group(0) @binding(0) var samp: sampler;
@group(0) @binding(1) var scene_tex: texture_2d<f32>;
@group(0) @binding(2) var<uniform> fl: Flame;

@vertex fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  var corners = array<vec2f, 6>(vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0), vec2f(0.0, 1.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0));
  let c = corners[i];
  let ndc = (fl.rect.xy + c * fl.rect.zw) / fl.frame * 2.0 - 1.0;
  var out: VsOut;
  out.position = vec4f(ndc.x, -ndc.y, 0.0, 1.0);
  out.uv = c;
  return out;
}

fn hash(x: i32, y: i32) -> f32 {
  var h = bitcast<u32>(x) * 374761393u + bitcast<u32>(y) * 668265263u + fl.seed * 2246822519u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return f32(h & 0xffffffu) / 16777215.0;
}
fn wrap(i: vec2i, p: vec2i) -> vec2i { return ((i % p) + p) % p; }
fn vnoise(p: vec2f, period: vec2i) -> f32 {
  let i = vec2i(floor(p));
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = wrap(i, period);
  let b = wrap(i + vec2i(1, 1), period);
  return mix(mix(hash(a.x, a.y), hash(b.x, a.y), u.x), mix(hash(a.x, b.y), hash(b.x, b.y), u.x), u.y);
}
// fBm scrolling upward by `speed` whole periods per loop (speed is an integer -> seamless loop).
fn fbm(p: vec2f, ph: f32, speed: f32) -> f32 {
  var s = 0.0; var a = 0.5; var q = p; var per = vec2i(32, 8);
  for (var o = 0; o < 5; o++) {
    s += a * vnoise(vec2f(q.x, q.y - ph * f32(per.y) * speed), per);
    q *= 2.0; per *= 2; a *= 0.5;
  }
  return s / 0.96875;
}
// One flame layer: x in flame-height units (0 = axis), v 0 at the base -> 1 at this layer's tip.
fn layer(x: f32, v: f32, halfw: f32, n: f32, sway: f32) -> f32 {
  let vb = clamp(v, 0.0, 1.0);
  let w = halfw * pow(1.0 - vb, 0.65) * clamp(0.5 + vb * 3.0, 0.0, 1.0) + 0.002;
  let d = abs(x - sway * vb * vb) / w;
  let body = clamp(1.0 - d * d, 0.0, 1.0) * smoothstep(-0.06, 0.06, v) * clamp((1.02 - v) / 0.25, 0.0, 1.0);
  return clamp((body * (0.75 + 0.55 * n) - pow(vb, 1.3) * (0.3 + 0.95 * (1.0 - n))) * 1.35, 0.0, 1.0);
}

@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let ph = fract(fl.time / fl.loop_s);
  let tau = 6.2831853;
  let I = max(fl.intensity, 0.0);
  // flame-height units: v = 0 at the base, 1 at the nominal tip; x centred.
  let v = (fl.base - in.uv.y) / fl.hfrac;
  let x = (in.uv.x - fl.x_centre) * fl.aspect;
  let L = clamp(fl.level, 0.0, 1.0);
  let H = (0.55 + 0.45 * min(I, 1.5)) * (1.0 + fl.g_height * L);   // height follows the intensity and the audio level
  let vv = v / H;
  // domain-warped noise, three speeds
  let warpn = fbm(vec2f(x * 2.0 + 7.3, v * 1.2), ph, 1.0) - 0.5;
  let n1 = fbm(vec2f(x * 3.0 + warpn * 1.2, v * 2.0), ph, 2.0);
  let n2 = fbm(vec2f(x * 6.0 + 3.1, v * 3.5), ph, 3.0);
  let n = 0.6 * n1 + 0.4 * n2;
  let sway = warpn * 0.5 + 0.05 * sin(tau * ph);
  let wide = 1.0 + 0.4 * fl.g_height * L;        // louder: a little wider as well as taller
  let outer = layer(x, vv, 0.30 * wide, n, sway);
  let mid = layer(x, vv / 0.78, 0.20 * wide, n1, sway * 0.8);
  let core = layer(x, vv / 0.45, 0.085 * (1.0 + 0.5 * fl.g_core * L), n2 * 0.5 + 0.5, sway * 0.5);
  var e = vec3f(1.0, 0.22, 0.03) * outer * 0.9 + vec3f(1.0, 0.52, 0.10) * mid * 0.75 + vec3f(1.0, 0.92, 0.70) * core * 0.95 * (1.0 + fl.g_core * L);
  // soft outer glow around the flame body
  let g = exp(-(x * x) / 0.05 - pow(vv - 0.25, 2.0) / 0.25) * (0.35 + 0.15 * sin(tau * ph * 3.0));
  e += vec3f(1.0, 0.35, 0.06) * g * 0.28 * (1.0 + 2.0 * fl.g_bright * L);
  // embers: rise, sway and fade; periodic (integer speeds)
  let ne = i32(clamp(fl.embers * (1.0 + fl.g_embers * L), 0.0, 48.0));
  for (var k = 0; k < ne; k++) {
    let s0 = hash(k, 11); let s1 = hash(k, 23); let s2 = hash(k, 37);
    let sp = 1.0 + f32(k % 2);
    let p = fract(ph * sp + s0);
    let ex = (s1 - 0.5) * 0.32 + 0.06 * sin(tau * (p * 2.0 + s2)) + p * (s2 - 0.5) * 0.25;
    let ey = (0.2 + p * 1.25) * H;
    let r = 0.010 * (1.0 - 0.6 * p) + 0.004;
    let d2 = (x - ex) * (x - ex) + (v - ey) * (v - ey);
    let b = pow(1.0 - p, 1.6) * smoothstep(0.0, 0.08, p);
    e += (vec3f(1.0, 0.55, 0.15) * exp(-d2 / (r * r)) + vec3f(1.0, 0.85, 0.5) * exp(-d2 / (0.3 * r * r))) * b * 1.2;
  }
  // fade to nothing at the quad edges (no seam where the quad ends)
  let win = smoothstep(0.0, 0.1, in.uv.x) * smoothstep(0.0, 0.1, 1.0 - in.uv.x) * smoothstep(0.0, 0.08, in.uv.y) * smoothstep(0.0, 0.06, 1.0 - in.uv.y);
  e *= (0.65 + 0.45 * min(I, 1.5)) * (1.0 + fl.g_bright * L) * fl.alpha * win;
  if (fl.mode == 1u) {
    let a = clamp(max(e.r, max(e.g, e.b)), 0.0, 1.0);
    return vec4f(select(vec3f(0.0), clamp(e / max(a, 1e-4), vec3f(0.0), vec3f(1.0)), a > 1e-4), a);
  }
  // heat shimmer: warp the scene above and inside the flame
  let m = smoothstep(0.25, 0.75, vv) * (1.0 - smoothstep(1.2, 1.75, vv)) * exp(-(x * x) / 0.06) + outer * 0.5;
  let wx = vnoise(vec2f(x * 14.0, v * 9.0 - ph * 64.0 * 2.0), vec2i(512, 64)) - 0.5;
  let wy = vnoise(vec2f(x * 14.0 + 5.0, v * 9.0 - ph * 64.0 * 3.0), vec2i(512, 64)) - 0.5;
  let off = vec2f(wx, wy) * fl.heat * m * fl.alpha * win * 0.028;
  let base = textureSampleLevel(scene_tex, samp, clamp(in.uv + off, vec2f(0.0), vec2f(1.0)) * fl.uv_scale, 0.0).rgb;
  // additive light with a soft shoulder so the core goes white instead of clipping colour
  let lit = base + e;
  return vec4f(lit / (1.0 + max(lit - 1.0, vec3f(0.0)) * 0.5), 1.0);
}
