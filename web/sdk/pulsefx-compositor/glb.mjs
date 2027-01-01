// Minimal glTF 2.0 binary (.glb) reader for the fx-sdk placeholder props (public/props/*.glb): triangle primitives with
// POSITION, NORMAL, TEXCOORD_0 (float32), uint16/uint32 indices, baseColorFactor and alphaMode. Node transforms,
// textures, skins, morph targets and animations are not read (the CC0 placeholders have none: identity nodes, no images).
// New fx-sdk file (not PixelLab code), pure, unit-tested in Node.
// Angine batch (1 Dec 2026): a material's baseColorTexture (an image in a bufferView, PNG/JPEG) is returned as part.image =
// {bytes, mimeType} (the caller decodes it; the prop pass binds it as the albedo). Materials named 'occluder*' come back with
// occluder: true (depth only: e.g. a head shape that hides braids behind the head).
// Load-time pass (1 Dec 2026), two extensions written by public/props/angine/src/make_angine_assets.py (not standard glTF; only
// this reader understands them): EXT_fx_quantized = int16 POSITION (value = q * extras.fxQuant.scale + offset), int16 / uint16
// normalised NORMAL / TEXCOORD_0 (16 bytes per vertex instead of 32); EXT_fx_strands = a primitive with no vertex data, only one
// row per strand [k, radius, colour column, 4 bezier control points (cm)] that expandStrands() turns into 4-sided tubes (smooth
// radial normals, parallel-transport frames, taper) at load: ~60 KB of file instead of ~1.6 MB of baked vertices.
const COMPONENTS = {SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4};
const BYTES = {5126: 4, 5125: 4, 5123: 2, 5122: 2};

/** EXT_fx_strands -> {vertices (interleaved pos3 nrm3 uv2, glb metres), indices}. Mirrors tube() + bez() of make_angine_assets.py. Pure. */
export function expandStrands(ext, rows) {
  const stride = ext.stride, sides = ext.sides, cols = sides + 1, [tapA, tapP] = ext.taper, [ox, oy, oz] = ext.origin, tm = ext.toMetres;
  let total = 0;
  for (let i = 0; i < ext.count; i++) total += rows[i * stride] * cols;
  const vertices = new Float32Array(total * 8), indexCount = [...Array(ext.count).keys()].reduce((a, i) => a + (rows[i * stride] - 1) * sides * 6, 0);
  const indices = total <= 65535 ? new Uint16Array(indexCount) : new Uint32Array(indexCount);
  let vo = 0, io = 0, vbase = 0;
  for (let si = 0; si < ext.count; si++) {
    const r = si * stride, K = rows[r], r0 = rows[r + 1], c = rows[r + 2];
    const path = new Float64Array(K * 3), tng = new Float64Array(K * 3);
    for (let k = 0; k < K; k++) {   // cubic bezier, K points
      const t = k / (K - 1), a = (1 - t) ** 3, b = 3 * (1 - t) ** 2 * t, d = 3 * (1 - t) * t * t, e = t ** 3;
      for (let x = 0; x < 3; x++) path[k * 3 + x] = a * rows[r + 3 + x] + b * rows[r + 6 + x] + d * rows[r + 9 + x] + e * rows[r + 12 + x];
    }
    for (let k = 0; k < K; k++) {   // np.gradient: one-sided at the ends, central inside; then unit length
      const lo = k === 0 ? 0 : k - 1, hi = k === K - 1 ? K - 1 : k + 1;
      let tx = path[hi * 3] - path[lo * 3], ty = path[hi * 3 + 1] - path[lo * 3 + 1], tz = path[hi * 3 + 2] - path[lo * 3 + 2];
      const l = Math.hypot(tx, ty, tz); tng[k * 3] = tx / l; tng[k * 3 + 1] = ty / l; tng[k * 3 + 2] = tz / l;
    }
    // first frame: nb = tng0 x ref, ref = +z (or +x for a near-z tangent); then parallel transport
    let rx = 0, ry = 0, rz = 1; if (Math.abs(tng[2]) >= 0.9) { rx = 1; rz = 0; }
    let nx = tng[1] * rz - tng[2] * ry, ny = tng[2] * rx - tng[0] * rz, nz = tng[0] * ry - tng[1] * rx;
    let nl = Math.hypot(nx, ny, nz); nx /= nl; ny /= nl; nz /= nl;
    for (let k = 0; k < K; k++) {
      const tx = tng[k * 3], ty = tng[k * 3 + 1], tz = tng[k * 3 + 2], dp = nx * tx + ny * ty + nz * tz;
      nx -= tx * dp; ny -= ty * dp; nz -= tz * dp; nl = Math.hypot(nx, ny, nz); nx /= nl; ny /= nl; nz /= nl;
      const bx = ty * nz - tz * ny, by = tz * nx - tx * nz, bz = tx * ny - ty * nx;
      const t = k / (K - 1), rad = r0 * (1 - tapA * t ** tapP);
      for (let s = 0; s < cols; s++) {
        const th = 2 * Math.PI * s / sides, ct = Math.cos(th), st = Math.sin(th);
        const dx = ct * nx + st * bx, dy = ct * ny + st * by, dz = ct * nz + st * bz;
        vertices[vo++] = (path[k * 3] + dx * rad - ox) * tm; vertices[vo++] = (path[k * 3 + 1] + dy * rad - oy) * tm; vertices[vo++] = (path[k * 3 + 2] + dz * rad - oz) * tm;
        vertices[vo++] = dx; vertices[vo++] = dy; vertices[vo++] = dz;
        vertices[vo++] = (c + (s / sides) * 0.999) / ext.uCols; vertices[vo++] = k / (K - 1);
      }
    }
    for (let k = 0; k < K - 1; k++) for (let s = 0; s < sides; s++) {   // grid(): (a, c, b), (b, c, d)
      const a = vbase + k * cols + s, b = a + 1, cc = a + cols, d = b + cols;
      indices[io++] = a; indices[io++] = cc; indices[io++] = b; indices[io++] = b; indices[io++] = cc; indices[io++] = d;
    }
    vbase += K * cols;
  }
  return {vertices, indices};
}
export function parseGlb(buffer) {
  const bytes = buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error('not a .glb file (magic)');
  if (view.getUint32(4, true) !== 2) throw new Error('only glTF 2.0 .glb is supported');
  let offset = 12, json = null, bin = null;
  while (offset + 8 <= bytes.byteLength) {
    const len = view.getUint32(offset, true), type = view.getUint32(offset + 4, true);
    const chunk = bytes.subarray(offset + 8, offset + 8 + len);
    if (type === 0x4e4f534a) {
      const text = new TextDecoder().decode(chunk);
      let end = text.length;
      // Some placeholder assets use NUL padding; standard GLB JSON uses spaces.
      while (end > 0 && (text[end - 1] === '\0' || text[end - 1].trim() === '')) end--;
      json = JSON.parse(text.slice(0, end));
    }
    else if (type === 0x004e4942) bin = chunk;
    offset += 8 + len;
  }
  if (!json || !bin) throw new Error('.glb without JSON or BIN chunk');
  const read = index => {
    const acc = json.accessors[index], bv = json.bufferViews[acc.bufferView];
    const n = acc.count * COMPONENTS[acc.type], start = bin.byteOffset + (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
    const size = BYTES[acc.componentType];
    if (!size) throw new Error(`glb accessor componentType ${acc.componentType} is not supported`);
    if (bv.byteStride && bv.byteStride !== COMPONENTS[acc.type] * size) throw new Error('interleaved glb buffers are not supported');
    const src = bin.buffer.slice(start, start + n * size);
    let raw = acc.componentType === 5126 ? new Float32Array(src) : acc.componentType === 5123 ? new Uint16Array(src) : acc.componentType === 5125 ? new Uint32Array(src) : new Int16Array(src);
    const q = acc.extras?.fxQuant;
    if (q) { const out = new Float32Array(raw.length); for (let i = 0; i < raw.length; i++) out[i] = raw[i] * q.scale[i % 3] + q.offset[i % 3]; raw = out; }
    else if (acc.normalized && acc.componentType !== 5126) { const out = new Float32Array(raw.length), d = acc.componentType === 5123 ? 65535 : 32767; for (let i = 0; i < raw.length; i++) out[i] = Math.max(raw[i] / d, -1); raw = out; }
    return raw;
  };
  const parts = [];
  for (const mesh of json.meshes ?? []) for (const prim of mesh.primitives) {
    if ((prim.mode ?? 4) !== 4) continue;
    const strands = prim.extensions?.EXT_fx_strands;
    const pos = strands ? null : read(prim.attributes.POSITION), count = strands ? 0 : pos.length / 3;
    const nrm = prim.attributes.NORMAL !== undefined ? read(prim.attributes.NORMAL) : new Float32Array(count * 3);
    const uv = prim.attributes.TEXCOORD_0 !== undefined ? read(prim.attributes.TEXCOORD_0) : new Float32Array(count * 2);   // (empty for strands)
    let indices, vertices;
    if (strands) ({vertices, indices} = expandStrands(strands, read(strands.data)));
    else {
      indices = prim.indices !== undefined ? read(prim.indices) : Uint32Array.from({length: count}, (_, i) => i);
      if (!(indices instanceof Uint16Array) && count <= 65535) indices = Uint16Array.from(indices);
      vertices = new Float32Array(count * 8);   // interleaved pos3 nrm3 uv2 (prop.wgsl PropIn)
      const quantN = json.accessors[prim.attributes.NORMAL]?.normalized;
      for (let i = 0; i < count; i++) {
        let nx = nrm[i * 3], ny = nrm[i * 3 + 1], nz = nrm[i * 3 + 2];
        if (quantN) { const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l; }
        const o = i * 8;
        vertices[o] = pos[i * 3]; vertices[o + 1] = pos[i * 3 + 1]; vertices[o + 2] = pos[i * 3 + 2]; vertices[o + 3] = nx; vertices[o + 4] = ny; vertices[o + 5] = nz; vertices[o + 6] = uv[i * 2]; vertices[o + 7] = uv[i * 2 + 1];
      }
    }
    const mat = json.materials?.[prim.material] ?? {};
    const texIndex = mat.pbrMetallicRoughness?.baseColorTexture?.index;
    let image = null;
    if (texIndex !== undefined) {
      const img = json.images?.[json.textures?.[texIndex]?.source];
      if (img?.bufferView === undefined) throw new Error('glb textures must be embedded images (bufferView)');
      const bv = json.bufferViews[img.bufferView], start = bin.byteOffset + (bv.byteOffset ?? 0);
      image = {bytes: new Uint8Array(bin.buffer.slice(start, start + bv.byteLength)), mimeType: img.mimeType ?? 'image/png'};
    }
    const name = mat.name ?? '';
    parts.push({vertices, indices, color: mat.pbrMetallicRoughness?.baseColorFactor ?? [1, 1, 1, 1], blend: mat.alphaMode === 'BLEND', name, image, occluder: name.startsWith('occluder')});
  }
  if (!parts.length) throw new Error('.glb has no triangle meshes');
  // Depth-only occluders first, then opaque parts, then blended ones (lenses), so one depth pass orders them.
  parts.sort((a, b) => (Number(!a.occluder) - Number(!b.occluder)) || (Number(a.blend) - Number(b.blend)));
  return {parts};
}
