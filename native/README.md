# PulseFX Native

Rust video and audio effects on Tract. This workspace was added after the browser SDK (`v1.0.0-rc.1`). It is version `0.1.0`.

The browser entry remains `PulseFX.create` in `web/sdk/pulsefx/`. Native does not expose a `MediaStream` handle.

## Crates

| Crate | Role |
| --- | --- |
| `pulsefx-core` | Manifests, SHA-256 checks, backend ids, stats |
| `pulsefx-tract` | Tract model load, Metal / wgpu / CPU backend selection |
| `pulsefx-video` | Person mask, wgpu compositor, I420 / NV12 / `CVPixelBuffer` |
| `pulsefx-audio` | DeepFilterNet3 at 48 kHz, 480-sample hops |
| `pulsefx-livekit` | LiveKit `VideoTrackProcessor` and `AudioTrackProcessor` adapters |

## What Native runs today

- Video models: the 12 ids in `shared/manifests/video-models.json`, including RVM. Default: `rvm`.
- Backgrounds: blur, colour, still image. `BackgroundMode::None` or `enabled: false` bypasses processing.
- Mask refine and colour correction (`harmonize`).
- Backends: see [BACKENDS.md](BACKENDS.md). Apple defaults to Metal; other platforms use wgpu. Audio is CPU.
- Optional Apple Vision person segmentation on macOS and iOS with `--features apple-vision`.
- LiveKit adapters for processed video and audio tracks.

## What stays on the web SDK

Props, face tracking, logo overlay, weather, looping video backgrounds, uncertain-mask hold, and motion warp are browser features. `shared/shaders/overlay.wgsl` is the web overlay shader; the Native compositor does not run it.

Native audio loads only `dfn3-48k`. The other ids in `shared/manifests/audio-models.json` are the web catalogue. `PulseFxAudio::from_weights_dir` rejects them.

## Build and test

From the repository root:

```sh
cargo test --manifest-path native/Cargo.toml --workspace --all-features --lib -- --test-threads=1
```

Weights are the committed NNEF archives under `web/samples/playground/weights/`. GPU fixtures need a supported adapter. Apple Vision and `CVPixelBuffer` tests need macOS.

List video backends on this machine:

```sh
cargo run --manifest-path native/Cargo.toml --release -p pulsefx-video --example backends -- rvm
```

## Tract pin

Native depends on the git revision in `native/Cargo.toml`. The browser wasm build stays on official Tract v0.23.12. Those pins are independent until Native moves to a tagged upstream revision.

## Minimal video call

```rust
use pulsefx_video::{BackgroundMode, PulseFxVideo, VideoFxSettings};

let settings = VideoFxSettings {
    enabled: true,
    background: BackgroundMode::Blur { strength: 32.0 },
    ..Default::default()
};
let mut fx = PulseFxVideo::new("web/samples/playground/weights", settings, true);
// fx.process_i420(...) or fx.process_nv12(...)
```

`VideoFxSettings::default()` starts disabled, with model `rvm`. Set `enabled: true` before expecting a processed frame.
