import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseLoadNotes} from '../../samples/playground/test-audio/load-notes.mjs';

test('audio load notes distinguish loaded, cached, and in-flight model IDs', () => {
  const notes = parseLoadNotes('active: gtcrn-16k · gtcrn-16k loaded in 12.5 ms · dfn3-48k cached/already loaded · loading ulunas-16k…');
  assert.deepEqual(notes.map(({kind, id}) => ({kind, id})), [
    {kind: 'loaded', id: 'gtcrn-16k'}, {kind: 'cached', id: 'dfn3-48k'}, {kind: 'loading', id: 'ulunas-16k'},
  ]);
  assert.equal(notes[0].text, 'gtcrn-16k loaded in 12.5 ms');
  assert.deepEqual(parseLoadNotes(), []);
  assert.deepEqual(parseLoadNotes('x'.repeat(100000) + ' loaded in invalid ms'), []);
  assert.deepEqual(parseLoadNotes('LOAD ERROR: old-model cached/already loaded'), []);
});
