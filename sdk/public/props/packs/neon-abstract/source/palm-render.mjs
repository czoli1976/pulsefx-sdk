// Headless Chromium (SwiftShader WebGPU): render the procedural flame (a) as sprite-sheet frames, (b) over the CC0 palm
// photo with the palm anchor from tract-run MediaPipe landmarks, (c) audio-reactive; measure ms per frame.
import puppeteer from 'puppeteer-core';
import fs from 'fs';
const MODE = process.argv[2] || 'all';
const browser = await puppeteer.launch({executablePath: '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--enable-features=Vulkan', '--ignore-gpu-blocklist']});
const page = await browser.newPage(); page.on('pageerror', e => console.log('PAGEERR', e.message)); page.on('console', m => console.log('page:', m.text()));
await page.goto('http://127.0.0.1:8761/render/blank.html', {waitUntil: 'load'});
const out = await page.evaluate(async MODE => {
  const {FlamePass, flameQuad} = await import('/neon-abstract/palm/flame-pass.mjs');
  const {palmFrame, palmPlacement} = await import('/neon-abstract/palm/palm-anchor.mjs');
  const adapter = await navigator.gpu.requestAdapter(); const device = await adapter.requestDevice();
  device.addEventListener('uncapturederror', e => console.log('GPUERR', e.error.message));
  const format = 'rgba8unorm';
  const fp = await FlamePass.create(device, format);
  const mkTex = (w, h) => device.createTexture({size: [w, h], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING});
  const read = async (tex) => {
    const W = tex.width, H = tex.height, bpr = Math.ceil(W * 4 / 256) * 256;
    const buf = device.createBuffer({size: bpr * H, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ});
    const enc = device.createCommandEncoder(); enc.copyTextureToBuffer({texture: tex}, {buffer: buf, bytesPerRow: bpr}, [W, H]); device.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUBufferUsage.MAP_READ); const src = new Uint8Array(buf.getMappedRange()); const px = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) px.set(src.subarray(y * bpr, y * bpr + W * 4), y * W * 4); buf.unmap(); buf.destroy();
    const c = new OffscreenCanvas(W, H); c.getContext('2d').putImageData(new ImageData(px, W, H), 0, 0);
    const blob = await c.convertToBlob({type: 'image/png'}); return new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result.split(',')[1]); fr.readAsDataURL(blob); });
  };
  const res = {frames: {}, sheet: [], palm: [], audio: []};
  // (a) sprite-sheet frames: 48 @ 24 fps, 2 s loop, straight alpha on transparent (mode 1)
  if (MODE === 'all' || MODE === 'sheet') {
    const W = 256, H = 384, tex = mkTex(W, H);
    fp.set({loopSeconds: 2, heat: 0, embers: 24});
    const h = H / 1.75 * 0.985;
    for (let i = 0; i < 48; i++) {
      const enc = device.createCommandEncoder();
      enc.beginRenderPass({colorAttachments: [{view: tex.createView(), loadOp: 'clear', clearValue: [0, 0, 0, 0], storeOp: 'store'}]}).end();
      fp.modeOverride = 1;
      fp.encode(enc, tex, {time: i / 24, place: {bx: W / 2, by: H * 0.985 - 4, h}, alpha: 1, intensity: 1.0});
      device.queue.submit([enc.finish()]);
      res.sheet.push(await read(tex));
    }
    fp.modeOverride = 0;
  }
  // (b) on the palm photo + timing; (c) audio-reactive
  if (MODE === 'all' || MODE === 'palm') {
    const meta = await (await fetch('/render/palm-landmarks.json')).json(), env = await (await fetch('/render/audio-env.json')).json();
    const bg = await createImageBitmap(await (await fetch('/render/palm-bg.png')).blob());
    const W = meta.w, H = meta.h, tex = mkTex(W, H);
    const f = palmFrame(meta.landmarks, 3);
    const P = {offset: {x: 0, y: -0.35}, scale: 3.2};
    const h = P.scale * f.width, bx = f.centre[0] + P.offset.x * f.width, by = f.centre[1] + P.offset.y * f.width;
    res.place = {centre: f.centre, palmWidth: f.width, flameHeight: h, base: [bx, by], quad: flameQuad(bx, by, h, W, H)};
    fp.set({loopSeconds: 2, heat: 1, embers: 24});
    const draw = (t, I) => { device.queue.copyExternalImageToTexture({source: bg}, {texture: tex}, [W, H]); const enc = device.createCommandEncoder(); fp.encode(enc, tex, {time: t, place: {bx, by, h}, alpha: 1, intensity: I}); device.queue.submit([enc.finish()]); };
    for (let i = 0; i < 48; i++) { draw(i / 24, 1.0); res.palm.push(await read(tex)); }
    // timing: flame pass vs background upload only (both waited to GPU idle), 120 frames each
    const T = [], B = [], E = [];
    for (let i = 0; i < 130; i++) {
      let t0 = performance.now(); device.queue.copyExternalImageToTexture({source: bg}, {texture: tex}, [W, H]); await device.queue.onSubmittedWorkDone(); const tb = performance.now() - t0;
      t0 = performance.now(); const enc = device.createCommandEncoder(); fp.encode(enc, tex, {time: i / 24, place: {bx, by, h}, alpha: 1, intensity: 1}); const te = performance.now() - t0; device.queue.submit([enc.finish()]); await device.queue.onSubmittedWorkDone(); const tf = performance.now() - t0;
      if (i >= 10) { T.push(tf); B.push(tb); E.push(te); }
    }
    const st = a => { const s = [...a].sort((x, y) => x - y); return {median: +s[s.length >> 1].toFixed(2), p95: +s[Math.floor(s.length * 0.95)].toFixed(2), max: +s.at(-1).toFixed(2)}; };
    res.perf = {frames: T.length, quadPx: `${res.place.quad.w}x${res.place.quad.h}`, output: `${W}x${H}`, flamePassToGpuIdle: st(T), cpuEncode: st(E), bgUploadOnly: st(B)};
    // half-size quad timing (a smaller hand)
    const T2 = []; for (let i = 0; i < 70; i++) { device.queue.copyExternalImageToTexture({source: bg}, {texture: tex}, [W, H]); await device.queue.onSubmittedWorkDone(); const t0 = performance.now(); const enc = device.createCommandEncoder(); fp.encode(enc, tex, {time: i / 24, place: {bx, by, h: h / 2}, alpha: 1, intensity: 1}); device.queue.submit([enc.finish()]); await device.queue.onSubmittedWorkDone(); if (i >= 10) T2.push(performance.now() - t0); }
    res.perf.halfSizeFlame = st(T2);
    for (let i = 0; i < env.level.length; i++) { draw(i / env.fps, 0.35 + 1.1 * env.level[i]); res.audio.push(await read(tex)); }
  }
  res.adapter = (adapter.info ?? {}).vendor + ' ' + ((adapter.info ?? {}).architecture || '');
  return res;
}, MODE);
fs.mkdirSync('palm-frames/sheet', {recursive: true}); fs.mkdirSync('palm-frames/palm', {recursive: true}); fs.mkdirSync('palm-frames/audio', {recursive: true});
out.sheet.forEach((b, i) => fs.writeFileSync(`palm-frames/sheet/${String(i).padStart(3, '0')}.png`, Buffer.from(b, 'base64')));
out.palm.forEach((b, i) => fs.writeFileSync(`palm-frames/palm/${String(i).padStart(3, '0')}.png`, Buffer.from(b, 'base64')));
out.audio.forEach((b, i) => fs.writeFileSync(`palm-frames/audio/${String(i).padStart(3, '0')}.png`, Buffer.from(b, 'base64')));
delete out.sheet; delete out.palm; delete out.audio;
fs.writeFileSync('palm-result.json', JSON.stringify(out, null, 1)); console.log(JSON.stringify(out, null, 1));
await browser.close();
