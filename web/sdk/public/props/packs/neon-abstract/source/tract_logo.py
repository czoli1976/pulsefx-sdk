# Glowing Tract logo loop: 24 frames @ 12 fps (2 s), seamless.
# Input: the official sonos/tract vertical white logo (assets/tract-logo/logo/tract-vertical-white.svg @ c45b8fc9),
# rasterised to 690x900 by headless Chrome (render/rasterise-logo.mjs). NOT CC0: see stickers/tract-logo/NOTICE.md.
# Effect: white-hot core, electric-blue inner glow and wide outer bloom that pulse (cosine, period = loop),
# plus a diagonal light sweep that crosses once per loop (zero at the wrap, so frame 23 -> 0 is seamless).
import sys, numpy as np
from PIL import Image
sys.path.insert(0, __file__.rsplit('/', 1)[0]); from common import blur  # numpy 3-pass box blur
OUT, SRC = sys.argv[1], sys.argv[2]
FRAMES, FPS, W, H, COLS, ROWS, SW, SH = 24, 12, 288, 384, 6, 4, 168, 224
src = Image.open(SRC).convert('RGBA'); src = src.crop(src.getbbox())
lh = int(H * 0.70); lw = round(src.width * lh / src.height)
m = np.zeros((H, W), np.float32)
logo = np.asarray(src.resize((lw, lh), Image.LANCZOS), np.float32)[..., 3] / 255
oy, ox = (H - lh) // 2, (W - lw) // 2; m[oy:oy + lh, ox:ox + lw] = logo
g1, g2, g3 = blur(m, 3), blur(m, 9), blur(m, 22)
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
diag = (xx / W * 0.6 + yy / H * 0.4)                      # 0..1 across the logo
blue, cyan, white = np.array([0.16, 0.42, 1.0]), np.array([0.35, 0.85, 1.0]), np.array([0.92, 0.97, 1.0])
frames = []
import os; os.makedirs(f'{OUT}/stickers/tract-logo', exist_ok=True)
for i in range(FRAMES):
    t = i / FRAMES; p = 0.5 - 0.5 * np.cos(2 * np.pi * t)              # 0 -> 1 -> 0
    s = -0.35 + 1.7 * t                                                 # sweep centre, off-logo at both ends
    sweep = np.exp(-((diag - s) / 0.07) ** 2) * np.sin(np.pi * t) ** 2  # 0 at the wrap
    col = (white[None, None] * (m * (0.85 + 0.15 * p))[..., None]
           + cyan[None, None] * (g1 * (0.55 + 0.45 * p) + m * sweep * 0.9 + g1 * sweep * 0.6)[..., None]
           + blue[None, None] * (g2 * (0.55 + 0.55 * p) * 1.1 + g3 * (0.35 + 0.65 * p) * 1.2)[..., None])
    col = 1 - np.exp(-col * 1.6)                                        # soft shoulder
    a = np.clip(col.max(-1), 0, 1)
    rgb = np.where(a[..., None] > 1e-4, col / np.maximum(a[..., None], 1e-4), 0)
    im = Image.fromarray(np.dstack([np.clip(rgb, 0, 1) * 255, a * 255]).round().astype(np.uint8), 'RGBA')
    im.save(f'{OUT}/stickers/tract-logo/frame-{i:03d}.png', optimize=True); frames.append(im)
sheet = Image.new('RGBA', (SW * COLS, SH * ROWS), (0, 0, 0, 0))
for i, im in enumerate(frames): sheet.paste(im.resize((SW, SH), Image.LANCZOS), ((i % COLS) * SW, (i // COLS) * SH))
sheet.save(f'{OUT}/stickers/tract-logo-sheet.png', optimize=True)
th = [Image.alpha_composite(Image.new('RGBA', im.size, (10, 12, 22, 255)), im).resize((192, 256), Image.LANCZOS) for im in frames]
th[0].save(f'{OUT}/thumbs/tract-logo.webp', save_all=True, append_images=th[1:], duration=1000 // FPS, loop=0, quality=85)
print('tract-logo frames', FRAMES, 'fps', FPS, 'frame', (W, H), 'sheet', sheet.size)
