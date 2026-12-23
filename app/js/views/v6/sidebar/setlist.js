// Sidebar module: Setlist (D16; D6 "Cue, then Go"; UI6-build-plan U3; mockup mock_v6.py setlist_body(), tab
// "Sidebar · Setlist"). U1's song-bar setlist popover, moved here: the list with now / cued markers (a tap cues, a tap
// on the cued one clears it, GO plays it; controller.cueSong / clearCue / go, unchanged), Prev, GO with the cued (or
// next) song's name, plus "+ Add song": From my library (Edit's Library… flow: store.addToSetlist), From the Song bank
// (U7a: the Song bank browser over the stage, views/v6/bank/), New song (store.addSong at the end; it is
// not selected, so the sound playing never changes from here). Perform lock (perform.js LOCK): the list, Prev and GO
// stay live (they cue); adding songs is frozen, as Edit is. TAPGO: a tap goes through controller.tapSong, which cues
// (D6, the default) or, with Settings › Perform › Tapping a song on "Play it at once", switches at once (1.x).
import { h, setText, disposer } from '../../components/util.js';
import { say } from '../../components/voice.js';
import { keyName } from '../../../shared/music.js';
import { button, popover } from '../lib.js';
import { songTapOf, skipOf } from '../../../store.js';
import { keyAndTempo, setOrder } from './setlist-order.js';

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
      title: 'Change the order, skip a song, fade the pads across',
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
      const next = JSON.stringify([cur, ids, ids.map((id) => [st.songs[id]?.name, st.songs[id]?.hearIn,
        st.songs[id]?.minor, st.songs[id]?.tempo]), states, skip]);
      if (next !== sig) {
        const top = list.scrollTop;
        sig = next;
        list.replaceChildren(...ids.map((id, i) => {
          const s = st.songs[id];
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
      const ts = t ? st.songs[t.id] : null;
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
      addPop = popover({
        host: m.host, anchor: addBtn, label: 'Add song', className: 'v6-addsong', testid: 'v6-addsong', align: 'end',
        build: (pb, pd, close) => buildAdd(pb, pd, close),
        onClose: () => {
          addPop = null;
        },
      });
      addPop.render();
    });

    function buildAdd(pb, pd, close) {
      const menu = h('div.v6-add-menu');
      const libBox = h('div.v6-add-lib', { hidden: true });
      const fromLib = button(pd, '.v6-add-it', [h('b', { text: 'From my library' }), h('small', { text: '' })], {
        'data-testid': 'v6-add-library',
      });
      const fromBank = button(pd, '.v6-add-it', [h('b', { text: 'From the Song bank' }), h('small', { text: '' })], {
        'data-testid': 'v6-add-bank',
      });
      const blank = button(pd, '.v6-add-it', [h('b', { text: 'New song' }),
        h('small', { text: 'blank piano + pad, at the end' })], { 'data-testid': 'v6-add-new' });
      // NEXTSONG: here too, where the set's name has no room (the short upright iPads)
      const order = button(pd, '.v6-add-it', [h('b', { text: 'Change the order' }),
        h('small', { text: 'move or skip a song, fade the pads across' })], { 'data-testid': 'v6-add-order' });
      pd.listen(order, 'click', () => {
        close();
        openOrder(addBtn);
      });
      menu.append(fromLib, fromBank, blank, order);
      pb.append(h('div.v6-pop-h', { text: 'Add song' }), menu, libBox);
      let libOpen = false;
      let libSig = '';
      pd.listen(fromLib, 'click', () => {
        libOpen = true;
        renderAdd();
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
      function renderAdd() {
        const st = store.get();
        const sl = store.currentSetlist();
        const p = typeof controller.patchPacks === 'function' ? controller.patchPacks() : null;
        const bankN = p && p.enabled ? Number(p.bankSongs) || 0 : 0;
        fromLib.disabled = !sl;
        order.disabled = !sl || !sl.songIds.length;
        setText(fromLib.lastChild, sl ? `add one to “${sl.name}”` : 'you are playing the whole library');
        fromBank.disabled = !bankN;
        setText(fromBank.lastChild, bankN ? `${bankN} ready-made song${bankN === 1 ? '' : 's'} from your packs`
          : 'no Song bank packs');
        menu.hidden = libOpen;
        libBox.hidden = !libOpen;
        if (!libOpen) {
          libSig = '';
          return;
        }
        const inSet = new Set(sl ? sl.songIds : []);
        const rest = sl ? st.songOrder.filter((id) => !inSet.has(id)) : [];
        // rebuilt only when the list it shows changed (every store change re-renders an open popover)
        const next = JSON.stringify(rest.map((id) => [id, st.songs[id]?.name, st.songs[id]?.hearIn,
          st.songs[id]?.minor]));
        if (next === libSig) return;
        libSig = next;
        const back = button(pd, '.v6-add-back', '◀ Back', { 'data-testid': 'v6-add-back' });
        pd.listen(back, 'click', () => {
          libOpen = false;
          renderAdd();
        });
        const rows = rest.map((id) => {
          const s = st.songs[id];
          const b = button(pd, '.v6-add-row', [h('b', { text: s.name }),
            h('span.k', { text: keyName(s.hearIn, s.minor) }), h('small', { text: 'Add' })],
          { 'data-id': id, 'data-testid': `v6-add-lib-${id}`, 'aria-label': `Add ${s.name} to the setlist` });
          pd.listen(b, 'click', () => {
            if (m.isLocked() || !store.currentSetlist()) return;
            if (store.addToSetlist(store.currentSetlist().id, id)) m.toast(`Added “${s.name}”.`, 'ok', { ms: 2000 });
            renderAdd();
          });
          return b;
        });
        if (!rows.length) rows.push(h('p.v6-pop-p', { text: 'Every library song is already in this setlist.' }));
        libBox.replaceChildren(h('div.v6-add-libh', {}, back, h('span', { text: 'Library songs' })),
          h('div.v6-add-rows', {}, ...rows));
      }
      return renderAdd;
    }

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
