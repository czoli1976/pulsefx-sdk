// Writes pulsefx-video/pkg/BUILD.json after building the tract-wgpu wasm into pulsefx-video/pkg (see README "pkg/").
//   node pulsefx-video/write-build-json.mjs /path/to/tract            # reads the version from tract's Cargo.toml and `git rev-parse`
//   node pulsefx-video/write-build-json.mjs --tract 0.23.12-pre --commit 7585828   # or give them explicitly
// Reads tract only; never writes to it.
import {readFileSync, writeFileSync, existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
let tract = flag('tract'), commit = flag('commit');
const dir = args.find(a => !a.startsWith('--') && a !== tract && a !== commit);
if (dir) {
  const cargo = readFileSync(`${dir}/Cargo.toml`, 'utf8');
  tract ??= /^tract = \{ version = "([^"]+)"/m.exec(cargo)?.[1];
  commit ??= execFileSync('git', ['-C', dir, 'rev-parse', '--short=7', 'HEAD'], {encoding: 'utf8'}).trim();
}
if (!tract || !commit) { console.error('usage: write-build-json.mjs <tract dir> | --tract <version> --commit <sha>'); process.exit(1); }
const out = new URL('./pkg/BUILD.json', import.meta.url);
if (!existsSync(new URL('./pkg/', import.meta.url))) { console.error('pulsefx-video/pkg does not exist: build the wasm first'); process.exit(1); }
writeFileSync(out, JSON.stringify({tract, commit, builtAt: new Date().toISOString()}, null, 2) + '\n');
console.log(`wrote ${out.pathname}: tract ${tract} (${commit})`);
