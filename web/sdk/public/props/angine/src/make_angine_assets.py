#!/usr/bin/env python3
"""Generate the Angine de Poitrine props (original fan-made props after the band's two stage costumes, CC0 code; deterministic).
Needs Python 3 + Pillow + numpy (+ a bold TTF for the gold $; DejaVu Serif Bold if present, else Pillow's default font).

    python3 make_angine_assets.py <canonical_face_model.obj> <out dir>

White (Khn):
  angine-white-face.png  one UV texture for the canonical face mesh (as clown-face.png): white mask with black dots, gold $ over
                         each eye (the eye stays a hole in the paint mesh, so the real eye shows) and gold lips.
  angine-white-hat.glb   tall square hat that widens to a flat top (an upside-down truncated pyramid), white with black dots,
                         a gold triangle on the front; bottom edge at the brows. Anchor: forehead (landmark 10).
  angine-white-nose.glb  long (14 cm), straight, chunky white dotted nose sticking straight out of the face from the nose tip
                         (it reads as sideways when the head turns, as in the photos). Anchor: nose (1).
  angine-white-braids.glb  8 thick plaited yellow braids (4 per side) falling from under the hat over the shoulders onto the
                         chest, herringbone braid texture, band + tassel; + a depth-only head ('occluder'). Anchor: forehead.
  angine-white-braids-back.glb  10 plaited braids hanging behind the head and shoulders + a yarn backing sheet per side (hides
                         the real hair between braids) + the occluder head; drawn 'behind' the person. Anchor: forehead.
Black (Klek):
  angine-black-hood.glb  rigid black hood with white dots over the whole head and face, flaring into a cape over the shoulders;
                         painted (opaque) gold-trimmed slit at eye level and gold diamonds; small gold pyramid tip. Nothing of the
                         real face shows through. Anchor: forehead.
  angine-black-nose.glb  long droopy nose (9.5 cm) hanging from the hood's forehead down into the slit; its root is the glb origin (the
                         spring pivot of the prop pass). Anchor: forehead (+ offset in props.mjs).
Glb: metres, canonical axes (x right of the image, y up, z toward the camera), relative to the anchor; textures are embedded palette PNGs; geometry is quantised (EXT_fx_quantized) and the yarn strands are procedural (EXT_fx_strands), both expanded by glb.mjs.
"""
import io, json, math, struct, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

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
FOREHEAD, NOSE = V[10], V[1]
rng = np.random.default_rng(7)

WHITE, BLACK, GOLD, GOLD_D = (246, 244, 236), (18, 17, 20), (214, 160, 40), (120, 80, 10)

def ss(e0, e1, x): t = np.clip((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t)

def font(px):
    for f in ('/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'):
        try: return ImageFont.truetype(f, px)
        except OSError: pass
    return ImageFont.load_default()

def png_bytes(img):
    b = io.BytesIO(); img.save(b, 'PNG', optimize=True); return b.getvalue()

def png_pal(img):
    """256-colour palette PNG (flat colours + anti-aliased edges: 45-47 dB PSNR vs the truecolour image, ~5x smaller)"""
    q = img.convert('RGBA').quantize(256, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE) if img.mode == 'RGBA' else img.convert('RGB').quantize(256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
    b = io.BytesIO(); q.save(b, 'PNG', optimize=True); return b.getvalue()

def dots(draw, w, h, spacing, radius, colour, jitter=0.18, seed=1, avoid=None):
    """even-ish dot pattern (jittered hex grid) over a w x h px region"""
    r = np.random.default_rng(seed)
    row = 0
    y = spacing * 0.5
    while y < h + spacing:
        x = spacing * (0.25 if row % 2 else 0.75)
        while x < w + spacing:
            jx, jy = r.uniform(-jitter, jitter, 2) * spacing
            cx, cy = x + jx, y + jy
            if not (avoid and avoid(cx, cy)):
                rr = radius * r.uniform(0.85, 1.15)
                draw.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], fill=colour)
            x += spacing
        y += spacing * 0.87; row += 1

def write_glb(path, prims):
    """prims: dicts {name, rgba, pos Nx3 (m), nrm Nx3, uv Nx2 or None, idx Mx3, png bytes or None}  -> quantised geometry
    (EXT_fx_quantized, glb.mjs: POSITION int16 = q*scale+offset, NORMAL int16 normalised, TEXCOORD_0 uint16 normalised, uint16/32
    indices; 16 bytes per vertex instead of 32), or {name, rgba, strands (rows), origin, png}: a procedural strand tube mesh
    (EXT_fx_strands, expanded at load: a few KB instead of ~1.5 MB of baked vertices)."""
    blob, views, accs, mats, images, textures, meshes_p, ext_used = bytearray(), [], [], [], [], [], [], set()
    def view(b, target=None):
        while len(blob) % 4: blob.append(0)
        off = len(blob); blob.extend(b)
        vw = {'buffer': 0, 'byteOffset': off, 'byteLength': len(b)}
        if target: vw['target'] = target
        views.append(vw); return len(views) - 1
    def add(arr, target, ctype, typ, extra=None, norm=False):
        vi = view(arr.tobytes(), target)
        acc = {'bufferView': vi, 'componentType': ctype, 'count': int(arr.shape[0] if typ != 'SCALAR' else arr.size), 'type': typ}
        if norm: acc['normalized'] = True
        if extra: acc.update(extra)
        accs.append(acc); return len(accs) - 1
    for p in prims:
        mat = {'name': p['name'], 'pbrMetallicRoughness': {'baseColorFactor': list(p['rgba']), 'metallicFactor': 0.0, 'roughnessFactor': 0.6}}
        if p.get('png'):
            images.append({'bufferView': view(p['png']), 'mimeType': 'image/png'}); textures.append({'source': len(images) - 1})
            mat['pbrMetallicRoughness']['baseColorTexture'] = {'index': len(textures) - 1}
        mats.append(mat)
        if p.get('strands') is not None:
            rows = np.asarray(p['strands'], np.float32)
            ext_used.add('EXT_fx_strands')
            di = add(rows.ravel(), None, 5126, 'SCALAR')
            meshes_p.append({'attributes': {}, 'material': len(mats) - 1, 'extensions': {'EXT_fx_strands': {
                'data': di, 'count': int(len(rows)), 'stride': int(rows.shape[1]), 'sides': 4, 'uCols': 4, 'origin': [float(x) for x in p['origin']], 'toMetres': 0.01, 'taper': [0.25, 3]}}})
            continue
        ext_used.add('EXT_fx_quantized')
        pos = p['pos'].astype(np.float64); n = len(pos)
        lo, hi = pos.min(0), pos.max(0); off = (lo + hi) / 2; sc = np.maximum((hi - lo) / 2, 1e-9) / 32767.0
        q = np.clip(np.round((pos - off) / sc), -32767, 32767).astype(np.int16)
        nq = np.clip(np.round(p['nrm'].astype(np.float64) * 32767.0), -32767, 32767).astype(np.int16)
        uvs = p.get('uv'); uvs = np.zeros((n, 2)) if uvs is None else np.asarray(uvs, np.float64)
        uq = np.clip(np.round(uvs * 65535.0), 0, 65535).astype(np.uint16)
        big = n >= 65536
        attrs = {'POSITION': add(q, 34962, 5122, 'VEC3', {'extras': {'fxQuant': {'offset': off.tolist(), 'scale': sc.tolist()}}}),
                 'NORMAL': add(nq, 34962, 5122, 'VEC3', norm=True), 'TEXCOORD_0': add(uq, 34962, 5123, 'VEC2', norm=True)}
        ii = add(p['idx'].astype(np.uint32 if big else np.uint16).ravel(), 34963, 5125 if big else 5123, 'SCALAR')
        meshes_p.append({'attributes': attrs, 'indices': ii, 'material': len(mats) - 1})
    while len(blob) % 4: blob.append(0)
    j = {'asset': {'version': '2.0', 'generator': 'fx-sdk angine (make_angine_assets.py, CC0)'}, 'scene': 0, 'scenes': [{'nodes': [0]}],
         'nodes': [{'name': 'angine', 'mesh': 0}], 'meshes': [{'primitives': meshes_p}], 'materials': mats, 'buffers': [{'byteLength': len(blob)}],
         'bufferViews': views, 'accessors': accs, 'extensionsUsed': sorted(ext_used)}
    if images: j['images'] = images; j['textures'] = textures
    js = json.dumps(j, separators=(',', ':')).encode(); js += b' ' * ((4 - len(js) % 4) % 4)
    out = struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(blob)) + struct.pack('<II', len(js), 0x4E4F534A) + js + struct.pack('<II', len(blob), 0x004E4942) + bytes(blob)
    open(path, 'wb').write(out)
    return len(out)

def strand_rows(paths):
    """rows [k, r0, colour column, p0, p1, p2, p3] (cm) per strand: what glb.mjs expands (EXT_fx_strands)"""
    return np.array([[ctrl[4], r0, c, *ctrl[0], *ctrl[1], *ctrl[2], *ctrl[3]] for ctrl, r0, c in paths], np.float32)

def normals(pos, tri):
    n = np.zeros_like(pos); fn = np.cross(pos[tri[:, 1]] - pos[tri[:, 0]], pos[tri[:, 2]] - pos[tri[:, 0]])
    for k in range(3): np.add.at(n, tri[:, k], fn)
    return n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)

def grid(nu, nv, closed_u=False):
    """triangles of an nu x nv vertex grid (u fastest)"""
    t = []
    cu = nu if closed_u else nu - 1
    for j in range(nv - 1):
        for i in range(cu):
            a, b = j * nu + i, j * nu + (i + 1) % nu
            c, d = a + nu, b + nu
            t += [(a, c, b), (b, c, d)]
    return np.array(t, np.int64)

def m(pts_cm, anchor):   # canonical cm -> glb metres relative to the anchor
    return (np.asarray(pts_cm) - anchor) / 100.0

def tube(path, radius, sides, uv_scale=(1, 1), radius_fn=None):
    """tube along a polyline path (K x 3, cm); radius(k) array; returns pos, nrm, uv, tri (with end caps folded into the tube)"""
    K = len(path)
    tng = np.gradient(path, axis=0); tng /= np.linalg.norm(tng, axis=1, keepdims=True)
    ref = np.array([0.0, 0.0, 1.0]) if abs(tng[0, 2]) < 0.9 else np.array([1.0, 0.0, 0.0])
    pos, nrm, uvs = [], [], []
    nb = np.cross(tng[0], ref); nb /= np.linalg.norm(nb)
    for k in range(K):
        nb = nb - tng[k] * np.dot(nb, tng[k]); nb /= np.linalg.norm(nb)        # parallel transport
        bb = np.cross(tng[k], nb)
        for s in range(sides + 1):
            th = 2 * math.pi * s / sides
            r = radius[k] if radius_fn is None else radius_fn(k, th)
            d = math.cos(th) * nb + math.sin(th) * bb
            pos.append(path[k] + d * r); nrm.append(d); uvs.append((s / sides * uv_scale[0], k / (K - 1) * uv_scale[1]))
    tri = grid(sides + 1, K)
    return np.array(pos), np.array(nrm), np.array(uvs), tri

sizes = {}

# ======================= WHITE (Khn) =======================
# --- face paint texture (canonical UVs, image row = 1 - v), like clown-face.png ---
S = 4096                                                 # drawn at 4096, saved at 2048 (anti-aliased)
def P(i): return (uv[i][0] * S, (1 - uv[i][1]) * S)
FACE_OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109]
LIPS_OUT = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185]
LIPS_IN = [78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 415, 310, 311, 312, 13, 82, 81, 80, 191]
EYE_R = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246]
EYE_L = [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466]
def mean(ids): pts = [P(i) for i in ids]; return (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))
ew = math.dist(P(33), P(133))
oval = Image.new('L', (S, S), 0); od = ImageDraw.Draw(oval)
od.polygon([P(i) for i in FACE_OVAL], fill=255)
for f in faces: od.polygon([P(a) for a, _ in f], fill=255)
a = np.clip((np.asarray(oval.filter(ImageFilter.GaussianBlur(40)), np.float32) / 255 - 0.5) * 2.4, 0, 1)
base = np.zeros((S, S, 4), np.uint8); base[..., :3] = WHITE; base[..., 3] = (a * 255).astype(np.uint8)
img = Image.fromarray(base, 'RGBA'); d = ImageDraw.Draw(img)
eye_c = [mean(EYE_R), mean(EYE_L)]
mouth_c = mean(LIPS_OUT)
def near_feature(x, y):
    return any(math.dist((x, y), c) < 1.15 * ew for c in eye_c) or math.dist((x, y), mouth_c) < 1.15 * ew
dl = Image.new('RGBA', (S, S), (0, 0, 0, 0)); ImageDraw.Draw(dl)
dots(ImageDraw.Draw(dl), S, S, spacing=0.74 * ew, radius=0.15 * ew, colour=BLACK + (255,), seed=3, avoid=near_feature)
dl.putalpha(Image.fromarray(np.minimum(np.asarray(dl.split()[3]), (a * 255).astype(np.uint8))))
img = Image.alpha_composite(img, dl); d = ImageDraw.Draw(img)
# gold $ over each eye (big, as on the mask), drawn with a dark edge; the eye hole of the paint mesh keeps the real eye visible
fnt = font(int(2.3 * ew))
for (cx, cy) in eye_c:
    for dx, dy, col in ((10, 12, GOLD_D + (255,)), (0, 0, GOLD + (255,))):
        d.text((cx + dx, cy + dy - 0.05 * ew), '$', font=fnt, fill=col, anchor='mm', stroke_width=12, stroke_fill=GOLD_D + (255,))
# gold lips: the outer lip ring filled, a darker line on the inner ring (the mouth itself is a hole, so it opens)
d.polygon([P(i) for i in LIPS_OUT], fill=GOLD + (255,))
d.line([P(i) for i in LIPS_OUT] + [P(LIPS_OUT[0])], fill=GOLD_D + (255,), width=20, joint='curve')
d.line([P(i) for i in LIPS_IN] + [P(LIPS_IN[0])], fill=GOLD_D + (255,), width=16, joint='curve')
open(f'{OUT}/angine-white-face.png', 'wb').write(png_pal(img.resize((2048, 2048), Image.LANCZOS)))

# --- hat: upside-down truncated square pyramid, bottom at the brows, flat wide top ---
# canonical cm. Bottom square 17.6 cm (x +-8.8, z -11.3..6.3) at y 5.6; top square 24.8 cm at y 21.6 (16 cm tall, kept short so
# the top stays inside a 16:9 frame); front face carries the gold triangle. Tilt forward comes from props.mjs (tilt).
yb, yt = 4.8, 21.6                                       # brim low on the forehead: no gap, hides the hairline
zc = -2.5
hb, ht = 8.6, 13.2                                       # tall square cone: narrow at the head, wide flat top
TEX = 1024
corners_b = [(-hb, yb, zc + hb), (hb, yb, zc + hb), (hb, yb, zc - hb), (-hb, yb, zc - hb)]   # front-left, front-right, back-right, back-left
corners_t = [(-ht, yt, zc + ht), (ht, yt, zc + ht), (ht, yt, zc - ht), (-ht, yt, zc - ht)]
# atlas: 4 sides in a 2 x 2 grid (each 512 x 512 px: u along the bottom/top edge, v up), top cap shares a corner of the front
F = 4                                                    # drawn at 4096, saved at 2048: anti-aliased edges
hat = Image.new('RGB', (TEX * F, TEX * F), WHITE); hd = ImageDraw.Draw(hat)
dots(hd, TEX * F, TEX * F, spacing=64 * F, radius=13 * F, colour=BLACK, seed=11)
cells = [(0, 0), (1, 0), (1, 1), (0, 1)]       # front, right, back, left
fx0, fy0 = 0, 0
# gold triangle on the front cell (centre-upper part of the face)
tri_pts = [(256 * F, 110 * F), (380 * F, 336 * F), (132 * F, 336 * F)]
# keep the dots off the triangle: redraw it after a white margin
hd.polygon([(256 * F, 84 * F), (404 * F, 352 * F), (108 * F, 352 * F)], fill=WHITE)
hd.polygon(tri_pts, fill=GOLD); hd.line(tri_pts + tri_pts[:1], fill=GOLD_D, width=5 * F)
# seams: a faint darker edge where the faces meet
for (cx, cy) in cells:
    hd.rectangle([cx * 512 * F, cy * 512 * F, (cx * 512 + 511) * F, (cy * 512 + 511) * F], outline=(214, 210, 200), width=3 * F)
hat_png = png_pal(hat.resize((2048, 2048), Image.LANCZOS))
pos, nrm, uvs, tri = [], [], [], []
ctr = np.array([0, (yb + yt) / 2, zc])
def quad(p0, p1, p2, p3, uv0, uv1, uv2, uv3, N=24, bulge=0.45):
    """one hat face as an N x N grid, pushed out a little in the middle (stiff fabric), smooth normals; outward"""
    p0, p1, p2, p3 = map(np.asarray, (p0, p1, p2, p3)); uv0, uv1, uv2, uv3 = map(np.asarray, (uv0, uv1, uv2, uv3))
    n = np.cross(p1 - p0, p3 - p0); n = n / np.linalg.norm(n)
    if np.dot(n, (p0 + p2) / 2 - ctr) < 0: n = -n
    i0 = len(pos); P, U = [], []
    for j in range(N + 1):
        for i in range(N + 1):
            a, b = i / N, j / N
            q = (1 - a) * (1 - b) * p0 + a * (1 - b) * p1 + a * b * p2 + (1 - a) * b * p3
            P.append(q + n * bulge * math.sin(math.pi * a) * math.sin(math.pi * b))
            U.append((1 - a) * (1 - b) * uv0 + a * (1 - b) * uv1 + a * b * uv2 + (1 - a) * b * uv3)
    P = np.array(P); T = grid(N + 1, N + 1)
    Nn = normals(P, T)
    if np.mean(np.sum(Nn * n, 1)) < 0: Nn = -Nn; T = T[:, ::-1]
    pos.extend(P); nrm.extend(Nn); uvs.extend(U); tri.extend((T + i0).tolist())
for k, (cx, cy) in enumerate(cells):
    b0, b1 = corners_b[k], corners_b[(k + 1) % 4]
    t0, t1 = corners_t[k], corners_t[(k + 1) % 4]
    u0, u1, vb, vt_ = cx * 0.5 + 0.004, cx * 0.5 + 0.496, cy * 0.5 + 0.496, cy * 0.5 + 0.004
    quad(b0, b1, t1, t0, (u0, vb), (u1, vb), (u1, vt_), (u0, vt_))
# top cap (white with dots: reuse the back cell) and a dark underside
quad(corners_t[0], corners_t[1], corners_t[2], corners_t[3], (0.504, 0.996), (0.996, 0.996), (0.996, 0.504), (0.504, 0.504))
pos_a = np.array(pos); nrm_a = np.array(nrm); tri_a = np.array(tri)
under = [(-hb, yb, zc + hb), (hb, yb, zc + hb), (hb, yb, zc - hb), (-hb, yb, zc - hb)]
up = np.array(under); un = np.tile([0, -1, 0], (4, 1)); ut = np.array([(0, 2, 1), (0, 3, 2)])
sizes['hat'] = write_glb(f'{OUT}/angine-white-hat.glb', [
    {'name': 'hat (white, dots, gold triangle)', 'rgba': (1.1, 1.1, 1.08, 1), 'pos': m(pos_a, FOREHEAD), 'nrm': nrm_a, 'uv': np.array(uvs), 'idx': tri_a, 'png': hat_png},
    {'name': 'hat underside', 'rgba': (0.16, 0.15, 0.14, 1), 'pos': m(up, FOREHEAD), 'nrm': un, 'idx': ut}])

# --- white nose: long, chunky, straight out of the face, rounded bulbous end ---
K = 96
s = np.linspace(0, 1, K)
L = 14.0
path = np.stack([np.full(K, NOSE[0]), np.full(K, NOSE[1] - 0.4), NOSE[2] - 1.6 + L * s], 1)   # straight along +z (out of the face)
rad = 2.0 - 0.25 * s + 0.4 * np.exp(-((s - 0.94) / 0.045) ** 2)                               # chunky, slightly bulbous end
cap = s > 0.955                                                                                 # rounded end cap
rad[cap] = rad[cap][0] * np.sqrt(np.clip(1 - ((s[cap] - 0.955) / 0.045) ** 2, 0.0025, 1))
rad[-1] = 0.05
nose_tex = Image.new('RGB', (1536, 2048), WHITE); nd = ImageDraw.Draw(nose_tex)   # u around (~12 cm), v along (~14 cm), 2x
dots(nd, 1536, 2048, spacing=208, radius=42, colour=BLACK, seed=5)
nd.rectangle([0, 1910, 1536, 2048], fill=WHITE)              # rounded tip cap: no squashed dots where the sides converge
nose_tex = nose_tex.resize((768, 1024), Image.LANCZOS)
p_, n_, u_, t_ = tube(path, rad, 40)
n_ = normals(p_, t_)
if np.mean(np.sum(n_ * (p_ - path.mean(0)), 1) < 0) > 0.5: n_ = -n_; t_ = t_[:, ::-1]
sizes['white-nose'] = write_glb(f'{OUT}/angine-white-nose.glb', [
    {'name': 'nose (white, dots)', 'rgba': (1.08, 1.08, 1.06, 1), 'pos': m(p_, NOSE), 'nrm': n_, 'uv': u_, 'idx': t_, 'png': png_pal(nose_tex)}])

# --- braids (v2): fewer, thick, defined plaits. FRONT braids fall from under the hat edge over the shoulders onto the chest,
# framing the face; BACK braids hang behind the head and shoulders (own glb, drawn 'behind' the person). Each braid is one tube
# whose radius pinches every plait (the 3-strand bumps) with a herringbone braid texture (strands, grooves, shading) along its
# full length (the sampler clamps, so v runs 0..1 over the braid), a wrapped band and a frayed tassel at the end.
PLAITS = 18
# drawn at 4x (1024 x 8192), saved 256 x 2048. u wraps the braid twice, so every visible side shows one full chevron (V):
# a 3-strand braid seen from the front is a stack of leaf-shaped plaits slanting in from both sides. Strands run ALONG each
# leaf (diagonal), each leaf is shaded light in the middle and dark at its edges, with a dark groove under it.
SS = 4; BW, BH = 256 * SS, 2048 * SS
bt_img = Image.new('RGB', (BW, BH), (92, 60, 12)); bdr = ImageDraw.Draw(bt_img)
br = np.random.default_rng(17)
body = 1800 * SS
pl = body / PLAITS                                       # px per plait (braid body: v 0 .. 0.88; band + tassel below)
QW = BW / 4                                              # one leaf column (quarter of the circumference)
rise = pl * 0.95                                         # how far a leaf drops across its column (~40 deg on the braid)
for k in range(-2, PLAITS + 1):
    for c in range(4):
        x0, x1 = c * QW, (c + 1) * QW
        mir = c % 2                                      # 0: drops to the right, 1: drops to the left -> V shape
        yoff = k * pl + (pl * 0.5 if c >= 2 else 0)      # second V half a plait lower (the other face of the braid)
        def yat(x, t):                                    # top edge of the leaf at x, t across the leaf (0 top .. 1 bottom)
            f = (x - x0) / QW
            f = f if mir == 0 else 1 - f
            return yoff + f * rise + t * pl * 1.02
        NS = 22
        for j in range(NS):                              # strands along the leaf, shaded across it
            t = (j + 0.5) / NS
            shade = 0.52 + 0.48 * math.sin(math.pi * t) ** 0.8
            col = np.array([214, 158, 46]) * shade * br.uniform(0.86, 1.1)
            if j % 5 == 2: col = col * 1.12                # a few lighter strands
            col = tuple(int(min(255, v)) for v in col)
            pts = [(x, yat(x, t) + 2.5 * SS * math.sin(x / (9 * SS) + j)) for x in np.linspace(x0 - 2, x1 + 2, 12)]
            bdr.line(pts, fill=col, width=int(pl / NS * 1.25) + 1)
        bdr.line([(x, yat(x, 1.0)) for x in np.linspace(x0, x1, 8)], fill=(70, 44, 8), width=3 * SS)   # groove under the leaf
    # V parting lines where the leaves meet
for c in range(4):
    bdr.line([(c * QW, 0), (c * QW, body)], fill=(88, 58, 12), width=2 * SS)
bdr.rectangle([0, body, BW, body + 70 * SS], fill=(186, 132, 30))                     # wrapped band
for yy in range(body + 6 * SS, body + 70 * SS, 9 * SS): bdr.line([(0, yy), (BW, yy + 4 * SS)], fill=(140, 94, 16), width=3 * SS)
bdr.rectangle([0, body + 70 * SS, BW, BH], fill=(120, 80, 14))
for k in range(160):                                     # tassel strands
    x = br.uniform(0, BW); col = tuple(int(v) for v in np.array([226, 170, 54]) * br.uniform(0.7, 1.05))
    bdr.line([(x, body + 70 * SS), (x + br.uniform(-6, 6) * SS, BH)], fill=col, width=4 * SS)
braid_png = png_bytes(bt_img.resize((256, 2048), Image.LANCZOS))

def braid(path, r0, sides=12):
    """one braid along path (K x 3 cm): plait bumps, band, tassel; uv v 0..1 along"""
    K = len(path)
    s_ = np.linspace(0, 1, K)
    def rf(k, th):
        t = s_[k]
        if t < 0.88:
            ph = (t / 0.88) * PLAITS
            bump = 0.9 + 0.1 * np.cos(np.pi * ph) ** 2 + 0.05 * np.cos(2 * th + np.pi * np.floor(2 * ph))   # soft pinch per plait
            return r0 * bump * (1.0 - 0.15 * t)
        if t < 0.915: return r0 * 0.78                                        # band
        return r0 * (0.95 - 0.55 * ((t - 0.915) / 0.085)) if t < 0.995 else r0 * 0.3   # tassel flaring then cut
    return tube(path, None, sides, radius_fn=rf)

def bez(p0, p1, p2, p3, K):
    t = np.linspace(0, 1, K)[:, None]
    return (1 - t) ** 3 * p0 + 3 * (1 - t) ** 2 * t * p1 + 3 * (1 - t) * t ** 2 * p2 + t ** 3 * p3

def collect(specs, K=90):
    P, N, U, T = [], [], [], []
    for path, r0 in specs:
        p_, n_, u_, t_ = braid(path, r0)
        T.append(t_ + sum(len(x) for x in P)); P.append(p_); N.append(n_); U.append(u_)
    return np.concatenate(P), np.concatenate(N), np.concatenate(U), np.concatenate(T)

front, back = [], []
for side in (-1, 1):
    # front: 5 per side from under the hat side, fanning out into a curtain beside the face, over the shoulder onto the chest
    for i in range(5):
        f = i / 4
        p0 = np.array([side * (8.4 + 1.4 * f), 5.4, -0.6 - 3.0 * f])          # temple, under the hat side
        p1 = np.array([side * (9.0 + 2.2 * f), -6.0, -1.0 - 2.4 * f])         # beside the jaw, behind the cheek (never over the mask)
        p2 = np.array([side * (9.6 + 3.8 * f), -16.0, 2.2 + 0.6 * f])         # over the shoulder, coming forward
        p3 = np.array([side * (8.8 + 5.8 * f + rng.uniform(-0.3, 0.3)), -30.0 - 2.0 * rng.uniform(0, 1), 5.2 + 0.6 * f])   # chest
        front.append((bez(p0, p1, p2, p3, 110), 1.15 + rng.uniform(-0.06, 0.06)))
    # back: 5 per side from under the back half of the hat, straight down behind the shoulders
    for i in range(5):
        f = i / 4
        z0 = -4.5 - 7.0 * f
        x0 = side * (8.4 - 2.6 * f ** 2)
        p0 = np.array([x0, 5.8, z0]); p1 = np.array([x0 * 1.08, -6.0, z0 - 0.8])
        p2 = np.array([x0 * 1.12, -18.0, z0 - 1.5]); p3 = np.array([x0 * 1.1 + rng.uniform(-0.5, 0.5), -33.0, z0 - 1.8])
        back.append((bez(p0, p1, p2, p3, 110), 1.25 + rng.uniform(-0.08, 0.08)))
fp, fn_, fu, ft = collect(front)
bp, bn, bu, bt = collect(back)

# --- yarn curtain (v3, replaces the braids above in the glbs): the costume hair is a dense fringe of MANY THIN twisted ochre
# yarn strands hanging straight from under the hat beside the face (front: over the shoulders onto the chest; back: down the
# back). Each strand is a 4-sided tube (smooth normals read round at ~0.6 cm) with a twisted-ply texture; one of 4 tint columns.
YS = 4; YW, YH = 256 * YS, 2048 * YS
yt_img = Image.new('RGB', (YW, YH), (150, 104, 30)); ydr = ImageDraw.Draw(yt_img)
tints = [(1.0, 1.0, 1.0), (1.06, 1.04, 0.95), (0.9, 0.88, 0.85), (1.03, 0.96, 0.86)]
pitch = 40 * YS                                          # one ply turn per ~0.9 cm along the strand
for c in range(4):
    x0, x1 = c * 64 * YS, (c + 1) * 64 * YS
    tint = np.array(tints[c])
    for y in range(-pitch, YH + pitch, pitch // 2):
        for j in range(10):                              # one ply: a slanted band, light in the middle, dark at its edges
            t = (j + 0.5) / 10
            sh = 0.55 + 0.45 * math.sin(math.pi * t)
            col = tuple(int(min(255, v)) for v in np.array([200, 144, 46]) * tint * (0.75 + 0.25 * sh))
            yy = y + t * pitch * 0.5
            ydr.line([(x0, yy), (x1, yy + pitch * 0.5)], fill=col, width=int(pitch * 0.05) + 2)
        ydr.line([(x0, y + pitch * 0.5), (x1, y + pitch)], fill=(128, 86, 22), width=2 * YS)   # soft groove between plies
yarn_strand_png = png_bytes(yt_img.resize((256, 2048), Image.LANCZOS))

def strand_set(paths):
    P, N, U, T = [], [], [], []
    for ctrl, r0, c in paths:
        path = bez(*ctrl)
        K = len(path)
        rad = r0 * (1.0 - 0.25 * np.linspace(0, 1, K) ** 3)
        p_, n_, u_, t_ = tube(path, rad, 4)
        u_ = u_.copy(); u_[:, 0] = (c + u_[:, 0] * 0.999) / 4
        T.append(t_ + sum(len(x) for x in P)); P.append(p_); N.append(n_); U.append(u_)
    return np.concatenate(P), np.concatenate(N), np.concatenate(U), np.concatenate(T)

yr_ = np.random.default_rng(23)
front_y, back_y = [], []
N_FRONT, N_BACK = 60, 70                                 # strands per side
for side in (-1, 1):
    for i in range(N_FRONT):
        a = (i + yr_.uniform(0, 1)) / N_FRONT             # 0 = beside the cheek .. 1 = towards the ear
        lay = yr_.uniform(0, 1)                           # small depth / width scatter: a thick, not flat, curtain
        jx, jz = yr_.normal(0, 0.25, 2)
        p0 = np.array([side * (7.5 + 2.2 * a + 0.4 * lay), 5.4, 0.6 - 6.0 * a + jz])        # temple, under the hat side
        p1 = np.array([side * (8.5 + 2.6 * a + 0.6 * lay + jx), -6.0, -0.4 - 5.0 * a + jz])  # beside the jaw, behind the cheek
        p2 = np.array([side * (8.4 + 4.2 * a + 0.8 * lay + jx), -16.0, 1.0 + 1.5 * (1 - a) + jz])   # over the shoulder
        p3 = np.array([side * (8.2 + 5.6 * a + 1.0 * lay + 1.5 * jx), -28.5 - 3.5 * yr_.uniform(0, 1), 5.4 - 2.4 * a + jz])
        front_y.append(((p0, p1, p2, p3, 36), 0.30 + yr_.uniform(-0.04, 0.05), int(yr_.integers(0, 4))))
    for i in range(N_BACK):
        a = (i + yr_.uniform(0, 1)) / N_BACK              # around the back of the head: side (0) .. centre (1)
        phi = math.pi * (0.62 + 0.38 * a)
        jx, jz = yr_.normal(0, 0.3, 2)
        r_ = 9.6 + yr_.uniform(0, 0.8)
        x0, z0 = side * r_ * math.sin(phi), -3.2 + 10.4 * math.cos(phi)
        p0 = np.array([x0, 5.6, z0]); p1 = np.array([x0 * 1.06 + jx, -6.0, z0 - 0.6 + jz])
        p2 = np.array([x0 * 1.12 + jx, -18.0, z0 - 1.2 + jz]); p3 = np.array([x0 * 1.14 + 1.5 * jx, -31.0 - 3.0 * yr_.uniform(0, 1), z0 - 1.6 + jz])
        back_y.append(((p0, p1, p2, p3, 28), 0.32 + yr_.uniform(-0.04, 0.05), int(yr_.integers(0, 4))))
    for i in range(60):                                  # deeper layer: wraps round towards the back, spreads wide at the shoulders
        a = (i + yr_.uniform(0, 1)) / 60
        jx, jz = yr_.normal(0, 0.3, 2)
        phi = math.pi * (0.5 + 0.22 * a)                  # from the side of the head towards the back
        x0, z0 = side * 9.4 * math.sin(phi), -3.0 + 10.0 * math.cos(phi)
        p0 = np.array([x0, 5.4, z0 + jz])
        p1 = np.array([x0 * 1.06 + side * 0.6 + jx, -6.0, z0 - 0.4 + jz])
        p2 = np.array([x0 * 1.1 + side * (2.0 + 4.0 * a) + jx, -16.0, z0 + 0.4 + jz])
        p3 = np.array([x0 * 1.1 + side * (2.4 + 6.0 * a) + 1.5 * jx, -26.0 - 4.0 * yr_.uniform(0, 1), z0 + 0.8 + jz])
        front_y.append(((p0, p1, p2, p3, 28), 0.34 + yr_.uniform(-0.04, 0.05), int(yr_.integers(0, 4))))
fp, fn_, fu, ft = strand_set(front_y)
bp, bn, bu, bt = strand_set(back_y)
braid_png = yarn_strand_png
# backing (one sheet per side, behind the face side plane): yarn texture, hides the real hair between the braids
cur_p, cur_n, cur_t = [], [], []
NUc, NVc = 12, 24
for side in (-1, 1):
    base = sum(len(x) for x in cur_p)
    pts, nr = [], []
    for j in range(NVc):
        t = j / (NVc - 1); y = 6.2 - 30.0 * t
        for i in range(NUc):
            f = i / (NUc - 1); z = -1.6 - 7.0 * f
            x_in = 8.0 - 1.0 * ss(0.3, 0.6, t)                                  # closer to the neck below the jaw
            pts.append((side * (x_in + (3.0 + 5.5 * t ** 1.1) * f + 0.4 * math.sin(f * 3.1)), y, z)); nr.append((0.35 * side, 0, 0.94))
    cur_p.append(np.array(pts)); cur_n.append(np.array(nr, float)); cur_t.append(grid(NUc, NVc) + base)
cp, cn, ct = np.concatenate(cur_p), np.concatenate(cur_n), np.concatenate(cur_t)
cu = np.concatenate([np.array([(i / (NUc - 1), j / (NVc - 1)) for j in range(NVc) for i in range(NUc)]) for _ in (0, 1)])
yarn = Image.new('RGB', (512, 512), (150, 106, 22)); yd = ImageDraw.Draw(yarn)
yr = np.random.default_rng(13)
for k in range(220):
    x = yr.uniform(0, 512); c = tuple(int(v) for v in np.array([200, 148, 36]) * yr.uniform(0.7, 1.05))
    yd.line([(x + 3 * math.sin(y / 40 + k), y) for y in range(0, 520, 16)], fill=c, width=int(yr.uniform(3, 6)))
yarn_png = png_bytes(yarn)
# depth-only head shape: the scalp ellipsoid (slightly inside the skull) and the neck, so braids behind the head are hidden
def ellipsoid(c, r, nu=32, nv=18):
    pts = []
    for j in range(nv + 1):
        ph = math.pi * j / nv
        for i in range(nu):
            th = 2 * math.pi * i / nu
            pts.append((c[0] + r[0] * math.sin(ph) * math.cos(th), c[1] + r[1] * math.cos(ph), c[2] + r[2] * math.sin(ph) * math.sin(th)))
    return np.array(pts), grid(nu, nv + 1, closed_u=True)
hp, ht_ = ellipsoid((0, 1.5, -3.2), (7.9, 10.4, 9.2))
np_, nt_ = ellipsoid((0, -10, -4.0), (5.6, 8.0, 5.6), 20, 10)
occ_p = np.concatenate([hp, np_]); occ_t = np.concatenate([ht_, nt_ + len(hp)])
occ = {'name': 'occluder head', 'rgba': (0, 0, 0, 1), 'pos': m(occ_p, FOREHEAD), 'nrm': normals(occ_p, occ_t), 'idx': occ_t}
sizes['braids'] = write_glb(f'{OUT}/angine-white-braids.glb', [occ,
    {'name': 'yarn curtain front', 'rgba': (1, 1, 1, 1), 'strands': strand_rows(front_y), 'origin': FOREHEAD, 'png': braid_png}])
sizes['braids-back'] = write_glb(f'{OUT}/angine-white-braids-back.glb', [occ,
    {'name': 'yarn curtain back', 'rgba': (0.92, 0.92, 0.92, 1), 'strands': strand_rows(back_y), 'origin': FOREHEAD, 'png': braid_png}])
n_braid_tris = len(ft) + len(bt)
# reference for the JS expansion test (angine.test.mjs): the baked vertices (glb metres) of three strands of each set
def _ref(paths, P, N, U):
    out, at = [], 0
    picks = {0, len(paths) // 2, len(paths) - 1}
    for i, (ctrl, r0, c) in enumerate(paths):
        cnt = 5 * ctrl[4]
        if i in picks: out.append({'strand': i, 'pos': np.round(m(P[at:at + cnt], FOREHEAD), 7).ravel().tolist(), 'nrm': np.round(N[at:at + cnt], 6).ravel().tolist(), 'uv': np.round(U[at:at + cnt], 6).ravel().tolist()})
        at += cnt
    return out
json.dump({'front': _ref(front_y, fp, fn_, fu), 'back': _ref(back_y, bp, bn, bu)}, open(f'{OUT}/src/strands-ref.json', 'w'), separators=(',', ':'))

# ======================= BLACK (Klek) =======================
# --- hood: a rounded column over the head (front at z 9, ahead of the nose tip at 7.6), dome top, flaring into a cape ---
HC = np.array([0.0, 0.0, -2.6])
def hood_radius(y):
    """(rx, rz) of the horizontal section at height y (cm, canonical)"""
    rx, rz = 12.4, 12.0
    cape = ss(-5.0, -24.0, y)                           # from the jaw down it widens into a bell over the shoulders
    rx = rx + 13.0 * cape ** 1.1; rz = rz + 3.5 * cape
    return rx, rz
Y_TOP, Y_BOT, NU, NV = 17.0, -24.0, 160, 140
DOME = 7.0                                              # the top 7 cm is a dome
pos, uvs = [], []
for j in range(NV):
    t = j / (NV - 1)
    y = Y_BOT + (Y_TOP + 0.0 - Y_BOT) * t
    rx, rz = hood_radius(y)
    k = 1.0
    if y > Y_TOP - DOME:
        e = (y - (Y_TOP - DOME)) / DOME
        k = math.sqrt(max(1 - e * e, 0.0)) ** 0.9
    for i in range(NU + 1):
        th = 2 * math.pi * i / NU                       # th 0 = front (+z), increasing toward +x
        c_ = math.cos(th); rzb = rz + ((4.5 + 6.0 * float(ss(4.0, -12.0, y))) * c_ * c_ if c_ < 0 else 0.0)   # deeper at the back: covers long hair on turns
        pos.append((HC[0] + rx * k * math.sin(th), y, HC[2] + rzb * k * c_))
        uvs.append((i / NU, 1 - t))
pos = np.array(pos); uvs = np.array(uvs)
hood_t = grid(NU + 1, NV)
hn = normals(pos, hood_t)
if np.mean(np.sum(hn * (pos - np.array([0, 0, -2.6])), 1) < 0) > 0.5: hn = -hn; hood_t = hood_t[:, ::-1]
# texture: u = angle (front at u 0 / 1, the seam at the back), v = height. 2048 x 1024 px; px per cm differ in u and v, so the
# dots are drawn in a cm space and mapped.
TW, TH = 4096, 2048                                      # drawn at 2x, saved 2048 x 1024
circ = 2 * math.pi * 12.2                                # cm around (at the head)
height = Y_TOP - Y_BOT                                   # cm
ht_img = Image.new('RGB', (TW, TH), BLACK); hdraw = ImageDraw.Draw(ht_img)
pxu, pxv = TW / circ, TH / height
r_ = np.random.default_rng(21)
yy = 0.0; row = 0
while yy < height + 3:
    xx = 1.2 if row % 2 else 2.7
    while xx < circ + 3:
        cx, cy = (xx + r_.uniform(-0.35, 0.35)) * pxu, (yy + r_.uniform(-0.35, 0.35)) * pxv
        rr = 0.82 * r_.uniform(0.9, 1.1)
        for ox in (0, -TW, TW):                          # wrap at the seam
            hdraw.ellipse([cx + ox - rr * pxu, cy - rr * pxv, cx + ox + rr * pxu, cy + rr * pxv], fill=WHITE)
        xx += 4.1
    yy += 3.5; row += 1
def hood_px(x_cm, y_cm):
    """front-of-hood position (x across, canonical y) -> texture px (front centre is u 0, which wraps: draw at u 0 and u 1)"""
    u = (x_cm / 12.4) / (2 * math.pi)                    # angle ~ x / r at the front
    return u * TW, (1 - (y_cm - Y_BOT) / height) * TH
def front_poly(points_cm, **kw):
    for ox in (0, TW):
        pts = [(hood_px(x, y)[0] + ox, hood_px(x, y)[1]) for x, y in points_cm]
        hdraw.polygon(pts, **kw)
def front_line(points_cm, **kw):
    for ox in (0, TW):
        pts = [(hood_px(x, y)[0] + ox, hood_px(x, y)[1]) for x, y in points_cm]
        hdraw.line(pts, **kw)
# painted slit at the eye line (y 3.1): a rounded dark band with a gold rim, closed (no real eye shows)
def slit_shape(w, h, yc, n=40):
    pts = []
    for i in range(n):
        a_ = 2 * math.pi * i / n
        x = w * math.copysign(abs(math.cos(a_)) ** 0.55, math.cos(a_))
        y = yc + h * math.copysign(abs(math.sin(a_)) ** 0.8, math.sin(a_)) - (0.6 if math.sin(a_) > 0 else 0) * (1 - abs(math.cos(a_)))
        pts.append((x, y))
    return pts
for sx in (-1, 1): front_poly([(sx * 5.6, 13.1), (sx * 5.6 + 2.1, 10.6), (sx * 5.6, 8.1), (sx * 5.6 - 2.1, 10.6)], fill=BLACK)
front_poly(slit_shape(7.3, 2.8, 3.0), fill=BLACK)
outer = slit_shape(6.4, 2.0, 3.0)
inner = slit_shape(5.5, 1.25, 3.0)
front_poly(outer, fill=GOLD)
front_poly(inner, fill=(6, 5, 7))
front_line(outer + outer[:1], fill=GOLD_D, width=8)
# gold diamonds high on the hood, either side of the nose root
for sx in (-1, 1):
    cx, cy, a_, b_ = sx * 5.6, 10.6, 1.5, 1.9
    front_poly([(cx, cy + b_), (cx + a_, cy), (cx, cy - b_), (cx - a_, cy)], fill=GOLD)
    front_line([(cx, cy + b_), (cx + a_, cy), (cx, cy - b_), (cx - a_, cy), (cx, cy + b_)], fill=GOLD_D, width=8)
    front_line([(cx, cy + b_), (cx, cy - b_)], fill=GOLD_D, width=6)
    front_line([(cx - a_, cy), (cx + a_, cy)], fill=GOLD_D, width=6)
hood_png = png_pal(ht_img.resize((2048, 1024), Image.LANCZOS))
# gold pyramid tip on the dome
tip_h, tip_w = 4.6, 2.5
ty = Y_TOP - 0.25
tp = np.array([(0, ty + tip_h, HC[2]), (-tip_w, ty, HC[2] + tip_w), (tip_w, ty, HC[2] + tip_w), (tip_w, ty, HC[2] - tip_w), (-tip_w, ty, HC[2] - tip_w)])
tfaces = [(0, 1, 2), (0, 2, 3), (0, 3, 4), (0, 4, 1)]
tpos, tnrm, ttri = [], [], []
for f_ in tfaces:
    a_, b_, c_ = tp[list(f_)]
    n_ = np.cross(b_ - a_, c_ - a_); n_ /= np.linalg.norm(n_)
    if np.dot(n_, (a_ + b_ + c_) / 3 - np.array([0, ty + 1, HC[2]])) < 0: n_ = -n_; b_, c_ = c_, b_
    i = len(tpos); tpos += [a_, b_, c_]; tnrm += [n_] * 3; ttri.append((i, i + 1, i + 2))
sizes['hood'] = write_glb(f'{OUT}/angine-black-hood.glb', [
    {'name': 'hood (black, white dots, painted slit)', 'rgba': (1, 1, 1, 1), 'pos': m(pos, FOREHEAD), 'nrm': hn, 'uv': uvs, 'idx': hood_t, 'png': hood_png},
    {'name': 'hood tip (gold)', 'rgba': (0.70, 0.50, 0.14, 1), 'pos': m(np.array(tpos), FOREHEAD), 'nrm': np.array(tnrm), 'idx': np.array(ttri)}])
n_hood_tris = len(hood_t) + 4

# --- black nose: hangs from its root (glb origin) down 8.5 cm, bulging out a little from the hood, rounded end ---
K = 80
s = np.linspace(0, 1, K)
NL = 9.5
path = np.stack([np.zeros(K), -NL * s, 0.3 + 3.6 * np.sin(s * math.pi / 2)], 1)
rad = 1.5 + 0.45 * s
rad[-1] = 0.05; rad[-2] = 1.3; rad[-3] = 1.8
rad[0] = 1.0
def nose_r(k, th):           # elliptic section: 1.25 x wider than deep
    r = rad[k]
    return r / math.sqrt((math.cos(th) / 1.25) ** 2 + math.sin(th) ** 2) * (0.8 if k < len(rad) - 3 else 1.0)
nt = Image.new('RGB', (1024, 1024), BLACK); ndr = ImageDraw.Draw(nt)   # u around (~9 cm), v along (~9 cm), 2x
dots(ndr, 1024, 1024, spacing=156, radius=24, colour=WHITE, seed=9)
nt = nt.resize((512, 512), Image.LANCZOS)
p_, n_, u_, t_ = tube(path, None, 32, radius_fn=nose_r)
sizes['black-nose'] = write_glb(f'{OUT}/angine-black-nose.glb', [
    {'name': 'nose (black, dots)', 'rgba': (1, 1, 1, 1), 'pos': p_ / 100.0, 'nrm': n_, 'uv': u_, 'idx': t_, 'png': png_pal(nt)}])
print('glb bytes', sizes, 'braid triangles', n_braid_tris, 'hood triangles', n_hood_tris)
