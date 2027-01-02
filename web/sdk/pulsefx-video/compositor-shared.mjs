// Shared compositor helpers. The WebGL2 path uses these so its JS does not
// copy the WebGPU compositor's colour, ring, and picture-selection blocks.

export function parseHexColour(hex) {
  const value = Number.parseInt(String(hex).replace('#', ''), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255].map(channel => channel / 255);
}

export function coverRect(srcW, srcH, dstW, dstH) {
  const scale = Math.max(dstW / srcW, dstH / srcH);
  const width = dstW / scale;
  const height = dstH / scale;
  return {
    sx: (srcW - width) / 2,
    sy: (srcH - height) / 2,
    sw: width,
    sh: height,
  };
}

export function nextRingSlot(ring, frameId, maskFrameId, inferenceFrameId, ringSlot) {
  const keep = new Set([maskFrameId, inferenceFrameId].filter(id => id >= 0 && id !== frameId));
  const index = ringSlot(ring.map(slot => slot.frameId), frameId, keep);
  if (index < 0) return null;
  const slot = ring[index];
  slot.frameId = frameId;
  return slot;
}
