// PulseFX SDK test page: a thin consumer of the PulseFX handle (stream in / stream out). Camera capture, start/stop and capture-size
// negotiation stay page-side. The model list, per-model defaults and supported options come only from the SDK's models API
// (fx-inference/models.json); this file names no model and has no model rules.
// Keep ?stamp= in sync with index.html ?v= — Safari iOS caches module graphs aggressively.
import {PulseFX, createLogger, setLogLevel, getLogLevel, addLogSink, LOG_LEVELS, FrameRate, inspectorView, listModels, CAPTURES, buildInfo, versionLine, OVERLAY_DEFAULTS, OVERLAY_ANCHORS, PROP_PRESETS, PROP_ANCHOR_LANDMARKS, CLOWN_PARTS, ANGINE_SETS, loadPropPack} from '/pulsefx/index.mjs?stamp=20261222-surface';
import {setModelState} from './model-state.js';
import {pageLink, exposeTestHooks} from './page-bridge.mjs';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
// Test hooks stay on window only for a local server. The page itself uses pageLink.
const W = exposeTestHooks ? window : {};
W.__fx = {errors: [], frames: [], log: []};

// ---------- logger: the footer is a sink of the SDK logger ----------
const LEVELS = LOG_LEVELS.filter(l => l !== 'silent');
const rank = l => LEVELS.indexOf(l);
const urlLevel = params.get('log');
setLogLevel(LEVELS.includes(urlLevel) ? urlLevel : 'warn');
const log = createLogger('page');
let lines = 0, errorCount = 0;
function syncLogHeader() {
  const shown = [...$('logLines').children].filter(d => !d.hidden).length;
  $('logCount').textContent = `${shown} of ${lines} lines`;
  for (const b of $('logLevel').children) b.classList.toggle('on', b.dataset.v === getLogLevel());
  $('logTabLevel').textContent = getLogLevel().toUpperCase();
  $('logTabErr').hidden = errorCount === 0; $('logTabErrN').textContent = errorCount;
}
addLogSink(entry => {
  W.__fx.log.push(entry); if (W.__fx.log.length > 2000) W.__fx.log.shift();
  if (entry.level === 'error') { W.__fx.errors.push(entry.message); errorCount++; }
  const d = document.createElement('div');
  d.className = `l lg-${entry.level}`; d.dataset.level = entry.level;
  d.innerHTML = '<span class="t"></span><span class="lv"></span><span class="sc"></span><span class="m"></span>';
  d.children[0].textContent = new Date(entry.time).toLocaleTimeString();
  d.children[1].textContent = entry.level; d.children[2].textContent = `[${entry.scope}]`; d.children[3].textContent = entry.message;
  $('logLines').prepend(d); lines++;
  while ($('logLines').children.length > 500) { $('logLines').lastChild.remove(); lines--; }
  syncLogHeader();
});
addEventListener('error', e => log.error(`error: ${e.message}`));
addEventListener('unhandledrejection', e => log.error(`error: ${e.reason?.message || e.reason}`));
function setLevel(l) {
  setLogLevel(l);
  for (const d of $('logLines').children) d.hidden = rank(d.dataset.level) < rank(l);
  syncLogHeader();
}
$('logLevel').addEventListener('click', e => { const v = e.target.dataset?.v; if (v) setLevel(v); });
$('logClear').onclick = () => { $('logLines').replaceChildren(); lines = 0; errorCount = 0; syncLogHeader(); };
const LOG_KEY = 'fx.logOpen';
function setLogOpen(open) {
  $('app').classList.toggle('logopen', open);
  $('logTab').hidden = open;
  try { localStorage.setItem(LOG_KEY, open ? '1' : '0'); } catch {}
}
$('logHide').onclick = () => setLogOpen(false);
$('logTab').onclick = () => setLogOpen(true);
addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey || !(e.key === 'l' || e.key === 'L' || e.key === '`')) return;
  const t = e.target; if (t?.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(t?.tagName || '')) return;
  setLogOpen(!$('app').classList.contains('logopen')); e.preventDefault();
});
let storedOpen = null; try { storedOpen = localStorage.getItem(LOG_KEY); } catch {}
setLogOpen(urlLevel ? true : storedOpen === '1');
setLevel(getLogLevel());

buildInfo().then(b => { $('ver').textContent = versionLine(b).replace(/^PulseFX SDK /, ''); log.info(versionLine(b)); W.__fx.build = b; });
log.info(`crossOriginIsolated=${self.crossOriginIsolated}`);
const unsupported = PulseFX.support();
if (unsupported) log.error(unsupported);

const cam = $('cam');
let stream = null, session = null, fx = null, canvas = $('out');
let cameraTimes = [], outputTimes = [], latencies = [], compositeMs = [], gpuIntervals = [];
const camRate = new FrameRate(), outRate = new FrameRate();
let outputs = 0, maskCount = 0, camCb = null;

// ---------- model picker: built only from the SDK's models API ----------
let capId = params.get('capture') || '1280x720';
let shaderF16;
const f16Probe = navigator.gpu?.requestAdapter().then(a => { shaderF16 = a ? a.features.has('shader-f16') : undefined; W.__fx.shaderF16 = shaderF16; }).catch(() => {});
let catalogue = null;
const entryOf = id => catalogue?.models.find(m => m.id === id);
function showModels(w, h) {
  catalogue = fx?.models() || listModels({width: w, height: h, shaderF16});
  const fits = catalogue.models.filter(m => m.fits);
  const previous = $('model').value || params.get('model');
  $('model').replaceChildren(...fits.map(m => {
    const o = new Option(`${m.name} · ${m.downloadMB} MB${m.recommended ? ' · recommended' : ''}`, m.id);
    o.title = `${m.quality} · input ${m.input === 'camera' ? 'follows the camera' : `${m.input.width}×${m.input.height}`} · ${m.precision}`;
    return o;
  }));
  $('model').value = fits.some(m => m.id === previous) ? previous : catalogue.recommended;
  const hidden = catalogue.models.length - fits.length;
  $('modelHidden').textContent = hidden ? `${hidden} model${hidden > 1 ? 's' : ''} hidden: input shape does not fit ${w}×${h}.` : '';
  showModelOptions();
  markMissingModels();
}
const MISSING = ' — not included';
async function weightOk(url) {
  try { return (await fetch(url, {method: 'HEAD'})).ok; } catch { return false; }
}
function weightUrl(m) {
  const url = m.url || '';
  if (/^https?:/i.test(url)) return null;
  if (url.startsWith('models/')) return '/pulsefx-video/' + url;
  if (url.startsWith('/')) return url;
  return '/pulsefx-video/models/' + (m.file || '');
}
async function markMissingModels() {
  const sel = $('model');
  await Promise.all([...sel.options].map(async o => {
    const m = entryOf(o.value); const path = m && weightUrl(m);
    if (!path || await weightOk(path)) return;
    o.disabled = true;
    if (!o.textContent.includes('not in this preview')) o.textContent += MISSING;
    o.title = `${o.title ? o.title + ' · ' : ''}Weight file is not in this build.`;
  }));
  if (sel.selectedOptions[0]?.disabled) {
    const next = [...sel.options].find(o => !o.disabled);
    if (next) sel.value = next.value;
  }
  showModelOptions();
}
async function markMissingMedia() {
  const media = $('media');
  if (media) {
    for (const o of media.querySelectorAll('option[value^="vid:"]')) {
      if (!(await weightOk('/samples/playground/backgrounds/video/' + o.value.slice(4)))) {
        o.disabled = true;
        if (!o.textContent.includes('not in this preview')) o.textContent += MISSING;
      }
    }
  }
  for (const [value, src] of Object.entries(RECORDED).map(([id, r]) => [id, r.src])) {
    const o = [...($('source')?.options || [])].find(x => x.value === value);
    if (o && !(await weightOk(src))) {
      o.disabled = true;
      if (!o.textContent.includes('not in this preview')) o.textContent += MISSING;
    }
  }
  const face = {
    fast: ['/pulsefx-video/models/face/blaze_face_short_range.nnef.tgz', '/pulsefx-video/models/face/face_landmark_192.nnef.tgz'],
    accurate: ['/pulsefx-video/models/face/blaze_face_short_range.nnef.tgz', '/pulsefx-video/models/face/face_landmarks.nnef.tgz'],
  };
  const land = $('prModel');
  if (land) {
    for (const o of land.options) {
      const files = face[o.value] || [];
      if (files.length && !(await Promise.all(files.map(weightOk))).every(Boolean)) {
        o.disabled = true;
        if (!o.textContent.includes('not in this preview')) o.textContent += MISSING;
      }
    }
    if (land.selectedOptions[0]?.disabled) {
      const next = [...land.options].find(o => !o.disabled);
      if (next) land.value = next.value;
      else if ($('prNote')) $('prNote').textContent = 'Face models are not included, so head-locked props stay unavailable.';
    }
  }
}
let refineTouched = false;   // the page passes refine to the SDK only when the user changed it, so the manifest default applies otherwise
function showModelOptions() {
  const m = entryOf($('model').value); if (!m) return;
  const f = m.features;
  $('f16').closest('label').hidden = f.fp16 !== 'optional';
  $('shared').checked = f.sharedDevice === 'on';
  $('holdRow').hidden = f.holdUncertain === 'unsupported';
  $('refineRow').hidden = f.maskRefinement === 'unsupported';
  if (!refineTouched) $('refine').checked = f.maskRefinement === 'on';
  $('modelNote').textContent = `${m.quality}${f.fp16 === 'always' ? ' · runs in f16' : ''}. Models download once and are cached in the browser. Switchable while live: the new model loads beside the running one, on the same output track.`;
}
$('model').addEventListener('change', () => { showModelOptions(); if (running && fx) switchModel($('model').value); });

// ---------- model status pill + download bar ----------
function modelState(state, fraction) {
  setModelState($('mState'), state, fraction, $('dlBar'));
}
modelState('idle');

// Live switch: the SDK loads the new model in a second worker while the current one keeps producing frames into the
// same output track, then swaps. The latest pick wins (an earlier pending switch is cancelled).
async function switchModel(id) {
  const name = entryOf(id)?.name ?? id;
  $('model').classList.add('switching');
  log.info(`switching model → ${name} (session.setModel; the current model keeps running, output track unchanged)…`);
  try {
    await session.setModel(id);
    if (session.getStats().model !== id) return;
    maskCount = 0; outputs = 0; latencies.length = 0; compositeMs.length = 0; outputTimes = []; outRate.samples = []; gpuIntervals = [];
    W.__fx.fx = {...W.__fx.fx, model: session.getStats().model};
  } catch (error) {
    if (error.name === 'AbortError') return;   // a newer pick superseded this one
    if (session) { $('model').value = session.getStats().model || $('model').value; showModelOptions(); }   // the SDK logged the warning; the old model keeps running
  } finally {
    if (!session?.switching) { $('model').classList.remove('switching'); showModelOptions(); }
  }
}
const c0 = CAPTURES.find(c => c.id === capId) || CAPTURES[3];
f16Probe?.finally(() => showModels(c0.width, c0.height)); if (!f16Probe) showModels(c0.width, c0.height);

// ---------- sources: cameras, plus the fixture clip for tests ----------
async function listSources(activeDeviceId) {
  const sel = $('source'); const keep = activeDeviceId ? `cam:${activeDeviceId}` : sel.value; sel.innerHTML = '';
  let devices = [];
  try { devices = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput'); } catch {}
  devices.forEach((d, i) => sel.add(new Option(d.label || `Camera ${i + 1}`, `cam:${d.deviceId}`)));
  sel.add(new Option('Test clip (fx-sdk fixture, CC BY 4.0)', 'clip'));
  if ([...sel.options].some(o => o.value === keep)) sel.value = keep;
  markMissingMedia();
  return devices;
}

// ---------- camera start/stop + capture size: page-side ----------
// Recorded sources played in place of the camera: value -> file and label (the Test clip is for automated tests).
const RECORDED = {clip: {src: '/public/fixtures/clip.mp4', label: 'test clip (fixed size)', name: 'test clip'}};
let gen = 0, running = false, starting = false;
W.__fx.running = () => running;
W.__fx.live = () => (fx ? {track: fx.stream.getVideoTracks()[0], modelId: fx.modelId, switching: fx.switching, info: fx.info, stats: fx.getStats().video} : null);   // test hook (read-only)
pageLink.videoLive = () => (fx ? {stats: fx.getStats().video} : null);
W.__fx.fxHandle = () => fx;   // test hook
const LOCKED = ['f16', 'shared', 'coop', 'source'];   // the model picker stays live: fx.setModel switches without a restart
function setLoadControlsDisabled(off) {
  for (const b of $('resChips').children) b.disabled = off;
  for (const id of LOCKED) $(id).disabled = off;
  $('resHint').textContent = off ? 'Stop the camera to change the capture size, then Start. The model switches live.' : 'Applied on the next Start.';
}
function newCanvas() {
  const fresh = document.createElement('canvas'); fresh.id = 'out';
  fresh.width = Number(canvas.dataset.w) || 1280; fresh.height = Number(canvas.dataset.h) || 720;
  canvas.replaceWith(fresh); canvas = fresh; return fresh;
}
function stop(message = 'Stopped.') {
  gen++; running = false; starting = false;
  if (camCb !== null) { cam.cancelVideoFrameCallback(camCb); camCb = null; }
  session?.destroy(); session = null; fx = null;
  stream?.getTracks().forEach(t => t.stop()); stream = null;
  cam.pause(); cam.srcObject = null;
  if (cam.getAttribute('src')) { cam.removeAttribute('src'); cam.load(); }
  $('bypass').srcObject = null;
  $('bypass').style.display = 'none';
  canvas.style.display = '';
  cameraTimes = []; outputTimes = []; latencies = []; compositeMs = []; gpuIntervals = []; camRate.samples = []; outRate.samples = [];
  $('captureChip').textContent = ''; $('negotiated').textContent = 'Negotiated —';
  $('liveBadge').classList.add('off'); $('liveBadge').textContent = 'STOPPED';
  $('startStop').textContent = 'Start camera'; $('startStop').classList.remove('on'); $('startStop').disabled = false;
  modelState('idle');
  setLoadControlsDisabled(false); newCanvas();
  log.info(message);
}

// ---------- background: Blur (Low / High / Custom), Solid colour, Media (images + videos) ----------
const bgVideo = $('bgVideo');
function background() {
  const mode = $('bgChips').querySelector('.on')?.dataset.v || 'blur';
  const blur = $('blurPresets').querySelector('.on')?.dataset.v || 'high';
  const media = $('media').value;
  if (mode === 'media') return media.startsWith('vid:') ? {mode: 'video', file: media.slice(4)} : {mode: 'image', image: media.slice(4)};
  return {mode, blur, strength: Number($('blurStrength').value), colour: $('colour').value};
}
async function applyBackground() {
  const b = background();
  const chip = b.mode === 'image' || b.mode === 'video' ? 'media' : b.mode;
  for (const x of $('bgChips').children) x.classList.toggle('on', x.dataset.v === chip);
  $('blurBox').classList.toggle('hide', b.mode !== 'blur'); $('colorBox').classList.toggle('hide', b.mode !== 'colour');
  $('mediaBox').classList.toggle('hide', chip !== 'media'); $('harmRow').classList.toggle('hide', b.mode === 'blur');
  $('strengthRow').hidden = !(b.mode === 'blur' && b.blur === 'custom'); $('strengthVal').textContent = $('blurStrength').value;
  if (b.mode !== 'video') bgVideo.pause();
  if (!session) return;
  if (b.mode === 'image') {
    const bitmap = await createImageBitmap(await (await fetch(`/samples/playground/backgrounds/${b.image}.jpg`)).blob());
    await session.setBackground({image: bitmap}); bitmap.close();
  } else if (b.mode === 'video') {
    const src = `/samples/playground/backgrounds/video/${b.file}`;
    if (!bgVideo.src.endsWith(src)) {
      bgVideo.src = src;
      await new Promise((res, rej) => { bgVideo.addEventListener('loadeddata', res, {once: true}); bgVideo.addEventListener('error', () => rej(new Error(`${b.file} did not load`)), {once: true}); });
    }
    await bgVideo.play();
    await session.setBackground({video: bgVideo});
  } else if (b.mode === 'blur') await session.setBackground({blur: b.blur === 'custom' ? {strength: b.strength} : b.blur});
  else if (b.mode === 'colour') await session.setBackground({colour: b.colour});
  else await session.setBackground(b.mode === 'none' ? 'none' : {blur: b.blur, strength: b.strength, colour: b.colour});
  W.__fx.background = b;
}
const guard = p => p.catch(e => log.error(`error: ${e.message}`));
$('bgChips').addEventListener('click', e => { const v = e.target.dataset?.v; if (!v || e.target.disabled) return; for (const x of $('bgChips').children) x.classList.toggle('on', x === e.target); log.debug(`background → ${v}`); guard(applyBackground()); });
$('blurPresets').addEventListener('click', e => { const v = e.target.dataset?.v; if (!v) return; for (const x of $('blurPresets').children) x.classList.toggle('on', x === e.target); log.debug(`blur → ${v}`); guard(applyBackground()); });
$('blurStrength').addEventListener('input', () => guard(applyBackground()));
$('colour').addEventListener('input', () => guard(applyBackground()));
$('media').addEventListener('change', () => { log.debug(`media → ${$('media').value}`); guard(applyBackground()); });
$('harmonize').addEventListener('change', () => fx && guard(fx.setHarmonize($('harmonize').checked)));
$('refine').addEventListener('change', () => { refineTouched = true; fx?.setOptions({refine: $('refine').checked}); });
$('hold').addEventListener('change', () => fx && guard(fx.setHold($('hold').checked)));
$('motion').addEventListener('change', () => fx?.setOptions({motion: $('motion').checked}));
function showLivePicture() {
  const effectsOff = !$('effects').checked;
  // A model switch keeps the previous processed picture. Raw camera is only for the first load.
  const switching = Boolean(fx?.switching);
  const waiting = Boolean(fx) && fx.status !== 'ready' && !switching;
  const raw = effectsOff || waiting || (!fx && Boolean($('bypass').srcObject));
  canvas.style.display = raw ? 'none' : '';
  $('bypass').style.display = raw ? '' : 'none';
}
$('effects').addEventListener('change', () => {
  const off = !$('effects').checked;
  showLivePicture();
  log.info(`effects ${off ? 'off (page shows the raw track)' : 'on'}`);
});

// ---------- view picker above the tiles ----------
const view = () => $('viewSeg').querySelector('.on')?.dataset.v || 'composited';
function applyView() {
  const v = view();
  $('stage').classList.toggle('split', v === 'split');
  fx?.setOptions({view: v === 'mask' ? 'mask' : 'composited'});
}
$('viewSeg').addEventListener('click', e => { const v = e.target.dataset?.v; if (!v) return; for (const b of $('viewSeg').children) b.classList.toggle('on', b === e.target); applyView(); });
if (params.get('layout') === 'split') $('viewSeg').querySelector('[data-v=split]').click();

// ---------- logo overlay ----------
let placeholderLogo = null;
async function logoSource() {
  if ($('ovLogo').value === 'sonos') return {url: '/samples/playground/backgrounds/sonos.jpg'};
  if (!placeholderLogo) {   // generated here: a PNG-like logo with real transparency, no asset file needed
    const c = new OffscreenCanvas(320, 120), g = c.getContext('2d');
    g.fillStyle = 'rgba(12,35,102,0.78)'; g.beginPath(); g.roundRect(4, 4, 312, 112, 22); g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.9)'; g.lineWidth = 5; g.beginPath(); g.arc(62, 60, 30, 0, Math.PI * 2); g.stroke();
    g.fillStyle = '#fff'; g.font = '700 46px system-ui, sans-serif'; g.textBaseline = 'middle'; g.fillText('PulseFX', 110, 52);
    g.font = '500 20px system-ui, sans-serif'; g.fillStyle = 'rgba(255,255,255,0.75)'; g.fillText('placeholder logo', 112, 90);
    placeholderLogo = await createImageBitmap(c);
  }
  return {bitmap: placeholderLogo};
}
const overlayOpts = () => ({
  anchor: $('ovAnchor').value, blend: $('ovBlend').querySelector('.on')?.dataset.v || 'alpha',
  size: {heightPx: Number($('ovSize').value)}, opacity: Number($('ovOpacity').value) / 100, offset: OVERLAY_DEFAULTS.offset,
});
let overlayLoaded = null;
async function applyOverlay({reload = false} = {}) {
  $('ovSizeVal').textContent = `${$('ovSize').value} px`; $('ovOpacityVal').textContent = `${$('ovOpacity').value}%`;
  $('ovBody').classList.toggle('disabled', !$('ovOn').checked);
  if (!fx) return;
  const on = $('ovOn').checked;
  if (!on) { if (overlayLoaded) await fx.setPassEnabled('overlay', false); return; }
  const want = $('ovLogo').value;
  if (overlayLoaded !== want || reload) { await fx.setOverlay({...(await logoSource()), ...overlayOpts(), enabled: true}); overlayLoaded = want; }
  else await fx.setOverlay({...overlayOpts(), enabled: true});
}
for (const id of ['ovOn', 'ovLogo', 'ovAnchor', 'ovSize', 'ovOpacity']) $(id).addEventListener(id === 'ovSize' || id === 'ovOpacity' ? 'input' : 'change', () => guard(applyOverlay()));
$('ovBlend').addEventListener('click', e => { const v = e.target.dataset?.v; if (!v) return; for (const b of $('ovBlend').children) b.classList.toggle('on', b === e.target); guard(applyOverlay()); });
$('ovAnchor').replaceChildren(...OVERLAY_ANCHORS.map(a => new Option(a, a)));
$('ovAnchor').value = OVERLAY_DEFAULTS.anchor; $('ovSize').value = OVERLAY_DEFAULTS.size.heightPx; $('ovOpacity').value = OVERLAY_DEFAULTS.opacity * 100;
applyOverlay();

// ---------- head-locked props ----------
// The SDK runs face tracking (tract wasm CPU worker) and draws the prop; the page only picks one and its scale / offset.
let propLoaded = null;
// Face props batch: the neon-abstract pack (props.json) fills a picker group; its entries go to setProp as the pack describes them.
const PACK_URL = '/public/props/packs/neon-abstract/props.json';
const PACK_PROPS = {};   // id -> setProp options from the pack (pack ids are prefixed 'pack:' in the picker)
const packReady = loadPropPack(PACK_URL).then(pack => {
  const g = $('prPackGroup'); g.label = `NEON-ABSTRACT PACK v${pack.version} (${pack.props.length} props)`;
  for (const p of pack.props) {
    PACK_PROPS[`pack:${p.id}`] = pack.spec(p.id);
    const kind = p.render === 'flame' ? 'WGSL shader, sheet fallback' : p.type === 'mesh' ? '3D' : p.animated ? 'animated sheet' : '2D';
    g.append(new Option(`${p.label.replace(/ \((palm, animated|glowing, palm)\)/, '')} (${kind})${p.licenseFlag ? ' ⚠ trademark, internal demo' : ''}`, `pack:${p.id}`));
  }
  $('prPackNote').textContent = `Pack: ${PACK_URL} v${pack.version}, loaded with loadPropPack(): ${pack.props.length} props${pack.skipped.length ? `, ${pack.skipped.length} skipped (${pack.skipped.map(x => `${x.id}: ${x.reason}`).join('; ')})` : ''}. ⚠ tract-logo is the official Tract logo (MIT OR Apache-2.0 artwork, Sonos trademark): internal demos only.`;
  if (PACK_PROPS[`pack:${params.get('props')}`]) { $('prOn').checked = true; $('prPick').value = `pack:${params.get('props')}`; applyProps(); }
  return pack;
}).catch(error => { $('prPackGroup').label = 'NEON-ABSTRACT PACK (not loaded)'; $('prPackNote').textContent = `Pack not loaded: ${error.message}`; });
// Clown batch: 'clown' in the picker is three built-in props (CLOWN_PARTS: makeup = face paint, nose, hair = wig), each
// switched by its row; Scale applies to the nose and the wig, Offset moves the wig, Behind the person applies to 3D props.
const CLOWN = {type: 'mesh', label: 'Clown'};
const presetOf = id => (id === 'clown' || ANGINE_SETS[id] ? CLOWN : PROP_PRESETS[id] ?? PACK_PROPS[id]);
// Angine batch: 'angine-white' / 'angine-black' are lists of built-in props (ANGINE_SETS) switched on together. Scale applies to
// every 3D part, Offset moves the parts on the forehead anchor (hat, braids, hood, black nose); Behind the person applies only
// to parts built 'behind' (none at present: the hat sits above the head ellipse, braids and hood hang over the shoulders).
const angineSpecs = set => {
  const k = Number($('prScale').value) / 100, dy = Number($('prOffY').value);
  return ANGINE_SETS[set].map(id => {
    const p = PROP_PRESETS[id], off = p.offset ?? {x: 0, y: 0, z: 0};
    if (p.type === 'facepaint') return {id, enabled: true, blend: paintBlend()};
    const fh = p.anchor === 'forehead';
    return {id, scale: +(p.scale * k).toFixed(3), offset: fh ? {x: off.x * k, y: off.y * k + dy / 10, z: (off.z ?? 0) * k} : off, enabled: true,
      ...(p.occludeByMask === 'behind' ? behindOpt('mesh') : {})};
  });
};
const behindOpt = type => (type === 'mesh' ? {occludeByMask: $('prBehind').checked ? 'behind' : 'none'} : {});
const paintBlend = () => $('prPaintBlend').querySelector('.on')?.dataset.v || 'alpha';
const facePaintPick = () => $('prPick').value === 'clown' || $('prPick').value === 'angine-white';
// ?wigShells=N (2..48): fur shells for the clown wig (fewer = cheaper on the GPU, sparser hair); default from props.mjs FUR_DEFAULTS.
const WIG_SHELLS = (n => (Number.isInteger(n) && n >= 2 && n <= 48 ? n : null))(Number(new URLSearchParams(location.search).get('wigShells')));
const clownSpecs = () => {
  const k = Number($('prScale').value) / 100, dy = Number($('prOffY').value), on = {makeup: $('clMakeup').checked, nose: $('clNose').checked, hair: $('clHair').checked};
  return Object.entries(CLOWN_PARTS).map(([part, id]) => {
    const p = PROP_PRESETS[id], off = p.offset ?? {x: 0, y: 0, z: 0};
    if (p.type === 'facepaint') return {id, enabled: on[part], blend: paintBlend()};
    return {id, scale: +(p.scale * k).toFixed(3), offset: part === 'hair' ? {...off, y: off.y + dy / 10} : off, enabled: on[part], ...(part === 'hair' ? {...behindOpt('mesh'), ...(WIG_SHELLS ? {fur: {shells: WIG_SHELLS}} : {}), sway: $('clSway').checked ? {enabled: true} : null} : {})};
  });
};
const propOpts = id => {
  if (PACK_PROPS[id]) {
    const spec = PACK_PROPS[id], k = Number($('prScale').value) / 100, dy = Number($('prOffY').value), off = spec.offset ?? {x: 0, y: 0, z: 0};
    const audio = spec.render === 'flame' ? {audioReactive: {...(spec.audioReactive ?? {}), enabled: $('prAudio').checked, sensitivity: Number($('prSens').value) / 100}} : {};
    return {...spec, id, scale: +(spec.scale * k).toFixed(3), offset: {...off, y: off.y + (spec.type === 'mesh' ? dy / 10 : -dy / 100)}, enabled: true, ...audio, ...behindOpt(spec.type)};
  }
  const preset = PROP_PRESETS[id], k = Number($('prScale').value) / 100, dy = Number($('prOffY').value);
  const off = preset.offset ?? {x: 0, y: 0, z: 0};
  return {id, scale: +(preset.scale * k).toFixed(3), offset: {...off, y: off.y + (preset.type === 'mesh' ? dy / 10 : -dy / 100)}, enabled: true, ...behindOpt(preset.type)};   // slider + = up for both (canonical y is up, sticker y is down)
};
async function applyProps() {
  $('prScaleVal').textContent = `${$('prScale').value}%`;
  const dy = Number($('prOffY').value), mesh = presetOf($('prPick').value)?.type === 'mesh';
  $('prOffYVal').textContent = mesh ? `${(dy / 10).toFixed(1)} cm` : `${(dy / 100).toFixed(2)} fw`;
  $('prBody').classList.toggle('disabled', !$('prOn').checked);
  $('clownBox').classList.toggle('disabled', $('prPick').value !== 'clown');
  $('prPaintBlendRow').classList.toggle('disabled', !facePaintPick());
  $('prBehindRow').classList.toggle('disabled', !mesh);
  if (!fx) { syncAudioFlame(); return; }
  if (!$('prOn').checked) {
    if (propLoaded) { await fx.clearProp(); propLoaded = null; }
    if (!weatherOn()) await fx.setPassEnabled('props', false);
    syncAudioFlame(); return;
  }
  const id = $('prPick').value;
  if (id === 'clown') {
    if (propLoaded !== id) { await fx.clearProp(); propLoaded = null; }
    await Promise.all(clownSpecs().map(spec => fx.setProp(spec)));   // load-time pass: the parts download / decode in parallel
    propLoaded = id;
  } else if (ANGINE_SETS[id]) {
    if (propLoaded !== id) { await fx.clearProp(); propLoaded = null; }
    await Promise.all(angineSpecs(id).map(spec => fx.setProp(spec)));
    propLoaded = id;
  } else if (propLoaded !== id) { await fx.clearProp(); propLoaded = null; await fx.setProp(propOpts(id)); propLoaded = id; }
  else await fx.setProp(propOpts(id));
  await fx.setPassEnabled('props', true);
  W.__fx.props = fx.getStats().video?.props;
  syncAudioFlame();
}
// Audio flame batch: "Flame follows audio level" feeds the processed pulsefx-audio output track (pageLink.audio)
// to fx.followAudioLevel. Re-checked every second, because the audio panel makes a new track each time audio (re)starts.
let followedTrack = null, followedFx = null;
const isFlame = id => presetOf(id)?.render === 'flame';
function syncAudioFlame() {
  const flame = isFlame($('prPick').value), on = $('prAudio').checked && $('prOn').checked && flame;
  for (const id of ['prAudioRow', 'prSensRow']) $(id).classList.toggle('disabled', !flame);
  $('prSensVal').textContent = `${(Number($('prSens').value) / 100).toFixed(2)}×`;
  if (!fx) { $('prAudioNote').textContent = flame ? 'Start the video, then audio.' : 'Pick the Flame to use this.'; return; }
  const A = pageLink.audio, track = on && A?.outTrack && A.outTrack.readyState === 'live' ? A.outTrack : null;
  if (track !== followedTrack || fx !== followedFx) {
    followedTrack = track; followedFx = fx;
    const ar = PACK_PROPS[$('prPick').value]?.audioReactive ?? {};
    try { fx.followAudioLevel(track, track ? {context: A.ctx, label: 'pulsefx-audio output (processed)', attackMs: ar.attackMs, releaseMs: ar.releaseMs, floorDb: ar.floorDb, ceilDb: ar.ceilDb} : undefined); }
    catch (error) { followedTrack = null; $('prAudioNote').textContent = `Audio level: ${error.message}`; return; }
  }
  $('prAudioNote').textContent = !flame ? 'Pick the Flame to use this.' : !$('prAudio').checked ? 'Off: the flame plays its normal loop.'
    : track ? 'Following the processed call audio (Audio section output). Quiet = idle flame.' : 'Waiting for audio: press Start audio in the Audio section (sample clip or microphone).';
}
setInterval(() => { if ($('prAudio').checked || followedTrack) syncAudioFlame(); }, 1000);
// Debug overlay: a page-side canvas over the output (props-fix). The SDK emits 'facedebug' with the landmarks mapped to output pixels.
const dbgCanvas = document.createElement('canvas'); dbgCanvas.id = 'faceDbg';
dbgCanvas.style.cssText = 'position:absolute;pointer-events:none;z-index:4';
$('outView').append(dbgCanvas);
let dbgFace = null;
function drawFaceDebug() {
  const o = $('out').getBoundingClientRect(), v = $('outView').getBoundingClientRect(), c = dbgCanvas;
  if (!$('prDebug').checked || !o.width) { c.style.display = 'none'; return; }
  c.style.display = ''; c.style.left = `${o.left - v.left}px`; c.style.top = `${o.top - v.top}px`; c.style.width = `${o.width}px`; c.style.height = `${o.height}px`;
  c.width = Math.round(o.width); c.height = Math.round(o.height);
  const g = c.getContext('2d'), f = dbgFace; g.clearRect(0, 0, c.width, c.height);
  if (!f) { g.fillStyle = '#f66'; g.font = '12px ui-monospace,monospace'; g.fillText('face landmarks: no face', 10, 18); return; }
  const k = c.width / f.width, n = f.landmarks.length / 2;
  g.fillStyle = 'rgba(80,255,120,.9)';
  for (let i = 0; i < n; i++) g.fillRect(f.landmarks[i * 2] * k - 1, f.landmarks[i * 2 + 1] * k - 1, 2, 2);
  g.strokeStyle = '#fff'; g.lineWidth = 1; g.strokeRect(f.box[0] * k, f.box[1] * k, (f.box[2] - f.box[0]) * k, (f.box[3] - f.box[1]) * k);
  if (f.cropRect) { g.strokeStyle = '#4cf'; g.setLineDash([4, 3]); g.strokeRect(f.cropRect[0] * k, f.cropRect[1] * k, f.cropRect[2] * k, f.cropRect[2] * k); g.setLineDash([]); }
  g.font = '11px ui-monospace,monospace'; g.lineWidth = 2;
  for (const [name, ids] of Object.entries(PROP_ANCHOR_LANDMARKS)) {
    const x = ids.reduce((s, i) => s + f.landmarks[i * 2], 0) / ids.length * k, y = ids.reduce((s, i) => s + f.landmarks[i * 2 + 1], 0) / ids.length * k;
    g.strokeStyle = '#ff0'; g.beginPath(); g.arc(x, y, 5, 0, 7); g.stroke(); g.fillStyle = '#ff0'; g.fillText(name, x + 8, y + 4);
  }
}
W.__fx.faceDebugDraw = face => { dbgFace = face; drawFaceDebug(); };   // test hook
new ResizeObserver(drawFaceDebug).observe($('outView'));
$('prDebug').addEventListener('change', () => { fx?.setFaceDebug($('prDebug').checked); if (!$('prDebug').checked) dbgFace = null; drawFaceDebug(); });
for (const id of ['prOn', 'prPick', 'prScale', 'prOffY', 'prAudio', 'prSens', 'prBehind', 'clMakeup', 'clNose', 'clHair', 'clSway']) $(id).addEventListener(['prScale', 'prOffY', 'prSens'].includes(id) ? 'input' : 'change', () => guard(applyProps()));
$('prPaintBlend').addEventListener('click', e => {
  if ($('prPaintBlendRow').classList.contains('disabled') || $('prBody').classList.contains('disabled')) return;
  const v = e.target.dataset?.v; if (!v) return;
  for (const b of $('prPaintBlend').children) b.classList.toggle('on', b === e.target);
  guard(applyProps());
});
if (params.get('audioFlame')) $('prAudio').checked = true;
if (Number(params.get('sens')) >= 25 && Number(params.get('sens')) <= 400) $('prSens').value = params.get('sens');
$('prModel')?.addEventListener('change', () => guard(fx ? fx.setFaceModel($('prModel').value) : Promise.resolve()));   // props speed: live landmarker switch
if ($('prModel') && ['accurate', 'fast'].includes(params.get('landmarker'))) $('prModel').value = params.get('landmarker');
if (params.get('faceDebug')) $('prDebug').checked = true;
if (params.get('props')) { $('prOn').checked = true; if (PROP_PRESETS[params.get('props')] || params.get('props') === 'clown' || ANGINE_SETS[params.get('props')]) $('prPick').value = params.get('props'); }

// ---------- weather: mood cloud and seasonal particles (not props) ----------
const weatherOn = () => $('wxCloud').checked || $('wxSeason').value !== 'off';
function weatherSpec() {
  return {cloud: $('wxCloud').checked, season: $('wxSeason').value, density: Number($('wxDensity').value) / 100, preview: $('wxPreview').value};
}
async function applyWeather() {
  const spec = weatherSpec();
  $('wxDensityVal').textContent = spec.density.toFixed(2);
  if (!session) return;
  await session.setWeather(spec);
  if (!weatherOn() && !$('prOn').checked) await fx.setPassEnabled('props', false);
}
for (const id of ['wxCloud', 'wxPreview', 'wxSeason']) $(id).addEventListener('change', () => guard(applyWeather()));
$('wxDensity').addEventListener('input', () => guard(applyWeather()));
if (params.get('wxCloud') === '1') $('wxCloud').checked = true;
if (['off', 'auto', 'snow', 'autumn-leaves', 'cherry-blossom', 'summer'].includes(params.get('wxSeason'))) $('wxSeason').value = params.get('wxSeason');
if (['live', 'idle', 'rain', 'rainbow'].includes(params.get('wxPreview'))) $('wxPreview').value = params.get('wxPreview');
if (params.get('wxDensity') !== null && Number(params.get('wxDensity')) >= 0 && Number(params.get('wxDensity')) <= 100) $('wxDensity').value = params.get('wxDensity');
$('wxDensityVal').textContent = (Number($('wxDensity').value) / 100).toFixed(2);
// Clown batch: ?clown=makeup,nose,hair picks the parts (default all three); ?behind=0 turns Behind the person off.
if (params.get('clown') !== null) { const want = params.get('clown').split(','); for (const [part, el] of [['makeup', 'clMakeup'], ['nose', 'clNose'], ['hair', 'clHair']]) $(el).checked = want.includes(part); }
if (params.get('sway') === '0') $('clSway').checked = false;
if (params.get('behind') === '0') $('prBehind').checked = false;   // pack ids: set once props.json loads (packReady)
if (params.get('paintBlend') === 'multiply' || params.get('paintBlend') === 'alpha') { const want = params.get('paintBlend'); for (const b of $('prPaintBlend').children) b.classList.toggle('on', b.dataset.v === want); }
applyProps();

async function start() {
  if (running || starting) return;
  starting = true; const g = ++gen;
  $('startStop').disabled = true; setLoadControlsDisabled(true);
  $('startStop').textContent = 'Starting…';
  const value = $('source').value;
  const cap = CAPTURES.find(c => c.id === capId) || CAPTURES[3], cw = cap.width, ch = cap.height;
  try {
    const recorded = RECORDED[value];
    const opening = recorded ? `Opening the ${recorded.name}…` : 'Asking for the camera…';
    $('negotiated').textContent = opening;
    log.info(opening);
    let capturedW = 0, capturedH = 0, label = '', settings = {}, track;
    if (recorded) {
      cam.srcObject = null; cam.loop = true;
      let ready = Promise.resolve();
      if (cam.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !cam.videoWidth || cam.getAttribute('src') !== recorded.src) {
        ready = new Promise((res, rej) => { cam.addEventListener('loadeddata', () => res(), {once: true}); cam.addEventListener('error', () => rej(new Error('The recording did not load.')), {once: true}); });
        cam.src = recorded.src;
      }
      await Promise.all([cam.play(), ready]);
      if (g !== gen) return;
      capturedW = cam.videoWidth; capturedH = cam.videoHeight; label = recorded.label;
      stream = cam.captureStream(); track = stream.getVideoTracks()[0];
    } else {
      const deviceId = value.slice(4);
      stream = await navigator.mediaDevices.getUserMedia({audio: false, video: {width: {exact: cw}, height: {exact: ch}, frameRate: {ideal: 30}, ...(deviceId ? {deviceId: {exact: deviceId}} : {facingMode: 'user'})}});
      if (g !== gen) { stream.getTracks().forEach(t => t.stop()); stream = null; return; }
      cam.srcObject = stream; await cam.play();
      track = stream.getVideoTracks()[0]; label = track.label || label;
      track.addEventListener('ended', () => g === gen && stop('The camera disconnected.'), {once: true});
      settings = track.getSettings(); capturedW = settings.width || cam.videoWidth; capturedH = settings.height || cam.videoHeight;
      listSources(settings.deviceId).catch(() => {});
    }
    if (g !== gen) return;
    $('captureChip').textContent = `${capturedW} × ${capturedH}`;
    const asked = value.startsWith('cam:') ? ` (asked ${cw} × ${ch})` : '';
    $('negotiated').textContent = `Negotiated ${capturedW} × ${capturedH}${settings.frameRate ? ` @ ${Math.round(settings.frameRate)} fps` : ''}${asked}`;
    W.__fx.negotiated = {w: capturedW, h: capturedH, fps: settings.frameRate || null, requested: {w: cw, h: ch}};
    showModels(capturedW, capturedH);           // only models whose input shape fits the capture
    const m = entryOf($('model').value);
    const out = newCanvas();
    $('bypass').srcObject = new MediaStream([track]); $('bypass').play().catch(() => {});
    showLivePicture();
    const b = background();
    log.info(`loading ${m.name}…`);
    overlayLoaded = null; propLoaded = null;
    const backgroundOption = b.mode === 'blur' ? {blur: b.blur === 'custom' ? {strength: b.strength} : b.blur}
      : b.mode === 'colour' ? {colour: b.colour}
      : 'blur';
    session = await PulseFX.create(stream, {
      model: m.id,
      background: backgroundOption,
      cooperative: $('coop').checked,
      canvas: out,
      logLevel: getLogLevel(),
      face: {landmarker: $('prModel')?.value},
      refine: refineTouched ? $('refine').checked : undefined,
      hold: $('hold').checked,
      view: view() === 'mask' ? 'mask' : 'composited',
      motion: $('motion').checked,
      harmonize: $('harmonize').checked,
      f16: $('f16').checked,
      sharedDevice: $('shared').checked,
      onEvent: ev => {
        if (g !== gen) return;
        if (ev.type === 'state') modelState(ev.state, ev.fraction);
        else if (ev.type === 'status') { log.info(ev.status); showLivePicture(); }
        else if (ev.type === 'fatal') { log.error(ev.message); stop(ev.message); }
        else if (ev.type === 'overlayerror') { $('ovNote').textContent = ev.message; }
        else if (ev.type === 'facedebug') { dbgFace = ev.face ? {...ev.face, cropRect: ev.face.crop} : null; drawFaceDebug(); }
        else if (ev.type === 'properror') { $('prNote').textContent = ev.message; }
        else if (ev.type === 'proptracking') { log.info(`props: face ${ev.tracked ? 'tracked' : 'lost'}`); }
        else if (ev.type === 'mask') { maskCount++; latencies.push(ev.ms); if (latencies.length > 120) latencies.shift(); }
        else if (ev.type === 'composite') {
          const t = performance.now();
          compositeMs.push(ev.compositeMs); if (compositeMs.length > 120) compositeMs.shift();
          gpuIntervals.push([t - ev.compositeMs, t]);
          W.__fx.frames.push([t, ev.compositeMs, ev.advanced ? 1 : 0]); if (W.__fx.frames.length > 4000) W.__fx.frames.shift();
          if (ev.advanced) { outputs++; outputTimes.push(t); if (outputTimes.length > 240) outputTimes.shift(); outRate.add(t, outputs); }
        }
      },
    });
    fx = session;
    pageLink.pulse = session;
    showLivePicture();
    if (g !== gen) { session?.destroy(); session = null; fx = null; return; }
    if (b.mode === 'image' || b.mode === 'video') await applyBackground();
    if ($('ovOn').checked) await applyOverlay().catch(() => {});
    fx.warmProps().catch(() => {});   // load-time pass: shaders + prop pipelines compile now, not on the first prop pick
    if ($('prOn').checked) await applyProps().catch(() => {});
    if (weatherOn()) await applyWeather().catch(() => {});
    if ($('prDebug').checked) fx.setFaceDebug(true);
    W.__fx.fx = {track: fx.stream.getVideoTracks()[0].readyState, size: {width: fx.info.width, height: fx.info.height}, ops: fx.info.ops, f16: fx.info.f16, shared: fx.info.sharedDevice, cooperative: fx.info.cooperative, model: fx.modelId};
    cameraTimes = []; outputTimes = []; running = true;
    $('liveBadge').classList.remove('off'); $('liveBadge').textContent = 'LIVE';
    $('startStop').textContent = 'Stop camera'; $('startStop').classList.add('on'); $('startStop').disabled = false;
    log.info(`Live: ${label || 'source'} ${capturedW} × ${capturedH}; ${m.name}; ${fx.info.ops} GPU ops; output track ${fx.info.width}×${fx.info.height}`);
    const cb = (n, meta) => { if (g !== gen || !running) return; const t = performance.now(); cameraTimes.push(t); if (cameraTimes.length > 240) cameraTimes.shift(); camRate.add(t, meta.presentedFrames); camCb = cam.requestVideoFrameCallback(cb); };
    camCb = cam.requestVideoFrameCallback(cb);
  } catch (error) {
    if (g !== gen) return;
    const reasons = {NotAllowedError: 'Camera access was denied. Allow it in the site settings, then retry.', NotFoundError: 'No camera found.', NotReadableError: 'The camera is busy in another application.', OverconstrainedError: 'This camera cannot capture at that size. Pick another one.'};
    const msg = reasons[error.name] || `Error: ${error.message || error}`;
    log.error(msg); stop(msg);
    // stop() resets the idle labels. Keep the failure next to the button: the log stays closed by default.
    $('negotiated').textContent = msg;
  } finally { starting = false; }
}
$('startStop').onclick = () => (running ? stop('Stopped by user.') : start());
$('source').onchange = () => (running ? (stop('Source changed.'), start()) : undefined);
addEventListener('pagehide', () => stop('Page hidden.'));
for (const c of CAPTURES) { const b = document.createElement('button'); b.dataset.v = c.id; b.textContent = `${c.width}×${c.height}`; b.classList.toggle('on', c.id === capId); $('resChips').append(b); }
$('resChips').addEventListener('click', e => {
  const v = e.target.dataset?.v; if (!v || e.target.disabled) return;
  capId = v; for (const b of $('resChips').children) b.classList.toggle('on', b.dataset.v === v);
  const c = CAPTURES.find(x => x.id === v); showModels(c.width, c.height);
  log.info(`capture size → ${v} (applied on Start)`);
});

// ---------- panels ----------
$('panelSeg').addEventListener('click', e => {
  const b = e.target; if (!b.dataset?.v) return; b.classList.toggle('on');
  const on = v => $('panelSeg').querySelector(`[data-v=${v}]`).classList.contains('on');
  $('videoBudget').classList.toggle('hide', !on('stats') || !on('video'));
  $('audioBudget').classList.toggle('hide', !on('stats') || !on('audio'));
});
$('gpuInfo').addEventListener('click', () => $('gpuTip').classList.toggle('open'));

// GPU busy: share of the last second in which at least one composited frame was submitted and not yet finished
// (submit -> onSubmittedWorkDone of each frame, overlapping frames counted once). Real timings only.
function gpuBusy(now) {
  gpuIntervals = gpuIntervals.filter(([, end]) => end > now - 1000);
  if (!gpuIntervals.length) return null;
  const spans = gpuIntervals.map(([s, e]) => [Math.max(s, now - 1000), e]).sort((a, b) => a[0] - b[0]);
  let busy = 0, [cs, ce] = spans[0];
  for (const [s, e] of spans.slice(1)) { if (s > ce) { busy += ce - cs; [cs, ce] = [s, e]; } else ce = Math.max(ce, e); }
  busy += ce - cs;
  return Math.min(1, busy / 1000);
}

// ---------- stats: pulsefx-core inspector over pulsefx-video events ----------
function pts(id, p) { $(id).setAttribute('points', p || ''); }
setInterval(() => {
  const camFps = camRate.fps(), outFps = outRate.fps();
  const input = fx ? entryOf(fx.modelId)?.input : null;
  const v = inspectorView({
    cameraFps: camFps, cameraTimes, captureWidth: cam.videoWidth, captureHeight: cam.videoHeight,
    latencies, tensor: input ? (input === 'camera' ? 'camera' : `${input.width}×${input.height}`) : '', compositeMs, bytes: 0,
    outputFps: outFps, outputTimes, sent: session?.getStats().video?.sent || 0, drops: session?.getStats().video?.drops || 0,
  });
  $('vIngest').textContent = v.ingest.value; $('dIngest').textContent = v.ingest.detail; pts('sIngest', v.ingest.points);
  $('vInf').textContent = v.inference.value; $('dInf').textContent = v.inference.detail; pts('sInf', v.inference.points);
  $('vComp').textContent = v.composite.value; $('dComp').textContent = 'submit → onSubmittedWorkDone · ' + v.composite.detail; pts('sComp', v.composite.points);
  $('vOut').textContent = v.output.value; $('dOut').textContent = `${v.output.detail} (drop = frame skipped, GPU saturated)`; pts('sOut', v.output.points);
  $('budgetText').textContent = v.budget.text;
  $('budgetBar').classList.toggle('over', v.budget.over); $('budgetBar').firstElementChild.style.width = `${(v.budget.fill * 100).toFixed(0)}%`;
  const busy = running ? gpuBusy(performance.now()) : null;
  $('gpuBusyText').textContent = busy == null ? '—' : `${Math.round(busy * 100)}%`;
  $('gpuBusyBar').firstElementChild.style.width = `${((busy ?? 0) * 100).toFixed(0)}%`;
  const s = session?.getStats().video;
  $('presenterLine').textContent = s ? `pulsefx-video: sent ${s.sent} · drops ${s.drops} · gpu frames ${s.gpuFrames} · masks ${maskCount} · outputs ${outputs}${s.backgroundFrames ? ` · video bg frames ${s.backgroundFrames} (skipped ${s.backgroundDrops})` : ''}` : 'pulsefx-video: —';
  $('planLine').textContent = fx ? `gpu: ${fx.info.ops} tract-wgpu ops · shared device ${fx.info.sharedDevice} · cooperative ${fx.info.cooperative} · f16 ${fx.info.f16}${s?.overlay?.enabled ? ` · overlay ${s.overlay.width}×${s.overlay.height} ${s.overlay.blend}` : ''}` : 'gpu: —';
  $('pFps').innerHTML = `<b>FPS</b>${outFps == null ? '—' : outFps.toFixed(1)}`;
  $('pFrame').innerHTML = `<b>frame</b>${v.composite.value}`;
  $('pInf').innerHTML = `<b>mask</b>${v.inference.value}`;
  const pr = s?.props, fc = pr?.face;
  const ms = v => (v == null ? '—' : `${v.toFixed(1)} ms`);
  const wx = pr?.weather;
  $('prStats').textContent = pr && (pr.count || fc || wx) ? `props: ${pr.enabled ? 'on' : 'off'} · ${pr.count} set · ${pr.drawCalls ?? 0} draws · encode ${ms(pr.encodeMs)}${pr.sways?.length ? ` · sway ${pr.sways.map(s => `${s.deg.toFixed(1)}°`).join(', ')}` : ''}${pr.flame ? ` · flame: ${pr.flame.render === 'shader' ? 'WGSL shader' : pr.flame.render === 'sheet' ? `sprite sheet fallback (${pr.flame.error})` : 'shader building, sheet meanwhile'}${pr.flame.quadPx ? ` ${pr.flame.quadPx}` : ''}${pr.flame.audio ? ` · audio level ${(pr.flame.level ?? 0).toFixed(2)}` : ''}` : ''}${wx ? ` · weather ${wx.mood ?? wx.preview ?? '—'} / ${wx.season ?? 'off'}${wx.particles != null ? ` · ${wx.particles} particles` : ''}${wx.seasonDrawn === false ? ' · no mask yet' : ''}` : ''}${pr.audio?.following ? ` · audio ${pr.audio.db ?? '—'} dBFS → ${pr.audio.level.toFixed(2)} (${pr.audio.sends} sent)` : ''} · face ${fc ? (fc.error ? `error: ${fc.error}` : `${fc.tracked ? 'tracked' : 'not found'} · ${pr.faceLandmarker ?? '?'} landmarker, ${fc.moving ? 'moving' : 'still'}, every ${fc.every ?? '?'} frame(s) · run ${ms(fc.lastMs)} (landmarker ${ms(fc.landmarkerMs)}, detector ${ms(fc.detectorMs)}, pose ${ms(fc.poseMs)}) · ${fc.runs} runs, skipped ${fc.skippedRate} by rate / ${fc.skippedBusy} busy`) : 'loading'}` : 'props: —';
  W.__fx.stats = {props: pr, camFps, outFps, inference: v.inference.value, composite: v.composite.value, budget: v.budget.text, sent: s?.sent, drops: s?.drops, masks: maskCount, outputs, gpuBusy: busy, overlay: s?.overlay, backgroundFrames: s?.backgroundFrames, backgroundDrops: s?.backgroundDrops};
}, 500);

// ---------- boot ----------
(async () => {
  await applyBackground();
  await listSources();
  const sel = $('source');
  sel.value = RECORDED[params.get('source')] ? params.get('source') : (sel.options[0]?.value || 'clip');
  if (!sel.value) sel.value = 'clip';
  if (params.get('autostart') !== '0') await start();
})();
