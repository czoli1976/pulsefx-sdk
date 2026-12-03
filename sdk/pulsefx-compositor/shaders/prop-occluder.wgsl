// Face depth occluder for 3D props: the MediaPipe canonical face mesh (468 vertices, 898 triangles) at the head pose,
// depth only (the pipeline's colour writeMask is 0), so glasses arms and the back of the crown hide behind the head.
struct Occ { mvp: mat4x4<f32> };
@group(0) @binding(0) var<uniform> occ: Occ;
@vertex fn vs(@location(0) pos: vec3f) -> @builtin(position) vec4f { return occ.mvp * vec4f(pos, 1.0); }
@fragment fn fs() -> @location(0) vec4f { return vec4f(0.0); }
