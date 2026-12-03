// Clown batch (1 Dec 2026): 'behind the person' for 3D props. Appended to prop.wgsl (same vertex stage and uniforms) by
// prop-pass.mjs. The person mask PixelLab's compositor just used (model resolution, uv = output uv) hides the prop where the
// person is, except inside the head ellipse (props.mjs behindEllipse): a wig stays over the real hair and the skull, but goes
// behind shoulders and raised hands. Soft edges: mask 0.35..0.65, ellipse 1 - soft .. 1.
struct Behind { centre: vec2f, radii: vec2f, rot: vec2f, frame: vec2f, soft: f32, on: f32, pad0: f32, pad1: f32 };
@group(1) @binding(0) var maskSamp: sampler;
@group(1) @binding(1) var personMask: texture_2d<f32>;
@group(1) @binding(2) var<uniform> behind: Behind;
fn behindKeep(px: vec2f) -> f32 {
  let m = textureSampleLevel(personMask, maskSamp, px / behind.frame, 0.0).r;
  let d = px - behind.centre;
  let local = vec2f(behind.rot.x * d.x + behind.rot.y * d.y, -behind.rot.y * d.x + behind.rot.x * d.y) / max(behind.radii, vec2f(1.0));
  let head = 1.0 - smoothstep(1.0 - behind.soft, 1.0, length(local));
  let person = smoothstep(0.35, 0.65, m) * behind.on;
  return 1.0 - person * (1.0 - head);
}
@fragment fn fs_behind(in: PropOut) -> @location(0) vec4f {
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
  let alpha = tex.a * prop_u.color.a * prop_u.misc.z * behindKeep(in.position.xy);
  if (alpha < 0.004) { discard; }
  return vec4f(lit, alpha);
}
// Same multiply factor as prop.wgsl fs_multiply, hidden where the person mask covers the prop (behindKeep).
// Discard keeps a fully hidden strand from writing depth.
@fragment fn fs_behind_multiply(in: PropOut) -> @location(0) vec4f {
  let tex = textureSample(albedo, samp, in.uv);
  let base = tex.rgb * prop_u.color.rgb;
  let alpha = tex.a * prop_u.color.a * prop_u.misc.z * behindKeep(in.position.xy);
  if (alpha < 0.004) { discard; }
  return vec4f(mix(vec3f(1.0), base, alpha), 1.0);
}
