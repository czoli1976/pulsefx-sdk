import puppeteer from '/workspace/fx-mockup/pptr/node_modules/puppeteer-core/lib/puppeteer/puppeteer-core.js';
import {pathToFileURL} from 'node:url';
import path from 'node:path';

const dir = '/workspace/fx-mockups/unified-controls';
const html = pathToFileURL(path.join(dir, 'mockup.html')).href;

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome',
  args: ['--no-sandbox', '--disable-gpu', '--font-render-hinting=none'],
});
const page = await browser.newPage();
await page.goto(html, {waitUntil: 'load'});
await page.evaluate(() => document.fonts?.ready);
// Measure content
const pageBox = await page.$eval('#page', el => {
  const r = el.getBoundingClientRect();
  return {width: Math.ceil(r.width), height: Math.ceil(r.height)};
});
console.log('page box', pageBox);
await page.setViewport({width: pageBox.width, height: pageBox.height, deviceScaleFactor: 2});
await page.reload({waitUntil: 'load'});
await page.evaluate(() => document.fonts?.ready);

await page.screenshot({
  path: path.join(dir, 'overview.png'),
  type: 'png',
  clip: {x: 0, y: 0, width: pageBox.width, height: pageBox.height},
});
console.log('wrote overview.png');

for (const id of ['a', 'b', 'c', 'd']) {
  const el = await page.$(`#frame-${id}`);
  const box = await el.boundingBox();
  const clip = {
    x: Math.max(0, Math.floor(box.x) - 8),
    y: Math.max(0, Math.floor(box.y) - 8),
    width: Math.ceil(box.width) + 16,
    height: Math.ceil(box.height) + 16,
  };
  await page.screenshot({
    path: path.join(dir, `frame-${id}.png`),
    type: 'png',
    clip,
  });
  console.log(`wrote frame-${id}.png`, clip);
}

await browser.close();
