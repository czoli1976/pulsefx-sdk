// Shared status pill. Both SDKs report the same four states through a callback:
//   idle, downloading, preparing, live.
const LABEL = {idle: 'Idle', downloading: 'Downloading', preparing: 'Preparing', live: 'Live', error: 'Error', off: 'Off'};
export function setModelState(el, state, fraction, bar) {
  if (!el) return;
  el.dataset.state = state;
  const paced = state === 'downloading' || state === 'preparing';
  const pct = Math.max(0, Math.min(100, Math.round((fraction ?? 0) * 100)));
  const text = paced ? `${LABEL[state]} ${pct}%` : (LABEL[state] || state);
  if (el.lastChild) el.lastChild.textContent = text;
  else el.textContent = text;
  if (bar) {
    bar.hidden = !paced;
    if (paced) bar.firstElementChild.style.width = `${pct}%`;
  }
}
