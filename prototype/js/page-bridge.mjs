// Cross-panel link for the live page. Not a test hook: it is not attached to window.
export const pageLink = {
  audio: null,
  videoLive: () => null,
};

export const exposeTestHooks = /^(localhost|127\.0\.0\.1|\[?::1\]?)$/.test(globalThis.location?.hostname || '');
