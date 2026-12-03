# Changelog

## 1.0.0

First public source release of PulseFX SDK.

- Browser video effects on Tract: person segmentation and matting (default model RVM fp16, `rvm`), background blur, colour, still image or looping video, head-locked props, and a logo overlay. `rvm-fp32` stays available. RVM refine defaults off. Hold is hidden for RVM.
- Browser audio effects on Tract: noise suppression (FastEnhancer Tiny is the default, plus FastEnhancer Base, GTCRN, DTLN, DPDFNet, UL-UNAS, DeepFilterNet3) and an optional voice gate (Silero, Energy VAD, Earshot v2). The gate is off by default. With a noise-suppression model selected, the model always runs; the gate only affects its output. Light models default to execution `auto`. Heavy models default to `worker`.
- Tract is the only inference runtime. Earshot v2 is the one exception (its own small wasm).
- The GPU segmenter (`pixel_lab_web`, MIT OR Apache-2.0) stays a separate module from the CPU Tract wasm used for face landmarks and from `pulsefx_audio.wasm`. See README.
- Playground sample app lives in `samples/playground/`. Large weights are fetched with `./fetch-assets.sh`, not committed, except the small files already in the tree.
- Apache-2.0 for this repository's code. Model licences are in MODEL-LICENCES.md. RVM weights are GPL-3.0 and are disclosed.

No timing or score in this file is new. Measured figures remain in the package READMEs, labelled with where they were measured.
