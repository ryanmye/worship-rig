// CHECK (Rig 2.13, D111): "Ready for Sunday?". What isn't right with the set, worst first, each with one button to where it is
// put right; nothing to say = one green line. And two lamps that light when a key and the pedal are heard. It opens when
// somebody asks, changes nothing itself, and looks again every two seconds while it is open.
import { h, setText } from '../components/util.js';
import { FIXES, wordsOf } from '../../shared/check-set.js';
import { button } from './lib.js';
import { layerDialog } from './share.js';

const AGAIN_MS = 2000;

/**
 * @param {object} ctx  the app ctx (store, toast)
 * @param {{read:() => Promise<object|null>, fix:(id:string, songId?:string) => *, heard?:() => object,
 *   onHeard?:(fn:Function) => () => void, onStatus?:(fn:Function) => () => void, device:string, phone?:boolean, title?:string}} o  phone: only the harmless buttons
 */
export function checkDialog(ctx, o) {
  const { store } = ctx;
  if (document.querySelector('[data-testid="v6-check"]')) return null;
  return layerDialog(ctx, {
    label: 'Ready for Sunday?', testid: 'v6-check', className: 'v6-check',
    build: (body, pd, close) => {
      const sl = store.currentSetlist();
      const dot = () => h('i.v6-chk-dot', { 'aria-hidden': 'true' });
      const ok = h('p.v6-chk-ok', { 'data-testid': 'v6-check-ok', role: 'status', hidden: true }, dot(), h('span', { text: 'Ready for Sunday.' }));
      const list = h('ul.v6-chk-list', { 'data-testid': 'v6-check-list', hidden: true });
      const wait = h('p.v6-pop-p', { text: 'Looking…' });
      const lamp = (id, text) => h('span', { 'data-testid': `v6-check-${id}` }, dot(), h('span', { text }));
      const keys = lamp('key', '');
      const pedal = lamp('pedal', '');
      const lock = h('p.v6-pop-p', { hidden: true, text: 'Perform lock is on: unlock to change anything.' });
      const done = button(pd, '.plate', 'Done', { 'data-testid': 'v6-check-done' });
      pd.listen(done, 'click', close);
      const lamps = (x) => {
        for (const [el, on, yes, no] of [[keys, x?.key, 'Keyboard heard', 'Play any key'], [pedal, x?.pedal, 'Pedal heard', 'Press the pedal']]) {
          el.classList.toggle('on', !!on);
          el.firstChild.classList.toggle('on', !!on);
          setText(el.lastChild, on ? yes : no);
        }
      };
      lamps(o.heard?.());
      const name = (id) => store.getSong(id)?.name || '';
      let sig = '';
      function show(r) {
        wait.hidden = true;
        if (o.phone) lamps(r.heard);
        const locked = !o.phone && !!store.get().settings.performLock;
        const next = JSON.stringify([r.list, locked]);
        if (next === sig) return; // a button under a finger stays where it is
        sig = next;
        ok.hidden = r.list.length > 0;
        list.hidden = !r.list.length;
        const fixes = (x) => x.fix && FIXES[x.fix] && (!o.phone || FIXES[x.fix].phone);
        lock.hidden = !locked || !r.list.some(fixes);
        list.replaceChildren(...r.list.map((x) => {
          const w = wordsOf(x, { song: name, device: o.device });
          const b = fixes(x) && !locked ? h('button.btn', { type: 'button', 'data-fix': x.fix }, FIXES[x.fix].label) : null;
          b?.addEventListener('click', () => {
            if (!o.phone && x.fix !== 'restart') close(); // it leads somewhere
            o.fix(x.fix, x.songs?.[0]);
          });
          return h('li', { 'data-id': x.id, 'data-level': x.level }, dot(),
            h('span.v6-chk-t', {}, h('b', { text: w.title }), w.text ? h('small', { text: w.text }) : null), b);
        }));
      }
      let open = true;
      let timer = null;
      let busy = false;
      let again = false;
      async function look() {
        if (busy) {
          again = true;
          return;
        }
        clearTimeout(timer);
        busy = true;
        again = false;
        const r = await o.read().catch(() => null);
        busy = false;
        if (!open) return;
        if (r && Array.isArray(r.list)) show(r);
        else if (!sig) setText(wait, 'Can’t look right now.');
        timer = setTimeout(look, again ? 0 : AGAIN_MS);
      }
      pd.add(() => {
        open = false;
        clearTimeout(timer);
      });
      if (o.onHeard) pd.add(o.onHeard(lamps));
      look();
      if (o.onStatus) pd.add(o.onStatus(look)); // a lamp changed: the list follows at once
      body.append(h('h2.v6-share-h', { text: 'Ready for Sunday?' }), h('p.v6-pop-p', { text: sl?.songIds.length ? sl.name : 'Your whole library' }),
        wait, ok, list, h('div.v6-chk-try', {}, keys, pedal), lock, h('div.v6-dlg-btns', {}, done));
      return done;
    },
  });
}
