# Changelog

## Unreleased

The browser SDK stays at `1.0.0-rc.1`. Native crates are `0.1.0` and landed after that release candidate.

- Repository docs now describe both the browser SDK and the Native Rust SDK.
- Native video default model is `rvm`, matching the shared catalogue.
- Native audio rejects every model except `dfn3-48k`.
- Browser `PulseFX.destroy()` puts the caller's camera and microphone tracks back on `fx.stream` and does not stop those caller tracks.
- GPU worker `{fatal}` messages are forwarded as the original object so the video session can report init and runtime failures.
- Native adds looping video backgrounds, hold, motion, mask view, and logo overlay. Tract video defaults to RVM fp16.

## 1.0.0-rc.1

Release candidate. Not a stable 1.0.0 tag. The public repository is `github.com/czoli1976/pulsefx-sdk`, tag `v1.0.0-rc.1`. The wasm release assets are published on that tag.

- Browser video on Tract: person segmentation and matting (default `rvm`, fp16), background blur, colour, still image or looping video, head-locked props, and a logo overlay. `rvm-fp32` stays available. RVM refine starts off. Hold is unsupported for RVM.
- Browser audio on Tract: noise suppression. DeepFilterNet3 (`dfn3-48k`) is the default, plus FastEnhancer Tiny and Base, GTCRN, DTLN, DPDFNet, and UL-UNAS. The voice gate is not selectable. Light models default to execution `auto`. Heavy models default to `worker`.
- Tract is the only inference runtime. The code licence is Apache-2.0.
- Release wasm assets are every module the build installs: `pulsefx_audio.wasm`, `pulsefx_video_face.wasm`, `pulsefx_video_bg.wasm`, and `pulsefx_full.wasm`. The page loads the three separate modules. No second face-module wasm is built.
- Checksums and `pkg/BUILD.json` are written by `scripts/write-build-records.mjs` after `scripts/build-wasm.sh`.
- Model weights ship, including FastEnhancer, UL-UNAS, DPDFNet, and the unused Silero VAD file. RVM weights are GPL-3.0; the licence text sits next to the weight. The Vonage selfie tflite and the private call clips do not ship.
- npm packages are prepared and left `private`. Publishing under the `next` dist-tag is future work.

No timing or score in this file is new. Measured figures remain in the package READMEs, labelled with where they were measured.

## 1.0.0

Not tagged. Stable 1.0.0 waits on the owner's explicit publish.

The GA candidate keeps the RC1 wasm pin on Tract v0.23.12. After RC1, the public handle grew the controls the playground needs: overlay, props, colour correction, face model, and audio execution. The playground imports those from `/pulsefx/index.mjs`. Chrome, Firefox, and Safari ran the playground on the author's Mac; the records are in `sdk/COMPATIBILITY.md`.
