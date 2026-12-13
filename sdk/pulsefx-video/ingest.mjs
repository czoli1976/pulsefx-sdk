// How a camera frame reaches the compositor and the segmenter.
// auto (the default) sends a VideoFrame when both GPU devices can import one and the
// segmenter exports run_frame. Otherwise, including Firefox and Safari when import fails,
// it sends an ImageBitmap. videoframe forces the VideoFrame path and still falls back.
// canvas always sends an ImageBitmap.

export const INGEST_MODES = Object.freeze(['auto', 'videoframe', 'canvas']);

export function resolveIngest({requested = 'auto', devicesImport = false, runFrame = false} = {}) {
  if (!INGEST_MODES.includes(requested)) {
    throw new RangeError(`ingest must be one of ${INGEST_MODES.join(', ')}, got ${JSON.stringify(requested)}`);
  }
  if (requested === 'canvas') return Object.freeze({requested, effective: 'canvas', reason: 'forced'});
  const can = devicesImport === true && runFrame === true;
  if (can) {
    const reason = requested === 'auto' ? 'both devices import a video frame' : 'forced';
    return Object.freeze({requested, effective: 'videoframe', reason});
  }
  const reason = runFrame !== true
    ? 'segmenter has no video-frame ingest'
    : 'this browser cannot import a video frame on both devices';
  return Object.freeze({requested, effective: 'canvas', reason});
}
