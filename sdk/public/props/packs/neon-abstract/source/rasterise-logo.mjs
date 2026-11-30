// Rasterise the official Tract SVGs (sonos/tract assets/tract-logo, read-only copy) to large transparent PNGs via headless Chrome.
import puppeteer from 'puppeteer-core'; import fs from 'fs';
const b = await puppeteer.launch({executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox']});
const p = await b.newPage();
for (const [name, w, h] of [['tract-vertical-white', 690, 900], ['tract-icon-white', 900, 900]]) {
  const svg = fs.readFileSync(`../tract-logo-src/${name}.svg`, 'utf8');
  await p.setViewport({width: w, height: h});
  await p.setContent(`<html><body style="margin:0;background:transparent"><img style="display:block;width:${w}px;height:${h}px" src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}"></body></html>`);
  await p.screenshot({path: `../tract-logo-src/${name}-${w}x${h}.png`, omitBackground: true});
}
await b.close();
