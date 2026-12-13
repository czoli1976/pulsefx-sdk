# PulseFX SDK 1.0.0-rc.1 release checklist

Tag: `v1.0.0-rc.1`. Version string: `1.0.0-rc.1`. Stable `1.0.0` is not tagged.

Planned public repository: `https://github.com/czoli1976/pulsefx-sdk`.
Origin source repository (leave this name alone): `ckristian-zoli/fx-sdk-playground`.
Branch that holds the candidate: `release/pulsefx-1.0.0` (the branch name stays).

Nothing in this file creates a repository, tag, or release. The owner does that.

## What a fresh clone needs

1. The three runtime wasm files, checked against `SHA256SUMS`.
2. `./fetch-assets.sh`, which downloads ONNX weights and runs `scripts/convert-models.sh` (NNEF). That step needs rustc >= 1.91.
3. `./run.sh`, then http://localhost:8735/samples/playground/ .

Until the GitHub release exists, build the wasm instead of fetching it:

```sh
# rustc >= 1.91 (the rc.1 build used 1.100.1), wasm-opt 108, wasm-bindgen 0.2.130
./scripts/build-wasm.sh
node scripts/write-build-records.mjs   # build-wasm.sh already calls this
```

`scripts/fetch-release-wasm.sh` defaults to:

```
https://github.com/czoli1976/pulsefx-sdk/releases/download/v1.0.0-rc.1
```

Override with `PULSEFX_RELEASE_BASE` or pass another version as the first argument.

## Release assets

`release.yml` uploads these and marks the GitHub release as a prerelease when the tag contains `-rc`:

- `sdk/pulsefx-audio/pulsefx_audio.wasm`
- `sdk/pulsefx-video/pulsefx_video_face.wasm`
- `sdk/pulsefx-video/pkg/pulsefx_video_bg.wasm`
- `sdk/pulsefx-video/pkg/pulsefx_video.js`
- `SHA256SUMS` (the three wasm files only; comment lines are not downloaded)
- `pulsefx-sdk-source.tar.gz` (git archive of the tag, including committed weights)
- `samples/playground/weights/**/*.nnef.tgz` (produced by `fetch-assets.sh`, not committed)

`build/pulsefx-full/pulsefx_full.wasm` is built and its sha256 is stored in `sdk/pulsefx-video/pkg/BUILD.json`. It is **not** uploaded. The runtime does not load it. See the decision below.

Wasm bytes are not committed. After any Tract rebuild, rerun `node scripts/write-build-records.mjs`. That rewrites `SHA256SUMS`, both manifest hashes, and `pkg/BUILD.json` from the files on disk. It does not change Tract pins or pixel-lab sources.

## Steps the owner runs to publish v1.0.0-rc.1

Do this only after an explicit OK, and only on `github.com/czoli1976/pulsefx-sdk`.

1. Create the empty public repository `czoli1976/pulsefx-sdk` on GitHub. Do not push Mezon weights, `vonage_selfie_segmenter.tflite`, `woman_on_video_call.mp4`, or `wipe.webm`.
2. Push the release commit (the merge of this PR on `release/pulsefx-1.0.0`) to that repository's default branch. Do not force-push.
3. On a machine with rustc >= 1.91, wasm-opt 108, and wasm-bindgen 0.2.130, from a clean checkout of that commit:

   ```sh
   ./scripts/build-wasm.sh
   ./test.sh
   ```

   `build-wasm.sh` writes the checksums. Commit the updated `SHA256SUMS`, `sdk/fx-inference/models.json` wasm hashes, `sdk/pulsefx-audio/models.json` `wasmSha256`, and `sdk/pulsefx-video/pkg/BUILD.json` if they differ from the tree. Do not commit `*.wasm`.
4. Tag that commit, not an earlier one:

   ```sh
   git tag -a v1.0.0-rc.1 -m "PulseFX SDK 1.0.0-rc.1"
   git push origin v1.0.0-rc.1
   ```

   Pushing the tag runs `.github/workflows/release.yml` on GitHub Actions. The workflow builds the wasm again, runs `./test.sh`, and uploads the asset list above as a **prerelease**. Origin does not run this workflow.
5. Confirm `./scripts/fetch-release-wasm.sh` against the new release URL succeeds and `sha256sum -c` passes.

## npm (future, not part of this candidate)

Packages are prepared and `"private": true`, so `npm publish` is refused:

- `pulsefx` (`sdk/pulsefx`)
- `pulsefx-core`
- `pulsefx-audio`
- `pulsefx-video`
- `pulsefx-compositor`
- `fx-inference` (directory name stays `fx-inference`; renaming it to `pulsefx-inference` is not trivial because relative imports use that path, including `createVideoEffects`)

When the owner wants them on npm, for the RC only:

1. Remove `"private": true` from each package.
2. From each package directory: `npm publish --tag next --access public`.
3. Do not use the `latest` dist-tag for 1.0.0-rc.1.

Do not publish from this branch.

## CI host

`.github/workflows/test.yml` and `release.yml` are GitHub Actions. They belong on `github.com/czoli1976/pulsefx-sdk` once that repository exists. The Origin repository `ckristian-zoli/fx-sdk-playground` does not run them. This checklist does not register a workflow on either host.

`test.yml` runs `./test.sh` with no wasm build. The two FFT Istft tests skip when `pulsefx_video_face.wasm` is absent, so a clean checkout can pass.

## Owner decision still open

Should `pulsefx_full.wasm` be a `v1.0.0-rc.1` release asset?

It is produced by `scripts/build-wasm.sh` (segmenter and the audio ABI in one module). The page loads the three separate modules, not this one. `SHA256SUMS` omits it so `fetch-release-wasm.sh` does not ask for a file the release does not upload. Its size and sha256 are in `pkg/BUILD.json` after a build. Adding it means uploading it from `release.yml` and adding a non-comment line to `SHA256SUMS` inside `scripts/write-build-records.mjs`.

## Release notes for v1.0.0-rc.1

PulseFX SDK 1.0.0-rc.1 is a source release candidate. It is not stable 1.0.0.

Tract is the only inference runtime. The code licence is Apache-2.0.

Video: person segmentation and matting. The default model is RVM fp16 (`rvm`). `rvm-fp32` stays available. Refine starts off. Hold is unsupported for RVM. Background blur, colour, still image or looping video, head-locked props, and a logo overlay are included.

Audio: noise suppression. The default is DeepFilterNet3 at 48 kHz (`dfn3-48k`). FastEnhancer Tiny and Base, GTCRN, DTLN, DPDFNet, and UL-UNAS stay selectable. The voice gate is not selectable. Light models use execution `auto`. Heavy models use `worker`.

Three wasm modules ship as release assets: `pulsefx_audio.wasm`, `pulsefx_video_face.wasm`, and `pulsefx_video_bg.wasm`. A combined `pulsefx_full.wasm` is built and recorded, and is not a release asset unless the owner adds it.

Model weights ship, including FastEnhancer, UL-UNAS, DPDFNet, and the Silero VAD file. The Silero file is unused by this API. RVM weights are GPL-3.0; the licence text is next to the weight. Mezon-NS weights, the Vonage selfie segmenter, and the private call clips are not included.

npm publish is not part of this candidate.

## Browsers

Chrome, Firefox, and Safari are the supported browsers. Results for this candidate are in `sdk/COMPATIBILITY.md`. Safari was not run here (no Safari on Linux). A manual checklist is in that file.
