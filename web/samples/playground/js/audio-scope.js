// pulsefx-audio test page: live before/after view. Two scrolling spectrograms (input before NS, output after NS) on the
// same frequency axis and colour scale, a difference row (after - before) and a VAD gate strip, plus level meters.
// Page-side only: AnalyserNode taps + Canvas 2D on the main thread, one 1-px column per animation frame. Nothing here
// runs on the audio thread or in the audio worker, so drawing cannot drop audio frames (the worklet reports underruns).
const F_MAX = 24000, DB_MIN = -110, DB_MAX = -20, DIFF_MIN = -30, DIFF_MAX = 6;
const melOf = f => 2595 * Math.log10(1 + f / 700), fOfMel = m => 700 * (10 ** (m / 2595) - 1);

function lut(stops) {   // 256-entry RGB lookup from colour stops [[t, r, g, b], ...]
  const out = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) { const t = i / 255; let k = 0; while (k < stops.length - 2 && t > stops[k + 1][0]) k++;
    const [t0, ...a] = stops[k], [t1, ...b] = stops[k + 1], u = Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
    for (let c = 0; c < 3; c++) out[i * 3 + c] = a[c] + (b[c] - a[c]) * u; }
  return out;
}
// inferno-like for level, and black -> cyan for suppression depth (more reduction = brighter), red for gain
const LEVEL = lut([[0, 0, 0, 4], [0.25, 60, 9, 102], [0.5, 188, 55, 84], [0.75, 249, 142, 9], [1, 252, 255, 164]]);
const DIFF = lut([[0, 120, 255, 255], [0.5, 20, 60, 90], [0.83, 0, 0, 0], [1, 255, 60, 60]]);

export class AudioScope {
  /** el: container element; the scope builds its own canvases. */
  constructor(el, {height = 96, width = 480} = {}) {
    this.el = el; this.H = height; this.W = width; this.running = false; this.vadAt = () => null; this.probAt = () => null; this.columns = 0; this.drawMs = 0;
    el.innerHTML = '';
    const mk = (h, label, cls) => {
      const wrap = document.createElement('div'); wrap.className = 'fxa-row ' + (cls || '');
      const lab = document.createElement('div'); lab.className = 'fxa-lab'; lab.textContent = label;
      const c = document.createElement('canvas'); c.width = width; c.height = h; wrap.append(lab, c); el.append(wrap); return c;
    };
    this.cBefore = mk(height, 'before NS (input, delayed to line up)');
    this.cAfter = mk(height, 'after NS (output)');
    this.cDiff = mk(Math.round(height / 2), 'difference after − before: cyan = removed (to −30 dB), black = within ±3 dB, red = added');
    this.cStrip = mk(10, 'VAD gate: green speech · amber warming · grey non-speech · dark = VAD off', 'strip');
    this.cProb = mk(22, 'VAD probability (bar height = p): top = gate engine, bottom = comparison engine', 'strip');
    this.probLab = this.cProb.previousSibling;
    this.cMeter = mk(34, 'levels (RMS bar, peak tick), dBFS', 'meter');
    this.axis = document.createElement('div'); this.axis.className = 'fxa-axis';
    this.axis.textContent = 'Frequency axis (both spectrograms): mel-spaced 0–24 kHz, ticks at 0.5, 1, 2, 4, 8, 16 kHz. Colour: ' + DB_MIN + ' to ' + DB_MAX + ' dB (same scale for both).';
    el.append(this.axis);
    this.ctx2d = [this.cBefore, this.cAfter, this.cDiff, this.cStrip, this.cProb].map(c => c.getContext('2d', {alpha: false}));
    this.ctx2d.forEach(g => { g.fillStyle = '#000'; g.fillRect(0, 0, width, 999); });
    this.mctx = this.cMeter.getContext('2d');
  }
  attach(audioCtx, beforeNode, afterNode, delaySeconds) {
    this.detach();
    const mkA = () => { const a = audioCtx.createAnalyser(); a.fftSize = 2048; a.smoothingTimeConstant = 0; a.minDecibels = DB_MIN; a.maxDecibels = DB_MAX; return a; };
    this.aIn = mkA(); this.aOut = mkA();
    this.delay = audioCtx.createDelay(1); this.delay.delayTime.value = delaySeconds;
    beforeNode.connect(this.delay).connect(this.aIn); afterNode.connect(this.aOut);
    this.bins = this.aIn.frequencyBinCount; this.fIn = new Float32Array(this.bins); this.fOut = new Float32Array(this.bins);
    this.sIn = new Float32Array(this.bins).fill(DB_MIN); this.sOut = new Float32Array(this.bins).fill(DB_MIN);
    this.tIn = new Float32Array(this.aIn.fftSize); this.tOut = new Float32Array(this.aOut.fftSize);
    const binHz = audioCtx.sampleRate / this.aIn.fftSize;
    const rowsMap = h => Int32Array.from({length: h}, (_, y) => Math.min(this.bins - 1, Math.round(fOfMel(melOf(F_MAX) * (1 - (y + 0.5) / h)) / binHz)));
    this.rowBin = rowsMap(this.H); this.rowBinDiff = rowsMap(this.cDiff.height);
    this.ticks = [500, 1000, 2000, 4000, 8000, 16000].map(f => ({f, y: Math.round((1 - melOf(f) / melOf(F_MAX)) * this.H)}));
    this.col = [this.ctx2d[0].createImageData(1, this.H), this.ctx2d[1].createImageData(1, this.H), this.ctx2d[2].createImageData(1, this.cDiff.height)];
    this.peakHold = {in: -120, out: -120}; this.nodes = [beforeNode, afterNode];
  }
  detach() { try { this.delay?.disconnect(); this.aIn?.disconnect(); this.aOut?.disconnect(); } catch {} this.aIn = this.aOut = null; }
  start() { if (this.running) return; this.running = true; const tick = () => { if (!this.running) return; this.frame(); this.raf = requestAnimationFrame(tick); }; this.raf = requestAnimationFrame(tick); }
  stop() { this.running = false; cancelAnimationFrame(this.raf); }
  _scroll(g, h) { g.drawImage(g.canvas, 1, 0, this.W - 1, h, 0, 0, this.W - 1, h); }
  frame() {
    if (!this.aIn) return;
    const t0 = performance.now();
    this.aIn.getFloatFrequencyData(this.fIn); this.aOut.getFloatFrequencyData(this.fOut);
    const put = (img, rowBin, val, map, lo, hi) => { const d = img.data; for (let y = 0; y < rowBin.length; y++) {
      const v = val(rowBin[y]); const i = Math.max(0, Math.min(255, Math.round((v - lo) / (hi - lo) * 255))) * 3;
      d[y * 4] = map[i]; d[y * 4 + 1] = map[i + 1]; d[y * 4 + 2] = map[i + 2]; d[y * 4 + 3] = 255; } };
    put(this.col[0], this.rowBin, b => this.fIn[b], LEVEL, DB_MIN, DB_MAX);
    put(this.col[1], this.rowBin, b => this.fOut[b], LEVEL, DB_MIN, DB_MAX);
    // difference row: short EMA (about 4 frames) of both dB spectra, so frame-to-frame analyser variance does not speckle,
    // and a +-3 dB dead zone drawn black (no change)
    for (let b = 0; b < this.bins; b++) { this.sIn[b] += 0.25 * (Math.max(DB_MIN, this.fIn[b]) - this.sIn[b]); this.sOut[b] += 0.25 * (Math.max(DB_MIN, this.fOut[b]) - this.sOut[b]); }
    put(this.col[2], this.rowBinDiff, b => { if (this.sIn[b] < DB_MIN + 10) return 0; const d = this.sOut[b] - this.sIn[b]; return Math.abs(d) < 3 ? 0 : Math.max(DIFF_MIN, Math.min(DIFF_MAX, d)); }, DIFF, DIFF_MIN, DIFF_MAX);
    for (let k = 0; k < 3; k++) { const g = this.ctx2d[k]; this._scroll(g, g.canvas.height); g.putImageData(this.col[k], this.W - 1, 0); }
    if (this.columns % 4 === 0) for (const k of [0, 1]) { const g = this.ctx2d[k]; g.fillStyle = '#ffffff55'; for (const t of this.ticks) g.fillRect(this.W - 1, t.y, 1, 1); }
    const sg = this.ctx2d[3]; this._scroll(sg, 10);
    const v = this.vadAt(); sg.fillStyle = !v ? '#222' : v.state === 'warming' ? '#e0a030' : v.state === 'speech' ? '#3ddc97' : '#555';
    sg.fillRect(this.W - 1, 0, 1, 10);
    if (v && v.run) { sg.fillStyle = '#6c9cf0'; sg.fillRect(this.W - 1, 8, 1, 2); }
    const pg = this.ctx2d[4], pr = this.probAt(); this._scroll(pg, 22); pg.fillStyle = '#000'; pg.fillRect(this.W - 1, 0, 1, 22);
    if (pr) { if (pr.a != null) { pg.fillStyle = '#3ddc97'; const h = Math.round(Math.max(0, Math.min(1, pr.a)) * 10); pg.fillRect(this.W - 1, 10 - h, 1, h); }
      if (pr.b != null) { pg.fillStyle = '#6c9cf0'; const h = Math.round(Math.max(0, Math.min(1, pr.b)) * 10); pg.fillRect(this.W - 1, 21 - h, 1, h); } }
    pg.fillStyle = '#ffffff22'; pg.fillRect(this.W - 1, 5, 1, 1); pg.fillRect(this.W - 1, 16, 1, 1);      // p = 0.5 ticks
    this._meters();
    this.columns++; this.drawMs = performance.now() - t0;
  }
  _meters() {
    this.aIn.getFloatTimeDomainData(this.tIn); this.aOut.getFloatTimeDomainData(this.tOut);
    const lv = a => { let s = 0, p = 0; for (const x of a) { s += x * x; const m = Math.abs(x); if (m > p) p = m; } const db = q => (q > 1e-6 ? 20 * Math.log10(q) : -120); return {rms: db(Math.sqrt(s / a.length)), peak: db(p)}; };
    const li = lv(this.tIn), lo = lv(this.tOut); this.levels = {in: li, out: lo};
    const g = this.mctx, W = this.W; g.fillStyle = '#111'; g.fillRect(0, 0, W, 34);
    const x = db => Math.max(0, Math.min(1, (db + 60) / 60)) * (W - 70) + 60;
    [['in', li, 4], ['out', lo, 19]].forEach(([n, l, y]) => {
      g.fillStyle = '#9a9a9a'; g.font = '10px ui-monospace,monospace'; g.fillText(`${n} ${l.rms.toFixed(0).padStart(4)}`, 2, y + 9);
      g.fillStyle = '#2a2a2a'; g.fillRect(60, y, W - 70, 10);
      g.fillStyle = l.peak > -1 ? '#e05c5c' : '#3ddc97'; g.fillRect(60, y, x(l.rms) - 60, 10);
      g.fillStyle = '#fff'; g.fillRect(x(l.peak), y, 2, 10);
    });
  }
}
