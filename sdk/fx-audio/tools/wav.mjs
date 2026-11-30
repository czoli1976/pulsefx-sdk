// Minimal PCM16 / float32 WAV reader and PCM16 writer for tests and tools (mono, any rate).
import fs from 'node:fs';
export function readWav(path) {
  const b = fs.readFileSync(path); const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = 12, fmt = null, data = null;
  while (p + 8 <= b.length) { const id = b.toString('ascii', p, p + 4), sz = dv.getUint32(p + 4, true);
    if (id === 'fmt ') fmt = {format: dv.getUint16(p + 8, true), ch: dv.getUint16(p + 10, true), rate: dv.getUint32(p + 12, true), bits: dv.getUint16(p + 22, true)};
    if (id === 'data') data = {off: p + 8, size: sz}; p += 8 + sz + (sz & 1); }
  const n = data.size / (fmt.bits / 8) / fmt.ch, x = new Float32Array(n);
  for (let i = 0; i < n; i++) { const o = data.off + i * fmt.ch * fmt.bits / 8;
    x[i] = fmt.bits === 16 ? dv.getInt16(o, true) / 32768 : fmt.bits === 32 && fmt.format === 3 ? dv.getFloat32(o, true) : dv.getInt32(o, true) / 2147483648; }
  return {rate: fmt.rate, data: x};
}
export function writeWav(path, x, rate) {
  const b = Buffer.alloc(44 + x.length * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + x.length * 2, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(x.length * 2, 40);
  for (let i = 0; i < x.length; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(x[i] * 32767))), 44 + 2 * i);
  fs.writeFileSync(path, b);
}
