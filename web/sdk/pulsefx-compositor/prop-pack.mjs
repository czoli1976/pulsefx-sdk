// Prop packs (props.json, schema fx-props/1, e.g. public/props/packs/neon-abstract/): load one and turn its entries into
// setProp options. New fx-sdk file (face props batch, 29 Nov 2026), not PixelLab code. Pure apart from the injected fetch.
//   const pack = await loadPropPack('/public/props/packs/neon-abstract/props.json');
//   await fx.setProp(pack.spec('flame'));                 // or {...pack.spec('flame'), scale: 0.7}
//   listProps(pack) -> [{id, label, type, source: 'builtin' | pack name, render, animated, audioReactive (has an audioReactive block), license, licenseFlag, thumbnail}]
// Entries are checked with the same normaliseProp setProp runs; an entry that fails is listed in `skipped` with the reason
// instead of failing the whole pack. Asset sha256 values in props.json are carried through (`sha256`) but not re-checked here
// (the pack's validate.mjs checks them offline).
import {packPropSpec, BUILTIN_PROPS} from './props.mjs';

export const PACK_SCHEMA = 'fx-props/1';

/** Parsed props.json object + its folder URL (ending in '/') -> pack. Pure. */
export function parsePropPack(json, base) {
  if (!json || json.schema !== PACK_SCHEMA || !Array.isArray(json.props)) throw new TypeError(`not a prop pack (schema ${json?.schema ?? 'missing'}, expected ${PACK_SCHEMA})`);
  const props = [], skipped = [];
  for (const e of json.props) {
    try {
      const spec = packPropSpec(e, base);
      props.push(Object.freeze({id: e.id, label: e.label ?? e.id, type: e.type, anchor: e.anchor, render: spec.render ?? 'image', animated: Boolean(spec.animation), audioReactive: Boolean(spec.audioReactive),
        license: e.license ?? json.license ?? null, licenseFlag: e.licenseFlag ?? null, thumbnail: e.thumbnail ? `${base}${e.thumbnail}` : null,
        sha256: spec.animation ? e.animation.sheetSha256 ?? null : e.sha256 ?? null, description: e.description ?? '', spec: Object.freeze(spec)}));
    } catch (error) { skipped.push({id: e?.id ?? null, reason: error.message}); }
  }
  const byId = new Map(props.map(p => [p.id, p]));
  return Object.freeze({name: json.name, version: json.version ?? null, license: json.license ?? null, base, props: Object.freeze(props), skipped: Object.freeze(skipped),
    /** setProp options for one entry (a fresh copy, safe to modify). */
    spec(id) { const p = byId.get(id); if (!p) throw new RangeError(`prop pack ${json.name}: no prop "${id}"`); return structuredClone(p.spec); },
    has: id => byId.has(id)});
}

/** Fetch and parse a props.json. `url` may be relative to the page. */
export async function loadPropPack(url, {fetch: get = globalThis.fetch} = {}) {
  const response = await get(url);
  if (!response.ok) throw new Error(`prop pack ${url}: HTTP ${response.status}`);
  const href = String(url);
  const base = href.slice(0, href.lastIndexOf('/') + 1);
  return parsePropPack(await response.json(), base);
}

/** Built-in props plus the props of any loaded packs, for a picker. */
export function listProps(...packs) {
  const builtins = Object.entries(BUILTIN_PROPS).map(([id, p]) => ({id, label: p.label, type: p.type, anchor: p.anchor, source: 'builtin', render: 'image', animated: false, audioReactive: false, license: null, licenseFlag: null, thumbnail: null}));
  return [...builtins, ...packs.flatMap(pack => pack.props.map(({spec, description, sha256, ...p}) => ({...p, source: pack.name})))];
}
