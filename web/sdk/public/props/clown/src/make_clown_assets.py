#!/usr/bin/env python3
"""Generate the Clown prop assets (original work, CC0): clown-face.png (512 x 512, one UV texture for the MediaPipe canonical face mesh),
clown-nose.glb and clown-wig.glb (procedural meshes). Deterministic. Needs Python 3 + Pillow + numpy.

    python3 make_clown_assets.py <canonical_face_model.obj> <out dir>

Texture layout: the canonical mesh's own UVs (obj `vt`, mapped per vertex through the faces), image row = (1 - v). Shapes are
placed from landmark UVs (lips, eye rings, cheeks), so the paint sits on the same face parts whatever the face shape is, and
deforms with the live landmarks (the smile follows the mouth). Glb units: metres, canonical axes (x right of the image, y up,
z toward the camera), relative to the prop anchor (nose: landmark 1; wig: landmark 10, the forehead top).
"""
import json, math, struct, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

OBJ, OUT = sys.argv[1], sys.argv[2]
v, vt, faces = [], [], []
for line in open(OBJ):
    p = line.split()
    if not p: continue
    if p[0] == 'v': v.append([float(x) for x in p[1:4]])
    elif p[0] == 'vt': vt.append([float(x) for x in p[1:3]])
    elif p[0] == 'f': faces.append([tuple(int(x) - 1 for x in t.split('/')[:2]) for t in p[1:]])
uv = [None] * len(v)
for f in faces:
    for a, b in f: uv[a] = vt[b]
V = np.array(v)

S = 2048           # drawn at 2048, saved at 512 (antialiasing; the face is drawn ~150-400 px wide and the pass samples mip 0 only)
def P(i): return (uv[i][0] * S, (1 - uv[i][1]) * S)
def mean(ids): pts = [P(i) for i in ids]; return (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))

FACE_OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109]
LIPS_OUT = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185]
EYE_R = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246]
EYE_L = [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466]

WHITE, RED, DARK, BLUE, MAGENTA = (252, 252, 250), (228, 18, 38), (34, 8, 22), (22, 92, 240), (238, 28, 166)
img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

# 1. white base over the whole mesh, faded only at the outer face outline (the eye and mouth holes are cut by the mesh itself)
oval = Image.new('L', (S, S), 0); ImageDraw.Draw(oval).polygon([P(i) for i in FACE_OVAL], fill=255)
for f in faces: ImageDraw.Draw(oval).polygon([P(a) for a, _ in f], fill=255)   # the outline polygon plus every triangle
soft = oval.filter(ImageFilter.GaussianBlur(28))
a = np.clip((np.asarray(soft, dtype=np.float32) / 255 - 0.5) * 2.2, 0, 1)
base = np.zeros((S, S, 4), dtype=np.uint8); base[..., :3] = WHITE; base[..., 3] = (a * 255).astype(np.uint8)
img = Image.alpha_composite(img, Image.fromarray(base, 'RGBA')); d = ImageDraw.Draw(img)

def shape(points, fill, outline_px=0, outline=DARK):
    if outline_px:
        d.line(points + points[:1], fill=outline, width=outline_px * 2, joint='curve')
        for p in points: d.ellipse([p[0] - outline_px, p[1] - outline_px, p[0] + outline_px, p[1] + outline_px], fill=outline)
    d.polygon(points, fill=fill)

ew = math.dist(P(33), P(133))   # eye width in texture px: the size unit for the shapes

# 2. blue diamonds above and below each eye (the eye itself is a hole in the mesh, so the real eye shows through)
for ring, inner, outer in ((EYE_R, 133, 33), (EYE_L, 362, 263)):
    cx, cy = mean(ring)
    top, bot, hw = cy - 1.75 * ew, cy + 1.15 * ew, 0.42 * ew
    shape([(cx, top), (cx + hw, cy), (cx, bot), (cx - hw, cy)], BLUE + (255,), outline_px=9)

# 3. magenta cheeks
for i in (50, 280):
    cx, cy = P(i); r = 0.5 * ew
    d.ellipse([cx - r - 8, cy - r - 8, cx + r + 8, cy + r + 8], fill=DARK + (255,))
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=MAGENTA + (255,))

# 4. a wide red smile with a dark outline: a U from horn to horn around the lips, horns rising toward the cheeks
L, R = P(61), P(291)
cx, cy = (L[0] + R[0]) / 2, (P(0)[1] + P(17)[1]) / 2
hw = abs(R[0] - L[0]) / 2 * 1.55
hu = abs(cy - P(0)[1]) * 1.45 + 6       # above the upper lip
hd = abs(P(17)[1] - cy) * 1.7 + 6       # below the lower lip
H = (hu + hd) * 0.95                    # horn rise at the ends
up, lo = [], []
N = 64
for k in range(N + 1):
    t = -1 + 2 * k / N
    e = 1 - t * t
    up.append((cx + t * hw, cy - hu * e - H * t ** 4))
    lo.append((cx + t * hw, cy + hd * e ** 0.7 - H * 0.82 * t ** 4))
smile = up + lo[::-1]
shape(smile, RED + (255,), outline_px=10)

# 5. red tip on the nose (under the 3D nose; shows when the nose is off)
nx, ny = P(1); r = 0.42 * ew
d.ellipse([nx - r, ny - r, nx + r, ny + r], fill=RED + (255,))

# Paint only where the mesh is: multiply the alpha by the (unblurred) mesh coverage so nothing bleeds past the outline.
arr = np.asarray(img).copy()
cov = np.asarray(oval.filter(ImageFilter.GaussianBlur(2)), dtype=np.float32) / 255
arr[..., 3] = (arr[..., 3].astype(np.float32) * np.minimum(1, cov * 1.0 + 0.0)).astype(np.uint8)
arr[..., 3] = np.minimum(arr[..., 3], (a * 255).astype(np.uint8))
Image.fromarray(arr, 'RGBA').resize((512, 512), Image.LANCZOS).save(f'{OUT}/clown-face.png', optimize=True)

# ---------- glb ----------
def icosphere(sub):
    t = (1 + 5 ** 0.5) / 2
    verts = [(-1, t, 0), (1, t, 0), (-1, -t, 0), (1, -t, 0), (0, -1, t), (0, 1, t), (0, -1, -t), (0, 1, -t), (t, 0, -1), (t, 0, 1), (-t, 0, -1), (-t, 0, 1)]
    verts = [tuple(c / math.sqrt(sum(x * x for x in p)) for c in p) for p in verts]
    tris = [(0, 11, 5), (0, 5, 1), (0, 1, 7), (0, 7, 10), (0, 10, 11), (1, 5, 9), (5, 11, 4), (11, 10, 2), (10, 7, 6), (7, 1, 8), (3, 9, 4), (3, 4, 2), (3, 2, 6), (3, 6, 8), (3, 8, 9), (4, 9, 5), (2, 4, 11), (6, 2, 10), (8, 6, 7), (9, 8, 1)]
    for _ in range(sub):
        cache, nt = {}, []
        def mid(a, b):
            k = (min(a, b), max(a, b))
            if k not in cache:
                p = [(verts[a][i] + verts[b][i]) / 2 for i in range(3)]; n = math.sqrt(sum(x * x for x in p))
                verts.append(tuple(x / n for x in p)); cache[k] = len(verts) - 1
            return cache[k]
        for a, b, c in tris:
            ab, bc, ca = mid(a, b), mid(b, c), mid(c, a)
            nt += [(a, ab, ca), (b, bc, ab), (c, ca, bc), (ab, bc, ca)]
        tris = nt
    return np.array(verts, dtype=np.float32), np.array(tris, dtype=np.uint32)

def write_glb(path, prims, generator='fx-sdk clown (make_clown_assets.py, CC0)', uvs=None):
    """prims: list of (name, rgba, positions Nx3, normals Nx3, indices Mx3)."""
    blob, views, accs, meshes_p, mats = bytearray(), [], [], [], []
    def add(arr, target, ctype, typ, mm=False):
        while len(blob) % 4: blob.append(0)
        off = len(blob); b = arr.tobytes(); blob.extend(b)
        views.append({'buffer': 0, 'byteOffset': off, 'byteLength': len(b), 'target': target})
        acc = {'bufferView': len(views) - 1, 'componentType': ctype, 'count': int(arr.shape[0] if typ != 'SCALAR' else arr.size), 'type': typ}
        if mm: acc['min'] = arr.min(0).tolist(); acc['max'] = arr.max(0).tolist()
        accs.append(acc); return len(accs) - 1
    for k, (name, rgba, pos, nrm, idx) in enumerate(prims):
        ip = add(pos.astype(np.float32), 34962, 5126, 'VEC3', True)
        inn = add(nrm.astype(np.float32), 34962, 5126, 'VEC3')
        it = add(uvs[k] if uvs else np.zeros((len(pos), 2), np.float32), 34962, 5126, 'VEC2')
        ii = add(idx.astype(np.uint16 if len(pos) < 65536 else np.uint32).ravel(), 34963, 5123 if len(pos) < 65536 else 5125, 'SCALAR')
        mats.append({'name': name, 'pbrMetallicRoughness': {'baseColorFactor': list(rgba), 'metallicFactor': 0.0, 'roughnessFactor': 0.4}})
        meshes_p.append({'attributes': {'POSITION': ip, 'NORMAL': inn, 'TEXCOORD_0': it}, 'indices': ii, 'material': len(mats) - 1})
    while len(blob) % 4: blob.append(0)
    j = {'asset': {'version': '2.0', 'generator': generator}, 'scene': 0, 'scenes': [{'nodes': [0]}], 'nodes': [{'name': 'clown', 'mesh': 0}],
         'meshes': [{'primitives': meshes_p}], 'materials': mats, 'buffers': [{'byteLength': len(blob)}], 'bufferViews': views, 'accessors': accs}
    js = json.dumps(j, separators=(',', ':')).encode()
    js += b' ' * ((4 - len(js) % 4) % 4)
    out = struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(blob)) + struct.pack('<II', len(js), 0x4E4F534A) + js + struct.pack('<II', len(blob), 0x004E4942) + bytes(blob)
    open(path, 'wb').write(out)

# Nose: one glossy red ball, 2.0 cm radius, centred 1.1 cm in front of and 0.3 cm above the nose tip (anchor 'nose' = landmark 1),
# so it leaves the upper lip (and the painted smile) visible.
sv, st = icosphere(4)
r = 0.020
write_glb(f'{OUT}/clown-nose.glb', [('clown-nose red', (0.93, 0.03, 0.05, 1.0), sv * r + np.array([0, 0.003, 0.011], np.float32), sv, st)])

# Wig (v2, 1 Dec 2026; v3 the same day: fuller, taller crown and longer hair on top so no real hair shows above it): ONE base surface for the fur-shell renderer (props.mjs render 'fur', shaders/prop-fur.wgsl). The pass
# draws it `fur.shells` times, pushed out along the normal; the shader cuts curly strands out of each shell. Per vertex:
#   POSITION   the shell root (metres, relative to the anchor = landmark 10, canonical axes)
#   NORMAL     unit outward normal x hair length (metres): the tip shell sits at POSITION + NORMAL
#   TEXCOORD_0 (rainbow position 0..1 across the arch, density 0..1: 0 = no hair, fades the hairline and the nape)
# The surface is a scalp ellipsoid fitted to the canonical head (forehead top on it, temples and ears inside it) pushed out by
# a core thickness (big side puffs, a fuller crown) that tapers to 0.35 cm at the hairline, so the wig sits on the forehead
# with no gap. Triangles with no hair at all (the face and the neck) are dropped.
ANCHOR = V[10]
SC, SR = np.array([0.0, 1.5, -3.0]), np.array([8.3, 10.8, 9.6])      # scalp ellipsoid (cm): lm 10 on it, lm 162 / ears inside
def ss(e0, e1, x): t = np.clip((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t)
def vnoise3(p, seed):
    """smooth value noise (numpy, deterministic) for gentle, large clumps"""
    g = np.random.default_rng(seed).uniform(-1, 1, (16, 16, 16))
    q = p + 8.0; i = np.floor(q).astype(int); f = q - i; u = f * f * (3 - 2 * f); out = 0
    for dx in (0, 1):
        for dy in (0, 1):
            for dz in (0, 1):
                w = (u[:, 0] if dx else 1 - u[:, 0]) * (u[:, 1] if dy else 1 - u[:, 1]) * (u[:, 2] if dz else 1 - u[:, 2])
                out = out + w * g[(i[:, 0] + dx) % 16, (i[:, 1] + dy) % 16, (i[:, 2] + dz) % 16]
    return out
dv, dt = icosphere(5)
d = dv.astype(np.float64)
face = ss(0.02, 0.20, d[:, 2]) * (1 - ss(0.48, 0.62, d[:, 1]))          # front window under the hairline
nape = -0.30 - 0.18 * np.clip(-d[:, 2], 0, 1)                              # the hair goes lower at the back
napef = ss(nape - 0.10, nape + 0.06, d[:, 1])
# the core thins over the outer part of the window (a wall of full hair facing forward), the hair stops only at its inner edge
dens = (1 - ss(0.72, 1.0, face)) * napef
side = np.exp(-((d[:, 1] - 0.10) / 0.42) ** 2) * ss(0.35, 0.92, np.abs(d[:, 0]))
crown = np.clip(d[:, 1], 0, 1)
lump = vnoise3(d * 2.2, 5) * 0.45
core = 3.6 + 3.0 * side + 4.2 * crown ** 1.3 + lump                         # wig v3: a much fuller crown (real hair showed on top)
taper = (1 - ss(0.0, 0.78, face)) * ss(0.0, 0.5, napef)
core = 0.35 + (core - 0.35) * taper
hair = 0.024 * (0.55 + 0.45 * ss(0.0, 0.5, dens)) * (1 + 0.4 * crown ** 1.2)   # metres; wig v3: longer, fluffier hair on top
scalp = SC + d * SR
nell = d / SR; nell /= np.linalg.norm(nell, axis=1, keepdims=True)          # ellipsoid normal
pos = scalp + nell * core[:, None]
keep = dens > 0.03
tri = dt[keep[dt].any(1)]
used = np.unique(tri); remap = -np.ones(len(d), int); remap[used] = np.arange(len(used))
tri = remap[tri]; pos, dens, d2 = pos[used], dens[used], d[used]; hair = hair[used]
# smooth vertex normals of the pushed surface
nrm = np.zeros_like(pos)
fn = np.cross(pos[tri[:, 1]] - pos[tri[:, 0]], pos[tri[:, 2]] - pos[tri[:, 0]])
for k in range(3): np.add.at(nrm, tri[:, k], fn)
nrm /= np.linalg.norm(nrm, axis=1, keepdims=True)
if np.mean(np.sum(nrm * (pos - SC), 1) < 0) > 0.5: nrm = -nrm; tri = tri[:, ::-1]
ang = np.arctan2(d2[:, 1] + 0.25, d2[:, 0]); ang = np.where(ang < -np.pi / 2, ang + 2 * np.pi, ang)
hue = np.clip((ang + 0.25) / (np.pi + 0.5), 0, 1)                          # 0 = one side (red) over the top to the other (purple)
uvw = np.stack([hue, dens], 1).astype(np.float32)
write_glb(f'{OUT}/clown-wig.glb', [('wig fur (rainbow, shells)', (1, 1, 1, 1), (pos - ANCHOR) / 100.0, nrm * hair[:, None], tri)], uvs=[uvw])
print('wig vertices', len(pos), 'triangles', len(tri), 'width cm', round(float(pos[:, 0].max() - pos[:, 0].min() + 2 * 2.4), 1))
uvs = np.array(uv, dtype=np.float32)
print('ok', OUT)
