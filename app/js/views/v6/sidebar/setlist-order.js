// NEXTSONG (D91): the set's order while playing (the Setlist module's title, or "+ Add song" › Change the order): each
// song up, down or skipped, and the set's "Fade the pads across". Nothing here switches a song.
import { h } from '../../components/util.js';
import { select } from '../../components/buttons.js';
import { keyName } from '../../../shared/music.js';
import { skipOf, padFadeOf } from '../../../store.js';
import { button, popover, icon } from '../lib.js';

const FADES = [0, 2, 4, 8, 12];
const fadeOptions = (list) => list.map((s) => ({ value: String(s), label: s ? `${s} seconds` : 'As the songs say' }));

/** "D · 72": a song's key (as the band hears it) and tempo. */
export const keyAndTempo = (s) => (s
  ? [keyName(s.hearIn, s.minor), Number(s.tempo) > 0 ? String(Math.round(s.tempo)) : ''].filter(Boolean).join(' · ') : '');

/**
 * @param {object} m  the sidebar module's ctx
 * @param {HTMLElement} anchor
 * @param {() => void} onClose
 * @returns {{render():void, close():void}}
 */
export function setOrder(m, anchor, onClose) {
  const { store } = m;
  const pop = popover({
    host: m.host, anchor, label: 'Change the order', className: 'v6-addsong', testid: 'v6-order', onClose,
    build: (body, d) => {
      const rows = h('div.v6-add-rows.v6-order', { role: 'list' });
      const fade = select({
        label: 'Fade the pads across',
        options: fadeOptions(FADES),
        onChange: (v) => {
          const sl = store.currentSetlist();
          if (sl && !m.isLocked()) store.set(`setlists.${sl.id}.padFade`, Number(v) || null);
        },
      });
      fade.el.dataset.testid = 'v6-padfade';
      d.add(() => fade.destroy());
      body.append(h('div.v6-pop-h', { text: 'Change the order' }), rows, fade.el);
      d.listen(rows, 'click', (e) => {
        const b = e.target.closest('button[data-act]');
        const sl = store.currentSetlist();
        if (!b || !sl || m.isLocked()) return;
        const i = Number(b.dataset.index);
        const { act } = b.dataset;
        if (act === 'skip') return void store.setSkip(sl.id, i, !skipOf(sl).includes(i));
        const to = act === 'up' ? i - 1 : i + 1;
        if (!store.moveSong(sl.id, i, to)) return;
        render();
        rows.querySelector(`button[data-act="${act}"][data-index="${to}"]`)?.focus();
      });
      let sig = '';
      function render() {
        const st = store.get();
        const sl = store.currentSetlist();
        const ids = sl ? sl.songIds : [];
        const skip = skipOf(sl);
        const cur = store.currentIndex();
        const f = padFadeOf(sl);
        if (!FADES.includes(f)) fade.setOptions(fadeOptions([...FADES, f]));
        fade.set(String(f));
        const next = JSON.stringify([ids.map((id) => [id, st.songs[id]?.name, keyAndTempo(st.songs[id])]), skip, cur]);
        if (next === sig) return;
        sig = next;
        const act = (name, i, label, content, off = false) => {
          const b = button(d, '.v6-sq', content, { 'data-act': name, 'data-index': String(i), 'aria-label': label });
          b.disabled = off;
          return b;
        };
        rows.replaceChildren(...ids.map((id, i) => {
          const s = st.songs[id];
          const name = s ? s.name : '?';
          const off = skip.includes(i);
          const sk = act('skip', i, off ? `Play ${name} again` : `Skip ${name}`, off ? 'Play' : 'Skip', i === cur);
          sk.classList.add('v6-order-skip');
          sk.setAttribute('aria-pressed', String(off));
          return h('div.v6-order-row', { role: 'listitem', 'data-testid': `v6-order-${i}`, class: off ? 'skipped' : '' },
            h('span.v6-order-name', {}, h('b', { text: name }),
              h('small', { text: i === cur ? 'playing' : keyAndTempo(s) })),
            act('up', i, `Move ${name} up`, icon('up', 16), i === 0),
            act('down', i, `Move ${name} down`, icon('down', 16), i === ids.length - 1), sk);
        }));
      }
      return render;
    },
  });
  // the whole of it on the screen: up over its anchor where there is no room below (the upright iPads, a phone)
  const place = () => {
    const top = Math.min(pop.el.offsetTop, m.host.clientHeight - pop.el.offsetHeight - 8);
    pop.el.style.top = `${Math.round(Math.max(8, top))}px`;
  };
  return { ...pop, render() {
    pop.render();
    place();
  } };
}
