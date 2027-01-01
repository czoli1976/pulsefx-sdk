// Compute shader: packs RGBA texture into tightly-packed I420 storage buffer (u32 words).
// Output layout:
//   Y plane: width * height bytes at offset 0
//   U plane: (width/2) * (height/2) bytes at offset y_bytes
//   V plane: (width/2) * (height/2) bytes at offset y_bytes + uv_bytes
// Dispatched with one thread per 4 horizontal pixels in Y, or 2x2 block helper via atomics?
// Even simpler & portable without atomics: one thread per u32 (4 bytes) in the packed output.
struct Dims {
  width: u32,
  height: u32,
  y_bytes: u32,
  uv_bytes: u32,
};

@group(0) @binding(0) var rgbaTex: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> outWords: array<u32>;
@group(0) @binding(2) var<uniform> dims: Dims;

fn pack_y(px: u32, py: u32) -> u32 {
  let c = textureLoad(rgbaTex, vec2i(i32(min(px, dims.width - 1u)), i32(min(py, dims.height - 1u))), 0).rgb;
  let y = 16.0 + 65.481 * c.r + 128.553 * c.g + 24.966 * c.b;
  return u32(clamp(round(y), 0.0, 255.0));
}

fn avg_rgb(bx: u32, by: u32) -> vec3f {
  let x0 = i32(min(bx * 2u, dims.width - 1u));
  let x1 = i32(min(bx * 2u + 1u, dims.width - 1u));
  let y0 = i32(min(by * 2u, dims.height - 1u));
  let y1 = i32(min(by * 2u + 1u, dims.height - 1u));
  let c00 = textureLoad(rgbaTex, vec2i(x0, y0), 0).rgb;
  let c10 = textureLoad(rgbaTex, vec2i(x1, y0), 0).rgb;
  let c01 = textureLoad(rgbaTex, vec2i(x0, y1), 0).rgb;
  let c11 = textureLoad(rgbaTex, vec2i(x1, y1), 0).rgb;
  return 0.25 * (c00 + c10 + c01 + c11);
}

fn pack_u(idx: u32) -> u32 {
  let uw = dims.width / 2u;
  let bx = idx % uw;
  let by = idx / uw;
  let c = avg_rgb(bx, by);
  let u = 128.0 - 37.797 * c.r - 74.203 * c.g + 112.0 * c.b;
  return u32(clamp(round(u), 0.0, 255.0));
}

fn pack_v(idx: u32) -> u32 {
  let uw = dims.width / 2u;
  let bx = idx % uw;
  let by = idx / uw;
  let c = avg_rgb(bx, by);
  let v = 128.0 + 112.0 * c.r - 93.786 * c.g - 18.214 * c.b;
  return u32(clamp(round(v), 0.0, 255.0));
}

fn byte_at(byteIdx: u32, total: u32) -> u32 {
  if (byteIdx >= total) { return 0u; }
  if (byteIdx < dims.y_bytes) {
    let py = byteIdx / dims.width;
    let px = byteIdx % dims.width;
    return pack_y(px, py);
  }
  let rem = byteIdx - dims.y_bytes;
  if (rem < dims.uv_bytes) {
    return pack_u(rem);
  }
  return pack_v(rem - dims.uv_bytes);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let wordIdx = gid.x;
  let total = dims.y_bytes + dims.uv_bytes * 2u;
  let numWords = (total + 3u) / 4u;
  if (wordIdx >= numWords) { return; }
  let b0 = wordIdx * 4u;
  let v0 = byte_at(b0, total);
  let v1 = byte_at(b0 + 1u, total);
  let v2 = byte_at(b0 + 2u, total);
  let v3 = byte_at(b0 + 3u, total);
  outWords[wordIdx] = v0 | (v1 << 8u) | (v2 << 16u) | (v3 << 24u);
}
