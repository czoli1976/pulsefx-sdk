# LEGACY (v1, 24-frame PIL flame). Superseded by the shader bake (flame_bake.py); kept for reference, do not run into the pack.
# Seamless looping procedural flame: periodic value-noise fBm scrolled upward exactly one period per loop.
import numpy as np, math, sys, os
from PIL import Image
OUT = sys.argv[1]; os.makedirs(f'{OUT}/stickers/flame', exist_ok=True)
FRAMES, FPS, W, H = 24, 12, 256, 384
SW, SH, COLS, ROWS = 160, 240, 6, 4
SS = 2
rng = np.random.default_rng(7)

def periodic_noise(shape_cells, seed):
    """Value noise lattice, periodic in both axes."""
    return np.random.default_rng(seed).random(shape_cells).astype(np.float32)

def sample(lat, x, y):
    """Bilinear-smoothstep sample of a periodic lattice at float coords (cells)."""
    ny, nx = lat.shape
    x0 = np.floor(x).astype(int); y0 = np.floor(y).astype(int); fx = x - x0; fy = y - y0
    fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy)
    a = lat[y0 % ny, x0 % nx]; b = lat[y0 % ny, (x0 + 1) % nx]; c = lat[(y0 + 1) % ny, x0 % nx]; d = lat[(y0 + 1) % ny, (x0 + 1) % nx]
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy

octs = [(periodic_noise((8 * 2 ** o, 8 * 2 ** o), 100 + o), 2 ** o, 0.5 ** o) for o in range(5)]
w2, h2 = W * SS, H * SS
yy, xx = np.mgrid[0:h2, 0:w2].astype(np.float32)
u = (xx / w2 - 0.5) * 2          # -1..1
v = 1 - yy / h2                  # 0 at bottom, 1 at top

def fbm(x, y, loops):
    # y scrolls by `loops` whole lattice periods per animation loop: each octave lattice is 8*2^o cells tall over 1 unit,
    # so shifting y by an integer number of units is seamless.
    s = 0; n = 0
    for lat, f, a in octs:
        s += a * sample(lat, x * 8 * f, y * 8 * f); n += a
    return s / n

def palette(t):
    # black-body-ish ramp: transparent -> deep red -> orange -> yellow -> white
    stops = np.array([[0.0, 0.0, 0.0, 0.0], [0.55, 0.05, 0.0, 0.0], [1.0, 0.32, 0.02, 0.0], [1.0, 0.62, 0.1, 0.0], [1.0, 0.88, 0.45, 0.0], [1.0, 1.0, 0.9, 0.0]])
    pos = np.array([0.0, 0.18, 0.38, 0.58, 0.78, 1.0])
    t = np.clip(t, 0, 1)
    return np.dstack([np.interp(t, pos, stops[:, k]) for k in range(3)])

def frame(i):
    ph = i / FRAMES
    # domain warp + upward scroll (whole periods per loop -> seamless)
    wx = fbm(u * 0.5 + 0.37, v * 0.6 - ph * 1, 1) - 0.5
    n1 = fbm(u * 0.9 + wx * 0.6, v * 1.0 - ph * 2, 2)
    n2 = fbm(u * 1.8 + 3.1, v * 1.6 - ph * 3, 3)
    n = 0.65 * n1 + 0.35 * n2
    # flame body: rounded base, tapering tongue, swaying with the warp; noise erodes it more with height
    sway = (wx * 0.55) * v ** 1.2 + 0.05 * math.sin(2 * math.pi * ph) * v ** 2
    vb = (v - 0.06) / 0.86                                   # 0 at the base, 1 at the tip
    width = 0.52 * np.clip(1 - vb, 0, 1) ** 0.75 * np.clip(0.55 + vb * 3.0, 0, 1) + 0.004
    d = np.abs(u - sway) / np.maximum(width, 1e-3)
    body = np.clip(1 - d ** 2, 0, 1) * np.clip(vb / 0.10 + 0.4, 0, 1) * (vb > -0.05) * np.clip((1.0 - vb) / 0.18, 0, 1)
    heat = body * (0.75 + 0.5 * n) - np.clip(vb, 0, 1) ** 1.3 * (0.35 + 0.9 * (1 - n))
    heat = np.clip(heat * 1.25, 0, 1.0)
    core = np.clip(1 - (np.abs(u - sway * 0.5) / np.maximum(0.16 * np.clip(1 - vb * 1.8, 0, 1) + 0.005, 1e-3)) ** 2, 0, 1) * np.clip(vb / 0.12 + 0.3, 0, 1) * (vb > 0) * np.clip(1 - vb * 1.8, 0, 1) ** 0.5
    t = np.clip(heat * 0.82 + core * 0.35, 0, 1)
    rgb = palette(t)
    a = np.clip(t * 2.4, 0, 1) ** 1.2
    # soft glow halo (additive-looking, low alpha orange)
    from common import blur
    halo = np.clip(blur(t, 22) * 1.3, 0, 1) * 0.38
    out_a = np.clip(a + halo * (1 - a), 0, 1)
    halo_rgb = np.array([1.0, 0.45, 0.08])
    out_rgb = (rgb * a[..., None] + halo_rgb * (halo * (1 - a))[..., None]) / np.maximum(out_a[..., None], 1e-4)
    # sparks: points on looping upward trajectories (each spark's life is a whole number of loops)
    img = np.dstack([np.clip(out_rgb, 0, 1), out_a])
    im = Image.fromarray((img * 255).round().astype(np.uint8), 'RGBA').resize((W, H), Image.LANCZOS)
    return im

def add_sparks(im, i):
    from PIL import ImageDraw
    layer = Image.new('RGBA', im.size, (0, 0, 0, 0)); d = ImageDraw.Draw(layer); r2 = np.random.default_rng(42)
    for s in range(14):
        x0 = r2.uniform(0.4, 0.6) * W; drift = r2.uniform(-40, 40); off = r2.random(); speed = int(r2.integers(1, 3))
        p = (i / FRAMES * speed + off) % 1.0
        x = x0 + drift * p + 6 * math.sin(2 * math.pi * (p * 2 + off)); y = H * (0.6 - 0.52 * p)
        al = int(255 * (1 - p) ** 1.5 * 0.9); r = 1.6 * (1 - p) + 0.6
        d.ellipse([x - r, y - r, x + r, y + r], fill=(255, 210, 110, al))
    from PIL import ImageFilter
    glowl = layer.filter(ImageFilter.GaussianBlur(3)); im.alpha_composite(glowl); im.alpha_composite(layer)
    return im

frames = []
for i in range(FRAMES):
    im = add_sparks(frame(i), i); im.save(f'{OUT}/stickers/flame/frame-{i:03d}.png', optimize=True); frames.append(im)
sheet = Image.new('RGBA', (SW * COLS, SH * ROWS), (0, 0, 0, 0))
for i, im in enumerate(frames): sheet.paste(im.resize((SW, SH), Image.LANCZOS), ((i % COLS) * SW, (i // COLS) * SH))
sheet.save(f'{OUT}/stickers/flame-sheet.png', optimize=True)
print('frames', FRAMES, 'fps', FPS, 'frame', (W, H), 'sheet', sheet.size)
