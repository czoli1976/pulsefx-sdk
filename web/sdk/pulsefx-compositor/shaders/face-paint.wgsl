// Clown batch (1 Dec 2026): face paint. One UV texture (the canonical face mesh's own UVs) drawn on the live landmark mesh in
// output pixels, so the whole paint deforms with the face (the smile follows the mouth). The mesh's eye and mouth triangles
// are left out (prop-pass.mjs facePaintTriangles), so the real eyes and mouth show through. Shade is per vertex from the posed
// canonical normal (props.mjs facePaintVertices). Straight alpha, blended over the composited frame like the stickers.
// Multiply (3 Dec 2026, entry fs_multiply): the pipeline blends src*dst (srcFactor 'dst', dstFactor 'zero'), so this writes
// mix(1, paint, alpha). White paint and zero alpha leave the face unchanged; skin shading shows through. No shade or gain
// on that path (those darken the paint itself, which would change a white texel).
struct Paint { frame: vec2f, opacity: f32, gain: f32 };
@group(0) @binding(0) var samp: sampler;
@group(0) @binding(1) var tex: texture_2d<f32>;
@group(0) @binding(2) var<uniform> paint: Paint;
struct VIn { @location(0) pos: vec2f, @location(1) shade: f32, @location(2) uv: vec2f };
struct VOut { @builtin(position) position: vec4f, @location(0) uv: vec2f, @location(1) shade: f32 };
@vertex fn vs(v: VIn) -> VOut {
  let ndc = v.pos / paint.frame * 2.0 - 1.0;
  var o: VOut;
  o.position = vec4f(ndc.x, -ndc.y, 0.0, 1.0);
  o.uv = vec2f(v.uv.x, 1.0 - v.uv.y);   // obj v is up; the image's first row is the top
  o.shade = v.shade;
  return o;
}
@fragment fn fs(in: VOut) -> @location(0) vec4f {
  let t = textureSample(tex, samp, in.uv);   // mipmapped (Angine detail pass); top of the shader: uniform control flow
  return vec4f(min(t.rgb * in.shade * paint.gain, vec3f(1.0)), t.a * paint.opacity);
}
@fragment fn fs_multiply(in: VOut) -> @location(0) vec4f {
  let t = textureSample(tex, samp, in.uv);
  let a = t.a * paint.opacity;
  return vec4f(mix(vec3f(1.0), t.rgb, a), 1.0);
}
