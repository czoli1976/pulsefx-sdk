import {PulseFX} from '/pulsefx/index.mjs';

const $ = id => document.getElementById(id);
const BANDS = 48;
const F_MIN = 50;
const F_MAX = 16000;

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

function setMode(mode) {
  state.mode = mode;
  for (const button of document.querySelectorAll('.tabs button')) button.classList.toggle('on', button.dataset.mode === mode);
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

function bandsFromPcm(pcm, sampleRate) {
  const size = 2048;
  const bins = new Float64Array(BANDS);
  const counts = new Float64Array(BANDS);
  const window = new Float32Array(size);
  for (let i = 0; i < size; i++) window[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (size - 1));
  const re = new Float32Array(size);
  const im = new Float32Array(size);
  const hop = size;
  for (let off = 0; off + size <= pcm.length; off += hop) {
    for (let i = 0; i < size; i++) { re[i] = pcm[off + i] * window[i]; im[i] = 0; }
    fft(re, im);
    for (let b = 1; b < size / 2; b++) {
      const freq = b * sampleRate / size;
      if (freq < F_MIN || freq > F_MAX) continue;
      const band = Math.min(BANDS - 1, Math.floor(Math.log(freq / F_MIN) / Math.log(F_MAX / F_MIN) * BANDS));
      const mag = Math.hypot(re[b], im[b]);
      bins[band] += mag * mag;
      counts[band] += 1;
    }
  }
  return Float32Array.from(bins, (sum, i) => 20 * Math.log10(Math.sqrt(sum / Math.max(1, counts[i])) + 1e-8));
}

function bandsFromAnalyser(analyser, sampleRate) {
  const freq = new Float32Array(analyser.frequencyBinCount);
  analyser.getFloatFrequencyData(freq);
  const bins = new Float32Array(BANDS).fill(-120);
  const counts = new Float32Array(BANDS);
  for (let b = 1; b < freq.length; b++) {
    const hz = b * sampleRate / analyser.fftSize;
    if (hz < F_MIN || hz > F_MAX) continue;
    const band = Math.min(BANDS - 1, Math.floor(Math.log(hz / F_MIN) / Math.log(F_MAX / F_MIN) * BANDS));
    bins[band] = Math.max(bins[band], freq[b]);
    counts[band] += 1;
  }
  return bins;
}

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len;
    const wlenRe = Math.cos(ang), wlenIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wr = 1, wi = 0;
      for (let j = 0; j < len / 2; j++) {
        const ur = re[i + j], ui = im[i + j];
        const vr = re[i + j + len / 2] * wr - im[i + j + len / 2] * wi;
        const vi = re[i + j + len / 2] * wi + im[i + j + len / 2] * wr;
        re[i + j] = ur + vr; im[i + j] = ui + vi;
        re[i + j + len / 2] = ur - vr; im[i + j + len / 2] = ui - vi;
        const nextWr = wr * wlenRe - wi * wlenIm;
        wi = wr * wlenIm + wi * wlenRe; wr = nextWr;
      }
    }
  }
}

function drawHistogram(canvas, bands, color) {
  const g = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  g.fillStyle = '#0b0d12';
  g.fillRect(0, 0, w, h);
  if (!bands) return;
  const lo = -90, hi = -10;
  const bw = w / bands.length;
  g.fillStyle = color;
  for (let i = 0; i < bands.length; i++) {
    const t = Math.max(0, Math.min(1, (bands[i] - lo) / (hi - lo)));
    const bh = Math.max(1, t * (h - 16));
    g.fillRect(i * bw + 1, h - bh - 8, Math.max(1, bw - 2), bh);
  }
}

function drawPair(original, cleaned) {
  drawHistogram($('histOriginal'), original, '#7aa2ff');
  drawHistogram($('histClean'), cleaned, '#7fe0a8');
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
  drawPair(bandsFromPcm(original, sampleRate), bandsFromPcm(cleaned, sampleRate));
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
  const fx = await PulseFX.create(dest.stream, {audio: 'denoise', audioContext: ctx});
  if (fx.video) throw new Error('audio-only create started a video session');
  const capture = captureTrack(ctx, fx.stream.getAudioTracks()[0]);
  const latency = fx.audio?.latencySamples ?? Math.round((fx.getStats().audio?.latency?.totalMs ?? 40) * buffer.sampleRate / 1000);
  const ended = new Promise(resolve => { source.onended = resolve; });
  source.start();
  setStatus(`Cleaning ${ (pcm.length / buffer.sampleRate).toFixed(1) } s with ${fx.getStats().audioModel}…`);
  await ended;
  await new Promise(resolve => setTimeout(resolve, Math.ceil(latency / buffer.sampleRate * 1000) + 250));
  const recorded = capture.stop();
  await fx.destroy();
  const start = Math.min(recorded.length, Math.max(0, latency));
  const cleaned = recorded.slice(start, start + pcm.length);
  if (cleaned.length < pcm.length * 0.9) throw new Error('cleaned recording was shorter than the input');
  return {original: pcm, cleaned, sampleRate: buffer.sampleRate, model: 'dfn3-48k', latencyMs: latency / buffer.sampleRate * 1000};
}

async function processBytes(bytes, label) {
  $('processSample').disabled = true;
  $('processUpload').disabled = true;
  stopPlayback();
  try {
    const buffer = await decode(bytes);
    const result = await cleanBuffer(buffer);
    showResult(result.original, result.cleaned, result.sampleRate);
    setStatus(`${label}\nmodel ${result.model}\nlatency ${result.latencyMs.toFixed(1)} ms\noriginal ${result.original.length} samples\ncleaned ${result.cleaned.length} samples`);
  } catch (error) {
    setStatus(error.message || String(error), true);
  } finally {
    $('processSample').disabled = false;
    $('processUpload').disabled = !state.upload;
  }
}

async function startMic() {
  $('micStart').disabled = true;
  try {
    await stopMic();
    const ctx = await audioContext();
    await ensureCapture(ctx);
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1},
      video: false,
    });
    const fx = await PulseFX.create(stream, {audio: 'denoise', audioContext: ctx});
    if (fx.video) throw new Error('audio-only create started a video session');
    const input = ctx.createMediaStreamSource(stream);
    const output = ctx.createMediaStreamSource(fx.stream);
    const inAnalyser = ctx.createAnalyser();
    const outAnalyser = ctx.createAnalyser();
    inAnalyser.fftSize = 2048;
    outAnalyser.fftSize = 2048;
    inAnalyser.smoothingTimeConstant = 0.4;
    outAnalyser.smoothingTimeConstant = 0.4;
    const listen = ctx.createGain();
    listen.gain.value = $('listen').checked ? 1 : 0;
    const pull = ctx.createGain();
    pull.gain.value = 0;
    input.connect(inAnalyser);
    outAnalyser.connect(pull);
    inAnalyser.connect(pull);
    output.connect(outAnalyser);
    output.connect(listen);
    pull.connect(ctx.destination);
    listen.connect(ctx.destination);
    state.mic = {stream, fx, input, output, inAnalyser, outAnalyser, listen, raf: 0};
    const tick = () => {
      if (!state.mic) return;
      drawPair(bandsFromAnalyser(inAnalyser, ctx.sampleRate), bandsFromAnalyser(outAnalyser, ctx.sampleRate));
      state.mic.raf = requestAnimationFrame(tick);
    };
    tick();
    $('micRecord').disabled = false;
    $('micStop').disabled = false;
    setStatus(`microphone live\nmodel ${fx.getStats().audioModel}\nvideo null`);
  } catch (error) {
    await stopMic();
    setStatus(error.message || String(error), true);
  } finally {
    $('micStart').disabled = false;
  }
}

async function stopMic() {
  if (state.recorder) await stopRecord();
  if (!state.mic) return;
  cancelAnimationFrame(state.mic.raf);
  state.mic.stream.getTracks().forEach(track => track.stop());
  await state.mic.fx.destroy();
  state.mic = null;
  $('micRecord').disabled = true;
  $('micStop').disabled = true;
}

async function startRecord() {
  if (!state.mic || state.recorder) return;
  const ctx = state.ctx;
  state.recorder = {
    original: captureTrack(ctx, state.mic.stream.getAudioTracks()[0]),
    cleaned: captureTrack(ctx, state.mic.fx.stream.getAudioTracks()[0]),
  };
  $('micRecord').textContent = 'Stop recording';
  setStatus('recording microphone…');
}

async function stopRecord() {
  if (!state.recorder) return;
  const original = state.recorder.original.stop();
  const cleaned = state.recorder.cleaned.stop();
  state.recorder = null;
  $('micRecord').textContent = 'Record';
  const latency = state.mic?.fx.audio?.latencySamples ?? 0;
  const aligned = cleaned.slice(Math.min(cleaned.length, latency));
  const length = Math.min(original.length, aligned.length);
  showResult(original.slice(0, length), aligned.slice(0, length), state.ctx.sampleRate);
  setStatus(`recorded ${ (length / state.ctx.sampleRate).toFixed(1) } s\noriginal and cleaned histograms updated`);
}

for (const button of document.querySelectorAll('.tabs button')) {
  button.addEventListener('click', () => setMode(button.dataset.mode));
}
$('processSample').addEventListener('click', async () => {
  const path = $('sample').value;
  const bytes = await (await fetch(path)).arrayBuffer();
  await processBytes(bytes, path);
});
$('file').addEventListener('change', () => {
  state.upload = $('file').files[0] || null;
  $('processUpload').disabled = !state.upload;
});
$('processUpload').addEventListener('click', async () => {
  if (!state.upload) return;
  await processBytes(await state.upload.arrayBuffer(), state.upload.name);
});
$('micStart').addEventListener('click', startMic);
$('micStop').addEventListener('click', async () => { await stopMic(); setStatus('microphone stopped'); });
$('micRecord').addEventListener('click', () => { if (state.recorder) stopRecord(); else startRecord(); });
$('listen').addEventListener('change', () => { if (state.mic) state.mic.listen.gain.value = $('listen').checked ? 1 : 0; });
$('playOriginal').addEventListener('click', () => { if (state.original) playPcm(state.original, state.ctx.sampleRate); });
$('playClean').addEventListener('click', () => { if (state.cleaned) playPcm(state.cleaned, state.ctx.sampleRate); });
$('stopPlay').addEventListener('click', stopPlayback);

window.__audioSample = {
  state,
  processBytes,
  startMic,
  startRecord,
  stopRecord,
  stopMic,
  canvasInk(id) {
    const canvas = $(id);
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let ink = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] + data[i + 1] + data[i + 2] > 40) ink++;
    return ink;
  },
};
