// node ab-diff.mjs <dirA (reference)> <dirB>: max |a-b| and SNR = 10 log10(sum a^2 / sum (a-b)^2) per file; also from 0.5 s on.
import fs from 'node:fs';
const [A, B] = process.argv.slice(2);
const rows = [];
for (const f of fs.readdirSync(A).filter(f => f.endsWith('.f32')).sort()) {
  if (!fs.existsSync(`${B}/${f}`)) continue;
  const a = new Float32Array(fs.readFileSync(`${A}/${f}`).buffer.slice(0)), b = new Float32Array(fs.readFileSync(`${B}/${f}`).buffer.slice(0));
  let m = 0, se = 0, sa = 0, mi = -1;
  for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d > m) { m = d; mi = i; } se += d * d; sa += a[i] * a[i]; }
  rows.push({file: f.replace('.f32', ''), maxAbs: +m.toExponential(2), atSec: +(mi / 48000).toFixed(3), snrDb: se ? +(10 * Math.log10(sa / se)).toFixed(1) : Infinity, identical: se === 0});
}
console.table(rows);
