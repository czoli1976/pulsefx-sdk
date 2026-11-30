# Bake the shader flame (palm/flame.wgsl, mode 1 = straight alpha, no heat warp) into the sprite-sheet fallback.
# Input: 48 frames 256x384 rendered by source/palm-render.mjs `sheet` (headless Chromium WebGPU, loop 2 s, 24 fps).
# Output: stickers/flame/frame-000..047.png, stickers/flame-sheet.png (8x6 of 112x168 = 896x1008), thumbs/flame.webp, flame-preview.gif.
import sys, os, glob
from PIL import Image
OUT, SRC = sys.argv[1], sys.argv[2]
FRAMES, FPS, COLS, ROWS, SW, SH = 48, 24, 8, 6, 112, 168
for f in glob.glob(f'{OUT}/stickers/flame/frame-*.png'): os.remove(f)
frames = [Image.open(f'{SRC}/{i:03d}.png').convert('RGBA') for i in range(FRAMES)]
assert all(im.size == (256, 384) for im in frames)
for i, im in enumerate(frames): im.save(f'{OUT}/stickers/flame/frame-{i:03d}.png', optimize=True)
sheet = Image.new('RGBA', (SW * COLS, SH * ROWS), (0, 0, 0, 0))
for i, im in enumerate(frames): sheet.paste(im.resize((SW, SH), Image.LANCZOS), ((i % COLS) * SW, (i // COLS) * SH))
sheet.save(f'{OUT}/stickers/flame-sheet.png', optimize=True)
bg = lambda im: Image.alpha_composite(Image.new('RGBA', im.size, (12, 10, 18, 255)), im)
th = [bg(im).resize((128, 192), Image.LANCZOS) for im in frames]
th[0].save(f'{OUT}/thumbs/flame.webp', save_all=True, append_images=th[1:], duration=1000 // FPS, loop=0, quality=85)
g = [bg(im).convert('RGB').quantize(128) for im in frames]
g[0].save(f'{OUT}/flame-preview.gif', save_all=True, append_images=g[1:], duration=1000 // FPS, loop=0)
print('flame frames', FRAMES, 'fps', FPS, 'sheet', sheet.size)
