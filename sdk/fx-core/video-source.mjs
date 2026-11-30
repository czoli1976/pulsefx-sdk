// Chrome keeps the previous currentSrc with readyState 0 if a video's src is only
// overwritten. Removing the attribute and calling load() is what lets the next
// assignment start. The same rule covers the camera preview and a background video.

export function releaseVideoSource(video) {
  if (!video) return;
  if (video.srcObject) video.srcObject = null;
  if (video.pause) video.pause();
  if (video.getAttribute?.('src')) {
    video.removeAttribute('src');
    video.load();
  }
}

// Do not skip this because currentSrc still names the file. After
// releaseVideoSource, Chrome can report the old currentSrc while readyState is 0.
export function assignVideoSource(video, url) {
  video.src = url;
}
