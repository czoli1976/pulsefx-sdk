// Status fields are separated by middle dots in audio-panel.js. Match each complete field once.
export function parseLoadNotes(info = '') {
  const notes = [];
  for (const field of info.split('·')) {
    const text = field.trim();
    let match = /^([A-Za-z0-9._-]+) loaded in [0-9.]+ ms$/.exec(text);
    if (match) {
      notes.push({kind: 'loaded', id: match[1], text});
      continue;
    }
    match = /^([A-Za-z0-9._-]+) cached\/already loaded$/.exec(text);
    if (match) {
      notes.push({kind: 'cached', id: match[1], text});
      continue;
    }
    match = /^loading ([A-Za-z0-9._-]+)…?$/.exec(text);
    if (match) notes.push({kind: 'loading', id: match[1], text});
  }
  return notes;
}
