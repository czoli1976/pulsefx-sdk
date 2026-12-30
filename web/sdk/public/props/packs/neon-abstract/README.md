# neon-abstract — PulseFX SDK prop pack (fx-props/1), v1.3.0

Seven props for the head-locked props API (`fx.setProp`). All seven load and draw live through the SDK on face anchors,
via `loadPropPack` (face props batch, 29 Nov 2026; recorded on the sample clip, see below). Six are procedurally generated CC0 props. One, **`tract-logo`, is NOT CC0**: it is the official Tract logo,
dual-licensed MIT OR Apache-2.0, and a trademark. It is **flagged**; see `stickers/tract-logo/NOTICE.md`.
`props.json` (fx-props/1) is read by the SDK's `loadPropPack(url)` (pulsefx-compositor/prop-pack.mjs): the sprite-sheet
`animation` block and the flame shader (`render: 'shader'`) are live. `palm` blocks are a proposal only: hand tracking was
dropped on 29 Nov 2026 (`palm/HAND-TRACKING.md`).

| id | type | file | size | anchor (today) | offset | scale | tilt |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `neon-grid-visor` | sticker | `stickers/neon-grid-visor.png` | 1024×352 RGBA | eyes | (0, 0.01) fw | 1.08 | – |
| `glitch-band` | sticker | `stickers/glitch-band.png` | 1024×240 RGBA | eyes | (0, 0) fw | 1.15 | – |
| `particle-aura` | sticker | `stickers/particle-aura.png` | 1024×544 RGBA | forehead | (0, −0.30) fw | 1.6 | – |
| `wire-icosphere` | mesh | `meshes/wire-icosphere.glb` | 3 parts, 4,820 tris | forehead | (0, 9.5, −3) cm | 0.9 | 0.3 |
| `flow-ribbon` | mesh | `meshes/flow-ribbon.glb` | 8 parts, 960 tris | forehead | (0, 2.5, −7.5) cm | 1.0 | −0.12 |
| `flame` | sticker, render flame (WGSL shader; sheet fallback) | `stickers/flame-sheet.png` (8×6 of 112×168, 48 frames, 24 fps) | 896×1008 RGBA | forehead | (0, −1.08) fw | 1.1 | – |
| `tract-logo` ⚠ not CC0 | animated sticker (sheet) | `stickers/tract-logo-sheet.png` (6×4 of 168×224, 24 frames, 12 fps) | 1008×896 RGBA | forehead | (0, −0.55) fw | 1.0 | – |

Units are the SDK's:
- Sticker `offset` and `scale` are in face widths (fw); negative y is up.
- Mesh `offset` is in canonical-face centimetres (y up, z towards the camera).
- Mesh `scale` multiplies the glb's metres × 100.
- `palm` blocks are in palm widths (|landmark 5 − landmark 17|).

The face placements were checked on the sample clip with the real face tracker and the real `PropPass` (headless Chromium,
software WebGPU). `flame` and `tract-logo` were re-tuned on 29 Nov 2026 from the live SDK output on that clip (flame base on
the top of the head, about 0.9 face widths tall; logo just above the hair). Sticker `scale` for a sheet is the width of one
cell. None of this is tuned on a live webcam yet.

## Use it today

Paths below assume the SDK is served with its `public/` folder (as on the test page, where the SDK root is `/`).
Relative `src` strings are resolved against the SDK root by `setProp`, so `public/props/packs/...` also works.

```js
const PACK = '/public/props/packs/neon-abstract/';
await fx.setProp({id: 'neon-grid-visor', type: 'sticker', src: PACK + 'stickers/neon-grid-visor.png',
                  anchor: 'eyes', offset: {x: 0, y: 0.01}, scale: 1.08});
await fx.setProp({id: 'flow-ribbon', type: 'mesh', src: PACK + 'meshes/flow-ribbon.glb',
                  anchor: 'forehead', offset: {x: 0, y: 2.5, z: -7.5}, scale: 1.0, tilt: -0.12});
// remove: await fx.clearProp('neon-grid-visor');
```

Or from the manifest with the SDK's loader (animation and the flame shader included):

```js
import {loadPropPack, listProps} from '/pulsefx-video/index.mjs';
const pack = await loadPropPack('/public/props/packs/neon-abstract/props.json');
await fx.setProp(pack.spec('flame'));               // WGSL flame above the head; sprite sheet if the shader cannot be built
await fx.setProp({...pack.spec('tract-logo'), scale: 1.2});
listProps(pack);                                    // built-ins + pack, for a picker
fx.getStats().props.flame;                          // {render: 'shader' | 'sheet' | 'building', error, drawn, quadPx}
```

At most 8 props can be on at once. The visor and the glitch band both sit on the eyes, so use one at a time.

## Palm blocks (flame, tract-logo): a proposal only

**The SDK has no hand or pose tracking**, only face tracking, and hand tracking was dropped on 29 Nov 2026. So:
- **Live:** both props draw on the **forehead** from the top-level fields.
- **Proposal (not built):** each palm prop has a `palm` block that describes its placement on an open hand:
  `{anchor: 'palm', offset, scale, orient, show: 'open-hand', minExtendedFingers, onFrames, offFrames, fadePerSecond, requires}`.
  - `palm/palm-anchor.mjs` (pure, tested) turns MediaPipe-style 21-point hand landmarks into a placement:
    - `palmFrame`: centre = mean of landmarks 0/5/9/13/17, width = |5−17|, up = wrist→9, roll.
    - `createOpenPalmGate`: shows the prop with 4 or more extended fingers, 3 frames on / 6 off, alpha fade.
    - `palmPlacement`: gives the screen rectangle.
  - `palm/HAND-TRACKING.md` is the dependency proposal: MediaPipe Hand Landmarker on the existing Tract wasm, with measured timings.
- **flame on the palm:** the flame base sits 0.35 palm widths above the palm centre, and the flame is 3.2 palm widths tall.
- **tract-logo on the palm:** the sprite base sits just above the fingertips (offset y −1.7, sprite height 2.4 palm widths, base row 0.85).

## The flame (v2: procedural WGSL shader, sheet fallback)

**Shader** (`palm/flame.wgsl` + `palm/flame-pass.mjs`, `render: 'shader'`):
- **Three layers:** outer orange, mid amber, and a white-yellow core. Each is a noise-bent tongue made of periodic value-noise fBm.
- **Glow:** a soft additive orange glow.
- **Embers:** up to 32 (24 by default) that rise and fade.
- **Heat shimmer:** the pass copies the video under the flame's quad to a scratch texture and samples it with a noise
  offset. It is the same copy-then-sample pattern as `shaders/overlay.wgsl`.
- **Seamless loop:** all motion repeats over `loopSeconds` (2 s). The noise scrolls a whole number of periods, and the embers move at integer speeds.
- **Uniforms (80 B):** time, loop, intensity (0.35–1.5: height and brightness), alpha (open-palm fade), heat, embers and seed.
- **Mode 1** writes straight alpha with no warp. The sprite sheet is baked from it.
- **Per frame:** one uniform write, one copy of the flame rectangle and one 6-vertex draw. No texture uploads.
- **Wired into the SDK (29 Nov 2026):** the SDK copies are `pulsefx-compositor/shaders/flame.wgsl` (byte-identical to `palm/flame.wgsl`)
  and `pulsefx-compositor/flame-pass.mjs`. `prop-pass.mjs` draws it after the sticker pass and before the logo (`compositor.js`
  calls `props.encode()` right before `encodeOverlay`, so no upstream compositor file changed). The live loop is 8 s (`liveLoopSeconds`).

**Sheet fallback** (`render: 'sheet'`, the `animation` block):
- 48 frames, 24 fps, 2 s loop, baked from the shader.
- `stickers/flame/frame-000..047.png` are 256×384 RGBA.
- `stickers/flame-sheet.png` is 896×1008: 8 columns × 6 rows of 112×168, row-major.
- `thumbs/flame.webp` and `flame-preview.gif` are animated.
- The v1 24-frame PIL flame was replaced (its script is kept as `source/flame_v1_pil.py`).

**Audio-reactive flame (v1.3.0, `audioReactive`):** live in the SDK since 29 Nov 2026.
- The flame entry's `audioReactive` block holds the defaults: `{enabled: false, sensitivity 1, height 0.45, brightness 0.5, core 0.8, embers 1, sheetScale 0.35, sheetRate 1, attackMs 40, releaseMs 350, floorDb -50, ceilDb -12}`. `packPropSpec` / `loadPropPack` copy it into the setProp options.
- Turn it on with `fx.setProp({...pack.spec('flame'), audioReactive: {enabled: true}})` and feed it with `fx.followAudioLevel(processedTrack)`.
- The level comes from `pulsefx-core/audio-level.mjs`: a read-only AnalyserNode on the processed call audio (track in, track out), RMS mapped from −50…−12 dBFS to 0…1, with 40 ms attack and 350 ms release.
- L = clamp(level × sensitivity, 0, 1) scales the shader flame's height (and a little width), brightness and glow, core and ember count by 1 + gain × L. The sprite-sheet fallback grows about its base and plays faster. At L = 0 the flame plays its normal idle loop.
- The gains are design choices, not measurements. The SDK's `pulsefx-compositor/shaders/flame.wgsl` adds the level and 4 gains to the uniform (112 bytes); `palm/flame.wgsl` here stays the 80-byte version used to bake the sheet.
- `palm/audio-level.mjs` is the older app-side helper, kept for reference.
- On the test page: Props → pick the Flame → "Flame follows audio level" plus "Audio sensitivity"; start audio in the Audio section.

**Measured cost of the shader flame** (SOFTWARE GPU: box, headless Chromium, SwiftShader WebGPU; 1280×720 frame, 120 frames; not a real GPU, which is unmeasured):

| what | median | p95 |
| --- | --- | --- |
| flame pass (copy + draw) to GPU idle, 444 px flame, 400×552 quad | 51.4 ms | 71.6 ms |
| same, half-size flame | 21.5 ms | 29.7 ms |
| background frame upload only (reference) | 19.5 ms | 26.9 ms |
| CPU encode (uniform write + commands) | 0.1 ms | 0.2 ms |

- **Across 3 box runs:** the 444 px flame had medians of 51.4 and 58.0 ms; a smaller 360 px flame had 41.9 ms.
- **What drives it:** SwiftShader runs the fragment shader on the CPU, so the cost scales with the quad area.
  On a real GPU this is a small full-screen-class effect, but that is unmeasured.

## tract-logo (glowing) ⚠ licence flagged

- **Frames:** 24 frames at 12 fps, a 2 s seamless loop: a cosine pulse plus a light sweep that is zero at the wrap.
  - `stickers/tract-logo/frame-000..023.png`: 288×384 RGBA.
  - `stickers/tract-logo-sheet.png`: 1008×896, 6 columns × 4 rows of 168×224.
  - `thumbs/tract-logo.webp`: animated thumbnail.
- **How it was made:** from the official `tract-vertical-white.svg` (sonos/tract `assets/tract-logo/logo`, commit c45b8fc9),
  rasterised by headless Chrome (`source/rasterise-logo.mjs`). The glow, pulse and sweep come from `source/tract_logo.py`.
- **Licence:** `license: "MIT OR Apache-2.0"` and `licenseFlag` in props.json. **Treat it as a Sonos/tract trademark.**
  Read `stickers/tract-logo/NOTICE.md` before any public use.

## Animating a sheet prop with today's API

One `setProp({id, bitmap})` per frame from a `requestAnimationFrame` loop, with the frames decoded once up front. The
example uses the flame; for the logo, use `tract-logo`, 24 frames and 12 fps.

```js
const PACK = '/public/props/packs/neon-abstract/';
const N = 48, FPS = 24;
const frames = await Promise.all(Array.from({length: N}, (_, i) =>
  fetch(`${PACK}stickers/flame/frame-${String(i).padStart(3, '0')}.png`).then(r => r.blob()).then(b => createImageBitmap(b))));
const FLAME = {id: 'flame', type: 'sticker', anchor: 'forehead', offset: {x: 0, y: -0.78}, scale: 0.55};
await fx.setProp({...FLAME, bitmap: frames[0]});

let frame = 0, last = 0, busy = false, raf = 0;
function tick(now) {
  raf = requestAnimationFrame(tick);
  if (busy || now - last < 1000 / FPS) return;           // drop a frame rather than queue updates
  last = now; busy = true; frame = (frame + 1) % frames.length;
  fx.setProp({id: 'flame', bitmap: frames[frame]})        // keeps anchor/offset/scale from the first call
    .catch(console.warn).finally(() => { busy = false; });
}
raf = requestAnimationFrame(tick);
// stop: cancelAnimationFrame(raf); await fx.clearProp('flame'); frames.forEach(f => f.close());
```

`setProp` copies the bitmap you pass (your pre-decoded frames are not consumed), copies it again for the transfer to the
GPU worker, and the worker then creates a new texture, uploads the frame and builds a new bind group. Each call also
writes one `prop flame set` log line and re-sends the canonical face mesh.

**Measured cost per update** (box, headless Chromium 156, SwiftShader software WebGPU, 1280×720 output, 64 updates per
run, 3 runs; the table is the last run, `PropPass.set` medians were 3.77–3.95 ms across runs. The same steps run in one
page rather than across the real worker, so treat these as box numbers, not the Mac):

| step | median | p95 |
| --- | --- | --- |
| two `createImageBitmap` copies (main thread) | 0.06 ms | 0.07 ms |
| `postMessage` round trip with the bitmap transferred + canonical mesh | 0.24 ms | 0.56 ms |
| `PropPass.set` (new 256×384 texture, upload, bind group) + queue idle | 3.77 ms | 5.01 ms |
| whole frame incl. a props draw | 29.3 ms | 37.5 ms |
| same draw, no re-upload (baseline) | 25.2 ms | 31.7 ms |

Measured with the v1 flame frames, which were the same 256×384 size. So about 4 ms extra per update on a software GPU (≈ 45–50 ms of every second at 12 fps, ≈ 90–95 ms at 24 fps), 393 KB uploaded and one texture allocated and
destroyed per update. On a real GPU the upload should be far cheaper, but that is unmeasured. The full `fx.setProp`
call inside a live `createVideoEffects` session was not measured: the live page does not run on the box's software GPU.

**Proper fix (proposal only, not built):** a sprite-sheet sticker. `setProp({..., animation: {sheet, cols, rows,
frames, fps, loop}})` uploads the sheet once; the sticker uniform gets a UV offset/scale (`frameRect`), and the props pass
picks the frame from a frame clock (`floor(time * fps) % frames`) in `place()`/`encode()`, i.e. a 16-byte uniform write
per frame and no per-frame texture upload, decode or worker message. A `paused` / `frame` option would let apps drive it.
The 896×1008 flame sheet and 1008×896 logo sheet here are ready for it.

## Mesh notes

* Both glbs follow the SDK's minimal reader: triangle primitives, separate (non-interleaved) float32 POSITION /
  NORMAL / TEXCOORD_0, uint16 indices, one material per primitive with `baseColorFactor` (+ `emissiveFactor` for other
  viewers; the SDK ignores it), identity node, no textures, skins, morphs or animation. Units are metres, origin at the
  object centre (sphere centre, ribbon-loop centre).
* The SDK lights meshes (Lambert + Blinn, no emission), so they read as bright plastic rather than glowing neon.
* The ribbon's back half (behind the head) is not hidden by the hair: the depth occluder is the face mesh only, the same
  as the built-in crown. "Behind the person" occlusion is not built.
* `wire-icosphere` is static; an app can spin it by updating `tilt` with `setProp({id, tilt})` (options only, no
  re-upload).

## Files

```
props.json            manifest (schema fx-props/1, sha256 per file, palm/shader/fallback blocks)
stickers/             neon-grid-visor.png, glitch-band.png, particle-aura.png,
                      flame-sheet.png, flame/frame-000..047.png,
                      tract-logo-sheet.png, tract-logo/frame-000..023.png, tract-logo/NOTICE.md (NOT CC0)
meshes/               wire-icosphere.glb, flow-ribbon.glb
thumbs/               WebP thumbnails (flame.webp and tract-logo.webp are animated)
flame-preview.gif     animated flame on a dark background (256×384, 48 frames, 24 fps)
palm/                 palm-anchor.mjs (+test, fixtures/open-palm-224.json = real Tract landmarks of a CC0 photo),
                      flame.wgsl, flame-pass.mjs (+test), audio-level.mjs (+test), HAND-TRACKING.md
validate.mjs          node validate.mjs - checks the pack with the SDK's own glb.mjs and props.mjs, plus palm/shader/licence blocks
source/               generator scripts (Python 3, numpy, Pillow; palm-render.mjs + rasterise-logo.mjs use headless Chrome);
                      source/tract-logo/ = the unmodified official SVG and tract's LICENSE files (NOT CC0)
LICENSE               CC0-1.0 for everything except the tract-logo files
```

Tests: `node --test palm/*.test.mjs` (8 tests).
