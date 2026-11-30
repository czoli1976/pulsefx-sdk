import json, struct, numpy as np
def write_glb(path, parts, name):
    """parts: list of dict(name, positions Nx3, normals Nx3, uvs Nx2, indices Mx3, color rgba, emissive rgb).
    Non-interleaved float32 attributes, uint16/uint32 indices, one node (identity), no textures."""
    bin_ = bytearray(); views = []; accessors = []; meshes_prims = []; materials = []
    def add(arr, target, comp, typ, minmax=False):
        nonlocal bin_
        while len(bin_) % 4: bin_ += b'\0'
        data = arr.tobytes(); off = len(bin_); bin_ += data
        views.append({'buffer': 0, 'byteOffset': off, 'byteLength': len(data), 'target': target})
        acc = {'bufferView': len(views) - 1, 'componentType': comp, 'count': int(arr.shape[0] if arr.ndim > 1 else arr.size), 'type': typ}
        if minmax: acc['min'] = [float(v) for v in arr.min(axis=0)]; acc['max'] = [float(v) for v in arr.max(axis=0)]
        accessors.append(acc); return len(accessors) - 1
    for p in parts:
        pos = np.asarray(p['positions'], np.float32); nrm = np.asarray(p['normals'], np.float32)
        nrm = nrm / np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-9)
        uv = np.asarray(p.get('uvs', np.zeros((len(pos), 2))), np.float32)
        idx = np.asarray(p['indices']).reshape(-1)
        idx = idx.astype(np.uint16) if len(pos) <= 65535 else idx.astype(np.uint32)
        a_pos = add(pos, 34962, 5126, 'VEC3', True); a_n = add(nrm, 34962, 5126, 'VEC3'); a_uv = add(uv, 34962, 5126, 'VEC2')
        a_i = add(idx.reshape(-1, 1)[:, 0], 34963, 5123 if idx.dtype == np.uint16 else 5125, 'SCALAR')
        accessors[a_i]['count'] = int(idx.size)
        materials.append({'name': p['name'], 'pbrMetallicRoughness': {'baseColorFactor': [float(c) for c in p['color']], 'metallicFactor': 0.0, 'roughnessFactor': 0.35},
                          'emissiveFactor': [float(c) for c in p.get('emissive', [0, 0, 0])], 'alphaMode': 'BLEND' if p['color'][3] < 1 else 'OPAQUE', 'doubleSided': True})
        meshes_prims.append({'attributes': {'POSITION': a_pos, 'NORMAL': a_n, 'TEXCOORD_0': a_uv}, 'indices': a_i, 'material': len(materials) - 1, 'mode': 4})
    while len(bin_) % 4: bin_ += b'\0'
    gltf = {'asset': {'version': '2.0', 'generator': 'fx-props-pack procedural (CC0)'}, 'scene': 0, 'scenes': [{'nodes': [0]}],
            'nodes': [{'mesh': 0, 'name': name}], 'meshes': [{'name': name, 'primitives': meshes_prims}], 'materials': materials,
            'accessors': accessors, 'bufferViews': views, 'buffers': [{'byteLength': len(bin_)}]}
    j = json.dumps(gltf, separators=(',', ':')).encode()
    while len(j) % 4: j += b' '
    out = struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(j) + 8 + len(bin_)) + struct.pack('<II', len(j), 0x4E4F534A) + j + struct.pack('<II', len(bin_), 0x004E4942) + bytes(bin_)
    open(path, 'wb').write(out); return len(out)
