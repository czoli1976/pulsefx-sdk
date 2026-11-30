// models.json reader/writer that keeps the file diff-friendly: one key per line, values inline.
import fs from 'node:fs';
export const MANIFEST_URL = new URL('../models.json', import.meta.url);
export const loadManifest = () => JSON.parse(fs.readFileSync(MANIFEST_URL));
const obj = (o, ind) => '{\n' + Object.entries(o).map(([k, v]) => `${ind}  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n') + '\n' + ind + '}';
export function saveManifest(m) {
  const parts = Object.entries(m).map(([k, v]) => k === 'models'
    ? `  "models": [\n${v.map(d => '    ' + obj(d, '    ')).join(',\n')}\n  ]` : `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`);
  fs.writeFileSync(MANIFEST_URL, '{\n' + parts.join(',\n') + '\n}\n');
}
