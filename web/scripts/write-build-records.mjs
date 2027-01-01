// Rewrite the release checksums and build records from wasm that scripts/build-wasm.sh
// already produced. Does not compile, and does not touch Tract pins or pixel-lab sources.
//
//   node scripts/write-build-records.mjs
//
// SHA256SUMS lists every wasm module the build installs, plus the wasm-bindgen
// JS glue for the modules that have it. release.yml uploads those files, and
// fetch-release-wasm.sh downloads every non-comment line. Audio and face are
// C ABI and have no JS glue. The page loads the three separate modules.
// pulsefx_full.wasm is a release asset as well. A relaxed-simd audio file is
// listed only when wasm-opt installed it. This build has no second face-module wasm.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = '1.0.0-rc.1';
const release = [
  ['pulsefx_audio.wasm', 'sdk/pulsefx-audio/pulsefx_audio.wasm'],
  ['pulsefx_video_face.wasm', 'sdk/pulsefx-video/pulsefx_video_face.wasm'],
  ['pulsefx_video_bg.wasm', 'sdk/pulsefx-video/pkg/pulsefx_video_bg.wasm'],
  ['pulsefx_full.wasm', 'build/pulsefx-full/pulsefx_full.wasm'],
];
// Installed only when wasm-opt accepts the module. Not a second face wasm.
const optionalRelease = [
  ['pulsefx_audio+relaxed-simd.wasm', 'build/relaxed/pulsefx_audio.wasm'],
];
// wasm-bindgen glue. Audio and face have none.
const glueRelease = [
  ['pulsefx_video.js', 'sdk/pulsefx-video/pkg/pulsefx_video.js'],
  ['pulsefx_full.js', 'build/pulsefx-full/pulsefx_full.js'],
];

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}
function describe(name, rel) {
  const path = resolve(root, rel);
  if (!existsSync(path)) return null;
  return {name, path: rel, bytes: statSync(path).size, sha256: sha256(path), releaseAsset: true};
}
function git(args) {
  try { return execFileSync('git', args, {encoding: 'utf8'}).trim(); }
  catch { return ''; }
}
function toolVersion(cmd, args) {
  try { return execFileSync(cmd, args, {encoding: 'utf8'}).split('\n')[0].trim(); }
  catch { return ''; }
}

const tractDir = process.env.TRACT_DIR || resolve(root, 'third_party/tract');
let tractCommit = process.env.TRACT_COMMIT || '';
let tractVersion = '';
if (existsSync(resolve(tractDir, '.git'))) {
  tractCommit = tractCommit || git(['-C', tractDir, 'rev-parse', 'HEAD']);
  const cargo = readFileSync(resolve(tractDir, 'Cargo.toml'), 'utf8');
  tractVersion = /^tract = \{ version = "([^"]+)"/m.exec(cargo)?.[1] || '';
}
if (!tractCommit) {
  const pinned = readFileSync(resolve(root, 'sdk/pulsefx-audio/tract-pulse-wasm/Cargo.toml'), 'utf8');
  tractCommit = /rev = "([0-9a-f]{40})"/.exec(pinned)?.[1] || '';
}
const dirty = existsSync(resolve(tractDir, '.git')) && git(['-C', tractDir, 'status', '--porcelain']).length > 0;
const rustc = toolVersion('rustc', ['--version']).replace(/^rustc\s+/, '');
const wasmOpt = (toolVersion('wasm-opt', ['--version']).match(/\d+/) || [''])[0];
const builtAt = new Date().toISOString();

const modules = [];
for (const [name, rel] of release) {
  const row = describe(name, rel);
  if (!row) {
    console.error(`error: missing ${rel}. Run scripts/build-wasm.sh first.`);
    process.exit(1);
  }
  modules.push(row);
}
for (const [name, rel] of optionalRelease) {
  const row = describe(name, rel);
  if (row) modules.push(row);
}
for (const [name, rel] of glueRelease) {
  const row = describe(name, rel);
  if (!row) {
    console.error(`error: missing JS glue ${rel}. Run scripts/build-wasm.sh first.`);
    process.exit(1);
  }
  modules.push(row);
}

const header = [
  `# sha256  path  version=${VERSION} tract=${tractCommit} rustc=${rustc} wasm-opt=${wasmOpt}`,
  '# Release assets for v1.0.0-rc.1. fetch-release-wasm.sh downloads every non-comment line.',
  '# Four wasm modules, plus wasm-bindgen JS glue. Audio and face are C ABI and have no JS glue.',
  '# The page loads the three separate modules. pulsefx_full.wasm is a release asset too.',
];
const sums = `${header.join('\n')}\n${modules.filter(m => m.releaseAsset).map(m => `${m.sha256}  ${m.path}`).join('\n')}\n`;
writeFileSync(resolve(root, 'SHA256SUMS'), sums);

const byName = Object.fromEntries(modules.map(m => [m.name, {bytes: m.bytes, sha256: m.sha256, path: m.path, releaseAsset: m.releaseAsset}]));
const buildJson = {
  version: VERSION,
  tract: tractVersion || null,
  commit: tractCommit,
  dirty,
  note: dirty
    ? 'Checkout matches the pin, then scripts/patch-pixel-lab-nnef.py edits pixel-lab in the build tree. That patch is not committed upstream.'
    : 'Recorded by scripts/write-build-records.mjs from the wasm on disk.',
  rustc,
  wasmOpt,
  builtAt,
  modules: byName,
  gluePostprocess: 'scripts/harden-wasm-glue.mjs: static dispatch for the pinned Tract subgroup hook; WASM unchanged',
};
writeFileSync(resolve(root, 'sdk/pulsefx-video/pkg/BUILD.json'), `${JSON.stringify(buildJson, null, 2)}\n`);

mkdirSync(resolve(root, 'build'), {recursive: true});
writeFileSync(resolve(root, 'build/WASM-RECORDS.json'), `${JSON.stringify({version: VERSION, tract: tractVersion, commit: tractCommit, dirty, rustc, wasmOpt, builtAt, modules}, null, 2)}\n`);

const video = modules.find(m => m.name === 'pulsefx_video_bg.wasm');
const face = modules.find(m => m.name === 'pulsefx_video_face.wasm');
const audio = modules.find(m => m.name === 'pulsefx_audio.wasm');
const videoManifestPath = resolve(root, 'sdk/fx-inference/models.json');
let videoManifest = readFileSync(videoManifestPath, 'utf8');
videoManifest = videoManifest.replace(
  /("pulsefx_video_bg\.wasm": \{"sha256": ")[0-9a-f]{64}(", "bytes": )\d+/,
  `$1${video.sha256}$2${video.bytes}`,
);
videoManifest = videoManifest.replace(
  /("pulsefx_video_face\.wasm": \{"sha256": ")[0-9a-f]{64}(", "bytes": )\d+/,
  `$1${face.sha256}$2${face.bytes}`,
);
const wasmNote = `sha256 of the served wasm files (pulsefx-core/load-wasm.mjs keys the fx-wasm Cache Storage entry by it and refuses a mismatch). pulsefx_video_bg.wasm is sdk/pulsefx-video/pkg (tract ${tractVersion || 'unknown'} ${tractCommit.slice(0, 7)}, recorded ${builtAt}). pulsefx_video_face.wasm is the Tract CPU wasm the face worker loads. Rebuilding either changes its hash: node scripts/write-build-records.mjs.`;
videoManifest = videoManifest.replace(/("_wasmNote": ")[^"]*(")/, `$1${wasmNote}$2`);
writeFileSync(videoManifestPath, videoManifest);

const audioManifestPath = resolve(root, 'sdk/pulsefx-audio/models.json');
let audioManifest = readFileSync(audioManifestPath, 'utf8');
audioManifest = audioManifest.replace(
  /("pulsefx_audio\.wasm": ")[0-9a-f]{64}(")/,
  `$1${audio.sha256}$2`,
);
audioManifest = audioManifest.replace(
  /("wasmSha256": ")[0-9a-f]{64}(")/,
  `$1${audio.sha256}$2`,
);
writeFileSync(audioManifestPath, audioManifest);

for (const m of modules) console.log(`${m.releaseAsset ? 'release' : 'built  '}  ${m.bytes}  ${m.sha256}  ${m.path}`);
console.log(`version ${VERSION}`);
console.log(`tract ${tractVersion} ${tractCommit} dirty=${dirty}`);
