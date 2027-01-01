// Mood cloud at the output resolution. The body is an anti-aliased SDF of soft lobes, displaced by
// fbm so the edge is fluffy rather than a stack of ellipses. Shading is a cheap normal from the SDF
// plus a rim. mood is a continuous 0..2 (idle, rain, rainbow) so the picture eases between states.
// Rain darkens the body and lays a soft shadow under it. A smile fades a glowing rainbow in above the lobes.
struct VsOut { @builtin(position) position: vec4f, @location(0) local: vec2f };
struct Cloud {
  centre: vec2f,
  half: vec2f,
  rot: vec2f,
  frame: vec2f,
  mood: f32,
  time: f32,
  alpha: f32,
  flash: f32,
};
@group(0) @binding(0) var<uniform> cl: Cloud;

@vertex fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  var corners = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0), vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0));
  let c = corners[i];
  let local = c * cl.half;
  let px = cl.centre + vec2f(cl.rot.x * local.x - cl.rot.y * local.y, cl.rot.y * local.x + cl.rot.x * local.y);
  let ndc = px / cl.frame * 2.0 - 1.0;
  var out: VsOut;
  out.position = vec4f(ndc.x, -ndc.y, 0.0, 1.0);
  out.local = c;
  return out;
}

fn hash21(p: vec2f) -> f32 {
  return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453);
}
fn value_noise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = hash21(i);
  let b = hash21(i + vec2f(1.0, 0.0));
  let c = hash21(i + vec2f(0.0, 1.0));
  let d = hash21(i + vec2f(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
fn fbm(p: vec2f) -> f32 {
  var v = 0.0;
  var a = 0.5;
  var q = p;
  for (var i = 0; i < 4; i++) {
    v += a * value_noise(q);
    q = q * 2.03 + vec2f(1.7, 9.2);
    a *= 0.5;
  }
  return v;
}
fn sd_ellipse(p: vec2f, r: vec2f) -> f32 {
  let k = p / max(r, vec2f(0.001));
  return (length(k) - 1.0) * min(r.x, r.y);
}
fn cloud_sdf(p: vec2f) -> f32 {
  let t = cl.time;
  let n = fbm(p * 2.6 + vec2f(t * 0.07, -t * 0.04)) - 0.45;
  let q = p + vec2f(sin(t * 0.55) * 0.018, cos(t * 0.47) * 0.012);
  var d = sd_ellipse(q - vec2f(0.02, 0.12), vec2f(0.42, 0.28));
  d = min(d, sd_ellipse(q - vec2f(-0.32, 0.18) + vec2f(sin(t * 0.8) * 0.012, 0.0), vec2f(0.28, 0.20)));
  d = min(d, sd_ellipse(q - vec2f(0.33, 0.16) + vec2f(cos(t * 0.7) * 0.012, 0.0), vec2f(0.27, 0.19)));
  d = min(d, sd_ellipse(q - vec2f(-0.14, 0.0), vec2f(0.24, 0.18)));
  d = min(d, sd_ellipse(q - vec2f(0.16, -0.02), vec2f(0.22, 0.16)));
  d = min(d, sd_ellipse(q - vec2f(0.0, 0.30), vec2f(0.20, 0.13)));
  return d - n * 0.055;
}
fn hsv(h: f32) -> vec3f {
  let q = abs(fract(h + vec3f(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return clamp(q - 1.0, vec3f(0.0), vec3f(1.0));
}
fn rainbow(p: vec2f, fade: f32) -> vec4f {
  let c = vec2f(0.0, -0.02);
  let d = p - c;
  let radius = length(d);
  let band = exp(-pow((radius - 0.40) / 0.028, 2.0));
  let glow = exp(-pow((radius - 0.40) / 0.075, 2.0));
  let upper = smoothstep(0.22, -0.02, d.y);
  let hue = clamp(atan2(d.x, -d.y) / 3.14159265 * 0.5 + 0.5, 0.0, 1.0);
  let col = hsv(hue * 0.86);
  let a = (band * 0.9 + glow * 0.32) * upper * fade;
  return vec4f(col, a);
}
fn bolt_dist(p: vec2f, time: f32) -> f32 {
  // Jagged bolt in the lower part of the taller cloud quad. Local y grows downward.
  let wobble = sin(p.y * 22.0 + time * 3.0) * 0.035 + sin(p.y * 47.0) * 0.016;
  let main = abs(p.x - 0.03 - wobble);
  let branch = abs(p.x + 0.08 - wobble * 0.5) + abs(p.y - 0.42) * 0.4;
  let span = smoothstep(-0.02, 0.08, p.y) * smoothstep(0.98, 0.72, p.y);
  return min(main, branch * 1.4) / max(span, 0.001);
}
fn face_ink(p: vec2f, mood: f32) -> f32 {
  let eye = max(
    1.0 - smoothstep(0.018, 0.032, length(p - vec2f(-0.09, 0.10))),
    1.0 - smoothstep(0.018, 0.032, length(p - vec2f(0.09, 0.10))));
  let m = p - vec2f(0.0, 0.18);
  var mouth = 0.0;
  if (mood > 1.35) {
    mouth = (1.0 - smoothstep(0.012, 0.026, abs(length(m - vec2f(0.0, -0.05)) - 0.08))) * smoothstep(-0.01, 0.03, m.y);
  } else if (mood > 0.55) {
    mouth = (1.0 - smoothstep(0.012, 0.026, abs(length(m - vec2f(0.0, 0.07)) - 0.07))) * smoothstep(-0.01, 0.03, -m.y);
  } else {
    mouth = (1.0 - smoothstep(0.01, 0.022, abs(m.y))) * (1.0 - smoothstep(0.05, 0.09, abs(m.x)));
  }
  return clamp(max(eye, mouth), 0.0, 1.0);
}

fn over(dst: vec4f, src_rgb: vec3f, src_a: f32) -> vec4f {
  let a = src_a + dst.a * (1.0 - src_a);
  let rgb = (src_rgb * src_a + dst.rgb * dst.a * (1.0 - src_a)) / max(a, 0.0001);
  return vec4f(rgb, a);
}

@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let p = in.local;
  // Quad is 1.75x taller and shifted down. Cloud stays in the upper part; the bolt uses the space below.
  let cloudP = vec2f(p.x, p.y * 1.75 + 0.75);
  let d = cloud_sdf(cloudP);
  let w = max(fwidth(d), 1.0 / max(cl.half.y, 1.0));
  let cover = 1.0 - smoothstep(-w, w, d);
  let e = max(w, 0.004);
  let nx = cloud_sdf(cloudP + vec2f(e, 0.0)) - cloud_sdf(cloudP - vec2f(e, 0.0));
  let ny = cloud_sdf(cloudP + vec2f(0.0, e)) - cloud_sdf(cloudP - vec2f(0.0, e));
  let nrm = normalize(vec3f(nx, ny, 0.22));
  let light = normalize(vec3f(-0.35, -0.85, 0.55));
  let ndl = clamp(dot(nrm, light), 0.0, 1.0);
  let rim = pow(1.0 - clamp(nrm.z, 0.0, 1.0), 1.6);
  let rain_amt = smoothstep(0.2, 0.9, cl.mood) * (1.0 - smoothstep(1.15, 1.75, cl.mood));
  let bow = smoothstep(1.15, 1.8, cl.mood);
  let fluff = fbm(cloudP * 5.5 + vec2f(cl.time * 0.08, 0.0));
  let cream = vec3f(0.96, 0.97, 0.99);
  let storm = vec3f(0.27, 0.32, 0.44);
  var body = mix(cream, storm, rain_amt);
  body *= 0.62 + 0.55 * ndl;
  body += vec3f(0.75, 0.82, 0.95) * rim * mix(0.35, 0.15, rain_amt);
  body *= 0.88 + 0.2 * fluff;
  body = mix(body, vec3f(1.0), smoothstep(0.15, -0.35, d) * 0.18 * (1.0 - rain_amt));
  let ink = face_ink(cloudP, cl.mood) * smoothstep(0.02, 0.12, cover);
  body = mix(body, vec3f(0.12, 0.14, 0.2), ink);
  let flash = clamp(cl.flash, 0.0, 1.0) * rain_amt;
  body = mix(body, vec3f(1.0, 1.0, 1.0), flash);
  let under = cloudP - vec2f(0.02, 0.58);
  let shadow = (1.0 - smoothstep(0.02, 0.62, length(under * vec2f(0.85, 1.7)))) * 0.32 * rain_amt * (1.0 - cover);
  let bow_col = rainbow(cloudP, bow);
  var pix = over(vec4f(0.0), bow_col.rgb, bow_col.a * (1.0 - cover * 0.8));
  pix = over(pix, vec3f(0.08, 0.1, 0.16), shadow);
  pix = over(pix, body, cover);
  let bolt = (1.0 - smoothstep(0.012, 0.04, bolt_dist(p, cl.time))) * flash;
  let boltGlow = (1.0 - smoothstep(0.03, 0.12, bolt_dist(p, cl.time))) * flash * 0.8;
  pix = over(pix, vec3f(0.75, 0.86, 1.0), boltGlow);
  pix = over(pix, vec3f(1.0, 1.0, 1.0), bolt);
  let a = pix.a * cl.alpha;
  if (a < 0.004) { discard; }
  return vec4f(pix.rgb, a);
}
