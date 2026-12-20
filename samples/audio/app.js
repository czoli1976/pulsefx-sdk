import {PulseFX} from '/pulsefx/index.mjs';
import {listAudioModels} from '/pulsefx-audio/index.mjs';
import {AudioScope} from '/samples/playground/js/audio-scope.js';

const $ = id => document.getElementById(id);

const state = {
  mode: 'sample',
  ctx: null,
  fx: null,
  mic: null,
  live: null,
  original: null,
  cleaned: null,
  playNode: null,
  recorder: null,
  upload: null,
  scope: null,
  busy: false,
  statsTimer: null,
  lastStats: '',
};

const captureWorklet = `
class CaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) this.port.postMessage(channel.slice());
    return true;
  }
}
registerProcessor('pulsefx-capture', CaptureProcessor);
`;

function setStatus(text, error) {
  $('status').textContent = text;
  $('status').className = error ? 'err' : '';
}

function selectedModel() {
  return $('model').value || 'dfn3-48k';
}

function fillModels() {
  const models = listAudioModels({type: 'ns', includeDisabled: false});
  const select = $('model');
  select.replaceChildren(...models.map(model => {
    const option = new Option(`${model.label} (${model.id})`, model.id);
    if (model.default) option.selected = true;
    return option;
  }));
}

function setBusy(on) {
  state.busy = on;
  $('processSample').disabled = on;
  $('processUpload').disabled = on || !state.upload;
  $('file').disabled = on;
  $('sample').disabled = on;
}

async function setMode(mode) {
  if (mode !== 'mic' && state.mic) {
    await stopMic();
    setStatus('microphone stopped');
  }
  state.mode = mode;
  for (const button of document.querySelectorAll('.tabs button')) {
    const on = button.dataset.mode === mode;
    button.classList.toggle('on', on);
    button.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  $('samplePanel').hidden = mode !== 'sample';
  $('uploadPanel').hidden = mode !== 'upload';
  $('micPanel').hidden = mode !== 'mic';
}

async function audioContext() {
  if (state.ctx && state.ctx.state !== 'closed') {
    if (state.ctx.state !== 'running') await state.ctx.resume();
    return state.ctx;
  }
  state.ctx = new AudioContext({sampleRate: 48000, latencyHint: 'interactive'});
  if (state.ctx.state !== 'running') await state.ctx.resume();
  return state.ctx;
}

async function decode(bytes) {
  const ctx = await audioContext();
  return ctx.decodeAudioData(bytes.slice(0));
}

function mono(buffer) {
  if (buffer.numberOfChannels === 1) return buffer.getChannelData(0);
  const out = new Float32Array(buffer.length);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i] += data[i] / buffer.numberOfChannels;
  }
  return out;
}

function scope() {
  if (!state.scope) {
    state.scope = new AudioScope($('scope'), {width: 720, height: 110});
    for (const row of [...$('scope').querySelectorAll('.fxa-row')]) {
      if (row.querySelector('.fxa-lab')?.textContent.startsWith('VAD')) row.remove();
    }
  }
  return state.scope;
}

function startScope(ctx, beforeNode, afterNode, delaySeconds) {
  const view = scope();
  view.stop();
  view.attach(ctx, beforeNode, afterNode, delaySeconds);
  view.start();
}

function stopScope() {
  state.scope?.stop();
  state.scope?.detach();
}

function fmt(value, digits = 1) {
  return Number.isFinite(value) ? value.toFixed(digits) : '—';
}

function trio(stat) {
  if (!stat) return '—';
  return `${fmt(stat.median)} / ${fmt(stat.p95)} / ${fmt(stat.max)}`;
}

function activeFx() {
  return state.mic?.fx || state.fx;
}

function holdDelay(fx) {
  fx?.audio?.setAdaptiveBuffer?.(false);
}

function latencySamples(fx, sampleRate) {
  return fx.audio?.latencySamples ?? Math.round((fx.getStats().audio?.latency?.totalMs ?? 40) * sampleRate / 1000);
}

function renderStats() {
  const fx = activeFx();
  if (!fx) {
    $('stats').textContent = state.lastStats || 'stats: idle';
    return;
  }
  const stats = fx.getStats();
  const audio = stats.audio || {};
  const model = audio.model || {};
  const latency = audio.latency || {};
  const worklet = audio.worklet || {};
  const hop = model.hopMs;
  const load = model.frameMs && hop ? 100 * model.frameMs.median / hop : null;
  const heap = performance.memory?.usedJSHeapSize;
  const lines = [
    `model   ${stats.audioModel ?? model.id ?? '—'} · ${model.rate ? model.rate / 1000 + ' kHz' : '—'} · hop ${fmt(hop)} ms · ${audio.execution?.effective ?? '—'}`,
    `clock   ${fmt(state.ctx?.currentTime, 2)} s`,
    `latency ${fmt(latency.totalMs)} ms  (model ${fmt(latency.algorithmicMs)} + buffer ${fmt(latency.bufferMs)}${latency.buffer?.adaptive ? ', adaptive' : ', fixed'})`,
    `cpu     frame ${trio(model.frameMs)} ms · tract ${trio(model.inferenceMs)} ms · ${fmt(load)}% of hop`,
    `memory  wasm ${fmt((audio.memoryBytes || 0) / 1048576, 1)} MB${heap ? ` · js heap ${fmt(heap / 1048576, 1)} MB` : ''}`,
    `levels  in ${fmt(audio.levels?.input?.rmsDb, 0)} / ${fmt(audio.levels?.input?.peakDb, 0)} dBFS · out ${fmt(audio.levels?.output?.rmsDb, 0)} / ${fmt(audio.levels?.output?.peakDb, 0)} dBFS`,
    `hops    run ${model.framesRun ?? 0} · underruns ${worklet.underrunQuanta ?? 0} · late quanta ${latency.buffer?.lateQuanta ?? 0}`,
    `        median / p95 / max, measured on this device`,
  ];
  state.lastStats = lines.join('\n');
  $('stats').textContent = state.lastStats;
}

function startStats(fx) {
  state.fx = fx;
  renderStats();
  if (!state.statsTimer) state.statsTimer = setInterval(renderStats, 500);
}

function stopStats() {
  if (activeFx()) renderStats();
  if (state.statsTimer) clearInterval(state.statsTimer);
  state.statsTimer = null;
  state.fx = null;
  $('stats').textContent = state.lastStats || 'stats: idle';
}

function encodeWav(pcm, sampleRate) {
  const bytes = new ArrayBuffer(44 + pcm.length * 2);
  const view = new DataView(bytes);
  const write = (offset, text) => { for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i)); };
  write(0, 'RIFF'); view.setUint32(4, 36 + pcm.length * 2, true); write(8, 'WAVE');
  write(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  write(36, 'data'); view.setUint32(40, pcm.length * 2, true);
  let o = 44;
  for (let i = 0; i < pcm.length; i++, o += 2) {
    const s = Math.max(-1, Math.min(1, pcm[i]));
    view.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([bytes], {type: 'audio/wav'});
}

async function ensureCapture(ctx) {
  if (ctx.__pulsefxCapture) return;
  const url = URL.createObjectURL(new Blob([captureWorklet], {type: 'text/javascript'}));
  await ctx.audioWorklet.addModule(url);
  URL.revokeObjectURL(url);
  ctx.__pulsefxCapture = true;
}

function captureTrack(ctx, track) {
  const source = ctx.createMediaStreamSource(new MediaStream([track]));
  const node = new AudioWorkletNode(ctx, 'pulsefx-capture');
  const mute = ctx.createGain();
  mute.gain.value = 0;
  const chunks = [];
  node.port.onmessage = event => chunks.push(event.data);
  source.connect(node);
  node.connect(mute);
  mute.connect(ctx.destination);
  return {
    stop() {
      node.port.onmessage = null;
      source.disconnect(); node.disconnect(); mute.disconnect();
      const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
      const pcm = new Float32Array(length);
      let offset = 0;
      for (const chunk of chunks) { pcm.set(chunk, offset); offset += chunk.length; }
      return pcm;
    },
  };
}

function stopPlayback() {
  try { state.playNode?.stop(); } catch {}
  state.playNode = null;
}

function playPcm(pcm, sampleRate) {
  stopPlayback();
  const ctx = state.ctx;
  const buffer = ctx.createBuffer(1, pcm.length, sampleRate);
  buffer.copyToChannel(pcm, 0);
  const node = ctx.createBufferSource();
  node.buffer = buffer;
  node.connect(ctx.destination);
  node.start();
  state.playNode = node;
}

function showResult(original, cleaned, sampleRate) {
  state.original = original;
  state.cleaned = cleaned;
  $('transport').hidden = false;
  const link = $('download');
  if (link.href) URL.revokeObjectURL(link.href);
  link.href = URL.createObjectURL(encodeWav(cleaned, sampleRate));
  link.hidden = false;
}

async function cleanBuffer(buffer) {
  const ctx = await audioContext();
  await ensureCapture(ctx);
  const pcm = mono(buffer);
  const playBuffer = ctx.createBuffer(1, pcm.length, buffer.sampleRate);
  playBuffer.copyToChannel(pcm, 0);
  const source = ctx.createBufferSource();
  source.buffer = playBuffer;
  const dest = ctx.createMediaStreamDestination();
  source.connect(dest);
  let fx = null;
  let capture = null;
  let cleanedNode = null;
  let pull = null;
  try {
    fx = await PulseFX.create(dest.stream, {audio: {model: selectedModel()}, audioContext: ctx});
    if (fx.video) throw new Error('audio-only create started a video session');
    holdDelay(fx);
    startStats(fx);
    capture = captureTrack(ctx, fx.stream.getAudioTracks()[0]);
    const latency = latencySamples(fx, buffer.sampleRate);
    cleanedNode = ctx.createMediaStreamSource(fx.stream);
    pull = ctx.createGain();
    pull.gain.value = 0;
    cleanedNode.connect(pull);
    pull.connect(ctx.destination);
    startScope(ctx, source, cleanedNode, latency / buffer.sampleRate);
    const ended = new Promise(resolve => { source.onended = resolve; });
    source.start();
    setStatus(`Cleaning ${ (pcm.length / buffer.sampleRate).toFixed(1) } s with ${fx.getStats().audioModel}…`);
    await ended;
    await new Promise(resolve => setTimeout(resolve, Math.ceil(latency / buffer.sampleRate * 1000) + 250));
    const recorded = capture.stop();
    capture = null;
    stopScope();
    cleanedNode.disconnect();
    pull.disconnect();
    cleanedNode = null;
    pull = null;
    const model = fx.getStats().audioModel;
    renderStats();
    stopStats();
    await fx.destroy();
    fx = null;
    const start = Math.min(recorded.length, Math.max(0, latency));
    const cleaned = recorded.slice(start, start + pcm.length);
    if (cleaned.length < pcm.length * 0.9) throw new Error('cleaned recording was shorter than the input');
    return {original: pcm, cleaned, sampleRate: buffer.sampleRate, model, latencyMs: latency / buffer.sampleRate * 1000};
  } finally {
    try { capture?.stop(); } catch {}
    stopScope();
    try { cleanedNode?.disconnect(); } catch {}
    try { pull?.disconnect(); } catch {}
    if (fx) {
      try { await fx.destroy(); } catch {}
    }
    stopStats();
  }
}

async function runProcess(load) {
  if (state.busy) return;
  setBusy(true);
  stopPlayback();
  try {
    const {bytes, label} = await load();
    const buffer = await decode(bytes);
    const result = await cleanBuffer(buffer);
    showResult(result.original, result.cleaned, result.sampleRate);
    setStatus(`${label}\nmodel ${result.model}\nlatency ${result.latencyMs.toFixed(1)} ms\noriginal ${result.original.length} samples\ncleaned ${result.cleaned.length} samples`);
  } catch (error) {
    setStatus(error.message || String(error), true);
  } finally {
    setBusy(false);
  }
}

async function startMic() {
  $('micStart').disabled = true;
  let stream = null;
  let fx = null;
  try {
    await stopMic();
    const ctx = await audioContext();
    await ensureCapture(ctx);
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1},
      video: false,
    });
    fx = await PulseFX.create(stream, {audio: {model: selectedModel()}, audioContext: ctx});
    if (fx.video) throw new Error('audio-only create started a video session');
    holdDelay(fx);
    const input = ctx.createMediaStreamSource(stream);
    const output = ctx.createMediaStreamSource(fx.stream);
    const listen = ctx.createGain();
    listen.gain.value = $('listen').checked ? 1 : 0;
    const pull = ctx.createGain();
    pull.gain.value = 0;
    output.connect(listen);
    output.connect(pull);
    listen.connect(ctx.destination);
    pull.connect(ctx.destination);
    const latency = latencySamples(fx, ctx.sampleRate);
    startScope(ctx, input, output, latency / ctx.sampleRate);
    state.mic = {stream, fx, input, output, listen, pull};
    stream = null;
    fx = null;
    startStats(state.mic.fx);
    $('micRecord').disabled = false;
    $('micStop').disabled = false;
    setStatus(`microphone live\nmodel ${state.mic.fx.getStats().audioModel}\nvideo null`);
  } catch (error) {
    stream?.getTracks().forEach(track => track.stop());
    try { await fx?.destroy(); } catch {}
    await stopMic();
    setStatus(error.message || String(error), true);
  } finally {
    $('micStart').disabled = false;
  }
}

async function stopMic() {
  if (state.recorder) await stopRecord();
  if (!state.mic) return;
  stopScope();
  state.mic.stream.getTracks().forEach(track => track.stop());
  await state.mic.fx.destroy();
  state.mic = null;
  stopStats();
  $('micRecord').disabled = true;
  $('micStop').disabled = true;
  $('micRecord').textContent = 'Record';
}

async function startRecord() {
  if (!state.mic || state.recorder) return;
  const ctx = state.ctx;
  holdDelay(state.mic.fx);
  state.recorder = {
    original: captureTrack(ctx, state.mic.stream.getAudioTracks()[0]),
    cleaned: captureTrack(ctx, state.mic.fx.stream.getAudioTracks()[0]),
    latency: latencySamples(state.mic.fx, ctx.sampleRate),
    stopping: false,
  };
  $('micRecord').textContent = 'Stop recording';
  setStatus('recording microphone…');
}

async function stopRecord() {
  if (!state.recorder || state.recorder.stopping) return;
  const recorder = state.recorder;
  recorder.stopping = true;
  $('micRecord').disabled = true;
  const original = recorder.original.stop();
  const latency = recorder.latency;
  const waitMs = Math.ceil(latency / state.ctx.sampleRate * 1000) + 40;
  await new Promise(resolve => setTimeout(resolve, waitMs));
  const cleaned = recorder.cleaned.stop();
  state.recorder = null;
  $('micRecord').textContent = 'Record';
  $('micRecord').disabled = !state.mic;
  const start = Math.min(cleaned.length, Math.max(0, latency));
  const aligned = cleaned.slice(start, start + original.length);
  const length = Math.min(original.length, aligned.length);
  showResult(original.slice(0, length), aligned.slice(0, length), state.ctx.sampleRate);
  setStatus(`recorded ${ (length / state.ctx.sampleRate).toFixed(1) } s`);
}

for (const button of document.querySelectorAll('[data-mode]')) {
  button.addEventListener('click', () => setMode(button.dataset.mode));
}
$('processSample').addEventListener('click', () => runProcess(async () => {
  const path = $('sample').value;
  const response = await fetch(path);
  if (!response.ok) throw new Error(`sample fetch failed: HTTP ${response.status}`);
  return {bytes: await response.arrayBuffer(), label: path};
}));
$('file').addEventListener('change', () => {
  state.upload = $('file').files[0] || null;
  $('processUpload').disabled = state.busy || !state.upload;
});
$('processUpload').addEventListener('click', () => {
  const file = state.upload;
  if (!file) return;
  return runProcess(async () => ({bytes: await file.arrayBuffer(), label: file.name}));
});
$('micStart').addEventListener('click', startMic);
$('micStop').addEventListener('click', async () => { await stopMic(); setStatus('microphone stopped'); });
$('micRecord').addEventListener('click', () => { if (state.recorder) stopRecord(); else startRecord(); });
$('listen').addEventListener('change', () => { if (state.mic) state.mic.listen.gain.value = $('listen').checked ? 1 : 0; });
$('playOriginal').addEventListener('click', () => { if (state.original) playPcm(state.original, state.ctx.sampleRate); });
$('playClean').addEventListener('click', () => { if (state.cleaned) playPcm(state.cleaned, state.ctx.sampleRate); });
$('stopPlay').addEventListener('click', stopPlayback);
$('model').addEventListener('change', async () => {
  if (!state.mic) return;
  try {
    await state.mic.fx.setAudio({model: selectedModel()});
    holdDelay(state.mic.fx);
    setStatus(`microphone live\nmodel ${state.mic.fx.getStats().audioModel}\nvideo null`);
  } catch (error) {
    setStatus(error.message || String(error), true);
  }
});
fillModels();
scope();
renderStats();

window.__audioSample = {
  state,
  processBytes: (bytes, label) => runProcess(async () => ({bytes, label})),
  startMic,
  startRecord,
  stopRecord,
  stopMic,
  scopeColumns() { return state.scope?.columns ?? 0; },
  statsText() { return $('stats').textContent; },
};
