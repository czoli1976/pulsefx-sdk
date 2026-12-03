// Validate this prop pack against the SDK's own code: node validate.mjs (from this folder, inside sdk/public/props/packs/<pack>/).
// Checks: schema, unique ids, files exist, sha256 matches, PNG <= 1024 px with alpha, every glb parses with pulsefx-compositor/glb.mjs,
// every entry passes props.mjs normaliseProp (the same check setProp runs), animation frames/sheet consistent,
// palm blocks well-formed (palm/palm-anchor.mjs accepts them), shader files hashed, non-CC0 entries flagged with a NOTICE.
import {readFileSync, existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
const here = new URL('./', import.meta.url);
const sdk = new URL('../../../../', here);
const {parseGlb} = await import(new URL('pulsefx-compositor/glb.mjs', sdk));
const {normaliseProp, packPropSpec, MAX_STICKER_SIDE, MAX_PROPS} = await import(new URL('pulsefx-compositor/props.mjs', sdk));
const {palmFrame, palmPlacement} = await import(new URL('palm/palm-anchor.mjs', here));
const fixture = JSON.parse(readFileSync(new URL('palm/fixtures/open-palm-224.json', here), 'utf8'));
const fixtureFrame = palmFrame(fixture.landmarks ?? fixture.landmarks224 ?? fixture, 3);
const man = JSON.parse(readFileSync(new URL('props.json', here), 'utf8'));
const fails = [], ok = m => console.log('ok  ', m), bad = m => { fails.push(m); console.log('FAIL', m); };
const file = f => readFileSync(new URL(f, here));
const png = buf => ({w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), colourType: buf[25]});
man.schema === 'fx-props/1' ? ok('schema fx-props/1') : bad(`schema ${man.schema}`);
const ids = man.props.map(p => p.id); new Set(ids).size === ids.length ? ok(`${ids.length} unique ids`) : bad('duplicate ids');
existsSync(new URL('LICENSE', here)) ? ok('LICENSE present') : bad('LICENSE missing');
man.props.length <= MAX_PROPS ? ok(`${man.props.length} props (all can be active at once: MAX_PROPS ${MAX_PROPS})`) : bad('too many props');
for (const p of man.props) {
  const tag = p.id.padEnd(16);
  if (!existsSync(new URL(p.file, here))) { bad(`${tag} missing ${p.file}`); continue; }
  const buf = file(p.file);
  createHash('sha256').update(buf).digest('hex') === p.sha256 ? ok(`${tag} sha256`) : bad(`${tag} sha256 mismatch`);
  try { normaliseProp({id: p.id, type: p.type, anchor: p.anchor, offset: p.offset, scale: p.scale, ...(p.tilt !== undefined ? {tilt: p.tilt} : {})}); ok(`${tag} normaliseProp`); } catch (e) { bad(`${tag} normaliseProp: ${e.message}`); }
  if (packPropSpec) { try { const sp = packPropSpec(p, ''); ok(`${tag} packPropSpec (what loadPropPack gives setProp): ${sp.render ?? 'image'}${sp.animation ? `, sheet ${sp.animation.cols}x${sp.animation.rows}` : ''}`); } catch (e) { bad(`${tag} packPropSpec: ${e.message}`); } }
  if (p.audioReactive) { try { const sp = packPropSpec(p, ''); const o = normaliseProp({...sp, audioReactive: {...sp.audioReactive, enabled: true}}); ok(`${tag} audioReactive (v1.3.0): sensitivity ${o.audioReactive.sensitivity}, attack ${o.audioReactive.attackMs} ms, release ${o.audioReactive.releaseMs} ms, default ${p.audioReactive.enabled ? 'on' : 'off'}`); } catch (e) { bad(`${tag} audioReactive: ${e.message}`); } }
  if (p.type === 'sticker') {
    const {w, h, colourType} = png(buf);
    Math.max(w, h) <= MAX_STICKER_SIDE && colourType === 6 ? ok(`${tag} PNG ${w}x${h} RGBA`) : bad(`${tag} PNG ${w}x${h} colourType ${colourType}`);
  } else {
    try { const g = parseGlb(new Uint8Array(buf).buffer); ok(`${tag} glb parsed: ${g.parts.length} parts, ${g.parts.reduce((s, q) => s + q.indices.length / 3, 0)} triangles`); } catch (e) { bad(`${tag} glb: ${e.message}`); }
  }
  if (p.thumbnail && !existsSync(new URL(p.thumbnail, here))) bad(`${tag} thumbnail missing`);
  if (p.animation) {
    const a = p.animation, sheet = file(a.sheet), s = png(sheet);
    createHash('sha256').update(sheet).digest('hex') === a.sheetSha256 ? ok(`${tag} sheet sha256`) : bad(`${tag} sheet sha256`);
    s.w === a.cols * a.frameSize.w && s.h === a.rows * a.frameSize.h && a.frames <= a.cols * a.rows && Math.max(s.w, s.h) <= MAX_STICKER_SIDE ? ok(`${tag} sheet ${s.w}x${s.h} = ${a.cols}x${a.rows} of ${a.frameSize.w}x${a.frameSize.h}`) : bad(`${tag} sheet geometry`);
    let n = 0; for (let i = 0; i < a.frames; i++) { const f = `stickers/${p.id}/frame-${String(i).padStart(3, '0')}.png`; if (existsSync(new URL(f, here))) { const q = png(file(f)); if (q.w === a.frameFileSize.w && q.h === a.frameFileSize.h) n++; } }
    n === a.frames ? ok(`${tag} ${n} frame files ${a.frameFileSize.w}x${a.frameFileSize.h}`) : bad(`${tag} only ${n}/${a.frames} frame files`);
    existsSync(new URL(`stickers/${p.id}/frame-${String(a.frames).padStart(3, '0')}.png`, here)) ? bad(`${tag} stale frame ${a.frames} present`) : ok(`${tag} no stale frames`);
  }
  if (p.palm) {
    const q = p.palm, num = v => typeof v === 'number' && Number.isFinite(v);
    q.anchor === 'palm' && num(q.offset?.x) && num(q.offset?.y) && num(q.scale) && q.scale > 0 && ['screen', 'hand'].includes(q.orient) && q.show === 'open-hand'
      ? ok(`${tag} palm block (offset ${q.offset.x},${q.offset.y} scale ${q.scale})`) : bad(`${tag} palm block malformed`);
    try { const r = palmPlacement({offset: q.offset, scale: q.scale, orient: q.orient, baseAt: q.baseAt ?? 0.94}, fixtureFrame, 0.75); num(r.cx) && num(r.cy) && r.halfH > 0 ? ok(`${tag} palmPlacement on fixture`) : bad(`${tag} palmPlacement NaN`); } catch (e) { bad(`${tag} palmPlacement: ${e.message}`); }
    Array.isArray(p.fallback) && p.fallback.some(f => f.anchor && f.anchor !== 'palm') ? ok(`${tag} face fallback declared`) : bad(`${tag} palm prop without a face fallback`);
  }
  if (p.render !== undefined) {
    ['shader', 'sheet'].includes(p.render) ? ok(`${tag} render ${p.render}`) : bad(`${tag} render ${p.render}`);
    if (p.render === 'shader') {
      const s = p.shader ?? {};
      for (const [f, h] of [[s.wgsl, s.wgslSha256], [s.pass, s.passSha256]]) existsSync(new URL(f ?? 'x', here)) && createHash('sha256').update(file(f)).digest('hex') === h ? ok(`${tag} ${f} sha256`) : bad(`${tag} shader file ${f} missing or hash mismatch`);
      p.animation && p.fallback?.some(f => f.render === 'sheet') ? ok(`${tag} sheet fallback`) : bad(`${tag} shader prop without sheet fallback`);
      Array.isArray(p.layers) && ['core', 'mid', 'outer'].every(n => p.layers.some(l => l.name === n)) ? ok(`${tag} layers core/mid/outer`) : bad(`${tag} layers`);
      p.intensityFrom === undefined || ['audio-level', 'constant'].includes(p.intensityFrom) ? ok(`${tag} intensityFrom ${p.intensityFrom}`) : bad(`${tag} intensityFrom`);
    }
  }
  if (p.license !== 'CC0-1.0') {
    p.licenseFlag && existsSync(new URL(`stickers/${p.id}/NOTICE.md`, here)) ? ok(`${tag} non-CC0 licence (${p.license}) flagged + NOTICE`) : bad(`${tag} non-CC0 without licenseFlag/NOTICE`);
  }
}
console.log(fails.length ? `\n${fails.length} FAILED` : '\nall checks passed');
process.exitCode = fails.length ? 1 : 0;
