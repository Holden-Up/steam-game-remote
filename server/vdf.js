// Minimal parser for Valve's text KeyValues format (.vdf / .acf).
// Returns nested plain objects; all leaf values are strings.

export function parseVdf(text) {
  let i = 0;
  const n = text.length;

  function skipWs() {
    while (i < n) {
      const c = text[i];
      if (c === ' ' || c === '\t' || c === '\r' || c === '\n') i++;
      else if (c === '/' && text[i + 1] === '/') {
        while (i < n && text[i] !== '\n') i++;
      } else break;
    }
  }

  function readToken() {
    skipWs();
    if (i >= n) return null;
    if (text[i] === '{' || text[i] === '}') return text[i++];
    if (text[i] === '"') {
      i++;
      let out = '';
      while (i < n && text[i] !== '"') {
        if (text[i] === '\\' && i + 1 < n) {
          const e = text[i + 1];
          out += e === 'n' ? '\n' : e === 't' ? '\t' : e;
          i += 2;
        } else out += text[i++];
      }
      i++; // closing quote
      return { s: out };
    }
    let out = '';
    while (i < n && !/[\s{}"]/.test(text[i])) out += text[i++];
    return { s: out };
  }

  function readObject() {
    const obj = {};
    for (;;) {
      const key = readToken();
      if (key === null || key === '}') return obj;
      if (key === '{') continue; // malformed; ignore
      const val = readToken();
      if (val === '{') obj[key.s] = readObject();
      else if (val && typeof val === 'object') obj[key.s] = val.s;
      else return obj;
    }
  }

  return readObject();
}
