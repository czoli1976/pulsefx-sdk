# AGENTS.md — read HANDOFF.md first

This folder is the FX SDK (browser track-in / track-out video + audio effects) and its sample/test page.
**Read [HANDOFF.md](HANDOFF.md) before changing anything.** It has the architecture, how to run, test and rebuild, the model catalogue and the rules below in full.
Tract improvement requests for the SDK (local patches only, no PRs unless the owner asks): [TRACT_IMPROVEMENTS.md](TRACT_IMPROVEMENTS.md).

Quick commands: `./run.sh 8745` (serve, open http://localhost:8745/prototype/ in Chrome/Edge with WebGPU) · `./test.sh` (unit tests).

## Owner rules (non-negotiable)
1. **Tract (sonos/tract) is the only inference runtime.** No onnxruntime, TF.js, MediaPipe runtime, etc. ONNX is only a file format tract loads. The single approved exception is **Earshot v2** (Rust VAD crate compiled to its own wasm).
2. **PixelLab code is reused with minimal changes.** `sdk/vendor/pixellab/` is the unchanged upstream copy. Every change to a PixelLab-derived file must be listed one line each in `sdk/fx-video/PIXELLAB-CHANGES.md` and its diff regenerated in `sdk/fx-video/adaptations/` (`fx-video.test.mjs` fails otherwise). Keep PixelLab's Cache API keying (`pixel-lab-models`, keyed by model file name) and SHA-256 checks.
3. **Unbacked controls are greyed out and labelled** ("not built", "not wired"). Never show a control that does nothing as if it worked.
4. **RVM fp32 stays** in the model list (`rvm-fp32`), next to the fp16 default.
5. **Never invent numbers.** Every timing, score or size must be measured (say where: box, Mac, browser, Node) or labelled as an estimate / design setting.
6. **No pushes, PRs, issues or comments to sonos/tract** (or any remote) unless the owner explicitly asks. No new GitHub repos.
7. **Mezon-NS weights are never shipped, served or committed.** `serve.py` 404s any path containing `mezon`; tests assert no Mezon files. No Vonage noise-suppression / ml-transformers code goes in here either.
8. Defaults chosen by the owner: RVM "Smooth mask edges" (refine) off and "Hold uncertain mask" hidden for RVM; voice gate (VAD) off by default; light NS models use execution `auto`, heavy ones `worker`.

Keep `HANDOFF.md` and `CHANGES-BATCH.md` up to date when you change behaviour.
