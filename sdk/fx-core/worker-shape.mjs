// True when `await` appears in the module body, outside any brace.
// A top-level await yields before onmessage exists, and Chrome drops the
// message that was posted as the worker was constructed.
export function hasTopLevelAwait(code) {
  const src = String(code).replace(/\/\*[\s\S]*?\*\//g, '');
  let depth = 0;
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') {
      i = src.indexOf('\n', i);
      if (i < 0) break;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      const quote = c;
      i++;
      while (i < src.length && src[i] !== quote) {
        if (src[i] === '\\') i++;
        i++;
      }
      i++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') depth = Math.max(0, depth - 1);
    else if (depth === 0 && src.startsWith('await', i) && !/[\w$]/.test(src[i + 5] || '') && !/[\w$]/.test(src[i - 1] || '')) {
      return true;
    }
    i++;
  }
  return false;
}
