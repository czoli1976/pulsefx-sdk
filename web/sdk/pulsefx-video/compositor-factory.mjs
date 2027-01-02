// Pick the live compositor. WebGPU stays the default. WebGL2 is the fallback
// when WebGPU is missing or the caller asks for it.
import {resolveCompositorBackend} from './compositor-backend.mjs';

export async function createLiveCompositor({backend = 'auto', device, gl, maskTexture, canvas, win = globalThis} = {}) {
  const resolved = backend === 'webgpu' || backend === 'webgl2' ? backend : resolveCompositorBackend(backend, win);
  if (resolved === 'webgl2') {
    const {WebGL2Compositor} = await import('./compositor-webgl2.js');
    const context = gl ?? canvas.getContext('webgl2', {antialias: false, premultipliedAlpha: false});
    const compositor = await WebGL2Compositor.create(context, maskTexture, canvas);
    return compositor;
  }
  const {Compositor} = await import('./compositor.js');
  const compositor = await Compositor.create(device, maskTexture, canvas);
  compositor.backend = 'webgpu';
  compositor.submitted = () => device.queue.onSubmittedWorkDone();
  return compositor;
}
