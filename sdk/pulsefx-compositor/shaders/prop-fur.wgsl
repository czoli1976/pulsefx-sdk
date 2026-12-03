// Clown wig v2 (1 Dec 2026): fur shells for mesh props with render 'fur'. Appended to prop.wgsl + prop-behind.wgsl by prop-pass.mjs
// (same vertex input, PropU, behindKeep). The base surface is drawn fur.a.x times (instances, tips first, so inner shells fail the
// depth test where the tips already cover them); shell h (0 root .. 1 tip) sits at POSITION + NORMAL x h (NORMAL = unit normal x
// hair length). The fragment shader cuts the hair out of each shell:
//   * curls: cells of a 3D Worley pattern (fur.a.y cm) on the root point, each a coil of hair with a rounded top; the coil centre
//     follows a helix (fur.a.z cm, fur.a.w turns) whose phase is a smooth noise field, so neighbouring curls swing together;
//   * fibres: a finer Worley pattern in each curl's own frame, twisted with the height, so a curl is a twisted bundle with a fuzzy
//     edge, and the Kajiya-Kay highlight runs around the coil (spiral glints), instead of a smooth shiny ball;
//   * TEXCOORD_0 = (rainbow position, density): bands blend with a noisy border; density thins and shortens the hair at the
//     hairline and the nape (no hard wig edge).
// Smooth noise is evaluated per vertex (cheap); the fragment shader does two 2x2x2 cell searches.
// Wig v3 (1 Dec 2026): the shell height used for the cut-outs is dithered per small root cell (no terraces / stripes).
struct FurU { a: vec4f, b: vec4f, c: vec4f };   // a: shells, curl cell cm, coil radius cm, turns; b: fibre width, droop, rim, strand length scale; c: sway lag rotation (radians, model space), 0
@group(0) @binding(3) var<uniform> fur: FurU;
struct FurOut {
  @builtin(position) position: vec4f,
  @location(0) nrm: vec3f,
  @location(1) uv: vec2f,
  @location(2) world: vec3f,
  @location(3) root: vec3f,
  @location(4) mnrm: vec3f,
  @location(5) tan: vec3f,
  @location(6) noise: vec3f,          // curl phase noise, rainbow wobble, hairline wobble (smooth, per vertex)
  @location(7) @interpolate(flat) h: f32,
};
fn fhash3(p: vec3f) -> vec3f {
  var q = fract(p * vec3f(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yxz + 33.33);
  return fract((q.xxy + q.yxx) * q.zyx);
}
fn fhash1(p: vec3f) -> f32 { return fhash3(p + 17.0).x; }
fn vnoise(p: vec3f) -> f32 {
  let i = floor(p); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(fhash1(i), fhash1(i + vec3f(1, 0, 0)), u.x), mix(fhash1(i + vec3f(0, 1, 0)), fhash1(i + vec3f(1, 1, 0)), u.x), u.y),
             mix(mix(fhash1(i + vec3f(0, 0, 1)), fhash1(i + vec3f(1, 0, 1)), u.x), mix(fhash1(i + vec3f(0, 1, 1)), fhash1(i + vec3f(1, 1, 1)), u.x), u.y), u.z);
}
@vertex fn vs_fur(v: PropIn, @builtin(instance_index) inst: u32) -> FurOut {
  var o: FurOut;
  let shells = max(fur.a.x, 2.0);
  let h = 1.0 - f32(inst) / (shells - 1.0);
  let len0 = max(length(v.nrm), 1e-6);
  let stretch = max(fur.b.w, 0.05);            // strand length scale (clown wig 1.35). 1 = the length authored in the glb
  let hair = v.nrm * stretch;
  let len = len0 * stretch;
  let n = v.nrm / len0;
  var p = v.pos + hair * h;                    // base vertex v.pos is never rotated: the wig body stays on the head pose
  p.y -= fur.b.y * len * h * h;               // a little droop at the tips (model y is up)
  // Hair sway (keep in sync with swayOffset in props.mjs). Only the strand vector moves, and only the outer shells:
  // smoothstep(0.5, 1.0, h) is 0 from the scalp through the inner half. The mesh model matrix is not swayed.
  let w = smoothstep(0.5, 1.0, h);
  p += cross(fur.c.xyz, hair) * w;
  o.position = prop_u.mvp * vec4f(p, 1.0);
  o.world = (prop_u.model * vec4f(p, 1.0)).xyz;
  o.nrm = (prop_u.model * vec4f(n, 0.0)).xyz;
  o.uv = v.uv;
  let root = v.pos * 100.0;                   // cm
  o.root = root;
  o.mnrm = n;
  var t = cross(n, vec3f(0.0, 0.0, 1.0));
  if (dot(t, t) < 1e-4) { t = cross(n, vec3f(1.0, 0.0, 0.0)); }
  o.tan = normalize(t);
  o.noise = vec3f(vnoise(root * 0.45), vnoise(root * 0.35 + 11.0), vnoise(root * 1.3 + 3.0));
  o.h = h;
  return o;
}
// nearest feature of a jittered grid (2x2x2 search; features stay in the middle half of their cell so the octant is enough).
// xyz = offset from the feature, w = its hash
fn cell8(q: vec3f) -> vec4f {
  let i = floor(q); let f = q - i; let o = step(vec3f(0.5), f) - 1.0;
  var best = vec4f(9.0, 9.0, 9.0, 0.0); var bd = 99.0;
  for (var z = 0; z < 2; z++) { for (var y = 0; y < 2; y++) { for (var x = 0; x < 2; x++) {
    let c = o + vec3f(f32(x), f32(y), f32(z));
    let r = fhash3(i + c);
    let off = f - (c + 0.25 + 0.5 * r);
    let dd = dot(off, off);
    if (dd < bd) { bd = dd; best = vec4f(off, r.z); }
  }}}
  return best;
}
fn pal(i: i32) -> vec3f {
  switch i {
    case 0: { return vec3f(0.96, 0.05, 0.08); }
    case 1: { return vec3f(1.00, 0.40, 0.02); }
    case 2: { return vec3f(1.00, 0.86, 0.06); }
    case 3: { return vec3f(0.10, 0.80, 0.18); }
    case 4: { return vec3f(0.08, 0.40, 1.00); }
    default: { return vec3f(0.62, 0.14, 0.98); }
  }
}
fn rainbow(t: f32) -> vec3f {
  let k = clamp(t, 0.0, 1.0) * 5.0;
  let i = min(floor(k), 4.0); let f = k - i;
  return mix(pal(i32(i)), pal(i32(i) + 1), smoothstep(0.28, 0.72, f));   // bands with a soft blend between them
}
@fragment fn fs_fur(in: FurOut) -> @location(0) vec4f {
  let h = in.h;
  let dens = in.uv.y;
  let n = normalize(in.mnrm);
  let t = normalize(in.tan - n * dot(in.tan, n));
  let b = cross(n, t);
  // curl (coil) this fragment belongs to
  let phase = h * fur.a.w * 6.2832 + in.noise.x * 12.566;
  let helix = (t * cos(phase) + b * sin(phase)) * fur.a.z;
  let c = cell8((in.root - helix) / fur.a.y);
  let id = c.w;
  let radial = c.xyz - n * dot(c.xyz, n);
  let dc = length(radial);
  let hmax = 0.62 + 0.38 * fract(id * 7.31);                             // each curl has its own length
  let reach = clamp(dens * 1.2 - 0.12 + 0.3 * (in.noise.z - 0.5), 0.0, 1.0);
  let top = hmax * reach;
  // wig v3: dither the shell height per small root cell (+-half a shell step), so the rounded curl tops and the top edge seen
  // edge-on do not show as terraces / horizontal stripes
  let hd = clamp(h + (fhash1(floor(in.root * 5.0) + id * 3.0) - 0.5) / max(fur.a.x - 1.0, 1.0), 0.0, 1.0);
  let hh = clamp(hd / max(top, 1e-3), 0.0, 1.0);
  let rc = 0.78 * sqrt(max(1.0 - hh * hh, 0.0)) * (0.85 + 0.3 * fract(id * 3.7)) * smoothstep(0.05, 0.5, dens);   // rounded top
  let edge = dc / max(rc, 1e-3);
  let e1 = min(edge, 1.0);
  // fibres in the curl's own frame, twisted with the height (a ringlet)
  let tw = h * 7.0 + id * 6.2832;
  let lx = dot(radial, t); let ly = dot(radial, b);
  let fu = vec2f(lx * cos(tw) - ly * sin(tw), lx * sin(tw) + ly * cos(tw));
  let fcell = cell8(vec3f(fu * (fur.a.y / 0.26), id * 37.0 + h * 1.5));
  let df = length(fcell.xyz);
  if (h > 0.0) {
    if (hd > top || edge > 1.0) { discard; }
    if (edge > 0.5 && df > fur.b.x * (1.15 - edge)) { discard; }        // fuzzy outer part of each curl
  } else if (reach < 0.3) { discard; }                                  // root shell: opaque wherever there is hair
  // colour: rainbow position + curly band borders + per-curl variation
  let hue = in.uv.x + (in.noise.y - 0.5) * 0.12 + (fract(id * 13.1) - 0.5) * 0.04;
  let col = rainbow(hue) * (0.88 + 0.24 * fract(id * 5.9)) * (0.85 + 0.15 * smoothstep(0.0, 0.5, df));
  // a curl's surface normal (rounded bundle) and its strand direction (wrapping around the coil)
  let sinA = e1;
  let rdir = select(t, radial / max(dc, 1e-5), dc > 1e-5);
  let nc = normalize(n * sqrt(1.0 - sinA * sinA) + rdir * sinA * 0.8);
  let tc = normalize(cross(n, rdir) * 0.85 + n * 0.5);
  let N = normalize((prop_u.model * vec4f(nc, 0.0)).xyz);
  let T = normalize((prop_u.model * vec4f(tc, 0.0)).xyz);
  let Nb = normalize(in.nrm);
  let L = normalize(prop_u.light.xyz);
  let V = normalize(-in.world);
  let kd = mix(clamp(dot(N, L) * 0.5 + 0.5, 0.0, 1.0), 1.0, 0.25);
  let ao = select(mix(0.55, 1.0, pow(h, 0.6)) * mix(1.0, 0.72, e1 * e1), 0.5, h <= 0.0);   // root shell: the colour in shadow
  let H = normalize(L + V);
  let th = dot(T, H);
  let spec = pow(sqrt(max(1.0 - th * th, 0.0)), 48.0) * prop_u.misc.y * smoothstep(0.1, 0.9, h) * (1.0 - 0.6 * e1);
  let fres = pow(1.0 - clamp(abs(dot(Nb, V)), 0.0, 1.0), 2.0);
  let rim = fres * fur.b.z * (0.6 * col + vec3f(0.3)) * (0.35 + 0.65 * h);
  let lit = col * (0.3 + 0.85 * kd) * ao + spec * mix(vec3f(1.0), col, 0.4) + rim;
  let alpha = prop_u.color.a * prop_u.misc.z * behindKeep(in.position.xy);
  if (alpha < 0.004) { discard; }
  return vec4f(lit, alpha);
}
