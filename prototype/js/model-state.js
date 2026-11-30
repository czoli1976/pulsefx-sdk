// Shared status-pill helper for the segmentation model picker (#mState) and the
// noise-suppression model picker (#fxaState). Same labels and the same CSS.
//
// Label set (video, reused for audio):
//   idle         — not started / nothing selected
//   downloading  — weights are being fetched (video also shows a percent)
//   preparing    — model is initialising (video)
//   switching    — a live swap is in progress (video)
//   loading      — audio alias of downloading/preparing/switching while an NS model is fetched or taking over
//   ready        — loaded and, when live, actually processing (video uses 'ready' while the model is running; audio maps 'running'/'live' to 'ready')
//   error        — LOAD ERROR for the selected model
//   off          — audio only: "None: no noise suppression", or the NS master toggle is off
export function setModelState(el, state, fraction, bar) {
  if (!el) return;
  el.dataset.state = state;
  const text = state === 'downloading' ? `downloading ${Math.round((fraction ?? 0) * 100)}%` : state;
  if (el.lastChild) el.lastChild.textContent = text;
  else el.textContent = text;
  if (bar) {
    bar.hidden = state !== 'downloading';
    if (state === 'downloading') bar.firstElementChild.style.width = `${((fraction ?? 0) * 100).toFixed(0)}%`;
  }
}
