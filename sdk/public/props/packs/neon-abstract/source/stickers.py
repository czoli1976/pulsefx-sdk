import numpy as np, math, sys, os
from PIL import Image
from common import Canvas, glow, emissive_to_rgba, tint, blur
OUT = sys.argv[1]
os.makedirs(f'{OUT}/stickers', exist_ok=True)
rng = np.random.default_rng(20261129)
CYAN, MAGENTA, VIOLET, PINK, GOLD = (0.15, 0.95, 1.0), (1.0, 0.18, 0.85), (0.55, 0.3, 1.0), (1.0, 0.35, 0.6), (1.0, 0.8, 0.3)

# ---------- 1. Neon grid visor (eyes) ----------
def neon_grid_visor():
    W, H = 1024, 352
    cx, cy = W / 2, H / 2
    # visor outline: wide shield, top edge gently arched, bottom edge with a nose notch
    def outline(inset=0.0):
        pts = []
        top_y, bot_y, half = 70 + inset, 280 - inset, 452 - inset
        for i in range(41):  # top edge left->right
            t = i / 40; x = cx - half + 2 * half * t
            pts.append((x, top_y + 26 * (2 * t - 1) ** 2 - 10))
        for i in range(21):  # right end rounded
            a = -math.pi / 2 + math.pi * i / 20
            pts.append((cx + half - 6 + 34 * math.cos(a) * 0.6, cy + 6 + (bot_y - top_y) / 2 * math.sin(a) * 0.98))
        for i in range(41):  # bottom edge right->left with a nose notch
            t = 1 - i / 40; x = cx - half + 2 * half * t
            u = (x - cx) / 70
            notch = 70 * math.exp(-u * u) if True else 0
            pts.append((x, bot_y - 16 * (2 * t - 1) ** 2 - notch))
        for i in range(21):
            a = math.pi / 2 + math.pi * i / 20
            pts.append((cx - half + 6 + 34 * math.cos(a) * 0.6, cy + 6 + (bot_y - top_y) / 2 * math.sin(a) * 0.98))
        return pts
    shape = Canvas(W, H); shape.polygon(outline()); fill = shape.mask()
    inner = Canvas(W, H); inner.polygon(outline(14)); inner = inner.mask()
    # perspective grid inside: horizon at y=150, vanishing point centre
    g = Canvas(W, H); hy = 150
    for k in range(-14, 15):
        x_far = cx + k * 9; x_near = cx + k * 120
        g.line([(x_far, hy), (x_near, H + 40)], 2.2)
    z = 1.0
    for i in range(12):
        y = hy + (H - hy) * (1 - 1 / (1 + 0.35 * i)) * 1.25
        g.line([(0, y), (W, y)], 2.0)
    # upper sky: fine horizontal scan bands
    for y in range(80, hy, 9): g.line([(0, y), (W, y)], 1.0, fill=90)
    gridm = g.mask() * inner
    # horizon sun slice (gold->pink), striped
    sun = Canvas(W, H); sun.circle(cx, hy + 6, 66)
    sunm = sun.mask() * (np.arange(H)[:, None] < hy + 2)
    yy = np.arange(H)[:, None].astype(np.float32)
    stripes = ((yy % 12) > 3 + (yy - 80) / 20).astype(np.float32)
    sunm = sunm * np.clip(stripes, 0.0, 1.0) * inner
    sun_col = np.dstack([np.ones((H, W)), np.clip(0.3 + (yy - 84) / -140 + 0.6, 0.3, 0.85) * np.ones((H, W)), 0.35 * np.ones((H, W))])
    hl = Canvas(W, H); hl.line([(cx - 440, hy), (cx + 440, hy)], 3); hl = hl.mask() * inner
    rim = Canvas(W, H); rim.line(outline() + [outline()[0]], 6); rim = rim.mask()
    rim2 = Canvas(W, H); rim2.line(outline(14) + [outline(14)[0]], 2); rim2 = rim2.mask()
    light = tint(glow(gridm, ((2, .8), (7, .5), (18, .3))) * 0.8, CYAN)
    light += glow(sunm, ((3, .7), (10, .5), (26, .3)))[..., None] * sun_col
    light += tint(glow(hl, ((3, 1.0), (10, .6), (30, .35))), (1.0, 0.5, 0.9))
    light += tint(glow(rim, ((2, 1.0), (6, .8), (16, .6), (34, .35))), MAGENTA)
    light += tint(glow(rim2, ((2, .6), (6, .3))), (0.7, 0.6, 1.0))
    # tinted glass body (translucent violet, darker at the top)
    glass = fill * np.clip(0.55 - 0.15 * (yy / H), 0, 1)
    base = Image.fromarray(np.zeros((H, W, 4), np.uint8))
    rgba = emissive_to_rgba(light + tint(fill, (0.06, 0.02, 0.12)), base_alpha=glass * 0.85)
    return rgba

# ---------- 2. Particle aura (forehead) ----------
def particle_aura():
    W, H = 1024, 544
    cx, cy, rx, ry = 512, 474, 430, 410
    light = np.zeros((H, W, 3), np.float32)
    layers = {}
    # main band of particles along the upper arc, density highest near the arc, fading toward the ends
    def colour(t):  # t 0..1 along arc (left->right): cyan -> violet -> magenta -> cyan
        stops = [CYAN, VIOLET, MAGENTA, VIOLET, CYAN]
        p = t * (len(stops) - 1); i = min(int(p), len(stops) - 2); f = p - i
        return tuple(stops[i][k] * (1 - f) + stops[i + 1][k] * f for k in range(3))
    buckets = [Canvas(W, H, ss=2) for _ in range(8)]
    big = [Canvas(W, H, ss=2) for _ in range(8)]
    for n in range(2600):
        t = rng.beta(1.3, 1.3)
        th = math.radians(8 + 164 * (1 - t))
        rad = rng.normal(0, 1) ** 1 * 26 * (1 + 1.2 * rng.random())
        if rng.random() < 0.12: rad = rng.normal(0, 70)
        x = cx + (rx + rad) * math.cos(th); y = cy - (ry + rad) * math.sin(th)
        fade = math.sin(math.pi * t) ** 0.6
        r = (0.6 + 2.6 * rng.random() ** 3) * (0.5 + 0.5 * fade)
        b = int(min(7, t * 8))
        (big if r > 2.2 else buckets)[b].circle(x, y, r, fill=int(255 * (0.35 + 0.65 * fade) * rng.uniform(0.5, 1)))
    for b in range(8):
        c = colour((b + 0.5) / 8)
        light += tint(glow(buckets[b].mask(), ((1.5, .6), (5, .35), (14, .25))), c)
        light += tint(glow(big[b].mask(), ((2, 1.0), (6, .8), (16, .5), (36, .3))), c)
    # a few star flares on the arc
    fl = Canvas(W, H)
    for t in (0.12, 0.33, 0.5, 0.71, 0.9):
        th = math.radians(8 + 164 * (1 - t)); x = cx + rx * math.cos(th); y = cy - ry * math.sin(th)
        L = 30 if t == 0.5 else 18
        fl.line([(x - L, y), (x + L, y)], 1.6); fl.line([(x, y - L), (x, y + L)], 1.6); fl.circle(x, y, 3.2)
    light += tint(glow(fl.mask(), ((2, 1.0), (6, .7), (18, .45))), (1.0, 0.95, 1.0))
    # faint orbit lines
    ob = Canvas(W, H)
    for d, w in ((-18, 1.2), (22, 1.0)):
        pts = [(cx + (rx + d) * math.cos(math.radians(a)), cy - (ry + d) * math.sin(math.radians(a))) for a in np.linspace(10, 170, 200)]
        ob.line(pts, w, fill=120)
    light += tint(glow(ob.mask(), ((2, .5), (8, .3))), (0.6, 0.8, 1.0))
    return emissive_to_rgba(light * 1.05)

# ---------- 3. Glitch band (eyes) ----------
def glitch_band():
    W, H = 1024, 240
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    # band shape: soft-edged rectangle with ragged, sliced ends
    band = np.zeros((H, W), np.float32)
    rows = []
    y = 40
    while y < 200:
        h = int(rng.integers(4, 18)); x0 = 30 + rng.normal(0, 26); x1 = W - 30 + rng.normal(0, 26)
        if rng.random() < 0.18: x0 += rng.integers(40, 120)
        if rng.random() < 0.18: x1 -= rng.integers(40, 120)
        band[y:y + h, int(max(0, x0)):int(min(W, x1))] = 1; rows.append((y, h, x0, x1)); y += h
    # content: pseudo data: noise blocks, bars, a "scan" gradient
    base = np.zeros((H, W, 3), np.float32)
    grad = 0.5 + 0.5 * np.sin(xx / 60 + yy / 40)
    base[..., 0] = 0.08 + 0.12 * grad; base[..., 1] = 0.03; base[..., 2] = 0.18 + 0.15 * (1 - grad)
    for _ in range(140):  # data blocks
        bw, bh = int(rng.integers(6, 90)), int(rng.integers(3, 14))
        x0, y0 = int(rng.integers(0, W - bw)), int(rng.integers(40, 200 - bh))
        c = [CYAN, MAGENTA, (1, 1, 1), VIOLET, (0.2, 1.0, 0.5)][int(rng.integers(0, 5))]
        base[y0:y0 + bh, x0:x0 + bw] = np.asarray(c) * rng.uniform(0.5, 1.0)
    for _ in range(40):  # thin bright code lines
        y0 = int(rng.integers(44, 196)); x0 = int(rng.integers(0, W - 200)); L = int(rng.integers(60, 300))
        base[y0:y0 + 2, x0:x0 + L] = (0.9, 1.0, 1.0)
    # eye slots: two darker lens windows so the eyes read through
    for ex in (W * 0.28, W * 0.72):
        d = ((xx - ex) / 150) ** 2 + ((yy - 120) / 52) ** 2
        lens = np.clip(1.4 - d, 0, 1)
        base = base * (1 - 0.75 * lens[..., None]) + lens[..., None] * np.asarray([0.0, 0.4, 0.55]) * 0.5
    # horizontal slice displacement
    disp = np.zeros_like(base); bandd = np.zeros_like(band)
    for (y0, h, _, _) in rows:
        s = int(rng.normal(0, 14)) if rng.random() < 0.55 else 0
        disp[y0:y0 + h] = np.roll(base[y0:y0 + h], s, axis=1); bandd[y0:y0 + h] = np.roll(band[y0:y0 + h], s, axis=1)
    # RGB split
    out = np.zeros_like(disp)
    out[..., 0] = np.roll(disp[..., 0], -7, axis=1) + 0.5 * np.roll(bandd, -7, axis=1) * 0.25
    out[..., 1] = disp[..., 1]
    out[..., 2] = np.roll(disp[..., 2], 7, axis=1) + 0.5 * np.roll(bandd, 7, axis=1) * 0.25
    alpha = np.clip(np.maximum.reduce([np.roll(bandd, -7, axis=1), bandd, np.roll(bandd, 7, axis=1)]), 0, 1)
    # scanlines
    scan = 0.78 + 0.22 * (np.floor(yy) % 3 != 0)
    out *= scan[..., None]; alpha *= (0.82 + 0.18 * scan)
    # edge glow: cyan / magenta fringes
    edge = blur(alpha, 3) - blur(alpha, 9) * 0.0
    halo = np.clip(blur(alpha, 10) * 0.8 - alpha, 0, 1)
    light = out * alpha[..., None] + tint(halo, (0.5, 0.2, 1.0)) * 0.9
    a = np.clip(alpha * 0.88 + halo * 0.9, 0, 1)
    rgb = np.clip(np.where(a[..., None] > 1e-4, light / np.maximum(a[..., None], 1e-4), 0), 0, 1)
    # stray glitch pixels outside the band
    img = np.dstack([rgb, a])
    for _ in range(60):
        x0, y0 = int(rng.integers(0, W - 20)), int(rng.choice([int(rng.integers(8, 40)), int(rng.integers(200, 232))]))
        bw, bh = int(rng.integers(3, 20)), int(rng.integers(2, 6))
        c = [CYAN, MAGENTA, (1, 1, 1)][int(rng.integers(0, 3))]
        img[y0:y0 + bh, x0:x0 + bw] = (*c, rng.uniform(0.5, 0.95))
    return Image.fromarray((np.clip(img, 0, 1) * 255).round().astype(np.uint8), 'RGBA')

for name, fn in (('neon-grid-visor', neon_grid_visor), ('particle-aura', particle_aura), ('glitch-band', glitch_band)):
    im = fn(); im.save(f'{OUT}/stickers/{name}.png', optimize=True); print(name, im.size)
