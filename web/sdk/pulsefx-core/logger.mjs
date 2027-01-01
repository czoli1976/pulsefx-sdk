// fx-sdk logger: one level for the whole SDK, scoped loggers, pluggable sinks. Default level 'warn'; default sink console.*.
//   import {createLogger, setLogLevel, addLogSink} from 'pulsefx-video';
//   setLogLevel('info');                       // or createVideoEffects({logLevel: 'info'})
//   const off = addLogSink(entry => show(entry));   // entry: {time, level, scope, message, data}
export const LOG_LEVELS = Object.freeze(['debug', 'info', 'warn', 'error', 'silent']);
const RANK = Object.freeze({debug: 0, info: 1, warn: 2, error: 3, silent: 4});
export const DEFAULT_LOG_LEVEL = 'warn';

let level = DEFAULT_LOG_LEVEL;
const sinks = new Set();
/** The default sink: console.debug / info / warn / error, with the scope in front. */
export const consoleSink = ({level: l, scope, message, data}) => {
  const fn = globalThis.console?.[l] ?? globalThis.console?.log;
  if (!fn) return;
  if (data === undefined) fn.call(console, `[fx:${scope}] ${message}`); else fn.call(console, `[fx:${scope}] ${message}`, data);
};
sinks.add(consoleSink);

export function setLogLevel(next) {
  if (!LOG_LEVELS.includes(next)) throw new RangeError(`setLogLevel: level must be one of ${LOG_LEVELS.join(', ')}, got ${JSON.stringify(next)}`);
  level = next;
}
export const getLogLevel = () => level;
/** Whether an entry at `l` passes the current level. */
export const logEnabled = l => RANK[l] >= RANK[level] && l !== 'silent';

/** Add a sink; returns a function that removes it. `removeLogSink(consoleSink)` silences the console. */
export function addLogSink(sink) {
  if (typeof sink !== 'function') throw new TypeError('addLogSink needs a function');
  sinks.add(sink);
  return () => sinks.delete(sink);
}
export const removeLogSink = sink => sinks.delete(sink);

function emit(scope, l, message, data) {
  if (!logEnabled(l)) return null;
  const entry = Object.freeze({time: Date.now(), level: l, scope, message: String(message), ...(data === undefined ? {} : {data})});
  for (const sink of [...sinks]) { try { sink(entry); } catch { /* a failing sink never breaks the caller */ } }
  return entry;
}

/** A logger for one part of the SDK (or the app): {debug, info, warn, error, log(level, message, data)}. */
export function createLogger(scope = 'fx') {
  const log = (l, message, data) => {
    if (!RANK.hasOwnProperty(l) || l === 'silent') throw new RangeError(`log level must be one of debug, info, warn, error`);
    return emit(scope, l, message, data);
  };
  return Object.freeze({
    scope, log,
    debug: (message, data) => emit(scope, 'debug', message, data),
    info: (message, data) => emit(scope, 'info', message, data),
    warn: (message, data) => emit(scope, 'warn', message, data),
    error: (message, data) => emit(scope, 'error', message, data),
  });
}
