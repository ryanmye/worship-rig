// Pure POSIX path helper for the importer core (N6a): the subset of node:path (posix) that tools/exs/core.mjs uses,
// with the same results, so the core runs in a WKWebView page (N6) where there is no node:path. Separator '/' only:
// the importer is a Mac tool (GarageBand / Logic libraries); Windows paths are out of scope. Parity with
// node:path.posix is checked by test/unit/exs/core-path.test.mjs (fixed cases + a randomized sweep).

export const sep = '/';

/** Collapse '.', '..' and repeated '/' (node:path.posix.normalize semantics, trailing '/' kept). */
export function normalize(p) {
  p = String(p);
  if (p === '') return '.';
  const abs = p.charCodeAt(0) === 47;
  const trailing = p.charCodeAt(p.length - 1) === 47;
  const out = [];
  for (const part of p.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (out.length && out[out.length - 1] !== '..') out.pop();
      else if (!abs) out.push('..');
      continue;
    }
    out.push(part);
  }
  let s = out.join('/');
  if (!s && !abs) s = '.';
  if (s && trailing) s += '/';
  return abs ? `/${s}` : s;
}

/** @param {...string} parts */
export function join(...parts) {
  const kept = parts.map(String).filter((x) => x.length);
  return kept.length ? normalize(kept.join('/')) : '.';
}

export const isAbsolute = (p) => String(p).charCodeAt(0) === 47;

/**
 * node:path.posix.resolve with an explicit working folder instead of process.cwd() (the page has none): the
 * rightmost absolute part wins, the result is normalized and has no trailing '/' (except '/').
 * @param {string} cwd  an absolute folder, used when no part is absolute
 * @param {...string} parts
 */
export function resolveFrom(cwd, ...parts) {
  let acc = '';
  for (let i = parts.length - 1; i >= -1 && !isAbsolute(acc); i--) {
    const part = i >= 0 ? String(parts[i]) : String(cwd || '/');
    if (!part) continue;
    acc = acc ? `${part}/${acc}` : part;
  }
  const n = normalize(isAbsolute(acc) ? acc : `/${acc}`);
  return n.length > 1 && n.endsWith('/') ? n.slice(0, -1) : n;
}

/** Strip trailing '/' (but keep a lone '/'). */
function trimEnd(p) {
  let e = p.length;
  while (e > 1 && p.charCodeAt(e - 1) === 47) e--;
  return p.slice(0, e);
}

/** node:path.posix.dirname: cut at the '/' run before the last name (inner extra '/' kept, as node does). */
export function dirname(p) {
  p = String(p);
  if (!p) return '.';
  const root = p.charCodeAt(0) === 47;
  let end = -1;
  let inName = false;
  for (let i = p.length - 1; i >= 1; i--) {
    if (p.charCodeAt(i) === 47) {
      if (inName) {
        end = i;
        break;
      }
    } else inName = true;
  }
  if (end === -1) return root ? '/' : '.';
  if (root && end === 1) return '//';
  return p.slice(0, end);
}

/** The last name (trailing '/' ignored); '' for '/'. No `ext` argument: the core strips extensions itself. */
export function basename(p) {
  const t = trimEnd(String(p));
  if (t === '/' || /^\/+$/.test(t)) return '';
  return t.slice(t.lastIndexOf('/') + 1);
}

/** '.ext' of the last name; '' for none or a dotfile ('.bashrc'); '.' for 'name.'. */
export function extname(p) {
  const b = basename(p);
  const i = b.lastIndexOf('.');
  // node: a dot at the start of the name never begins an extension, and '..' has none ('..x' → '.x', '...' → '.')
  if (i <= 0 || b === '..') return '';
  return b.slice(i);
}

export default { sep, normalize, join, isAbsolute, resolveFrom, dirname, basename, extname };
