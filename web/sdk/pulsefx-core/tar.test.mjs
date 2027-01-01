import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readTar} from './tar.mjs';

function archive(name, data) {
  const bytes = new Uint8Array(1024 + Math.ceil(data.length / 512) * 512);
  const encoder = new TextEncoder();
  bytes.set(encoder.encode(name), 0);
  bytes.set(encoder.encode(data.length.toString(8).padStart(11, '0')), 124);
  bytes.set(data, 512);
  return bytes;
}

test('tar reads NUL-terminated fields, padded members, and basename aliases', () => {
  const bytes = archive('models/enc.onnx', Uint8Array.of(1, 2, 3));
  // Ignore bytes after the first NUL, including line breaks (the former regex did not).
  bytes.set(new TextEncoder().encode('ignored\ntext'), 20);
  const files = readTar(bytes);
  assert.deepEqual(files.get('models/enc.onnx'), Uint8Array.of(1, 2, 3));
  assert.equal(files.get('enc.onnx'), files.get('models/enc.onnx'));
  assert.equal(files.size, 2);
  assert.equal(readTar(new Uint8Array(1024)).size, 0);
});

test('tar rejects malformed sizes and truncated payloads', () => {
  const bytes = archive('enc.onnx', Uint8Array.of(1));
  assert.throws(() => readTar(bytes.subarray(0, 512)), /Truncated tar member/);
  bytes[124] = 56; // 8 is not octal.
  assert.throws(() => readTar(bytes), /Invalid tar size/);
});
