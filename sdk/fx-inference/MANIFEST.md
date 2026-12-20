# models.json: the model manifest

`models.json` is the single, data-only source of truth for segmentation models. `models.mjs` builds the segmenter's `MODELS`
table from it (deep-equal to the upstream table, checked by `manifest.test.mjs`), so model rules stay in code and data stays here.

    {schema: 1, models: [{id, name, file, url, bytes, sha256?, source, inputMode, input, mean, std, precision, quality,
                          performance: {msPerFrame, measuredOn}, default?, features: {maskRefinement, holdUncertain, fp16, sharedDevice, scale}}]}

* `file` is unique and is the Cache API key (`<origin>/__fx-models/<file>`, cache `pixel-lab-models`).
* `url`: every shipped model is a local Tract NNEF archive, relative to this manifest (`../pulsefx-video/models/x.nnef.tgz`). The ONNX file is the provenance `source`, not the file the page loads.
* `sha256` is verified after every download and on every cache hit; a mismatch logs an error, deletes the entry and refuses to load.
* `input`: `{width, height}` or `"camera"` (RVM follows the camera). `features` values: `on` / `off` / `optional` / `always` / `auto` / `unsupported`; the page hides controls for `unsupported` and takes defaults from `on`/`off`.
* `performance` is `null` until measured on named hardware (no estimates are stored).
* `default: true` marks the default model (RVM fp16).

API: `listModels({width, height, shaderF16})` (static) and `fx.models()` return `{camera, recommended, models: [...]}` with `fits` and `recommended` per entry. To add a model, append an entry and run `node --test`.

The shipped list is a showcase of the SDK and of Tract inference on WebGPU and wasm. An application can delete entries and keep only the models it uses. Leave exactly one `"default": true`, and keep the `wasm` hashes. `PulseFX.create` asks for `rvm` when `model` is omitted, so a catalogue without `rvm` needs an explicit `model` id. Keep `rvm-fp32` beside `rvm` when the `rvm` family stays, because that is the graph for an adapter with no `shader-f16`.
