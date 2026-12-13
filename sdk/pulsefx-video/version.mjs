// SDK version and build identity.
/** Release candidate. Stable 1.0.0 is not tagged. */
export const VERSION = '1.0.0-rc.1';
/** Release tag this tree is built for. The Tract commit is pkg/BUILD.json, written by scripts/write-build-records.mjs. */
export const BUILD_COMMIT = 'v1.0.0-rc.1';

let build;
/** {tract, tractCommit, builtAt?} from pulsefx-video/pkg/BUILD.json, written next to the tract-wgpu wasm by the local build
 *  (node scripts/write-build-records.mjs). Resolves to {tract: null, tractCommit: null} when the file is missing. */
export function buildInfo() {
  build ??= fetch(new URL('./pkg/BUILD.json', import.meta.url))
    .then(r => (r.ok ? r.json() : {}))
    .catch(() => ({}))
    .then(j => Object.freeze({sdk: VERSION, sdkCommit: BUILD_COMMIT, tract: j.tract ?? null, tractCommit: j.commit ?? j.tractCommit ?? null, builtAt: j.builtAt ?? null}));
  return build;
}
/** "PulseFX SDK 1.0.0-rc.1 · v1.0.0-rc.1 · tract <version> (<commit>)" */
export const versionLine = b => `PulseFX SDK ${VERSION} · ${BUILD_COMMIT} · tract ${b?.tract ?? 'unknown'}${b?.tractCommit ? ` (${b.tractCommit})` : ''}`;
