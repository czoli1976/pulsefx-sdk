# Changelog

## 1.0.0-rc.1

Release candidate. Not a stable 1.0.0 tag. The public GitHub repository is planned as `github.com/czoli1976/pulsefx-sdk`, tag `v1.0.0-rc.1`. This candidate is not published from this branch.

- Browser video on Tract: person segmentation and matting (default `rvm`, fp16), background blur, colour, still image or looping video, head-locked props, and a logo overlay. `rvm-fp32` stays available. RVM refine defaults off. Hold is unsupported for RVM.
- Browser audio on Tract: noise suppression. DeepFilterNet3 (`dfn3-48k`) is the default, plus FastEnhancer Tiny and Base, GTCRN, DTLN, DPDFNet, and UL-UNAS. The voice gate is not selectable. Light models default to execution `auto`. Heavy models default to `worker`.
- Tract is the only inference runtime. The code licence is Apache-2.0.
- Three runtime wasm modules (`pulsefx_audio.wasm`, `pulsefx_video_face.wasm`, `pulsefx_video_bg.wasm`) plus a combined `pulsefx_full.wasm` that is built and recorded but not a release asset until the owner says so.
- Checksums and `pkg/BUILD.json` are written by `scripts/write-build-records.mjs` after `scripts/build-wasm.sh`.
- Model weights ship, including FastEnhancer, UL-UNAS, DPDFNet, and the unused Silero VAD file. RVM weights are GPL-3.0; the licence text sits next to the weight. Mezon-NS weights, the Vonage selfie tflite, and the private call clips do not ship.
- npm packages are prepared and left `private`. Publishing under the `next` dist-tag is future work.

No timing or score in this file is new. Measured figures remain in the package READMEs, labelled with where they were measured.

## 1.0.0

Not tagged. The notes that were drafted for a stable 1.0.0 are the 1.0.0-rc.1 section above. Stable 1.0.0 waits on the owner's explicit publish.
