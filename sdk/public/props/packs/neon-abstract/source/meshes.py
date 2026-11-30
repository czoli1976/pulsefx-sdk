import numpy as np, math, sys, os
from glbwrite import write_glb
OUT = sys.argv[1]; os.makedirs(f'{OUT}/meshes', exist_ok=True)

def tube(p0, p1, r, sides=6):
    p0, p1 = np.asarray(p0, float), np.asarray(p1, float); d = p1 - p0; d /= np.linalg.norm(d)
    a = np.cross(d, [0, 1, 0] if abs(d[1]) < 0.9 else [1, 0, 0]); a /= np.linalg.norm(a); b = np.cross(d, a)
    pos, nrm, idx = [], [], []
    for k in range(sides):
        t = 2 * math.pi * k / sides; n = math.cos(t) * a + math.sin(t) * b
        pos += [p0 + r * n, p1 + r * n]; nrm += [n, n]
    for k in range(sides):
        i0, i1, j0, j1 = 2 * k, 2 * k + 1, 2 * ((k + 1) % sides), 2 * ((k + 1) % sides) + 1
        idx += [[i0, j0, i1], [i1, j0, j1]]
    return np.array(pos), np.array(nrm), np.array(idx)

def ico_sphere(sub):
    t = (1 + 5 ** 0.5) / 2
    v = [(-1, t, 0), (1, t, 0), (-1, -t, 0), (1, -t, 0), (0, -1, t), (0, 1, t), (0, -1, -t), (0, 1, -t), (t, 0, -1), (t, 0, 1), (-t, 0, -1), (-t, 0, 1)]
    f = [(0, 11, 5), (0, 5, 1), (0, 1, 7), (0, 7, 10), (0, 10, 11), (1, 5, 9), (5, 11, 4), (11, 10, 2), (10, 7, 6), (7, 1, 8), (3, 9, 4), (3, 4, 2), (3, 2, 6), (3, 6, 8), (3, 8, 9), (4, 9, 5), (2, 4, 11), (6, 2, 10), (8, 6, 7), (9, 8, 1)]
    v = [np.array(p, float) / np.linalg.norm(p) for p in v]
    for _ in range(sub):
        cache = {}; nf = []
        def mid(i, j):
            k = (min(i, j), max(i, j))
            if k not in cache: m = v[i] + v[j]; v.append(m / np.linalg.norm(m)); cache[k] = len(v) - 1
            return cache[k]
        for a, b, c in f:
            ab, bc, ca = mid(a, b), mid(b, c), mid(c, a); nf += [(a, ab, ca), (b, bc, ab), (c, ca, bc), (ab, bc, ca)]
        f = nf
    return np.array(v), np.array(f)

def merge(chunks):
    P, N, I, off = [], [], [], 0
    for p, n, i in chunks: P.append(p); N.append(n); I.append(i + off); off += len(p)
    return np.vstack(P), np.vstack(N), np.vstack(I)

def wire_icosphere():
    R = 0.045
    v, f = ico_sphere(1)
    edges = sorted({tuple(sorted((a, b))) for tri in f for a, b in ((tri[0], tri[1]), (tri[1], tri[2]), (tri[2], tri[0]))})
    P, N, I = merge([tube(v[a] * R, v[b] * R, 0.0016, 6) for a, b in edges])
    sv, sf = ico_sphere(1)
    nodes = merge([(sv * 0.0032 + p * R, sv, sf) for p in v])
    # inner glowing core (small icosahedron, 20 flat faces)
    cv, cf = ico_sphere(0); cp = []; cn = []; ci = []
    for k, (a, b, c) in enumerate(cf):
        tri = cv[[a, b, c]] * 0.016; n = np.cross(tri[1] - tri[0], tri[2] - tri[0]); n /= np.linalg.norm(n)
        cp += list(tri); cn += [n] * 3; ci.append([3 * k, 3 * k + 1, 3 * k + 2])
    parts = [dict(name='edges-cyan', positions=P, normals=N, indices=I, color=[0.2, 0.95, 1.0, 1.0], emissive=[0.1, 0.8, 1.0]),
             dict(name='nodes-magenta', positions=nodes[0], normals=nodes[1], indices=nodes[2], color=[1.0, 0.25, 0.85, 1.0], emissive=[1.0, 0.2, 0.8]),
             dict(name='core-violet', positions=np.array(cp), normals=np.array(cn), indices=np.array(ci), color=[0.7, 0.45, 1.0, 0.85], emissive=[0.5, 0.3, 1.0])]
    return parts, (len(edges), len(v))

def flow_ribbon(segments=8, steps=480):
    R, A, width = 0.098, 0.012, 0.014
    pal = [(0.15, 0.95, 1.0), (0.35, 0.6, 1.0), (0.6, 0.35, 1.0), (0.95, 0.25, 0.9), (1.0, 0.35, 0.55), (0.95, 0.25, 0.9), (0.6, 0.35, 1.0), (0.35, 0.6, 1.0)]
    def frame(th):
        c = np.array([R * math.cos(th) * (1 + 0.06 * math.sin(2 * th)), A * math.sin(3 * th), R * math.sin(th)])
        tw = 2 * th + 0.6 * math.sin(3 * th)   # two full twists per loop: the closed band joins seamlessly
        radial = np.array([math.cos(th), 0, math.sin(th)]); up = np.array([0, 1, 0])
        wdir = math.cos(tw) * up + math.sin(tw) * radial
        w = width * (0.75 + 0.25 * math.sin(4 * th + 1.0))
        return c, wdir, w
    parts = []
    per = steps // segments
    for s in range(segments):
        P, N, U, I = [], [], [], []
        for k in range(per + 1):
            th = 2 * math.pi * (s * per + k) / steps
            c, wdir, w = frame(th); c2, _, _ = frame(th + 1e-3)
            tng = (c2 - c); tng /= np.linalg.norm(tng); n = np.cross(tng, wdir); n /= np.linalg.norm(n)
            P += [c - wdir * w / 2, c + wdir * w / 2]; N += [n, n]; U += [[k / per, 0], [k / per, 1]]
            if k: b = 2 * (k - 1); I += [[b, b + 2, b + 1], [b + 1, b + 2, b + 3]]
        parts.append(dict(name=f'ribbon-{s}', positions=np.array(P), normals=np.array(N), uvs=np.array(U), indices=np.array(I), color=[*pal[s], 1.0], emissive=list(pal[s])))
    return parts

stats = {}
p, (ne, nv) = wire_icosphere(); size = write_glb(f'{OUT}/meshes/wire-icosphere.glb', p, 'wire-icosphere'); stats['wire-icosphere'] = (size, sum(len(x['indices']) for x in p), ne, nv)
p = flow_ribbon(); size = write_glb(f'{OUT}/meshes/flow-ribbon.glb', p, 'flow-ribbon'); stats['flow-ribbon'] = (size, sum(len(x['indices']) for x in p))
print(stats)
