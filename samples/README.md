# Samples

Sample apps for PulseFX SDK. Each one is a page you serve from the repo root.

| sample | what it is | run |
| --- | --- | --- |
| `playground/` | The PulseFX Playground: video background and props, noise suppression, model switches, and meters. | From the repo root: `./scripts/build-wasm.sh`, then `./run.sh`. Open http://localhost:8735/samples/playground/ |
| `audio/` | Audio-only DeepFilterNet3. Sample files, an upload, or the microphone, with original and cleaned histograms. No camera and no WebGPU. | `./run.sh`, then http://localhost:8735/samples/audio/ |

`sdk/demo/` is not a sample app. It is a small compositor session used to exercise WebGL2 and CPU fallback with a recorded mask. It does not load the live segmenter. Start it with `node sdk/demo/server.mjs` if you need that session.
