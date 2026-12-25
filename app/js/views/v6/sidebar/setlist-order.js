// The set while playing (NEXTSONG D91, SETS D102): the Setlist module's title, or "+ Add song" › Change the set. The
// songs in order: a row is picked with a tap (the next song is, as it opens) and dragged by its grip; below, always in
// the same place, what can be done with the picked one: Play next (one that was played: once more), Key (at this place
// of the set only), Skip, Remove. Undo takes back each of them. Nothing here switches a song.
import { h, setText } from '../../components/util.js';
import { select } from '../../components/buttons.js';
import { keyGrid } from '../../components/keys.js';
import { keyName } from '../../../shared/music.js';
import { librarySong, placeKeyOf, keyFieldsOf } from '../../../shared/place-keys.js';
import { skipOf, padFadeOf } from '../../../store.js';
import { button, popover } from '../lib.js';
import {
  keyAndTempo, songOn, nextPlace, movePlace, removePlace, skipPlace, keyPlace, playNext, canUndo, undoEdit,
} from './set-edits.js';

const FADES = [0, 2, 4, 8, 12];
const fadeOptions = (list) => list.map((s) => ({ value: String(s), label: s ? `${s} seconds` : 'As the songs say' }));

/**
 * Keep a popover whole on the screen and off PANIC: up over its anchor where there is no room below.
 * @param {{el:HTMLElement}} pop
 * @param {HTMLElement} host
 */
export function placeAbovePanic(pop, host) {
  const top0 = host.getBoundingClientRect().top;
  const panic = host.querySelector('.v6-bottom .btn-panic, .v6-bottom [data-testid="v6-panic"]')?.getBoundingClientRect();
  const vv = window.visualViewport; // the iPad's on-screen keyboard takes its part of it
  const seen = vv ? vv.offsetTop + vv.height : window.innerHeight;
  const foot = Math.min(host.clientHeight, seen - top0, panic && panic.height ? panic.top - top0 : Infinity) - 8;
  pop.el.style.maxHeight = `${Math.round(Math.max(220, foot - 8))}px`;
  const at = Number(pop.el.dataset.top0 ||= String(pop.el.offsetTop));
  pop.el.style.top = `${Math.round(Math.max(8, Math.min(at, foot - pop.el.offsetHeight)))}px`;
}

/**
 * @param {object} m  the sidebar module's ctx
 * @param {HTMLElement} anchor
 * @param {() => void} onClose
 * @returns {{render():void, close():void}}
 */
export function setOrder(m, anchor, onClose) {
  const { store } = m;
  const pop = popover({
    host: m.host, anchor, label: 'Change the set', className: 'v6-addsong', testid: 'v6-order', onClose,
    build: (body, d) => {
      let picked = nextPlace(store); // a place of the set
      let keyOpen = false;
      let drag = null; // {stop()}
      const set = () => store.currentSetlist();
      const title = h('span.v6-order-t', { text: '' });
      const undo = button(d, '.v6-order-undo', 'Undo', { 'data-testid': 'v6-order-undo' });
      const rows = h('div.v6-add-rows.v6-order', { role: 'radiogroup', 'aria-label': 'Songs, in order' });

      // the picked song's key at this place
      const keyHead = h('b', { text: '' });
      const grid = keyGrid({ label: 'Its key in this set', onSelect: (pc) => edit((sl) => {
        const s = songOn(store, sl.songIds[picked], picked);
        return s && s.hearIn !== pc && keyPlace(store, sl.id, picked, { ...keyFieldsOf(s), hearIn: pc });
      }) });
      grid.el.dataset.testid = 'v6-order-keys';
      d.add(() => grid.destroy());
      const ownKey = button(d, '.v6-order-own', '', { 'data-testid': 'v6-order-own' });
      const keyBox = h('div.v6-order-key', {}, h('span', {}, keyHead, h('small', { text: ' only in this set' })),
        grid.el, ownKey);
      // one box of one height for both: the buttons under it never move
      const box = h('div.v6-order-box', {}, rows, keyBox);
      box.style.height = `${(Math.max(4, Math.min(6, set()?.songIds.length || 0)) + 1) * 48}px`;

      const act = (id, label) => button(d, '.v6-order-act', label, { 'data-act': id, 'data-testid': `v6-order-${id}` });
      const acts = { next: act('next', 'Play next'), key: act('key', 'Key'), skip: act('skip', 'Skip'),
        remove: act('remove', 'Remove') };
      const fade = select({
        label: 'Fade the pads across',
        options: fadeOptions(FADES),
        onChange: (v) => {
          const sl = set();
          if (sl && !m.isLocked()) store.set(`setlists.${sl.id}.padFade`, Number(v) || null);
        },
      });
      fade.el.dataset.testid = 'v6-padfade';
      // under the set: CHECK (D111) first, LEVELS (D112), SHARE (D110) last
      const check = m.ctx?.check ? button(d, '.v6-order-share', 'Ready for Sunday?', { 'data-testid': 'v6-order-check' }) : null;
      if (check) d.listen(check, 'click', () => {
        pop.close();
        m.ctx.check.open();
      });
      // LEVELS (D112): where the core that measures is (the phone's ctx has none)
      const level = m.ctx?.levels?.can() ? button(d, '.v6-order-share', 'Even out this set…', { 'data-testid': 'v6-order-even' }) : null;
      if (level) d.listen(level, 'click', () => {
        const sl = set();
        pop.close();
        if (sl) m.ctx.levels.open(sl.id);
      });
      // Share only where the library is (the phone's ctx has none)
      const share = m.ctx?.share ? button(d, '.v6-order-share', 'Share setlist…', { 'data-testid': 'v6-order-share' }) : null;
      if (share) d.listen(share, 'click', () => {
        const sl = set();
        pop.close();
        if (sl) m.ctx.share.send(sl.id);
      });
      d.add(() => fade.destroy());
      body.append(h('div.v6-pop-h.v6-order-head', {}, title, undo), box,
        h('div.v6-order-acts', { role: 'group', 'aria-label': 'The picked song' }, ...Object.values(acts)), fade.el,
        h('div.v6-order-more', {}, ...[check, level, share].filter(Boolean)));

      function edit(fn) {
        const sl = set();
        if (sl && !m.isLocked() && fn(sl)) render();
      }
      function pick(i) {
        picked = i;
        render();
      }
      d.listen(undo, 'click', () => edit((sl) => undoEdit(store, sl.id)));
      d.listen(ownKey, 'click', () => edit((sl) => keyPlace(store, sl.id, picked, null)));
      d.listen(acts.key, 'click', () => {
        keyOpen = !keyOpen;
        render();
      });
      d.listen(acts.skip, 'click', () => edit((sl) => skipPlace(store, sl.id, picked, !skipOf(sl).includes(picked))));
      d.listen(acts.remove, 'click', () => edit((sl) => {
        if (!removePlace(store, sl.id, picked)) return false;
        picked = -1; // a second tap takes nothing more out
        return true;
      }));
      d.listen(acts.next, 'click', () => edit((sl) => {
        const at = playNext(store, sl.id, picked);
        if (at < 0) return false;
        picked = at;
        m.controller.clearCue?.(); // it is next, not what was cued before
        reveal = true;
        return true;
      }));
      d.listen(rows, 'click', (e) => {
        const b = e.target.closest('.v6-order-pick');
        if (!b) return;
        pick(Number(b.dataset.index));
        if (e.detail > 0) document.activeElement?.blur?.(); // as every button here: Space stays the pedal
      });
      d.listen(rows, 'keydown', (e) => {
        const by = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
        const b = by && e.target.closest('[data-index]');
        if (!b) return;
        e.preventDefault();
        e.stopPropagation(); // the arrows are the wheel elsewhere
        const to = Number(b.dataset.index) + by;
        const sl = set();
        if (!sl || to < 0 || to >= sl.songIds.length) return;
        const grip = b.classList.contains('v6-order-grip');
        if (grip) edit(() => movePlace(store, sl.id, to - by, to));
        pick(to);
        rows.children[to]?.querySelector(grip ? '.v6-order-grip' : '.v6-order-pick')?.focus();
      });

      // the grip: the row goes between its neighbours under the finger and the order is written on release (the way of
      // sidebar.js customizeList); near an edge the list scrolls
      d.listen(rows, 'pointerdown', (e) => {
        const grip = e.target.closest('.v6-order-grip');
        const sl = set();
        if (!grip || drag || !sl || m.isLocked() || (e.pointerType === 'mouse' && e.button !== 0)) return;
        e.preventDefault();
        const from = Number(grip.dataset.index);
        const row = rows.children[from];
        const pid = e.pointerId;
        const sign = JSON.stringify(sl.songIds);
        let y = e.clientY;
        let raf = 0;
        const place = () => {
          const after = [...rows.children].find((r) => {
            const b = r.getBoundingClientRect();
            return r !== row && y < b.top + b.height / 2;
          });
          if (after ? row.nextElementSibling !== after : rows.lastElementChild !== row) {
            rows.insertBefore(row, after || null);
          }
        };
        const roll = () => {
          const b = rows.getBoundingClientRect();
          const by = y < b.top + 24 ? -6 : y > b.bottom - 24 ? 6 : 0;
          if (by) {
            rows.scrollTop += by;
            place();
          }
          raf = requestAnimationFrame(roll);
        };
        const onMove = (ev) => {
          if (ev.pointerId !== pid) return;
          y = ev.clientY;
          place();
        };
        const stop = () => {
          cancelAnimationFrame(raf);
          document.removeEventListener('pointermove', onMove, true);
          document.removeEventListener('pointerup', onUp, true);
          document.removeEventListener('pointercancel', onUp, true);
          drag = null;
          sig = ''; // the rows as the store has them
        };
        const onUp = (ev) => {
          if (ev.pointerId !== pid) return;
          const to = [...rows.children].indexOf(row);
          stop();
          const now = set();
          if (ev.type === 'pointerup' && now?.id === sl.id && JSON.stringify(now.songIds) === sign && !m.isLocked()) {
            movePlace(store, sl.id, from, to);
            picked = to;
          }
          render();
        };
        row.classList.add('dragging');
        drag = { stop };
        document.addEventListener('pointermove', onMove, true);
        document.addEventListener('pointerup', onUp, true);
        document.addEventListener('pointercancel', onUp, true);
        raf = requestAnimationFrame(roll);
      });
      d.add(() => drag?.stop());

      let sig = '';
      let reveal = true; // scroll the picked row into view
      function render() {
        if (drag) return; // the row under the finger stays; pointerup draws it
        const sl = set();
        const ids = sl ? sl.songIds : [];
        const skip = skipOf(sl);
        const cur = store.currentIndex();
        const songs = ids.map((id, i) => songOn(store, id, i));
        picked = Math.min(ids.length - 1, picked); // -1: none
        const s = songs[picked];
        const playing = picked === cur;
        const own = placeKeyOf(sl, picked);
        const to = nextPlace(store);
        if (!s) keyOpen = false;
        setText(title, sl ? sl.name : '');
        undo.disabled = !sl || !canUndo(store, sl.id);
        const f = padFadeOf(sl);
        if (!FADES.includes(f)) fade.setOptions(fadeOptions([...FADES, f]));
        fade.set(String(f));
        // what the buttons do with the picked song
        setText(acts.next, s && picked < to ? 'Play again' : 'Play next');
        acts.next.disabled = !s || (picked === to && !skip.includes(picked));
        setText(acts.key, keyOpen ? 'Done' : s ? `Key ${keyName(s.hearIn, s.minor)}` : 'Key');
        acts.key.setAttribute('aria-expanded', String(keyOpen));
        acts.key.disabled = !s;
        setText(acts.skip, skip.includes(picked) ? 'Play' : 'Skip');
        acts.skip.disabled = !s || playing;
        acts.remove.disabled = !s || playing;
        for (const [el, on] of [[rows, !keyOpen], [keyBox, keyOpen]]) {
          el.classList.toggle('off', !on);
          el.inert = !on;
        }
        if (keyOpen && s) {
          setText(keyHead, s.name);
          grid.set({ pc: s.hearIn, minor: s.minor });
          const lib = librarySong(store.get(), s.id);
          setText(ownKey, `The song’s own key (${keyName(lib.hearIn, lib.minor)})`);
          ownKey.disabled = !own;
        }
        const next = JSON.stringify([ids.map((id, i) => [id, songs[i]?.name, keyAndTempo(songs[i])]), skip, cur, picked]);
        if (next === sig) return;
        sig = next;
        const top = rows.scrollTop;
        const focus = rows.contains(document.activeElement) ? document.activeElement.dataset : null;
        rows.replaceChildren(...ids.map((id, i) => {
          const name = songs[i]?.name || '?';
          const note = i === cur ? 'playing' : skip.includes(i) ? 'skipped' : '';
          return h('div.v6-order-row', { 'data-testid': `v6-order-${i}`,
            class: skip.includes(i) ? 'skipped' : '' },
          h('button.btn.v6-sl.v6-order-pick', { type: 'button', role: 'radio', 'aria-checked': String(i === picked),
            'data-index': String(i), class: [i === cur && 'now', i === picked && 'picked',
              skip.includes(i) && 'skipped'].filter(Boolean).join(' ') },
          h('span.n', { text: String(i + 1) }), h('b', { text: name }), h('span.k', { text: keyAndTempo(songs[i]) }),
          h('small', { text: note })),
          h('button.btn.v6-order-grip', { type: 'button', 'data-index': String(i), title: 'Drag to move',
            'aria-label': `Move ${name}: arrow up or down` }, '⠿'));
        }));
        rows.scrollTop = top;
        if (focus) {
          rows.children[focus.index]?.querySelector('.v6-order-pick')?.focus({ preventScroll: true });
        }
        const row = rows.children[picked];
        if (reveal && row) rows.scrollTop = Math.max(0, row.offsetTop - rows.offsetTop - row.offsetHeight - 4);
        reveal = false;
      }
      return render;
    },
  });
  return { ...pop, render() {
    pop.render();
    placeAbovePanic(pop, m.host);
  } };
}
