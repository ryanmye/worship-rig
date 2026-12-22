// The full remote's boot (round 6 S6-1, REMOTE-FULL §4.12): load main.js and its whole module graph; if any module
// fails to load (the Mac refused a busy socket mid page load, the Wi-Fi blinked), reload the page once. A
// sessionStorage flag allows one reload per failure, so a page that keeps failing shows a message instead of
// looping; a load that works clears it. Kept apart from main.js so the views (§9 steps 6–7) never need to know.
// index.html loads this file; it has no inline script (the CSP is script-src 'self').
// Steps 6–7 (risk 5): before the import, the core's module graph is warmed a few files at a time (preload.js,
// WARM_CONCURRENCY): a browser left to itself loads a graph on 6 sockets at once, and the Mac's server allows 6 per
// address with this page's WebSocket among them (remote_server.cpp maxClientsPerIp), so a second tab or a reload next
// to an open socket would get sockets refused. What the warm-up misses still loads (and a failure still reloads once).
import { warmGraph, limiter, WARM_CONCURRENCY, WARMED } from './preload.js';

/** The flag: set before the one reload, cleared once main.js has loaded. */
export const RELOAD_KEY = 'worship-rig.remote.full.reloaded';
/**
 * The message page tries again by itself this often. About one reload in 120 right after a dropped socket failed as well
 * (measured 2026-12-22, the drop made at the socket), and a phone on a stand has nobody to tap "Try again".
 */
export const RETRY_MS = 8000;

/**
 * @param {object} o
 * @param {() => Promise<*>} o.load imports main.js (and so every module it imports)
 * @param {Storage|null} o.storage sessionStorage (null: no reload, just the message)
 * @param {() => void} o.reload location.reload
 * @param {(why:string) => void} o.fail shows the "could not load" message
 * @param {(ms:number) => void} [o.retry] loads the page again after `ms`, at this slow pace until it works
 * @returns {Promise<'ok'|'reloading'|'failed'>}
 */
export async function boot(o) {
  const get = () => {
    try {
      return o.storage ? o.storage.getItem(RELOAD_KEY) : '1';
    } catch {
      return '1'; // storage blocked: never risk a loop
    }
  };
  const set = (v) => {
    try {
      if (v) o.storage.setItem(RELOAD_KEY, v);
      else o.storage.removeItem(RELOAD_KEY);
      return true;
    } catch {
      return false;
    }
  };
  try {
    await o.load();
  } catch (err) {
    if (!get() && set('1')) {
      o.reload();
      return 'reloading';
    }
    o.fail(String((err && err.message) || err));
    if (o.retry) o.retry(RETRY_MS);
    return 'failed';
  }
  if (o.storage) set(null);
  return 'ok';
}

/** The message when even the reload did not help: plain text, a Reload button and the basic page. */
function showFailure(why) {
  const p = document.createElement('p');
  p.style.cssText = 'margin:24px;font:17px -apple-system,Helvetica,Arial,sans-serif';
  p.textContent = 'The remote did not load completely (the Mac may be busy). It tries again by itself. ';
  p.dataset.why = why; // for a report: the browser's own words
  const again = document.createElement('a');
  again.href = location.pathname;
  again.textContent = 'Try again';
  const basic = document.createElement('a');
  basic.href = '/basic/';
  basic.textContent = 'Basic page';
  p.append(again, ' · ', basic);
  (document.getElementById('app') || document.body).replaceChildren(p);
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  let storage = null;
  try {
    storage = window.sessionStorage;
  } catch {
    storage = null;
  }
  const base = new URL('../../', import.meta.url).href;
  const warm = () => warmGraph([new URL('./main.js', import.meta.url).href], {
    fetch: (...a) => globalThis.fetch(...a), limit: limiter(WARM_CONCURRENCY), same: (u) => u.startsWith(base),
    seen: WARMED, // switch-on A: main.js's warm-ups skip what this one fetched
  }).catch(() => null);
  boot({ load: () => warm().then(() => import('./main.js')), storage, reload: () => location.reload(),
    fail: showFailure, retry: (ms) => setTimeout(() => location.reload(), ms) });
}
