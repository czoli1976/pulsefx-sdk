# PulseFX Playground

The sample page for PulseFX SDK. It captures a camera or plays a clip, runs `createVideoEffects` and `createAudioEffects`, and shows model state, a log, and audio meters.

From the repository root:

```sh
./fetch-assets.sh
./run.sh
```

Open http://localhost:8735/samples/playground/ in Chrome or Edge with WebGPU. The default video model is RVM fp16. The default noise-suppression model is DeepFilterNet3 (`dfn3-48k`). RVM edge refine is off. The voice gate is not in this release.

One audio clip ships in the tree: `audio-samples/noisy-speech-48k.wav` (LibriVox, public domain speech). Other mixes described in `audio-samples/README.md` are optional local rebuilds and are not listed in `samples.json`.

Weights that are not already in `weights/` come from `FETCH.json` via `./fetch-assets.sh`.
