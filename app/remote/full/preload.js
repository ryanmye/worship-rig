// The full remote's file warm-up (D49; REMOTE-FULL §4.12, risk 5 "page weight"): the v6 views are ~110 modules and
// ~25 stylesheets, and a browser loads a module graph as fast as it can, on up to 6 sockets per host. The Mac's
// server allows 6 sockets per address and counts this page's WebSocket among them (remote_server.cpp
// maxClientsPerIp, round 5 B5-1), so a 6-wide burst next to the open WebSocket gets sockets refused or evicted and
// modules fail to load (net::ERR_CONNECTION_RESET; seen on the views' first load). So the files are fetched here
// first, a few at a time (WARM_CONCURRENCY), into the HTTP cache (every /v/<build>/ file is immutable for a year);
// the module loader and the <link>s then find them there and open no socket.
// Only static `import … from` / `export … from` lines at the start of a line are followed (a JSDoc
// `import('…')` type in a comment never is), and CSS @import url(…). What this misses still loads, just not warmed.
// Pure fetch logic (no DOM); test/unit/remote/full-views.test.mjs checks it against the real graph.

/** Requests in flight at once: 3 + the WebSocket stays inside the server's 6 per address with room to spare. */
export const WARM_CONCURRENCY = 3;
/**
 * Switch-on A (WebKit CI): the files this page has warmed, shared by boot.js's warm-up (the core) and main.js's (the
 * views, a theme's files): they import the same store, scenes, themes… modules, and each warm-up fetched them again
 * (14 files twice per load). Without an HTTP cache (Private Browsing) every fetch is a request the Mac's static budget
 * counts. A file whose fetch failed leaves the set, so a later warm-up may try it again.
 */
export const WARMED = new Set();

const JS_IMPORT_RE = new RegExp(String.raw`^\s*(?:import|export)\b[^;]*?\bfrom\s*['"](\.{1,2}\/[^'"]+)['"]`
  + String.raw`|^\s*import\s*['"](\.{1,2}\/[^'"]+)['"]`, 'gm');
const CSS_IMPORT_RE = /@import\s+url\(\s*['"]?([^'")]+)['"]?\s*\)/g;

/**
 * The relative files a module or stylesheet names, resolved against its URL.
 * @param {string} text
 * @param {string} url
 * @returns {string[]}
 */
export function namedFiles(text, url) {
  const out = [];
  const re = /\.css(?:$|\?)/.test(url) ? CSS_IMPORT_RE : JS_IMPORT_RE;
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(text))) {
    const spec = m[1] || m[2];
    if (spec) out.push(new URL(spec, url).href);
  }
  return out;
}

/**
 * A small queue: at most `n` tasks at once.
 * @param {number} n
 * @returns {(task:() => Promise<*>) => Promise<*>}
 */
export function limiter(n) {
  let running = 0;
  const waiting = [];
  const next = () => {
    if (running >= n || !waiting.length) return;
    const { task, res, rej } = waiting.shift();
    running += 1;
    Promise.resolve().then(task).then(res, rej).finally(() => {
      running -= 1;
      next();
    });
  };
  return (task) => new Promise((res, rej) => {
    waiting.push({ task, res, rej });
    next();
  });
}

/**
 * Fetch `entries` and everything they import (recursively, once each) through `limit`.
 * @param {string[]} entries absolute URLs
 * @param {{fetch:Function, limit:Function, same?:(url:string) => boolean, seen?:Set<string>}} o (`seen`: files
 *   already warmed, shared across calls: WARMED on the page; default a new set)
 * @returns {Promise<{files:string[], failed:string[], notFound:string[]}>} notFound: 404s (views review S5: under
 *   /v/<build>/ that means the Mac runs another build now)
 */
export async function warmGraph(entries, o) {
  const shared = o.seen instanceof Set ? o.seen : null;
  const seen = new Set();
  const failed = [];
  const notFound = [];
  const same = o.same || (() => true);
  async function visit(url) {
    if (seen.has(url) || (shared && shared.has(url)) || !same(url)) return;
    seen.add(url);
    if (shared) shared.add(url);
    let text = '';
    try {
      // the body is read inside the slot too: a socket is busy until its last byte
      text = await o.limit(async () => {
        const r = await o.fetch(url, { cache: 'force-cache', credentials: 'same-origin' });
        if (!r.ok) throw Object.assign(new Error(String(r.status)), { status: r.status });
        return r.text();
      });
    } catch (err) {
      if (shared) shared.delete(url);
      failed.push(url);
      if (err && err.status === 404) notFound.push(url);
      return;
    }
    await Promise.all(namedFiles(text, url).map(visit));
  }
  await Promise.all(entries.map(visit));
  return { files: [...seen], failed, notFound };
}
