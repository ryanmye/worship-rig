// D55 (Ryan 2026-11-29): a song's chart history: Undo / Redo / the versions ("<who> · <when>", a preview, Restore this
// version). One dialog for the chart views on the Mac (H-v2's views/chart/index.js, v6's chart panel and editor) and
// on the full remote (the same v6 views over its mirror). It reads song.chartHistory (store.js normalizeHistory) and
// writes only through store.chartHistory(id, op, n): on the Mac that changes the library at once; on a remote the
// RemoteStore sends it and the Mac's patch brings the result (a held one, for the song the Mac plays, says so in the
// remote's own line). Undo / Redo show another version without adding one; Restore adds one, so nothing is lost.
// The Mac's Perform Lock freezes it here as it freezes chart edits (the views' `performLock`, which a full-access or
// Charts & notes remote doesn't see: D49, D55).
import { h, setText } from '../components/util.js';
import { openOverlay } from '../components/overlay.js';
import { markDialog } from '../_fallback-components.js';
import { keepClearOfPanic } from './import.js';

/** A version's author in words (null = this Mac). */
export const whoOf = (e) => (e && typeof e.by === 'string' && e.by ? e.by : 'this Mac');

/**
 * A version's time in words: today's as the time, another day's with its date; null = from before the history.
 * @param {number|null} t epoch ms
 * @param {number} [now]
 * @returns {string}
 */
export function whenOf(t, now = Date.now()) {
  if (!Number.isFinite(t)) return 'before the history began';
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return new Date(now).toDateString() === d.toDateString() ? time
    : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}

/** The song's chart history, or null (absent, or nothing to step to). @param {object|null} song */
export function historyOf(song) {
  const hst = song && song.chartHistory;
  return hst && Array.isArray(hst.list) && hst.list.length ? hst : null;
}

/** True when the song has another version to go to (History is worth offering). @param {object|null} song */
export const hasHistory = (song) => {
  const hst = historyOf(song);
  return !!hst && hst.list.length > 1;
};

/**
 * Open the History dialog for one song.
 * @param {{store:object, toast?:Function}} ctx
 * @param {string} songId
 * @param {{onClose?:() => void, opener?:Element|null, host?:HTMLElement}} [o]  host: where the dialog mounts (the v6
 *   view's, as its chart editor: under the full remote's header, so PANIC stays on top); else document.body
 * @returns {{el:HTMLElement, close():void}}
 */
export function openChartHistory(ctx, songId, o = {}) {
  const { store } = ctx;
  const token = {};
  const song = () => store.getSong(songId);
  const locked = () => !!store.get().settings.performLock;
  let picked = null; // the version's index shown in the preview (null = the one the song shows)

  const title = h('h2.chv-dlg-h', {});
  const undoBtn = h('button.btn.chv-btn', { type: 'button', 'data-testid': 'chart-hist-undo', text: '↶ Undo' });
  const redoBtn = h('button.btn.chv-btn', { type: 'button', 'data-testid': 'chart-hist-redo', text: '↷ Redo' });
  const state = h('p.chv-hist-state', { 'data-testid': 'chart-hist-state', role: 'status' });
  const list = h('ol.chv-hist-list', { 'data-testid': 'chart-hist-list', 'aria-label': 'Versions, newest first' });
  const preview = h('pre.chv-hist-prev', { 'data-testid': 'chart-hist-preview', tabindex: '0' });
  const restoreBtn = h('button.btn.chv-btn.primary', { type: 'button', 'data-testid': 'chart-hist-restore',
    text: 'Restore this version' });
  const closeBtn = h('button.btn.chv-btn', { type: 'button', 'data-testid': 'chart-hist-close', text: 'Close' });
  const dlg = h('div.chv-dlg.chv-hist', { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Chart history',
    tabindex: -1, 'data-testid': 'chart-history' },
  title,
  h('div.chv-dlg-row', {}, undoBtn, redoBtn, state),
  h('div.chv-hist-body', {}, list, preview),
  h('div.chv-dlg-foot', {}, restoreBtn, closeBtn));
  const host = h('div.chv-dlg-host', {}, dlg);
  (o.host || document.body).append(host);
  markDialog(token, true);
  document.body.classList.add('chart-dlg-open');
  const unclear = keepClearOfPanic(host);

  const step = (op, n) => {
    const r = store.chartHistory(songId, op, n);
    if (r && r.ok === false && r.error) ctx.toast?.(r.error, 'warn');
    if (op === 'restore' && r && r.ok !== false) picked = null;
  };
  undoBtn.addEventListener('click', () => step('undo'));
  redoBtn.addEventListener('click', () => step('redo'));
  restoreBtn.addEventListener('click', () => {
    if (picked !== null) step('restore', picked);
  });
  closeBtn.addEventListener('click', () => close());

  function render() {
    const s = song();
    if (!s) return close();
    const hst = historyOf(s);
    setText(title, `Chart history · “${s.name}”`);
    const n = hst ? hst.list.length : 0;
    const pos = hst ? hst.pos : -1;
    const lock = locked();
    undoBtn.disabled = lock || !hst || pos <= 0;
    redoBtn.disabled = lock || !hst || pos >= n - 1;
    setText(state, !hst ? 'No versions yet: they start with the next change.'
      : lock ? 'Perform lock is on: unlock to change the chart.'
        : `Showing version ${pos + 1} of ${n}.`);
    if (picked !== null && (!hst || picked >= n)) picked = null;
    const shown = picked === null ? pos : picked;
    list.replaceChildren(...(hst ? hst.list.map((e, i) => ({ e, i })).reverse().map(({ e, i }) => {
      const b = h('button.btn.chv-btn.chv-hist-v', { type: 'button', 'data-testid': `chart-hist-v-${i}`,
        'aria-pressed': String(i === shown) },
      h('span.chv-hist-who', { text: `${whoOf(e)} · ${whenOf(e.t)}` }),
      i === pos ? h('span.chv-hist-now', { text: ' · showing' }) : null,
      e.chart ? null : h('span.chv-hist-none', { text: ' · no chart' }));
      b.addEventListener('click', () => {
        picked = i;
        render();
      });
      return h('li', {}, b);
    }) : []));
    const e = hst && shown >= 0 ? hst.list[shown] : null;
    setText(preview, e ? (e.chart ? e.chart.text : '(no chart in this version)') : '');
    restoreBtn.disabled = lock || !hst || picked === null || picked === pos;
  }
  const off = store.subscribe((_st, paths) => {
    if (!paths || paths.some((p) => p.startsWith(`songs.${songId}`) || p === 'settings.performLock')) render();
  });
  const closeOverlay = openOverlay({ el: dlg, closeOnOutside: false, onClose: () => close() });
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    off();
    closeOverlay();
    markDialog(token, false);
    // the class stays while another chart dialog is open
    if (!document.querySelector('.chv-dlg-host .chv-dlg:not(.chv-hist)')) {
      document.body.classList.remove('chart-dlg-open');
    }
    unclear();
    host.remove();
    o.onClose?.();
    if (o.opener && o.opener.isConnected && typeof o.opener.focus === 'function' && !o.opener.disabled) {
      o.opener.focus({ preventScroll: true });
    }
  }
  render();
  queueMicrotask(() => {
    if (!closed) dlg.focus({ preventScroll: true });
  });
  return { el: dlg, close };
}
