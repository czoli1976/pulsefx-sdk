// Minimal glTF 2.0 binary (.glb) reader for the fx-sdk placeholder props (public/props/*.glb): triangle primitives with
// POSITION, NORMAL, TEXCOORD_0 (float32), uint16/uint32 indices, baseColorFactor and alphaMode. Node transforms,
// textures, skins, morph targets and animations are not read (the CC0 placeholders have none: identity nodes, no images).
// New fx-sdk file (not PixelLab code), pure, unit-tested in Node.
const COMPONENTS = {SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4};
export function parseGlb(buffer) {
  const bytes = buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error('not a .glb file (magic)');
  if (view.getUint32(4, true) !== 2) throw new Error('only glTF 2.0 .glb is supported');
  let offset = 12, json = null, bin = null;
  while (offset + 8 <= bytes.byteLength) {
    const len = view.getUint32(offset, true), type = view.getUint32(offset + 4, true);
    const chunk = bytes.subarray(offset + 8, offset + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(chunk).replace(/[\s\0]+$/, ''));   // the placeholders pad with NUL, not spaces
    else if (type === 0x004e4942) bin = chunk;
    offset += 8 + len;
  }
  if (!json || !bin) throw new Error('.glb without JSON or BIN chunk');
  const read = index => {
    const acc = json.accessors[index], bv = json.bufferViews[acc.bufferView];
    const n = acc.count * COMPONENTS[acc.type], start = bin.byteOffset + (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
    if (bv.byteStride && bv.byteStride !== COMPONENTS[acc.type] * (acc.componentType === 5126 ? 4 : acc.componentType === 5123 ? 2 : 4)) throw new Error('interleaved glb buffers are not supported');
    const src = bin.buffer.slice(start, start + n * (acc.componentType === 5123 ? 2 : 4));
    if (acc.componentType === 5126) return new Float32Array(src);
    if (acc.componentType === 5123) return new Uint16Array(src);
    if (acc.componentType === 5125) return new Uint32Array(src);
    throw new Error(`glb accessor componentType ${acc.componentType} is not supported`);
  };
  const parts = [];
  for (const mesh of json.meshes ?? []) for (const prim of mesh.primitives) {
    if ((prim.mode ?? 4) !== 4) continue;
    const pos = read(prim.attributes.POSITION), count = pos.length / 3;
    const nrm = prim.attributes.NORMAL !== undefined ? read(prim.attributes.NORMAL) : new Float32Array(count * 3);
    const uv = prim.attributes.TEXCOORD_0 !== undefined ? read(prim.attributes.TEXCOORD_0) : new Float32Array(count * 2);
    let indices = prim.indices !== undefined ? read(prim.indices) : Uint32Array.from({length: count}, (_, i) => i);
    if (!(indices instanceof Uint16Array) && count <= 65535) indices = Uint16Array.from(indices);
    const vertices = new Float32Array(count * 8);   // interleaved pos3 nrm3 uv2 (prop.wgsl PropIn)
    for (let i = 0; i < count; i++) vertices.set([pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2], nrm[i * 3], nrm[i * 3 + 1], nrm[i * 3 + 2], uv[i * 2], uv[i * 2 + 1]], i * 8);
    const mat = json.materials?.[prim.material] ?? {};
    parts.push({vertices, indices, color: mat.pbrMetallicRoughness?.baseColorFactor ?? [1, 1, 1, 1], blend: mat.alphaMode === 'BLEND', name: mat.name ?? ''});
  }
  if (!parts.length) throw new Error('.glb has no triangle meshes');
  // Opaque parts first, then blended ones (lenses), so one depth pass orders them.
  parts.sort((a, b) => Number(a.blend) - Number(b.blend));
  return {parts};
}
