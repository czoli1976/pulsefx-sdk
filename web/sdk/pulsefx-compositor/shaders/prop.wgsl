// Lit prop. Lambert plus Blinn, optional toon bands. Outline is a second entry variant.
struct PropIn { @location(0) pos: vec3f, @location(1) nrm: vec3f, @location(2) uv: vec2f };
struct PropOut {
  @builtin(position) position: vec4f,
  @location(0) nrm: vec3f,
  @location(1) uv: vec2f,
  @location(2) world: vec3f,
};
struct PropU {
  mvp: mat4x4<f32>,
  model: mat4x4<f32>,
  color: vec4f,
  light: vec4f,
  misc: vec4f,
};
@group(0) @binding(0) var samp: sampler;
@group(0) @binding(1) var albedo: texture_2d<f32>;
@group(0) @binding(2) var<uniform> prop_u: PropU;
@vertex fn vs(v: PropIn) -> PropOut {
  var o: PropOut;
  let world = (prop_u.model * vec4f(v.pos, 1.0)).xyz;
  o.position = prop_u.mvp * vec4f(v.pos, 1.0);
  o.nrm = (prop_u.model * vec4f(v.nrm, 0.0)).xyz;
  o.uv = v.uv;
  o.world = world;
  return o;
}
@vertex fn vs_outline(v: PropIn) -> PropOut {
  var o: PropOut;
  let pushed = v.pos + v.nrm * prop_u.misc.w;
  o.position = prop_u.mvp * vec4f(pushed, 1.0);
  o.nrm = v.nrm;
  o.uv = v.uv;
  o.world = pushed;
  return o;
}
@fragment fn fs(in: PropOut) -> @location(0) vec4f {
  let tex = textureSample(albedo, samp, in.uv);   // mipmapped (Angine detail pass); top of the shader: uniform control flow
  let base = tex.rgb * prop_u.color.rgb;
  let n = normalize(in.nrm);
  let l = normalize(prop_u.light.xyz);
  var ndl = max(dot(n, l), 0.0);
  if (prop_u.misc.x > 0.5) { ndl = floor(ndl * 3.0) / 3.0; }
  let view = normalize(-in.world);
  let h = normalize(l + view);
  let spec = pow(max(dot(n, h), 0.0), 32.0) * prop_u.misc.y;
  let lit = base * (0.28 + ndl * prop_u.light.w) + vec3f(spec);
  let alpha = tex.a * prop_u.color.a * prop_u.misc.z;
  return vec4f(lit, alpha);
}
// Multiply (prop blend 'multiply'): pipeline blend is src*dst. The factor is the albedo (texture × material colour),
// not the Lambert term: the picture under the mesh already has shading, and a lit factor would darken a white texel.
// Angine yarn hair uses this so a strand tints and darkens instead of covering the face.
@fragment fn fs_multiply(in: PropOut) -> @location(0) vec4f {
  let tex = textureSample(albedo, samp, in.uv);
  let base = tex.rgb * prop_u.color.rgb;
  let alpha = tex.a * prop_u.color.a * prop_u.misc.z;
  return vec4f(mix(vec3f(1.0), base, alpha), 1.0);
}
@fragment fn fs_outline(in: PropOut) -> @location(0) vec4f {
  return vec4f(0.04, 0.04, 0.06, 1.0);
}
