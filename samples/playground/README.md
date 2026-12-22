# PulseFX Playground

The sample page for PulseFX SDK. It captures a camera or plays a clip, runs `PulseFX.create`, and shows model state, a log, and audio meters. Video controls use `fx.video`. Audio controls use `fx.audio`.

From the repository root:

```sh
./scripts/build-wasm.sh
./run.sh
```

Open http://localhost:8735/samples/playground/ in a browser with WebGPU. On this Mac, Chrome, Firefox, and Safari ran that page. The default video model is RVM fp16. The default noise-suppression model is DeepFilterNet3 (`dfn3-48k`). RVM edge refine starts off. The voice gate is not in this release.

One audio clip ships in the tree: `audio-samples/noisy-speech-48k.wav` (LibriVox, public domain speech). Other mixes described in `audio-samples/README.md` are optional local rebuilds and are not listed in `samples.json`.

The converted Tract NNEF archives are already in `weights/`. `./fetch-assets.sh` regenerates those archives from the upstream ONNX sources.
