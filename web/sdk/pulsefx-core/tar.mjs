// Reads the regular tar members used by the model archives. Keeps full paths and basename aliases.
export function readTar(bytes) {
  const files = new Map();
  const decoder = new TextDecoder();
  const text = (start, end) => {
    const field = bytes.subarray(start, end);
    const nul = field.indexOf(0);
    return decoder.decode(nul < 0 ? field : field.subarray(0, nul)).trim();
  };
  for (let offset = 0; offset + 512 <= bytes.length;) {
    if (bytes.subarray(offset, offset + 512).every(byte => byte === 0)) break;
    const name = text(offset, offset + 100);
    const sizeText = text(offset + 124, offset + 136);
    if (!/^[0-7]+$/.test(sizeText)) throw new Error(`Invalid tar size for ${name}`);
    const size = Number.parseInt(sizeText, 8);
    offset += 512;
    if (!Number.isSafeInteger(size) || size > bytes.length - offset) throw new Error(`Truncated tar member: ${name}`);
    const data = bytes.slice(offset, offset + size);
    files.set(name, data);
    files.set(name.split('/').pop(), data);
    offset += Math.ceil(size / 512) * 512;
  }
  return files;
}
