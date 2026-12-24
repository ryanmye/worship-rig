// Sidebar module: Setlist (D16; D6 "Cue, then Go"; UI6-build-plan U3; mockup mock_v6.py setlist_body(), tab
// "Sidebar · Setlist"). U1's song-bar setlist popover, moved here: the list with now / cued markers (a tap cues, a tap
// on the cued one clears it, GO plays it; controller.cueSong / clearCue / go, unchanged), Prev, GO with the cued (or
// next) song's name, plus "+ Add song" (add-song.js; SETS D102: a library song next or at the end, the Song bank, a new
// song) and the set itself behind its name (setlist-order.js). Neither switches a song. Perform lock (perform.js LOCK): the list, Prev and GO
// stay live (they cue); adding songs is frozen, as Edit is. TAPGO: a tap goes through controller.tapSong, which cues
// (D6, the default) or, with Settings › Perform › Tapping a song on "Play it at once", switches at once (1.x).
import { h, setText, disposer } from '../../components/util.js';
import { say } from '../../components/voice.js';
import { button } from '../lib.js';
import { skipOf } from '../../../store.js';
import { setOrder } from './setlist-order.js';
import { addSong } from './add-song.js';
import { keyAndTempo, songOn } from './set-edits.js';

/** NEXTSONG (D91): what the dot on Next says, honestly: Next plays at once, or it needs a moment. */
const NEXT_TEXT = {
  ready: 'Ready', partial: 'Ready: the first notes are loaded, the rest follows', loading: 'Loading',
  cold: 'Not loaded yet: a moment’s wait',
};
const LOAD_TEXT = { ready: 'ready', loading: 'loading…', cold: 'not loaded', playing: 'playing' };

export default {
  id: 'setlist',
  label: 'Setlist',
  blurb: 'songs, cue and go',
  icon: '<path d="M8 6h12M8 12h12M8 18h12"/><path d="M4 6h.01M4 12h.01M4 18h.01"/>',
  /**
   * @param {HTMLElement} el
   * @param {object} m  sidebar module ctx (the v6 view context + size)
   * @returns {{destroy():void}}
   */
  mount(el, m) {
    const { store, controller } = m;
    const d = disposer();

    // NEXTSONG: the set's name opens its order (setlist-order.js)
    const titleText = h('span', { text: '' });
    const title = button(d, '.v6-sl-title', titleText, {
      'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'data-testid': 'v6-sl-title',
      title: 'Change the set: order, keys, skip or remove a song',
    });
    const addBtn = button(d, '.v6-sl-add', '+ Add song', {
      'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'data-testid': 'v6-sl-add',
    });
    const list = h('div.v6-slist', { role: 'list', 'data-testid': 'v6-slist' });
    const prev = button(d, '.v6-prev', '◀ Prev', { 'data-testid': 'v6-prev', 'data-overlay-pass': '' });
    const goCap = h('small', { text: '' });
    const goDot = h('i.v6-go-dot', { 'data-testid': 'v6-go-dot', 'aria-hidden': 'true' });
    const goName = h('b', { text: '' });
    const go = button(d, '.v6-go', [goCap, goName, goDot], { 'data-testid': 'v6-go', 'data-overlay-pass': '' });
    const root = h('div.v6-setlist', { 'data-testid': 'v6-setlist-mod' },
      h('div.v6-sl-head', {}, title, addBtn), list, h('div.v6-prow', {}, prev, go));
    el.append(root);

    // TAPGO: the controller decides cue or play-at-once (Settings › Perform › Tapping a song)
    const tapEntry = (id, index) => {
      if (typeof controller.tapSong === 'function') return controller.tapSong(id, { index });
      if (typeof controller.cueSong !== 'function') return controller.selectSong(id, { index });
      if (controller.songState(id, index)?.cued) return controller.clearCue();
      return controller.cueSong(id, { index });
    };
    d.listen(list, 'click', (e) => {
      const b = e.target.closest('button[data-id]');
      if (b) tapEntry(b.dataset.id, Number(b.dataset.index));
    });
    // NEXTSONG: a double tap is one press (controller.press; the phone's presses are guarded on the Mac)
    d.listen(prev, 'click', () => (controller.press ? controller.press('prev') : controller.prevSong()));
    d.listen(go, 'click', () => (controller.press ? controller.press('go')
      : controller.go ? controller.go() : controller.nextSong()));

    let sig = '';
    let topOf = null; // the entry the list last put on top
    function render() {
      const st = store.get();
      const ids = store.navIds();
      const sl = store.currentSetlist();
      setText(titleText, sl && sl.songIds.length ? sl.name : 'Library');
      const skip = skipOf(sl);
      const cur = store.currentIndex();
      const states = ids.map((id, i) => (typeof controller.songState === 'function'
        ? controller.songState(id, i) : null));
      // rebuilt only when something it shows changed: a status tick between a pointer-down and its click must not
      // replace the row being tapped (U1)
      const songs = ids.map((id, i) => songOn(store, id, i)); // SETS (D102): in the key they have in this set
      const next = JSON.stringify([cur, ids, songs.map((s) => [s?.name, keyAndTempo(s)]), states, skip]);
      if (next !== sig) {
        const top = list.scrollTop;
        sig = next;
        list.replaceChildren(...ids.map((id, i) => {
          const s = songs[i];
          const ss = states[i];
          const now = i === cur;
          const off = skip.includes(i);
          return h('button.btn.v6-sl', {
            type: 'button', role: 'listitem', 'data-id': id, 'data-index': String(i), 'data-testid': `v6-sl-${i}`,
            class: `${now ? 'now' : ss?.cued ? 'cued' : ''}${off ? ' skipped' : ''}`.trim(),
          }, h('span.n', { text: String(i + 1) }), h('b', { text: s ? s.name : '?' }),
          h('span.k', { text: keyAndTempo(s) }),
          h('small', { text: now ? 'playing' : ss?.cued ? `cued · ${LOAD_TEXT[ss.load] || ''}` : off ? 'skipped' : '' }));
        }));
        // NEXTSONG: the playing song on top, so the next ones are under it; the player's own scrolling stays until the
        // next change
        const at = `${ids[cur]}@${cur}`;
        const row = list.children[cur];
        list.scrollTop = at === topOf || !row ? top : row.offsetTop - list.firstChild.offsetTop;
        if (row) topOf = at;
      }
      const back = controller.status?.back && !controller.status.cue ? controller.status.back : null; // NEXTSONG
      prev.disabled = !back && !store.neighbors().prev;
      setText(prev, back ? '◀ Back' : '◀ Prev');
      prev.title = back && st.songs[back.id] ? `Back to “${st.songs[back.id].name}”, as it was` : '';
      const t = typeof controller.goTarget === 'function' ? controller.goTarget() : null;
      const ts = t ? songOn(store, t.id, t.index) : null;
      go.disabled = !ts;
      go.classList.toggle('cued', !!t?.cued);
      const ts1 = t && typeof controller.songState === 'function' ? controller.songState(t.id, t.index) : null;
      const ld = t?.cued ? ts1?.load : null;
      const dot = !ts ? '' : ts1?.partial ? 'partial' : ts1?.load || ''; // NEXTSONG: the sign on Next
      goDot.dataset.load = dot;
      goDot.hidden = !NEXT_TEXT[dot];
      go.title = NEXT_TEXT[dot] || '';
      const load = ld ? ` · ${LOAD_TEXT[ld] || ld}` : ''; // mockup "GO · ready"
      setText(goCap, t?.cued ? `GO${load}` : say('nextCap'));
      setText(goName, ts ? `${ts.name} · ${keyAndTempo(ts)}` : 'End of set');
      const locked = !!st.settings.performLock;
      addBtn.disabled = locked;
      addBtn.title = locked ? 'Perform lock is on: unlock to add songs' : 'Add a song to this setlist';
      title.disabled = locked || !sl || !sl.songIds.length;
      if (locked) {
        addPop?.close();
        orderPop?.close();
      }
      addPop?.render();
      orderPop?.render();
    }

    // ---- NEXTSONG: the set's order
    let orderPop = null;
    const openOrder = (anchor) => {
      if (orderPop) return void orderPop.close();
      if (m.isLocked() || !store.currentSetlist()) return;
      orderPop = setOrder(m, anchor, () => {
        orderPop = null;
      });
      orderPop.render();
    };
    d.listen(title, 'click', () => openOrder(title));

    // ---- + Add song
    let addPop = null;
    d.listen(addBtn, 'click', () => {
      if (addPop) return addPop.close();
      if (m.isLocked()) return;
      addPop = addSong(m, addBtn, { openOrder, onClose: () => {
        addPop = null;
      } });
      addPop.render();
    });

    d.add(store.subscribe(() => render()));
    d.add(controller.onStatus(() => render()));
    d.listen(controller, 'songSelected', () => render());
    render();

    return {
      destroy() {
        addPop?.close();
        orderPop?.close();
        d.dispose();
        root.remove();
      },
    };
  },
};
