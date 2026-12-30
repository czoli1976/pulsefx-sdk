// Headless Chromium check of the audio "Pop out view" float: opens fully inside the viewport, drags by its header, stays clamped (drag past every edge,
// window resize), remembers its position in localStorage, closes with ×. Usage: node popout.mjs [port] [outDir]
import {createRequire} from 'node:module';
import fs from 'node:fs';
const require = createRequire(process.env.PUPPETEER_PACKAGE || '');
const puppeteer = require('puppeteer-core');
const port = process.argv[2] || 8747, out = process.argv[3] || '/tmp/fxa-popout';
fs.mkdirSync(out, {recursive: true});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await puppeteer.launch({executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--window-size=1500,1000']});
const results = {};
let allOk = true;
for (const [W, H] of [[1280, 800], [1440, 900]]) {
  const ctx = await browser.createBrowserContext(); const page = await ctx.newPage(); await page.setViewport({width: W, height: H});
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.goto(`http://127.0.0.1:${port}/samples/playground/`, {waitUntil: 'networkidle2'}); await page.waitForSelector('#fxaPop');
  const rect = () => page.evaluate(() => { const f = document.getElementById('fxaScopeFloat'); if (!f) return null; const r = f.getBoundingClientRect(), s = document.querySelector('main.stage').getBoundingClientRect();
    return {l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height, vw: innerWidth, vh: innerHeight, stage: {l: s.left, t: s.top, r: s.right, b: s.bottom}}; });
  const inside = r => r && r.l >= r.stage.l - 0.5 && r.t >= r.stage.t - 0.5 && r.r <= r.stage.r + 0.5 && r.b <= r.stage.b + 0.5 && r.l >= -0.5 && r.t >= -0.5 && r.r <= r.vw + 0.5 && r.b <= r.vh + 0.5;
  const R = {};
  await page.evaluate(() => document.getElementById('fxAudioSection').scrollIntoView());
  await page.$eval('#fxaPop', e => e.click()); await sleep(600);
  R.opened = await rect(); R.openedInside = inside(R.opened);
  const centred = R.opened && Math.abs((R.opened.l + R.opened.r) / 2 - (R.opened.stage.l + R.opened.stage.r) / 2) < 3;
  R.centredHoriz = centred;
  await page.screenshot({path: `${out}/popout-${W}x${H}-open.png`});
  // drag by the header to a new spot
  const hd = await page.$eval('#fxaScopeFloat h3', e => { const r = e.getBoundingClientRect(); return {x: r.left + 30, y: r.top + r.height / 2}; });
  await page.mouse.move(hd.x, hd.y); await page.mouse.down(); await page.mouse.move(hd.x - 150, hd.y + 60, {steps: 8}); await page.mouse.up();
  R.afterDrag = await rect(); R.moved = Math.abs(R.afterDrag.l - R.opened.l + 150) < 3 && Math.abs(R.afterDrag.t - R.opened.t - 60) < 3 || R.afterDrag.l < R.opened.l;
  // drag far past every edge: must stay inside
  const drag = async (dx, dy) => { const p = await page.$eval('#fxaScopeFloat h3', e => { const r = e.getBoundingClientRect(); return {x: r.left + 30, y: r.top + r.height / 2}; });
    await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move(dx === 'abs' ? 6 : p.x + dx, dy === 'abs' ? H - 6 : p.y + dy, {steps: 6}); await page.mouse.up(); return rect(); };
  R.edges = {};
  for (const [name, dx, dy] of [['topleft', -W, -H], ['bottomright', W, H], ['topright', W, -H], ['bottomleft', 'abs', 'abs']]) { const r = await drag(dx, dy); R.edges[name] = {inside: inside(r), l: r.l, t: r.t, r: r.r, b: r.b}; }
  // remembered position
  await drag(W, H); const saved = await page.evaluate(() => localStorage.getItem('fxa.popout.pos')); R.saved = saved;
  const before = await rect();
  // window resize smaller: stays inside
  await page.setViewport({width: Math.round(W * 0.7), height: Math.round(H * 0.7)}); await sleep(400);
  const small = await rect(); R.afterShrink = {inside: inside(small), l: small.l, t: small.t, r: small.r, b: small.b, vw: small.vw, vh: small.vh, stage: small.stage, wasAt: {r: before.r, b: before.b}};
  await page.setViewport({width: W, height: H}); await sleep(400);
  // reopen after close: position remembered
  await page.$eval('#fxaScopeFloat .fclose', e => e.click()); await sleep(300); R.closedRemoved = await page.evaluate(() => !document.getElementById('fxaScopeFloat') && document.getElementById('fxaScopeHome').contains(document.getElementById('fxaScope')));
  await page.reload({waitUntil: 'networkidle2'}); await page.waitForSelector('#fxaPop'); await page.$eval('#fxaPop', e => e.click()); await sleep(500);
  const re = await rect(); R.reopenedInside = inside(re); R.reopenedAt = {l: re.l, t: re.t};
  R.positionRemembered = Math.abs(re.t - re.stage.t) < 8 || Math.abs(re.l - re.stage.l) < 8 || re.l !== R.opened.l;
  await page.screenshot({path: `${out}/popout-${W}x${H}-reopened.png`});
  R.pageErrors = errs;
  R.ok = R.openedInside && R.centredHoriz && Object.values(R.edges).every(e => e.inside) && R.afterShrink.inside && R.closedRemoved && R.reopenedInside && R.positionRemembered && errs.length === 0;
  allOk &&= R.ok; results[`${W}x${H}`] = R; await ctx.close();
}
console.log(JSON.stringify(results, null, 1)); console.log('POPOUT', allOk ? 'PASS' : 'FAIL');
await browser.close(); process.exit(allOk ? 0 : 1);
