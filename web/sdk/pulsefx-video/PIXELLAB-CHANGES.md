# Changes to PixelLab-origin files

PixelLab code (sonos/tract `examples/pixel-lab/web/site`, MIT OR Apache-2.0) is copied unchanged into `vendor/pixellab/`.
The working copies below differ only by the listed adaptations. The exact line diffs are recorded in `adaptations/*.diff`,
and `pulsefx-video.test.mjs` fails when a working copy drifts from its recorded diff. Regenerate a diff only together with this list:

    for f in compositor.js worker.js gpu-client.js motion.js; do git diff --no-index -U0 vendor/pixellab/$f pulsefx-video/$f | sed -e '1,/^+++ /d' > pulsefx-video/adaptations/$f.diff; done

| file | change (one line each) |
|---|---|
| `pulsefx-video/worker.js` | `stamped()` resolves SDK package paths through a `PATHS` table (earlier port) |
| `pulsefx-video/worker.js` | imports `cacheKey` from models.mjs; Cache API entries keyed by model file name, legacy URL-keyed entries verified and migrated once |
| `pulsefx-video/worker.js` | `download()` verifies SHA-256 after download and on every cache hit; on a mismatch: error log, cached entry deleted, load refused |
| `pulsefx-video/worker.js` | `log()` helper posts `{log: {level, message, data}}` (download diagnostics: info start/end, debug every 10 %, warn/error) |
| `pulsefx-video/worker.js` | `background` passes `payload.strength` to `setBlur` (Custom blur) |
| `pulsefx-video/worker.js` | new `backgroundFrame` command (video backgrounds: `setImage(bitmap, {video: true})`) |
| `pulsefx-video/worker.js` | new `overlay` command (set/clear logo) and `present()` reports `overlay` stats |
| `pulsefx-video/gpu-client.js` | progress filter also passes `log` messages through |
| `pulsefx-video/compositor.js` | `pairing.mjs`/`mask-hold.mjs` imports point at `../pulsefx-compositor/` (earlier port) |
| `pulsefx-video/compositor.js` | canvas configured with `RENDER_ATTACHMENT | COPY_SRC` (the overlay copies the scene rect under the logo) |
| `pulsefx-video/compositor.js` | `setImage(bitmap, {video})`: ambient-colour readback only every 15th video frame |
| `pulsefx-video/compositor.js` | `setBlur(level, strength)`: `'custom'` uses the High pipeline with sample spacing = strength/50 |
| `pulsefx-video/compositor.js` | logo overlay: one extra final pass (`encodeOverlay`) after the composite, plus `setOverlay`/`clearOverlay`/`overlayState`; WebGPU only |
| `pulsefx-video/compositor.js` | `setNone()` and composite mode 4 show the camera with no background replacement |
| `pulsefx-video/worker.js` | `background` accepts `mode: 'none'` and restores it after a device-loss rebuild |
| `pulsefx-video/worker.js` | props: `PATHS` gains `'prop-pass.mjs': '../pulsefx-compositor/prop-pass.mjs'` |
| `pulsefx-video/worker.js` | props: new `props` command (ops `set`/`clear`/`enabled`/`state`, optional `canonical` mesh payload; creates `PropPass` lazily) and `propHead` command (`composer.props?.setHead`) |
| `pulsefx-video/worker.js` | props: `present()` also posts `props: drawn.props` |
| `pulsefx-video/compositor.js` | props: one new line between the composite and the overlay pass (`const props = view === 'mask' \|\| !this.props ? {enabled: false} : this.props.encode(encoder, this.context.getCurrentTexture());`); the `render()` return also carries `props`. All prop drawing lives in `pulsefx-compositor/prop-pass.mjs` |
| `pulsefx-video/worker.js` | wasm cache: `wasm()` compiles `pkg/pulsefx_video_bg.wasm` with `pulsefx-core/load-wasm.mjs` (Cache Storage `fx-wasm`, key = `models.json` `wasm["pulsefx_video_bg.wasm"].sha256`, MIME-resilient streaming compile) and passes the `WebAssembly.Module` to the glue (`module_or_path` accepts a Module). The published glue is `pkg/pulsefx_video.js` |
| `pulsefx-video/motion.js` | none |
| `pulsefx-video/worker.js` | compositor backend: `init` accepts `compositorBackend` `webgpu` or `webgl2`; WebGL2 draws through `compositor-factory.mjs` and uploads the Tract mask by CPU readback |
| `fx-inference/models.mjs` | the `MODELS` literal is built from `models.json` (`entryFromManifest`, deep-equal to PixelLab's table); adds `MANIFEST`, `MANIFEST_DEFAULT_ID`, `cacheKey`, `validateManifest`; every PixelLab function unchanged |

## Face props batch (29 Nov 2026): none

No PixelLab-origin file changed (`compositor.js`, `worker.js`, `gpu-client.js` and `motion.js` are byte-identical to the previous batch). The flame shader pass, the sprite-sheet stickers and the prop packs are all inside fx-sdk files: `pulsefx-compositor/prop-pass.mjs`, `flame-pass.mjs`, `props.mjs`, `prop-pack.mjs` and `shaders/prop-sticker.wgsl` / `flame.wgsl`. `compositor.js` already calls `this.props.encode(encoder, canvasTexture)` right before `encodeOverlay` (the listed props adaptation), so the flame is drawn there, after the stickers and before the logo. The overlay adaptation had already given the canvas `COPY_SRC`, which the flame's copy of the region under it needs. The `adaptations/*.diff` files are unchanged.


## Audio flame batch (29 Nov 2026): none

No PixelLab-origin file changed. The live audio level reaches the prop pass through the existing `props` command (`op: 'set'` with a payload of `{level}` and no id; `PropPass.set` handles it), so `worker.js` needs no new command. The level, the flame uniforms and the sheet fallback's scaling are all in fx-sdk files: `pulsefx-core/audio-level.mjs`, `pulsefx-compositor/props.mjs`, `prop-pass.mjs`, `flame-pass.mjs`, `shaders/flame.wgsl` and `pulsefx-video/video-effects.mjs`. The `adaptations/*.diff` files are unchanged.

## iPhone fps-drop probe (30 Nov 2026, temporary)

| file | change (one line each) |
|---|---|
| `pulsefx-video/worker.js` | temporary `__fxProbe` / `probe` and `idle` commands: mask submit vs queue-done vs mapAsync, createView/bindGroup/encoder counters, live GPUBuffer count, tracked wasm memory; `idle` skips GPU submits for a few seconds without destroying the device |
| `pulsefx-video/worker.js` | probe: mask EMA, liveTextures, compositeSkipped; R stays auto (no set_ratio / no duty-cycle) |
| `pulsefx-video/worker.js` | contention skip removed after phone run: composites skipped (compositeSkipped 1→1137) while maskQueueMs still climbed and liveTextures stayed 14 |
| `pulsefx-video/worker.js` | probe records granted compute limits (invocations, workgroup storage, shader-f16, timestamp-query) once the tract device exists |
| `pulsefx-video/gpu-client.js` | progress filter also passes `dbg` messages through |
| `pulsefx-video/gpu-client.js` | worker URL includes a bumpable `WORKER_BUST` (`20261130-f16acc`) plus stamp so Safari iOS reloads the module worker |

## R8 mask pack (P1a, 1 Dec 2026, kept by owner decision)

| file | change (one line each) |
|---|---|
| `pulsefx-video/worker.js` | MaskRelay (two-device models only) packs tract's RGBA mask to an `r8unorm` texture with one fullscreen pass (`MASK_PACK_WGSL`, `.r` only), reads back R8 (`bytesPerRow = align(width, 256)`, ¼ of the RGBA bytes) and uploads into an `r8unorm` compositor mask target (compositor samples `.r`, unchanged); first mask also reads back RGBA once and records `__fxProbe().maskVerify {maxAbs, mae, n}` (exact match, maxAbs 0, on rvm, rvm-fp32, modnet, pp-humanseg-v2, lp-medium/large/xl), plus `maskBytesPerRow`/`maskBytesPerMask` in the probe |
| `pulsefx-video/gpu-client.js` | `WORKER_BUST` bumped to `20261201-x-r8` so Safari iOS reloads the worker |

## Combined opts on top of R8 (P6, P11, P4, P8, P5, 1 Dec 2026)

Applied together on the kept P1a R8 tree. `gpu-client.js` `WORKER_BUST` bumped to `20261201-x-combo` so Safari iOS reloads the worker.

| file | change (one line each) |
|---|---|
| `pulsefx-video/compositor.js` | P6: skip `writeBuffer(params)` when the 64 bytes are unchanged; cache blur/downsample texture views in a WeakMap; reuse the canvas output view while `getCurrentTexture()` identity is stable |
| `pulsefx-video/worker.js` | P11: `canSkipRepeatComposite` skips `composer.draw`/`present` when Motion is off, `maskFrameId` is unchanged since last present, hold is not blending, props are disabled, and refine/view are unchanged; `uploadFrame` + `inferLatest` still run; `showMask` still presents new masks |
| `pulsefx-video/compositor.js` | P4: canvas `configure` drops `COPY_SRC` by default; `ensureCanvasCopySrc()` adds it on `setOverlay` (overlay/props already no-op when off) |
| `pulsefx-video/compositor.js` | P8: `drawHold` caches bind groups by previous-texture + seed and reuses the mask view; caches cleared when hold is disabled or rebuilt |
| `pulsefx-video/worker.js` | P5: removed GPU prototype hooks, `idle` command/frame idle check, and wasm/object counters; kept mask timing `post({mask,dbg})` and a lite `__fxProbe` (`probeLite: true`, plus `maskVerify` / R8 byte counts from P1a) so `/__fx-debug` beacons still work |
| `pulsefx-video/worker.js` | P5+P11: lite probe still counts `compositeSkipped` (the only P11 hook that needed the old probe counter) |

## Clown props: face paint, 3D nose and wig, behind the person (1 Dec 2026)

One PixelLab-file change; everything else is fx-sdk code (`pulsefx-compositor/prop-pass.mjs`, `props.mjs`, `shaders/face-paint.wgsl`, `shaders/prop-behind.wgsl`, `pulsefx-video/video-effects.mjs`, `face-worker.js`, `fx-inference/face-track.mjs`, the test page). `gpu-client.js` `WORKER_BUST` bumped to `20261201-clown` so Safari iOS reloads the worker.

| file | change (one line each) |
|---|---|
| `pulsefx-video/compositor.js` | the existing props line passes the mask the composite just used: `this.props.encode(encoder, this.context.getCurrentTexture(), maskSource)` ('behind the person' props sample it; no new texture, copy or pass) |
| `pulsefx-video/worker.js` | none (facepaint textures ride the existing `props` `set` bitmap; landmarks ride the existing `propHead` head) |
| `pulsefx-video/gpu-client.js` | `WORKER_BUST` = `20261201-clown` |

## Clown wig v2: fur shells (1 Dec 2026)

No new PixelLab hook. The wig is now drawn by fx-sdk code only (`pulsefx-compositor/prop-pass.mjs` 'props fur' pipeline, `shaders/prop-fur.wgsl`, `props.mjs` render `'fur'`, `public/props/clown/clown-wig.glb` regenerated by `src/make_clown_assets.py`). It rides the same `encode(encoder, target, mask)` call as before.

| file | change (one line each) |
|---|---|
| `pulsefx-video/gpu-client.js` | `WORKER_BUST` = `20261201-wig2` (was `20261201-clown`) so Safari iOS reloads the worker and the new shader |

## Angine de Poitrine props (1 Dec 2026)

No new PixelLab hook. Two looks (`?props=angine-white`, `?props=angine-black`) are built-in props drawn by fx-sdk code only: `pulsefx-compositor/prop-pass.mjs` (glb embedded textures as the albedo, depth-only 'occluder*' parts in a new 'props mesh depth' pipeline, damped `spring` for the black nose), `props.mjs` (built-ins, `ANGINE_SETS`, `springStep`/`rotateAbout`), `glb.mjs` (part `image` + `occluder`), assets in `public/props/angine/` from `src/make_angine_assets.py`. Same `encode(encoder, target, mask)` call as before.

| file | change (one line each) |
|---|---|
| `pulsefx-video/gpu-client.js` | `WORKER_BUST` = `20261201-angine` (was `20261201-wig2`) so Safari iOS reloads the worker and the new prop pass |
| `pulsefx-video/gpu-client.js` | `WORKER_BUST` = `20261201-angine2` (same day: refined Angine assets + clown wig v3 shader dither) so Safari iOS reloads |
| `pulsefx-video/gpu-client.js` | `WORKER_BUST` = `20261201-angine3` (Angine detail pass: mipmapped prop textures, 2048 px face paint, denser meshes) |
| `pulsefx-video/gpu-client.js` | `WORKER_BUST` = `20261201-angine4` (load-time pass: quantised / procedural prop assets, parallel prop loading, prop-pass warm-up) |

## Clown wig sway (3 Dec 2026)

No new PixelLab hook. Fur tips lag a head turn in SDK code only (`props.mjs` `swayStep` / `swayOffset`, `prop-pass.mjs` `stepSway`, `shaders/prop-fur.wgsl`). Same `encode(encoder, target, mask)` call as before.

| file | change (one line each) |
|---|---|
| `pulsefx-video/gpu-client.js` | `WORKER_BUST` = `20261203-wigsway` (was `20261201-angine4`) so Safari iOS reloads the worker and the fur shader |
| `pulsefx-video/gpu-client.js` | `WORKER_BUST` = `20261203-wigsway2` (tips only: the base mesh stays on the head pose; longer strands, larger tip swing) |
| `pulsefx-video/gpu-client.js` | `WORKER_BUST` = `20261203-main3` (merge of multiply blend and wig sway onto main, so the worker reloads both) |

## Load-time pass (1 Dec 2026, `20261201-angine4`)

No new PixelLab hook and no PixelLab-origin file changed except the `WORKER_BUST` stamp above (`worker.js` untouched). All other changes are fx-sdk code or assets:
`pulsefx-compositor/glb.mjs` (reads the two glb extensions below), `pulsefx-compositor/prop-pass.mjs` (load timings in `stats.props.load`, parallel mip fill), `pulsefx-video/video-effects.mjs` (one shared prop-pass init per worker, early face start, `warmProps()`), `samples/playground/js/app.js` (loads a prop's assets in parallel, calls `warmProps()`), `sdk/public/props/angine/*` + `src/make_angine_assets.py`, `a local HTTPS server`.

- `EXT_fx_quantized`: int16 positions (+ `extras.fxQuant` scale/offset), int16/uint16 normalised normals and uvs (max position error 0.004 mm, normals 0.001 deg vs the old files, indices identical).
- `EXT_fx_strands`: braids are 4-sided tubes generated at load from per-strand bezier rows (the 38 400 / 19 600 vertex meshes are bit-identical to the old baked ones). Only `glb.mjs` understands these; other glTF viewers show the occluder only.
- PNG textures are 256-colour palette PNGs (45-47 dB PSNR vs the old files, still 2048 px).
- `warmProps()` builds the 9 prop pipelines when the panel opens, with the prop pass disabled, so compositing keeps skipping unchanged frames until a prop is set.
- Server: `/props/...?v=N` is `max-age=604800, immutable` (bump `?v=` in `pulsefx-compositor/props.mjs` when an asset changes), other props files and models revalidate, everything else stays `no-store`; gzip for glb/js/mjs/json/etc. (cached in memory); the hang fix (20 s socket timeout, TLS handshake in the worker thread) is kept; `FX_TEST_PORT=<n>` gives a plain-HTTP test server that ignores `/__fx-debug` nav.

Measured, headless Chrome on the Mac, cache disabled, from picking the prop in the panel to "ready" (every glb of the look loaded and its textures decoded, drawCalls > 0, face tracked). before = old assets/code on a no-gzip server, after = new:

| environment | white look: before -> after | black look afterwards: before -> after |
|---|---|---|
| desktop 1600x1000, no throttle | 661 -> 541 ms | 122 -> 121 ms |
| desktop, CDP fast4g (9 Mbit/s, 60 ms) | 7641 -> 1001 ms | 2761 -> 1121 ms |
| mobile 430x932 DPR3, CPU 4x, fast4g | 7683 -> 1021 ms | 2763 -> 1142 ms |
| mobile 430x932 DPR3, CPU 4x, slow4g (1.6 Mbit/s, 150 ms) | 42222 -> 4701 ms | 15008 -> 5843 ms |

Wire bytes (white look incl. face png): 4086 KB -> 473 KB; black look: 1450 KB -> 554 KB. Raw: white 4.3 MB -> 0.63 MB (glb 0.55 MB + png 74 KB), black 1.45 MB -> 0.83 MB. Parse + upload + texture decode + pipeline creation total roughly 80-110 ms of the above; the rest is download. The CDP throttle covers page fetches only (not the face-worker model fetches).

## External frame, background-only blur, wider edge, softer hold (13 Dec 2026)

Taken from sonos/tract `examples/pixel-lab` on main (`0abea252`, `f196a39`) and the open compositor changes, adapted onto the existing working copies. `vendor/pixellab` stays the previous snapshot. Refine stays off unless the caller asks. Hold stays hidden for RVM.

| file | change (one line each) |
|---|---|
| `pulsefx-video/compositor.js` | `VIDEO_UPLOAD` render pass copies a VideoFrame crop into the ring with `importExternalTexture` (`uploadVideoFrame`) |
| `pulsefx-video/compositor.js` | blur downsample weights each pixel by background coverage (`1 - mask`) and the vertical pass divides colour by that weight |
| `pulsefx-video/compositor.js` | refine, when on, uses an 11×11 bilateral neighbourhood; a soft alpha is biased by 0.035 toward the person |
| `pulsefx-video/compositor.js` | a held mask is shaped with the smooth step from `mask-hold.mjs` (`held` uniform) instead of the hard 0.1/0.7 gate |
| `pulsefx-video/worker.js` | `run_frame` reads the same crop when the segmenter exports it; otherwise the ImageBitmap path draws the canvas |
| `pulsefx-video/worker.js` | `compile_pipelines` compiles the model's shaders concurrently after prepare, rebind, and a new RVM ratio; `warm_up` is the fallback |
| `pulsefx-video/worker.js` | `set_tract_knob` applies the init knob map before `Segmenter.create`, when the export exists |
| `pulsefx-video/worker.js` | device loss calls `segmenter.rebind` when that export exists, ignores a `destroyed` reason, pauses inference, rebuilds the compositor and mask, recompiles shaders, and the page restores the logo and props |

## Preload, release and stall pause across rebind (13 Dec 2026)

`gpu-client.js` `WORKER_BUST` is `20261213-rebind` so Safari iOS reloads the worker. `prepare` runs before the canvas exists and calls the same `watchDevice` as `init`. A lost device posts `{device: 'lost'}` before `segmenter.rebind` and `{device: 'rebound'}` after the compositor is rebuilt, so the page stall watchdog waits that out instead of treating the gap as a freeze. `harmonize` is remembered on the background record so the rebuilt compositor keeps it.

| file | change (one line each) |
|---|---|
| `pulsefx-video/worker.js` | `prepare` downloads weights, builds the segmenter and runs `warm_up` for a width and height, with no canvas |
| `pulsefx-video/worker.js` | `init` calls that path only when `segmenterCovers` is false, so a matching preload does not download or warm up again, then still records `sharedDevice`, `segWidth` and `outputCanvas` for a later rebind |
| `pulsefx-video/worker.js` | `release` closes the kept VideoFrame (`keepLatest(null)`) before the page terminates the worker |
| `pulsefx-video/worker.js` | `recoverDevice` posts `{device: 'lost'}` before rebind and `{device: 'rebound'}` after; a loss before the compositor exists rebinds the segmenter and lets `init` build the compositor |
| `pulsefx-video/worker.js` | `harmonize` writes `background.harmonize` so `restoreComposer` keeps it |
| `pulsefx-video/gpu-client.js` | progress also forwards `{device}` messages |
| `pulsefx-video/gpu-client.js` | `WORKER_BUST` = `20261213-rebind` |
| `pulsefx-video/gpu-client.js` | `{fatal}` is forwarded as the original worker object, not the fatal string |

## Weather: mood cloud and seasonal particles (3 Dec 2026)

No PixelLab-origin file changed. The cloud and the particles are fx-sdk code only (`pulsefx-compositor/weather.mjs`, `weather-pass.mjs`, `shaders/mood-cloud.wgsl`, `shaders/season.wgsl`, drawn from `prop-pass.mjs` `encode`, which the compositor already calls with the person mask). The configuration rides the existing `props` `set` message (`{weather}` and no id). Expression uses the face landmarker the props already run. They are not props and do not take a `MAX_PROPS` slot.

## Maintainability cleanup

| file | change |
|---|---|
| `pulsefx-video/compositor.js` | Use `Number.parseInt` for hexadecimal colour components; conversion behavior is unchanged. |

`pkg/pulsefx_video.js` keeps its WASM import name but replaces Tract's known `requestDevice` script with static JavaScript. The exact upstream script is retained in `vendor/tract/subgroup-request-device.txt`; unknown scripts are rejected. `scripts/harden-wasm-glue.mjs` embeds the reviewed template after wasm-bindgen, before checksums are recorded, for both segmenter and full builds. The existing WASM binary is unchanged.
