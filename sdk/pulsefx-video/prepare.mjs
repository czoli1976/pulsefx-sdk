// Whether a finished size-only prepare already covers this init.
// When it does, init must not download weights, build the plan, or warm up again.
// RVM's plan is the camera size. Every other model has a fixed network size, so the
// output canvas can change without a reload.
export function segmenterCovers(ready, {modelId, width, height, kind} = {}) {
  if (!ready || ready.modelId !== modelId) return false;
  if (kind === 'rvm' && (ready.width !== width || ready.height !== height)) return false;
  return true;
}
