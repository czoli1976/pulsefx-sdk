# PulseFX props and weather for an LLM

Read `sdk/pulsefx/LLM.md` first. Do not invent a prop id, anchor, or render name.

## Built-in props

These ids need no pack: `party-hat`, `star-glasses`, `moustache`, `crown`, `glasses`, `clown-face`, `clown-nose`, `clown-wig`, and the `angine-white-*` and `angine-black-*` ids. The full built-in list is `BUILTIN_PROPS` in `sdk/pulsefx-compositor/props.mjs`. Any other id is rejected unless it comes from a loaded pack.

```js
await fx.setProp('party-hat');
await fx.setProp('crown');
```

A prop starts the video session and loads `pulsefx_video_face.wasm`. Face tracking runs on Tract wasm.

## Prop packs

A prop pack is a folder with `props.json` (`schema` must be `fx-props/1`) and the files it names. The shipped pack is `/public/props/packs/neon-abstract/props.json`.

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

const pack = await loadPropPack('/public/props/packs/neon-abstract/props.json');
await fx.setProp(pack.spec('neon-grid-visor'));
```

`pack.spec(id)` is the object `setProp` expects. Copy it if you change `scale`; the next `spec()` call is a fresh copy.

More pack notes: `site/docs/prop-packs.html`.

## Weather

`fx.setWeather({cloud, season, density, preview})` draws a mood cloud and seasonal particles. It starts the video session when needed. It is not a prop and it is not a model.

- `season`: `off`, `snow`, `autumn-leaves`, `cherry-blossom`, `summer`, or `auto`.
- `preview`: `live`, `idle`, `rain`, or `rainbow`.
- `density`: 0 to 1.
- `cloud`: boolean.

Expression uses the face landmarker already running. Do not add a detector for it.
