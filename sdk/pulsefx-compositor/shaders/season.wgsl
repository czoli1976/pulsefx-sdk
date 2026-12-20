// Seasonal field, rain streaks, sparkles and splashes. Particles are small quads; the shape is an SDF
// inside the quad so the edge is a pixel wide at the output resolution. depth 0 is far (small, sharp,
// slow) and 1 is near (a little larger and softer). fs_behind drops fragments on the person mask.
struct VsOut {
  @builtin(position) position: vec4f,
  @location(0) local: vec2f,
  @location(1) depth: f32,
  @location(2) alpha: f32,
  @location(3) kind: f32,
};
struct Header { frame: vec2f, mode: u32, count: u32 };
struct Particle { pos: vec4f, geom: vec4f }; // pos: x, y, depth, rot. geom: halfW, alpha, halfH, phase
struct Parts { p: array<Particle, 400> };
@group(0) @binding(0) var<uniform> header: Header;
@group(0) @binding(1) var<uniform> parts: Parts;
@group(0) @binding(2) var mask_samp: sampler;
@group(0) @binding(3) var person_mask: texture_2d<f32>;

@vertex fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> VsOut {
  var corners = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0), vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0));
  let c = corners[v];
  let p = parts.p[i];
  let cs = vec2f(cos(p.pos.w), sin(p.pos.w));
  let local = vec2f(c.x * p.geom.x, c.y * p.geom.z);
  let rotated = vec2f(cs.x * local.x - cs.y * local.y, cs.y * local.x + cs.x * local.y);
  let px = p.pos.xy + rotated;
  let ndc = px / header.frame * 2.0 - 1.0;
  var out: VsOut;
  out.position = vec4f(ndc.x, -ndc.y, 0.0, 1.0);
  out.local = c;
  out.depth = p.pos.z;
  out.alpha = p.geom.y;
  out.kind = p.geom.w;
  return out;
}

fn edge(r: f32, depth: f32) -> f32 {
  // Near particles (depth 1) use a wider falloff, so they read slightly out of focus.
  let blur = mix(0.04, 0.38, clamp(depth, 0.0, 1.0));
  return 1.0 - smoothstep(1.0 - blur, 1.0, r);
}

fn snow_dot(p: vec2f, depth: f32) -> vec4f {
  let r = length(p);
  let a = edge(r, depth);
  let core = 1.0 - smoothstep(0.0, 0.45, r);
  return vec4f(mix(vec3f(0.82, 0.88, 0.96), vec3f(1.0), core), a);
}
fn crystal(p: vec2f, depth: f32) -> vec4f {
  let ang = atan2(p.x, p.y);
  let spokes = pow(abs(cos(ang * 3.0)), 10.0);
  let r = length(p);
  let arm = spokes * (1.0 - smoothstep(0.2, 0.98, r));
  let core = 1.0 - smoothstep(0.0, 0.22, r);
  let a = max(arm, core * 0.9) * (1.0 - smoothstep(0.92, 1.05, r));
  let soft = mix(1.0, 0.65, depth);
  return vec4f(vec3f(0.94, 0.97, 1.0), a * soft);
}
fn leaf(p: vec2f, depth: f32, kind: f32) -> vec4f {
  // Tip at local -y, stem at +y. A few leaves are maple-lobed; the rest are ovate with a serrated edge.
  let t = clamp((p.y + 1.0) * 0.5, 0.0, 1.0);
  let along = sin(t * 3.14159265);
  let maple = step(0.55, fract(kind * 0.37));
  var width = 0.08 + 0.74 * pow(max(along, 0.0), 0.8);
  width = width + maple * 0.20 * sin(t * 15.70796) * along;
  width = width + 0.03 * sin(t * 46.0) * along;
  let nx = abs(p.x) / max(width, 0.04);
  let soft = mix(0.025, 0.08, clamp(depth, 0.0, 1.0));
  var body = 1.0 - smoothstep(1.0 - soft, 1.0, nx);
  body = body * smoothstep(-1.02, -0.90, p.y) * smoothstep(1.02, 0.80, p.y);
  let stem = (1.0 - smoothstep(0.02, 0.05, abs(p.x))) * smoothstep(0.64, 0.80, p.y) * smoothstep(1.03, 0.94, p.y);
  let mid = (1.0 - smoothstep(0.012, 0.038, abs(p.x))) * body;
  let sideWave = abs(fract((abs(p.x) * 1.7 + (p.y + 0.2) * 0.7) * 2.6) - 0.5);
  let side = (1.0 - smoothstep(0.02, 0.06, sideWave)) * body * smoothstep(0.06, 0.22, abs(p.x));

  let hue = fract(kind * 0.23);
  var rgb = mix(vec3f(0.70, 0.14, 0.07), vec3f(0.90, 0.40, 0.07), smoothstep(0.0, 0.34, hue));
  rgb = mix(rgb, vec3f(0.86, 0.62, 0.14), smoothstep(0.34, 0.68, hue));
  rgb = mix(rgb, vec3f(0.52, 0.26, 0.09), smoothstep(0.68, 1.0, hue));
  let shade = clamp(0.64 + 0.26 * (-p.x) + 0.10 * (-p.y), 0.45, 1.05);
  rgb = rgb * shade;
  rgb = mix(rgb, rgb * 0.42, clamp(mid * 0.9 + side * 0.4, 0.0, 1.0));
  let rim = smoothstep(0.70, 0.98, nx) * body;
  rgb = mix(rgb, min(rgb * 1.18 + vec3f(0.06, 0.03, 0.0), vec3f(1.0)), rim * 0.4);
  let a = max(body, stem);
  rgb = mix(vec3f(0.36, 0.22, 0.09), rgb, body);
  return vec4f(rgb, a);
}
fn petal(p: vec2f, depth: f32, kind: f32) -> vec4f {
  let q = vec2f(p.x * 1.6, (p.y + 0.15) * 0.85);
  let r = length(q);
  let body = edge(r, depth * 0.5) * smoothstep(0.95, 0.2, p.y + 0.2);
  let pink = mix(vec3f(0.98, 0.78, 0.84), vec3f(0.92, 0.55, 0.68), fract(kind * 0.31));
  let lit = mix(pink * 0.75, vec3f(1.0, 0.94, 0.96), smoothstep(0.2, -0.6, p.y));
  return vec4f(lit, body);
}
fn pollen(p: vec2f, depth: f32) -> vec4f {
  return vec4f(vec3f(0.98, 0.9, 0.55), edge(length(p), depth));
}
fn glint(p: vec2f) -> vec4f {
  let r = length(p);
  let cross = (1.0 - smoothstep(0.04, 0.16, min(abs(p.x), abs(p.y)))) * (1.0 - smoothstep(0.1, 0.95, r));
  let core = 1.0 - smoothstep(0.0, 0.28, r);
  return vec4f(vec3f(1.0, 0.96, 0.72), clamp(max(core, cross), 0.0, 1.0));
}
fn flare(p: vec2f) -> vec4f {
  let r = length(p);
  let glow = exp(-r * r * 3.2);
  let core = exp(-r * r * 18.0);
  return vec4f(mix(vec3f(1.0, 0.78, 0.42), vec3f(1.0, 0.97, 0.85), core), clamp(glow * 0.55 + core, 0.0, 1.0));
}
fn streak(p: vec2f) -> vec4f {
  // Wider drop: a bright head and a solid tail, dark enough to read on a light wall.
  let head = 1.0 - smoothstep(0.0, 0.62, length(vec2f(p.x * 1.5, (p.y + 0.68) * 1.5)));
  let tail = (1.0 - smoothstep(0.18, 0.92, abs(p.x))) * smoothstep(1.0, -0.2, p.y) * smoothstep(-1.0, -0.15, p.y);
  let a = clamp(max(head, tail), 0.0, 1.0);
  let rgb = mix(vec3f(0.22, 0.36, 0.58), vec3f(0.78, 0.88, 0.98), head);
  return vec4f(rgb, a);
}
fn sparkle(p: vec2f) -> vec4f {
  let r = length(p);
  let cross = (1.0 - smoothstep(0.05, 0.14, min(abs(p.x), abs(p.y)))) * (1.0 - smoothstep(0.05, 1.0, r));
  let core = 1.0 - smoothstep(0.0, 0.32, r);
  return vec4f(vec3f(1.0, 0.98, 0.86), clamp(max(core * 0.9, cross), 0.0, 1.0));
}
fn ripple(p: vec2f) -> vec4f {
  let r = length(p);
  let ring = 1.0 - smoothstep(0.02, 0.09, abs(r - 0.72));
  return vec4f(vec3f(0.75, 0.84, 0.92), ring);
}
fn shape(in: VsOut) -> vec4f {
  let mode = header.mode;
  let p = in.local;
  if (mode == 1u) { return leaf(p, in.depth, in.kind); }
  if (mode == 2u) { return petal(p, in.depth, in.kind); }
  if (mode == 3u) { return streak(p); }
  if (mode == 4u) { return sparkle(p); }
  if (mode == 5u) { return ripple(p); }
  if (mode == 6u) {
    if (in.kind > 6.0) { return flare(p); }
    if (in.kind > 4.8) { return glint(p); }
    return pollen(p, in.depth);
  }
  if (in.kind > 5.8) { return crystal(p, in.depth); }
  return snow_dot(p, in.depth);
}

@fragment fn fs_behind(in: VsOut) -> @location(0) vec4f {
  let m = textureSampleLevel(person_mask, mask_samp, in.position.xy / header.frame, 0.0).r;
  let cover = smoothstep(0.35, 0.65, m);
  let s = shape(in);
  let a = s.a * in.alpha * (1.0 - cover);
  if (a < 0.004) { discard; }
  return vec4f(s.rgb, a);
}

@fragment fn fs_front(in: VsOut) -> @location(0) vec4f {
  let s = shape(in);
  let a = s.a * in.alpha;
  if (a < 0.004) { discard; }
  return vec4f(s.rgb, a);
}
