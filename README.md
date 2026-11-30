# FX-SDK Playground

Local checkout of the FX SDK and its sample/test page. Video background replacement and segmentation, head-locked props, and noise suppression, all running on Tract in the browser.

This tree is a slim copy of the handoff: code, docs, tests, the neon-abstract props pack, and our wasm builds. Model weights and large media are not committed. Mezon-NS weights must never be committed, shipped, or served.

The planned Cursor Origin repo is the private namespace `ckristian-zoli/fx-sdk-playground`.

## Run the test page

From the repo root:

```sh
bash scripts/reassemble-wasm.sh   # rebuilds pixel_lab_web_bg.wasm from 20 MiB parts
bash fetch-assets.sh              # downloads public weights and sample media (sha256 checked)
./run.sh 8735
```

Then open [http://localhost:8735/prototype/](http://localhost:8735/prototype/). The local docs draft is at [http://localhost:8735/site/](http://localhost:8735/site/). Pick another port if 8735 is busy.

`run.sh` starts `prototype/serve.py` with `FX_SDK_ROOT` pointed at `./sdk`. The server sends COOP/COEP/CORP on every response (so `SharedArrayBuffer` and `crossOriginIsolated` work) and refuses any path containing `mezon` or `weights/local-only/`.

Some models and clips are not on a public URL that matches the files in this tree. Those are listed under **Provide separately** in [ASSETS.md](ASSETS.md). Copy them into the paths given there if you need those options. The page still runs without them; the missing models are simply unavailable.

## What's in the tree

- `sdk/` — fx-core, fx-video, fx-compositor, fx-inference, fx-audio (not npm packages yet)
- `prototype/` — the FX-SDK Playground test page (HTML, JS, CSS, small still backgrounds, wasm)
- `site/` — local documentation draft
- `build/rust/fx-tract-wasm/` — Tract wasm crate sources (`BUILD.json` lives next to the built artefacts)
- `TRACT_IMPROVEMENTS.md`, `TELEMETRY_DESIGN.md`, `sdk/fx-video/PIXELLAB-CHANGES.md`, `HANDOFF.md`, `CHANGES-BATCH.md`, [ROADMAP.md](ROADMAP.md)

## Wasm builds

| File | Location | Notes |
| --- | --- | --- |
| `fx_tract_wasm.wasm` | `prototype/wasm/` | 18,025,050 bytes — fits as-is (under 20 MiB) |
| `fx_tract_pulse.wasm` | `prototype/wasm/` | 18,031,338 bytes — fits as-is |
| `fx_earshot.wasm` | `prototype/wasm/` | 111,911 bytes — Earshot v2 (approved exception) |
| `pixel_lab_web_bg.wasm` | `sdk/fx-video/pkg/` | 27,088,801 bytes — stored as `pixel_lab_web_bg.wasm.part.00` + `.part.01` (20 MiB chunks). Run `scripts/reassemble-wasm.sh` before the page can load PixelLab / tract-wgpu. |

## Tests

```sh
./test.sh
```

Unit tests run under Node (tested with Node 24; no npm install needed). Tests that need research references or ffmpeg skip themselves.

## Assets

See [ASSETS.md](ASSETS.md) and [FETCH.json](FETCH.json). Only URLs whose sha256 was verified with curl are listed as fetchable. `.gitignore` blocks Mezon paths, `*.onnx` weights, and large media so they cannot be committed by mistake.
