// SDK version and build identity.
/** SDK version. 0.1.0 is the INITIAL version number given to this prototype SDK (no release has been made). */
export const VERSION = '0.1.0';
/** The fx-sdk commit this tree is built from. b8ede2c is the pixellab-port branch head; "+local" marks this batch's
 *  changes, which are not committed. Replace when the tree is committed. */
export const BUILD_COMMIT = 'b8ede2c+local';

let build;
/** {tract, tractCommit, builtAt?} from fx-video/pkg/BUILD.json, written next to the tract-wgpu wasm by the local build
 *  (node fx-video/write-build-json.mjs). Resolves to {tract: null, tractCommit: null} when the file is missing. */
export function buildInfo() {
  build ??= fetch(new URL('./pkg/BUILD.json', import.meta.url))
    .then(r => (r.ok ? r.json() : {}))
    .catch(() => ({}))
    .then(j => Object.freeze({sdk: VERSION, sdkCommit: BUILD_COMMIT, tract: j.tract ?? null, tractCommit: j.commit ?? j.tractCommit ?? null, builtAt: j.builtAt ?? null}));
  return build;
}
/** "FX SDK 0.1.0 · b8ede2c+local · tract 0.23.12-pre (7585828)" */
export const versionLine = b => `FX SDK ${VERSION} · ${BUILD_COMMIT} · tract ${b?.tract ?? 'unknown'}${b?.tractCommit ? ` (${b.tractCommit})` : ''}`;
