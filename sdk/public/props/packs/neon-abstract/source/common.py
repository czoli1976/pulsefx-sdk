import numpy as np
from PIL import Image, ImageDraw, ImageFilter

def blur(a, r):
    """Gaussian blur of a float32 HxW array (0..inf) via Pillow 'F' mode."""
    if r <= 0: return a
    # three box passes ~ gaussian with sigma r (box width from sigma)
    w = max(1, int(round(np.sqrt(12 * r * r / 3 + 1))))
    if w % 2 == 0: w += 1
    out = a.astype(np.float32)
    for axis in (0, 1):
        for _ in range(3): out = _box(out, w, axis)
    return out

class Canvas:
    """Supersampled stroke canvas -> float mask at final resolution."""
    def __init__(self, w, h, ss=3):
        self.w, self.h, self.ss = w, h, ss
        self.im = Image.new('L', (w * ss, h * ss), 0)
        self.d = ImageDraw.Draw(self.im)
    def S(self, pts): return [(x * self.ss, y * self.ss) for x, y in pts]
    def line(self, pts, width, fill=255):
        self.d.line(self.S(pts), fill=fill, width=max(1, int(round(width * self.ss))), joint='curve')
    def circle(self, x, y, r, fill=255):
        s = self.ss; self.d.ellipse([(x - r) * s, (y - r) * s, (x + r) * s, (y + r) * s], fill=fill)
    def polygon(self, pts, fill=255): self.d.polygon(self.S(pts), fill=fill)
    def rect(self, x0, y0, x1, y1, fill=255): s = self.ss; self.d.rectangle([x0 * s, y0 * s, x1 * s - 1, y1 * s - 1], fill=fill)
    def mask(self):
        return np.asarray(self.im.resize((self.w, self.h), Image.LANCZOS), dtype=np.float32) / 255.0

def glow(mask, radii=((2, .9), (6, .7), (16, .55), (36, .35))):
    out = mask.copy()
    for r, k in radii: out += blur(mask, r) * k
    return out

def emissive_to_rgba(light, base_alpha=None):
    """light: HxWx3 float (additive emission over black). Returns RGBA uint8 that, alpha-blended over a dark
    background, reproduces the emission; over a bright background it still reads as a glowing colour."""
    light = np.clip(light, 0, None)
    # soft clip highlights toward white
    peak = light.max(axis=2, keepdims=True)
    over = np.clip(peak - 1, 0, None)
    light = np.clip(light + over * 0.6, 0, 1)
    a = np.clip(light.max(axis=2), 0, 1)
    if base_alpha is not None:
        a = np.clip(a + base_alpha * (1 - a), 0, 1)
    rgb = np.where(a[..., None] > 1e-4, light / np.maximum(a[..., None], 1e-4), 0)
    rgb = np.clip(rgb, 0, 1)
    return Image.fromarray(np.dstack([rgb * 255, a * 255]).round().astype(np.uint8), 'RGBA')

def tint(mask, rgb): return mask[..., None] * np.asarray(rgb, np.float32)[None, None, :]

def composite_over(rgba, bg):
    bg = bg.convert('RGBA'); out = bg.copy(); out.alpha_composite(rgba.resize(bg.size) if rgba.size != bg.size else rgba); return out

def _box(a, w, axis):
    h = w // 2
    pad = [(0, 0), (0, 0)]; pad[axis] = (h + 1, h)
    p = np.pad(a, pad, mode='constant')
    c = np.cumsum(p, axis=axis, dtype=np.float64)
    n = a.shape[axis]
    hi = np.take(c, np.arange(w, w + n), axis=axis); lo = np.take(c, np.arange(0, n), axis=axis)
    return ((hi - lo) / w).astype(np.float32)
