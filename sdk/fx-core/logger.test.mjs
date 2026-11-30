import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createLogger, setLogLevel, getLogLevel, addLogSink, removeLogSink, consoleSink, LOG_LEVELS, DEFAULT_LOG_LEVEL} from './logger.mjs';

test('levels, default warn, filtering and entry shape', () => {
  assert.deepEqual(LOG_LEVELS, ['debug', 'info', 'warn', 'error', 'silent']);
  assert.equal(DEFAULT_LOG_LEVEL, 'warn');
  assert.equal(getLogLevel(), 'warn');
  removeLogSink(consoleSink);
  const got = []; const off = addLogSink(e => got.push(e));
  const log = createLogger('test');
  log.debug('d'); log.info('i'); log.warn('w', {a: 1}); log.error('e');
  assert.deepEqual(got.map(e => e.level), ['warn', 'error']);
  assert.equal(got[0].scope, 'test'); assert.equal(got[0].message, 'w'); assert.deepEqual(got[0].data, {a: 1}); assert.equal(typeof got[0].time, 'number');
  assert.ok(Object.isFrozen(got[0]));
  setLogLevel('debug'); log.debug('d2'); assert.equal(got.at(-1).message, 'd2');
  setLogLevel('silent'); log.error('nothing'); assert.equal(got.at(-1).message, 'd2');
  assert.throws(() => setLogLevel('loud'), RangeError);
  assert.throws(() => log.log('silent', 'x'), RangeError);
  off(); setLogLevel('info'); log.info('after off'); assert.equal(got.at(-1).message, 'd2');
  setLogLevel('warn'); addLogSink(consoleSink);
});

test('a throwing sink does not break logging', () => {
  removeLogSink(consoleSink);
  const got = []; const a = addLogSink(() => { throw new Error('boom'); }); const b = addLogSink(e => got.push(e));
  createLogger('x').error('still');
  assert.equal(got.length, 1); a(); b(); addLogSink(consoleSink);
});
