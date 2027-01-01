import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nonNegativeInteger} from './numbers.mjs';

test('optional sample and frame counts truncate without signed overflow', () => {
  for (const value of [undefined, null, NaN, Infinity, -Infinity, -5, 'invalid']) {
    assert.equal(nonNegativeInteger(value), 0);
  }
  assert.equal(nonNegativeInteger(128.75), 128);
  assert.equal(nonNegativeInteger('480.9'), 480);
  assert.equal(nonNegativeInteger(2 ** 31 + 10), 2 ** 31 + 10);
});
