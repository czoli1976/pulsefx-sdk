import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadPropPack, parsePropPack, listProps, PACK_SCHEMA} from './prop-pack.mjs';

const json = JSON.parse(readFileSync(new URL('../public/props/packs/neon-abstract/props.json', import.meta.url), 'utf8'));
const URL_ = '/public/props/packs/neon-abstract/props.json';

test('loadPropPack: fetches props.json, base is its folder, 7 props with labels/licences, spec() gives fresh setProp options', async () => {
  const pack = await loadPropPack(URL_, {fetch: async url => { assert.equal(url, URL_); return {ok: true, json: async () => json}; }});
  assert.equal(pack.name, 'neon-abstract'); assert.equal(pack.base, '/public/props/packs/neon-abstract/');
  assert.equal(pack.props.length, 7); assert.deepEqual(pack.skipped, []);
  const flame = pack.props.find(p => p.id === 'flame');
  assert.equal(flame.render, 'flame'); assert.equal(flame.animated, true);
  const logo = pack.props.find(p => p.id === 'tract-logo');
  assert.match(logo.licenseFlag, /not CC0/i); assert.equal(logo.license, 'MIT OR Apache-2.0');
  const a = pack.spec('flame'); a.scale = 9;
  assert.notEqual(pack.spec('flame').scale, 9, 'spec() returns a copy');
  assert.throws(() => pack.spec('nope'), RangeError);
  assert.equal(PACK_SCHEMA, 'fx-props/1');
});

test('loadPropPack: HTTP errors and non-packs reject; a bad entry is skipped with its reason, not fatal', async () => {
  await assert.rejects(loadPropPack('/x/props.json', {fetch: async () => ({ok: false, status: 404})}), /HTTP 404/);
  assert.throws(() => parsePropPack({schema: 'other', props: []}, '/'), /not a prop pack/);
  const pack = parsePropPack({schema: PACK_SCHEMA, name: 't', props: [json.props[0], {id: 'bad', type: 'sticker', file: 'b.png', anchor: 'ear'}]}, '/t/');
  assert.equal(pack.props.length, 1); assert.equal(pack.skipped[0].id, 'bad'); assert.match(pack.skipped[0].reason, /anchor/);
});

test('listProps: built-ins first, then pack props tagged with the pack name (no spec internals)', () => {
  const pack = parsePropPack(json, '/p/');
  const all = listProps(pack);
  assert.equal(all.filter(p => p.source === 'builtin').length, 15);   // 5 + the clown batch's 3 + the angine batch's 7 assert.equal(all.filter(p => p.source === 'neon-abstract').length, 7);
  assert.equal(all.at(-1).id, 'tract-logo'); assert.equal(all.at(-1).spec, undefined);
  assert.equal(listProps().length, 15);
});
