# models.json: the model manifest

`models.json` is the single, data-only source of truth for segmentation models. `models.mjs` builds PixelLab's `MODELS`
table from it (deep-equal to PixelLab's original, checked by `manifest.test.mjs`), so model rules stay in code and data stays here.

    {schema: 1, models: [{id, name, file, url, bytes, sha256?, source, inputMode, input, mean, std, precision, quality,
                          performance: {msPerFrame, measuredOn}, default?, features: {maskRefinement, holdUncertain, fp16, sharedDevice, scale}}]}

* `file` is unique and is the Cache API key (`<origin>/__fx-models/<file>`, cache `pixel-lab-models`).
* `url`: local entries are relative to this manifest (`../pulsefx-video/models/x.onnx`); hosted entries are full Hugging Face URLs.
* `sha256` (PixelLab's values) is verified after every download and on every cache hit; a mismatch logs an error, deletes the entry and refuses to load. The two MediaPipe entries have none in PixelLab, so they are not verified.
* `input`: `{width, height}` or `"camera"` (RVM follows the camera). `features` values: `on` / `off` / `optional` / `always` / `auto` / `unsupported`; the page hides controls for `unsupported` and takes defaults from `on`/`off`.
* `performance` is `null` until measured on named hardware (no estimates are stored).
* `default: true` marks the default model (RVM, as in PixelLab).

API: `listModels({width, height, shaderF16})` (static) and `fx.models()` return `{camera, recommended, models: [...]}` with `fits` and `recommended` per entry. To add a model, append an entry and run `node --test`.
