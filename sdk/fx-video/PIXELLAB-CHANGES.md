# Changes to PixelLab-origin files

PixelLab code (sonos/tract `examples/pixel-lab/web/site`, MIT OR Apache-2.0) is copied unchanged into `vendor/pixellab/`.
The working copies below differ only by the listed adaptations. The exact line diffs are recorded in `adaptations/*.diff`,
and `fx-video.test.mjs` fails when a working copy drifts from its recorded diff. Regenerate a diff only together with this list:

    for f in compositor.js worker.js gpu-client.js motion.js; do git diff --no-index -U0 vendor/pixellab/$f fx-video/$f | sed -e '1,/^+++ /d' > fx-video/adaptations/$f.diff; done

| file | change (one line each) |
|---|---|
| `fx-video/worker.js` | `stamped()` resolves SDK package paths through a `PATHS` table (earlier port) |
| `fx-video/worker.js` | imports `cacheKey` from models.mjs; Cache API entries keyed by model file name, legacy URL-keyed entries verified and migrated once |
| `fx-video/worker.js` | `download()` verifies SHA-256 after download and on every cache hit; on a mismatch: error log, cached entry deleted, load refused |
| `fx-video/worker.js` | `log()` helper posts `{log: {level, message, data}}` (download diagnostics: info start/end, debug every 10 %, warn/error) |
| `fx-video/worker.js` | `background` passes `payload.strength` to `setBlur` (Custom blur) |
| `fx-video/worker.js` | new `backgroundFrame` command (video backgrounds: `setImage(bitmap, {video: true})`) |
| `fx-video/worker.js` | new `overlay` command (set/clear logo) and `present()` reports `overlay` stats |
| `fx-video/gpu-client.js` | progress filter also passes `log` messages through |
| `fx-video/compositor.js` | `pairing.mjs`/`mask-hold.mjs` imports point at `../fx-compositor/` (earlier port) |
| `fx-video/compositor.js` | canvas configured with `RENDER_ATTACHMENT | COPY_SRC` (the overlay copies the scene rect under the logo) |
| `fx-video/compositor.js` | `setImage(bitmap, {video})`: ambient-colour readback only every 15th video frame |
| `fx-video/compositor.js` | `setBlur(level, strength)`: `'custom'` uses the High pipeline with sample spacing = strength/50 |
| `fx-video/compositor.js` | logo overlay: one extra final pass (`encodeOverlay`) after the composite, plus `setOverlay`/`clearOverlay`/`overlayState`; WebGPU only |
| `fx-video/worker.js` | props: `PATHS` gains `'prop-pass.mjs': '../fx-compositor/prop-pass.mjs'` |
| `fx-video/worker.js` | props: new `props` command (ops `set`/`clear`/`enabled`/`state`, optional `canonical` mesh payload; creates `PropPass` lazily) and `propHead` command (`composer.props?.setHead`) |
| `fx-video/worker.js` | props: `present()` also posts `props: drawn.props` |
| `fx-video/compositor.js` | props: one new line between the composite and the overlay pass (`const props = view === 'mask' \|\| !this.props ? {enabled: false} : this.props.encode(encoder, this.context.getCurrentTexture());`); the `render()` return also carries `props`. All prop drawing lives in `fx-compositor/prop-pass.mjs` |
| `fx-video/worker.js` | wasm cache: `wasm()` compiles `pkg/pixel_lab_web_bg.wasm` with `fx-core/load-wasm.mjs` (Cache Storage `fx-wasm`, key = `models.json` `wasm["pixel_lab_web_bg.wasm"].sha256`, MIME-resilient streaming compile) and passes the `WebAssembly.Module` to the unchanged wasm-bindgen glue (`module_or_path` accepts a Module). The glue (`pkg/`) is untouched |
| `fx-video/motion.js` | none |
| `fx-inference/models.mjs` | the `MODELS` literal is built from `models.json` (`entryFromManifest`, deep-equal to PixelLab's table); adds `MANIFEST`, `MANIFEST_DEFAULT_ID`, `cacheKey`, `validateManifest`; every PixelLab function unchanged |

## Face props batch (29 Nov 2026): none

No PixelLab-origin file changed (`compositor.js`, `worker.js`, `gpu-client.js` and `motion.js` are byte-identical to the previous batch). The flame shader pass, the sprite-sheet stickers and the prop packs are all inside fx-sdk files: `fx-compositor/prop-pass.mjs`, `flame-pass.mjs`, `props.mjs`, `prop-pack.mjs` and `shaders/prop-sticker.wgsl` / `flame.wgsl`. `compositor.js` already calls `this.props.encode(encoder, canvasTexture)` right before `encodeOverlay` (the listed props adaptation), so the flame is drawn there, after the stickers and before the logo. The overlay adaptation had already given the canvas `COPY_SRC`, which the flame's copy of the region under it needs. The `adaptations/*.diff` files are unchanged.


## Audio flame batch (29 Nov 2026): none

No PixelLab-origin file changed. The live audio level reaches the prop pass through the existing `props` command (`op: 'set'` with a payload of `{level}` and no id; `PropPass.set` handles it), so `worker.js` needs no new command. The level, the flame uniforms and the sheet fallback's scaling are all in fx-sdk files: `fx-core/audio-level.mjs`, `fx-compositor/props.mjs`, `prop-pass.mjs`, `flame-pass.mjs`, `shaders/flame.wgsl` and `fx-video/video-effects.mjs`. The `adaptations/*.diff` files are unchanged.
