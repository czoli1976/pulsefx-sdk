// Device loss: Segmenter.rebind rebuilds the GPU runnable and the mask matches the pre-loss frame.
// Runs in headless Chrome. This machine's adapter is SwiftShader when WebGPU is available.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {existsSync, readFileSync} from 'node:fs';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../..', import.meta.url));
const bgWasm = path.join(root, 'sdk/pulsefx-video/pkg/pulsefx_video_bg.wasm');
const fullWasm = path.join(root, 'build/pulsefx-full/pulsefx_full.wasm');
const glue = path.join(root, 'sdk/pulsefx-video/pkg/pulsefx_video.js');
const modelPath = path.join(root, 'samples/playground/weights/pp_humanseg_v2.nnef.tgz');
const chrome = '/opt/google/chrome/chrome';

function exportNames(file) {
  const mod = new WebAssembly.Module(readFileSync(file));
  return WebAssembly.Module.exports(mod).map(entry => entry.name);
}

function puppeteer() {
  try {
    return createRequire('/tmp/pptr/node_modules/puppeteer-core/package.json')('puppeteer-core');
  } catch {
    return null;
  }
}

test('video_bg and pulsefx_full export segmenter_rebind', t => {
  if (!existsSync(bgWasm) || !existsSync(fullWasm)) {
    t.skip('wasm not built');
    return;
  }
  for (const file of [bgWasm, fullWasm]) {
    const names = exportNames(file);
    assert.ok(names.includes('segmenter_rebind'), `${path.basename(file)} missing segmenter_rebind`);
    assert.ok(names.includes('segmenter_on_device_lost'), `${path.basename(file)} missing segmenter_on_device_lost`);
  }
});

test('segmenter rebind after device.destroy matches the pre-loss mask', {timeout: 600000}, async (t) => {
  if (!existsSync(bgWasm) || !existsSync(glue)) {
    t.skip('pulsefx_video_bg.wasm is not built');
    return;
  }
  if (!existsSync(modelPath)) {
    t.skip('pp_humanseg_v2.nnef.tgz is not present');
    return;
  }
  if (!existsSync(chrome)) {
    t.skip('Chrome is not installed');
    return;
  }
  const browserLib = puppeteer();
  if (!browserLib) {
    t.skip('puppeteer-core is not installed');
    return;
  }
  const port = 18765;
  const server = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], {
    cwd: root,
    stdio: 'ignore',
  });
  let browser;
  try {
    await new Promise(resolve => setTimeout(resolve, 300));
    browser = await browserLib.launch({
      executablePath: chrome,
      headless: 'new',
      protocolTimeout: 600000,
      args: [
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--enable-unsafe-webgpu',
        '--ignore-gpu-blocklist',
        '--enable-features=WebGPU',
        '--enable-webgpu-developer-features',
        `--user-data-dir=/tmp/pulsefx-rebind-${process.pid}`,
      ],
    });
    const page = await browser.newPage();
    const logs = [];
    page.on('pageerror', error => logs.push(String(error)));
    page.on('console', message => logs.push(message.text()));
    await page.goto(`http://127.0.0.1:${port}/`, {waitUntil: 'domcontentloaded'});
    const result = await page.evaluate(async () => {
      const mark = step => console.log(`rebind-step ${step} ${Date.now()}`);
      mark('start');
      if (!navigator.gpu) return {skipped: 'navigator.gpu is null'};
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) return {skipped: 'requestAdapter returned null'};
      const info = adapter.info || {};
      const adapterInfo = {
        vendor: info.vendor || '',
        architecture: info.architecture || '',
        device: info.device || '',
        description: info.description || '',
        fallback: Boolean(adapter.isFallbackAdapter),
      };
      const origin = location.origin;
      const ns = await import(`${origin}/sdk/pulsefx-video/pkg/pulsefx_video.js`);
      await ns.default(`${origin}/sdk/pulsefx-video/pkg/pulsefx_video_bg.wasm`);
      const modelBytes = new Uint8Array(await (await fetch(`${origin}/samples/playground/weights/pp_humanseg_v2.nnef.tgz`)).arrayBuffer());
      const width = 256;
      const height = 144;
      mark('wasm-ready');
      const segmenter = await ns.Segmenter.create(modelBytes, width, height, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5], false);
      mark('created');
      if (typeof segmenter.rebind !== 'function') return {adapterInfo, error: 'segmenter.rebind is not a function'};
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext('2d');
      const gradient = ctx.createLinearGradient(0, 0, width, height);
      gradient.addColorStop(0, '#204060');
      gradient.addColorStop(1, '#e0c080');
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = '#f0d0c0';
      ctx.beginPath();
      ctx.ellipse(128, 70, 40, 55, 0, 0, Math.PI * 2);
      ctx.fill();
      async function readMask(gpu, texture) {
        const bytesPerRow = Math.ceil((texture.width * 4) / 256) * 256;
        const buffer = gpu.createBuffer({
          size: bytesPerRow * texture.height,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        });
        const encoder = gpu.createCommandEncoder();
        encoder.copyTextureToBuffer({texture}, {buffer, bytesPerRow}, [texture.width, texture.height, 1]);
        gpu.queue.submit([encoder.finish()]);
        await gpu.queue.onSubmittedWorkDone();
        await buffer.mapAsync(GPUMapMode.READ);
        const raw = new Uint8Array(buffer.getMappedRange());
        const out = new Uint8Array(texture.width * texture.height * 4);
        for (let y = 0; y < texture.height; y++) {
          out.set(raw.subarray(y * bytesPerRow, y * bytesPerRow + texture.width * 4), y * texture.width * 4);
        }
        buffer.unmap();
        buffer.destroy();
        return out;
      }
      segmenter.run(canvas);
      const beforeDevice = segmenter.device();
      const before = await readMask(beforeDevice, segmenter.mask_texture());
      mark('read-before');
      beforeDevice.destroy();
      await segmenter.rebind();
      mark('rebound');
      const afterDevice = segmenter.device();
      segmenter.run(canvas);
      const after = await readMask(afterDevice, segmenter.mask_texture());
      let maxAbs = 0;
      for (let i = 0; i < before.length; i++) maxAbs = Math.max(maxAbs, Math.abs(before[i] - after[i]));
      let sum = 0;
      for (let i = 0; i < before.length; i++) sum += before[i];
      return {adapterInfo, maxAbs, pixels: before.length / 4, beforeMean: sum / before.length, sameDevice: beforeDevice === afterDevice};
    });
    if (result?.skipped) {
      t.skip(result.skipped);
      return;
    }
    if (result?.error) assert.fail(`${result.error}\n${logs.join('\n')}`);
    console.log(JSON.stringify({adapter: result.adapterInfo, maxAbs: result.maxAbs, pixels: result.pixels, beforeMean: result.beforeMean}));
    assert.equal(result.sameDevice, false);
    assert.equal(result.maxAbs, 0, `max abs mask diff ${result.maxAbs}`);
    assert.ok(result.beforeMean > 0, 'pre-loss mask was empty');
  } catch (error) {
    assert.fail(`${error?.stack || error}\n${logs.join('\n')}`);
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
});
