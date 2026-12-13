// Headless check for 1.0.0-rc.1. Not part of ./test.sh.
//   node scripts/browser-rc-check.mjs chrome
//   node scripts/browser-rc-check.mjs firefox
// Serves the playground itself on 127.0.0.1:8765 unless PULSEFX_PORT is set and a server is already up.
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';

const require = createRequire('/tmp/pptr/node_modules/puppeteer-core/package.json');
const puppeteer = require('puppeteer-core');
const which = process.argv[2] || 'chrome';
const port = process.env.PULSEFX_PORT || '8765';
const outDir = process.env.PULSEFX_SHOTS || `/tmp/pulsefx-browser-${which}`;
mkdirSync(outDir, {recursive: true});

const browsers = {
  chrome: {
    executablePath: '/usr/bin/google-chrome',
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--enable-unsafe-webgpu',
      '--enable-features=Vulkan,UseSkiaRenderer',
      '--use-angle=swiftshader',
      '--autoplay-policy=no-user-gesture-required',
    ],
  },
  firefox: {
    browser: 'firefox',
    executablePath: '/tmp/firefox/firefox',
    extraPrefsFirefox: {
      'dom.webgpu.enabled': true,
      'gfx.webrender.all': true,
      'media.autoplay.default': 0,
    },
  },
};

let server;
if (!process.env.PULSEFX_PORT) {
  server = spawn('python3', ['samples/playground/serve.py', port], {
    env: {...process.env, FX_SDK_ROOT: `${process.cwd()}/sdk`},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise(r => setTimeout(r, 400));
}

const browser = await puppeteer.launch({
  headless: true,
  ...browsers[which],
});
const page = await browser.newPage();
await page.setViewport({width: 1280, height: 720});
const logs = [];
page.on('console', m => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', e => logs.push(`[pageerror] ${e.message}`));

const url = `http://127.0.0.1:${port}/samples/playground/?source=sample720&autostart=0&props=party-hat`;
const result = {browser: which, url, startedAt: new Date().toISOString()};
try {
  await page.goto(url, {waitUntil: 'domcontentloaded', timeout: 60000});
  result.webgpu = await page.evaluate(async () => {
    if (!navigator.gpu) return {hasGpu: false};
    const adapter = await navigator.gpu.requestAdapter();
    return {hasGpu: true, adapter: Boolean(adapter)};
  });
  await page.click('#startStop');
  result.video = await page.waitForFunction(() => {
    const live = window.__fx?.live?.();
    if (!live) return false;
    const sent = live.stats?.sent ?? 0;
    const masks = window.__fx?.stats?.masks ?? 0;
    if (sent > 0 || masks > 0 || live.stats?.outputFrames > 0) return live;
    return false;
  }, {timeout: 90000}).then(h => h.jsonValue()).catch(error => ({error: String(error).slice(0, 500)}));
  result.face = await page.evaluate(() => {
    const text = document.getElementById('prStats')?.textContent || '';
    const props = window.__fx?.stats?.props || null;
    return {text, props};
  });
  const audioButton = await page.$('#fxaStart');
  if (audioButton) {
    await audioButton.click();
    result.audio = await page.waitForFunction(() => {
      const a = window.__fxAudio?.fx?.getStats?.()?.audio;
      if (!a) return false;
      if (a.model?.id || a.modelError) return a;
      return false;
    }, {timeout: 45000}).then(h => h.jsonValue()).catch(error => ({error: String(error).slice(0, 500)}));
  } else result.audio = {error: 'no #fxaStart'};
  await page.screenshot({path: `${outDir}/page.png`});
} catch (error) {
  result.fatal = String(error && error.stack || error).slice(0, 2000);
}
result.logs = logs.slice(-80);
writeFileSync(`${outDir}/result.json`, JSON.stringify(result, null, 2));
console.log(JSON.stringify({
  browser: which,
  webgpu: result.webgpu,
  video: result.video && (result.video.error || {modelId: result.video.modelId, sent: result.video.stats?.sent, outputFrames: result.video.stats?.outputFrames}),
  face: result.face && {text: result.face.text, error: result.face.props?.face?.error, tracked: result.face.props?.face?.tracked},
  audio: result.audio && (result.audio.error || {id: result.audio.model?.id, modelError: result.audio.modelError, framesRun: result.audio.model?.framesRun}),
  fatal: result.fatal || null,
}, null, 2));
await browser.close();
if (server) server.kill();
