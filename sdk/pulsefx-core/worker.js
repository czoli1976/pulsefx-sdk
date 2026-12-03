// The page posts the first command as soon as the worker is created. A top-level
// await yields before onmessage exists, and Chrome drops that message, so the
// canvas is transferred and never drawn. Modules load inside the handler.
// There is no top-level await in this file.

let pending = Promise.resolve();
let modules = null;

self.onmessage = ({data}) => {
  pending = pending.then(async () => {
    try {
      // Loaded here, not at evaluation, so the assignment above has already run.
      modules ??= Promise.all([
        import('./host.js'),
        import('./firefox-poll.mjs'),
        import('./cooperative.mjs'),
      ]).then(([host]) => ({host}));
      const loaded = await modules;
      const result = await loaded.host.command(data.type, data.payload);
      postMessage({id: data.id, result});
    } catch (error) {
      postMessage({id: data.id, error: `${error?.name || 'Error'}: ${error?.message || error}`});
    }
  });
};
