# PulseFX for an LLM

Read this before writing a call site or a prop. Do not invent models, detectors, or prop ids.

## Call

```js
import {PulseFX} from '/pulsefx/index.mjs';

const stream = await navigator.mediaDevices.getUserMedia({video: true, audio: true});
const fx = await PulseFX.create(stream, {
  background: 'blur',
  audio: 'denoise',
  model: 'rvm',
});
preview.srcObject = fx.stream;
```

`fx.stream` has the processed tracks. The input stream is left as the caller passed it.

Defaults when a field is omitted: no background change, no denoise, no prop, video model `rvm` (used only once a video effect starts), cooperative matrices off. There is no voice gate in this release. Passing `vad` throws.

## Opt-in

`cooperative` stays off unless the caller sets it.

| flag | off | on |
| --- | --- | --- |
| `cooperative` | Normal GPU kernels. | Workgroup cooperative matrices. Needs WebGPU `subgroups` and `chromium-experimental-subgroup-matrix`, 32-lane subgroups, and an 8×8 matrix whose input and result type match (`f32` or `f16`). If the adapter lacks that, the call does not throw and the normal kernels run. `getStats().cooperative` is `{requested, supported, active}`. |

`subgroupMatrices: true` is the same flag as `cooperative: true`.

## Models are JSON

Do not add or remove a model at runtime. There is no `addModel`.

The shipped catalogues list every model in this release. That set is a showcase of the SDK and of Tract inference on WebGPU and wasm. An application can edit the JSON and keep only the models it uses.

- Video: `sdk/fx-inference/models.json`. `model` is an `id` or a family (`rvm`, `lp`, `mediapipe`). Exactly one entry has `"default": true` (`rvm`). `PulseFX.create` asks for `rvm` when `model` is omitted. Keep the `wasm` hashes.
- Audio suppression: `sdk/pulsefx-audio/models.json`, entries with `"type": "ns"`. `audio: 'denoise'` uses the entry with `"default": true` (`dfn3-48k`, DeepFilterNet3). `audio: {model: '<id>'}` must be one of those ids. `audio: false` does not load `pulsefx_audio.wasm`. There is no voice-activity entry in this release. Keep `wasmSha256`.

A video-only stream does not load `pulsefx_audio.wasm`. An audio-only stream does not load the video wasm. WebGPU is required only when a video effect starts (`PulseFX.support()` returns the reason, and `create` throws that string).

## How to create a prop

A prop is a folder with `props.json` (`schema` must be `fx-props/1`) and the files it names. Built-in ids (`party-hat`, `star-glasses`, `moustache`, `crown`, `glasses`, and the clown and angine ids) need no pack. Any other id is rejected.

```json
{
  "schema": "fx-props/1",
  "name": "example",
  "version": "1.0.0",
  "license": "CC0-1.0",
  "props": [
    {
      "id": "halo",
      "type": "sticker",
      "file": "halo.png",
      "anchor": "forehead",
      "offset": {"x": 0, "y": -0.4},
      "scale": 0.8,
      "label": "Halo"
    }
  ]
}
```

Rules the loader enforces:

- `type`: `sticker`, `mesh`, or `facepaint`.
- `anchor`: `forehead`, `eyes`, `nose`, `lip`, `chin`.
- `file` is relative to the pack folder. A mesh file is a `.glb`. A sticker file is an image.
- Sticker `offset` and `scale` are in face widths. Mesh `offset` is in canonical-face centimetres. `scale` is greater than 0 and at most 10.
- `render` omitted means `image`. `flame` is a sticker. `fur` is a mesh. Do not invent other render names.
- An entry that fails validation is listed on `pack.skipped` with `reason`. The rest of the pack still loads.

```js
import {loadPropPack} from '/pulsefx-compositor/prop-pack.mjs';

const pack = await loadPropPack('/props/example/props.json');
await fx.setProp(pack.spec('halo'));
```

`pack.spec(id)` is the object `setProp` expects. Copy it if you change `scale`; the next `spec()` call is a fresh copy.

## Weather

`fx.setWeather({cloud, season, density, preview})` draws a mood cloud and seasonal particles. It is not a prop and it is not a model. `season` is `off`, `snow`, `autumn-leaves`, `cherry-blossom`, `summer` or `auto` (the local month: June–August are summer). `preview` is `live`, `idle`, `rain` or `rainbow`. Expression uses the face landmarker already running. Do not add a detector for it.
