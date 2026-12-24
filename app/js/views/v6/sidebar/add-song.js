// "+ Add song" on Perform (U3; SETS D102): the library as a list with a search box, each song with Next (it goes in
// right after the playing one: the leader calls for a song that isn't in the set, and the set goes on after it) and
// End. Under it, From the Song bank, New song and Change the set, as before. Nothing here switches a song.
import { h, setText } from '../../components/util.js';
import { keyName } from '../../../shared/music.js';
import { librarySong } from '../../../shared/place-keys.js';
import { songTapOf } from '../../../store.js';
import { button, popover } from '../lib.js';
import { findSongs, insertSong, nextPlace, canUndo, undoEdit } from './set-edits.js';
import { placeAbovePanic } from './setlist-order.js';

/** Songs listed at once; the search box finds the rest. */
const SHOWN_MAX = 120;

/**
 * @param {object} m  the sidebar module's ctx
 * @param {HTMLElement} anchor
 * @param {{openOrder:(anchor:HTMLElement) => void, onClose:() => void}} o
 * @returns {{render():void, close():void}}
 */
export function addSong(m, anchor, o) {
  const { store, controller } = m;
  const pop = popover({
    host: m.host, anchor, label: 'Add song', className: 'v6-addsong', testid: 'v6-addsong', align: 'end',
    onClose: o.onClose, build,
  });
  function build(pb, pd, close) {
    const find = h('input.v6-add-find', { type: 'search', placeholder: 'Find a song', 'aria-label': 'Find a song',
      spellcheck: 'false', autocomplete: 'off', 'data-testid': 'v6-add-find' });
    const rows = h('div.v6-add-rows.v6-add-lib', { role: 'list', 'aria-label': 'Library songs' });
    const it = (testid, title) => button(pd, '.v6-add-it', [h('b', { text: title }), h('small', { text: '' })],
      { 'data-testid': testid });
    const fromBank = it('v6-add-bank', 'Song bank');
    const blank = it('v6-add-new', 'New song');
    const order = it('v6-add-order', 'Change the set');
    setText(blank.lastChild, 'at the end');
    setText(order.lastChild, 'order, key, skip');
    pb.append(h('div.v6-pop-h', { text: 'Add song' }), find, rows, h('div.v6-add-menu', {}, fromBank, blank, order));
    if (window.visualViewport) pd.listen(window.visualViewport, 'resize', () => placeAbovePanic(pop, m.host));
    let query = '';
    let sig = '';
    let found = [];

    const undo = (slId) => ({ label: 'Undo', run: () => {
      if (!m.isLocked()) undoEdit(store, slId);
    } });
    function add(id, how) {
      const sl = store.currentSetlist();
      const s = store.getSong(id);
      if (!sl || !s || m.isLocked()) return;
      const next = how === 'next';
      if (!insertSong(store, sl.id, id, next ? nextPlace(store) : sl.songIds.length)) return;
      if (next) {
        controller.clearCue?.(); // it is next, not what was cued before
        close();
      }
      m.toast(next ? `“${s.name}” is next.` : `Added “${s.name}” at the end.`, 'ok',
        { ms: 5000, ...(canUndo(store, sl.id) ? { action: undo(sl.id) } : {}) });
      if (!next) render();
    }
    pd.listen(rows, 'click', (e) => {
      const b = e.target.closest('button[data-how]');
      if (!b) return;
      if (e.detail > 0) b.blur();
      add(b.dataset.id, b.dataset.how);
    });
    pd.listen(find, 'input', () => {
      query = find.value;
      rows.scrollTop = 0;
      render();
    });
    pd.listen(find, 'keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation(); // never GO
      if (query.trim() && found[0]) add(found[0].id, 'next');
    });
    pd.listen(order, 'click', () => {
      close();
      o.openOrder(anchor);
    });
    pd.listen(fromBank, 'click', (e) => {
      close();
      // U7a (D17): the browser over the stage (today's list in Settings when there is none)
      if (typeof m.openBank === 'function') m.openBank({ mode: 'bank', focus: e.detail === 0 });
      else m.ctx.openSettings?.({ section: 'bank' });
    });
    pd.listen(blank, 'click', () => {
      if (m.isLocked()) return;
      const id = store.addSong(null, { name: 'New Song' });
      close();
      if (!id) return;
      const s = store.getSong(id);
      const tap = songTapOf(store.get().settings) === 'switch' ? 'play' : 'cue'; // TAPGO: say what a tap does
      m.toast(`Added “${s ? s.name : 'New Song'}” at the end. Tap it to ${tap} it.`, 'ok', {
        ms: 5000,
        action: {
          label: 'Edit it',
          run: () => {
            const i = store.navIds().lastIndexOf(id);
            controller.selectSong(id, i >= 0 ? { index: i } : {});
            m.ctx.setView?.('edit');
          },
        },
      });
    });
    // straight into the search box where there is a keyboard; a touch screen's would cover the list
    if (window.matchMedia?.('(pointer: fine)').matches) queueMicrotask(() => find.isConnected && find.focus());

    function render() {
      const st = store.get();
      const sl = store.currentSetlist();
      const p = typeof controller.patchPacks === 'function' ? controller.patchPacks() : null;
      const bankN = p && p.enabled ? Number(p.bankSongs) || 0 : 0;
      fromBank.disabled = !bankN;
      setText(fromBank.lastChild, bankN ? `${bankN} ready-made` : 'no Song bank packs');
      order.disabled = !sl || !sl.songIds.length;
      find.disabled = !sl;
      const all = sl ? st.songOrder.map((id) => librarySong(st, id)).filter(Boolean) : [];
      const hits = findSongs(all, query);
      found = hits.slice(0, SHOWN_MAX);
      const inSet = new Set(sl ? sl.songIds : []);
      // rebuilt only when the list it shows changed (every store change re-renders an open popover)
      const next = JSON.stringify([!!sl, query && !hits.length, hits.length,
        found.map((s) => [s.id, s.name, s.hearIn, s.minor, inSet.has(s.id)])]);
      if (next === sig) return;
      sig = next;
      const how = (s, k, label, says) => h('button.btn.v6-add-how', { type: 'button', 'data-id': s.id, 'data-how': k,
        'data-testid': `v6-add-${k}-${s.id}`, 'aria-label': says }, label);
      rows.replaceChildren(...found.map((s) => h('div.v6-add-row', { role: 'listitem', 'data-id': s.id },
        h('span.v6-add-name', {}, h('b', { text: s.name }), h('small', {}, h('span.k', { text: keyName(s.hearIn, s.minor) }),
          inSet.has(s.id) ? ' · in the set' : '')),
        how(s, 'next', 'Next', `Play ${s.name} next`), how(s, 'end', 'End', `Add ${s.name} at the end`))));
      const note = !sl ? 'You are playing the whole library. Make a setlist in Edit.'
        : !hits.length ? 'No song like that in your library.'
          : hits.length > found.length ? `${hits.length - found.length} more: type to find them` : '';
      if (note) rows.append(h('p.v6-pop-p', { text: note }));
    }
    return render;
  }
  return { ...pop, render() {
    pop.render();
    placeAbovePanic(pop, m.host);
  } };
}
