# Inference backends

Audio and video each have their own list, default and choice.

| | Linux, Windows, Android | macOS, iOS | Browser |
| --- | --- | --- | --- |
| Video | `wgpu` | `metal` (default), `wgpu` | `webgpu` |
| Audio | `cpu` | `cpu` | `wasm` (CPU) |

`metal` runs Tract's own Metal kernels (`tract-metal`). It does not use MPS. `wgpu` runs `tract-wgpu`, on Vulkan, Direct3D 12 or Metal, whichever wgpu picks: `BackendInfo::graphics_api` says which. The compositor is always wgpu.

```rust
use pulsefx_video::{Backend, BackendChoice, VideoFxSettings, default_video_backend, video_backends};

for b in video_backends() {
    println!("{} available={} default={} {:?}", b.backend, b.available, b.is_default, b.unavailable_reason);
}
let default = default_video_backend()?;

// At start, or live: the next frame starts loading the model on the new backend.
let settings = VideoFxSettings { backend: Backend::Wgpu.into(), ..Default::default() };
handle.set_backend(Backend::Wgpu);
handle.set_backend(BackendChoice::Auto);
```

Audio has `audio_backends()`, `default_audio_backend()` and `PulseFxAudio::from_weights_dir_on(.., backend)`. `pulsefx-livekit` re-exports all of these.

- `Auto` takes the first backend that is available and can load the model. If it had to leave the first one, it logs a warning and `VideoFxStats::backend_fallback` holds the reason.
- An explicit choice never falls back. If it cannot be used, the frame call returns the reason.
- `VideoFxStats::inference_backend` and `AudioFxStats::inference_backend` say what is running.

With `metal`, the input and the mask cross to the compositor through host memory, one blocking readback per frame. With `wgpu` they stay on the GPU.

To list and time the video backends of a machine: `cargo run --release -p pulsefx-video --example backends -- rvm`.

The browser API has the same shape: see "Backends" in `web/sdk/pulsefx/LLM-api.md`.

Validation on Apple M1 Pro (macOS, January 2027): the native integration suite
runs Apple Vision, NV12 and CVPixelBuffer paths. An explicit Metal → wgpu → Metal
switch test loads MediaPipe Landscape and processes frames on all three selections,
asserting the reported backend and absence of fallback. This confirms execution;
it is not a cross-platform or comparative performance claim.

Model changes are loaded asynchronously by one worker per processor. While that
worker runs, settings changes coalesce to the newest requested target. Results
for obsolete targets are discarded. The timing example waits for actual processed
frames before warmup and measurement, excluding loading passthrough frames.
