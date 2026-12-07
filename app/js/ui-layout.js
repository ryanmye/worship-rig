// V6ONLY (D64, Ryan): the new layout (v6) is the only layout from 2.0, in the Mac app, the iPad app and Chrome.
// main.js (Perform, Edit) and views/settings.js (the v6 Settings) ask uiV6On() and nothing else. A stored
// settings.uiV6 (true or absent, store.js) is ignored but kept: nothing reads it to choose the layout any more.
//
// `?ui6=0` is a test-only, URL-only override that keeps today's (classic) screens on that one page load: it is never
// stored, no UI offers it and no link produces it (test/phase2/v6-only checks). Removed with the classic code (D64).
// __rig.setUiV6 (main.js) sets the in-memory override below for the suites that swap layouts at runtime; it is not
// persisted either, and goes with the classic code too.

const listeners = new Set();
let override = null; // null = follow the URL; true / false = __rig.setUiV6 (this page only, never stored)
let urlClassic = false;
try {
  urlClassic = new URLSearchParams(globalThis.location?.search || '').get('ui6') === '0';
} catch {
  urlClassic = false;
}

/**
 * Whether the v6 layout is on: always, unless this page's URL has `?ui6=0` (test-only; removed with the classic code,
 * D64) or the __rig.setUiV6 test hook said otherwise.
 * @returns {boolean}
 */
export function uiV6On() {
  return override ?? !urlClassic;
}

/**
 * Test hook (main.js __rig.setUiV6): switch the layout on this page without storing anything. Listeners
 * (onUiV6Change) hear a change. Removed with the classic code (D64).
 * @param {boolean} on
 * @returns {boolean} uiV6On() afterwards
 */
export function setUiV6Override(on) {
  const was = uiV6On();
  override = !!on;
  if (uiV6On() !== was) {
    for (const fn of [...listeners]) {
      try {
        fn(uiV6On());
      } catch (err) {
        console.warn('[ui] layout listener failed', err);
      }
    }
  }
  return uiV6On();
}

/**
 * Listen for setUiV6Override changes (views/settings.js follows them while mounted).
 * @param {(on: boolean) => void} fn
 * @returns {() => void} unsubscribe
 */
export function onUiV6Change(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
