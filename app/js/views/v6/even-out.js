// LEVELS (Rig 2.13, D112): the dialog of "Even out this set…": it measures (no sound), says song by song what would change, and
// changes nothing before Apply. even-out.js does the work.
import { h, setText } from '../components/util.js';
import { sayRow } from '../../shared/even-out.js';
import { button } from './lib.js';
import { modalDialog } from './dialogs.js';

const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
/** Where a loudness stands on a row's line: ±12 dB round the set's middle. */
const place = (off) => `${(50 + (Math.max(-12, Math.min(12, off)) / 24) * 100).toFixed(1)}%`;

/**
 * @param {object} ctx  the app ctx (store, toast) with `even` (createEvenOut)
 * @param {string} setlistId
 */
export function evenOutDialog(ctx, setlistId) {
  const { store, toast, even } = ctx;
  if (store.get().settings.performLock) {
    toast('Perform lock is on. Unlock to even out a set.', 'warn');
    return null;
  }
  let draw = () => {};
  const run = even.run(setlistId, () => draw());
  if (!run || !run.songs.length) return null;
  const host = h('div.v6.v6-share.v6-even');
  document.body.append(host);
  const done = () => {
    run.stop();
    draw = () => {};
    host.remove();
    if (run.applied.size) {
      toast(`${many(run.applied.size, 'song')} evened out.`, 'ok', { ms: 20000,
        action: { label: 'Undo', run: () => run.undo() && toast('The levels are as they were.') } });
    }
  };
  return modalDialog({ store, host }, {
    label: `Even out “${run.name}”`, testid: 'v6-even', stays: true, onClose: done,
    build: (body, pd, close) => {
      const say = h('p.v6-pop-p', { 'data-testid': 'v6-even-say', 'aria-live': 'polite' });
      const list = h('ol.v6-even-songs', { 'data-testid': 'v6-even-songs' });
      const recs = run.songs.map((s) => {
        const was = h('i.was', { 'aria-hidden': 'true' });
        const is = h('i.is', { 'aria-hidden': 'true' });
        const word = h('small');
        const one = button(pd, '.v6-even-one', 'Apply', { 'data-testid': `v6-even-one-${s.id}`, hidden: true });
        pd.listen(one, 'click', () => run.apply([s.id]));
        const el = h('li', { 'data-song': s.id }, h('b', { text: s.name }), h('span.v6-even-line', {}, was, is), word, one);
        list.append(el);
        return { s, el, was, is, word, one };
      });
      const cancel = button(pd, '', 'Cancel', { 'data-testid': 'v6-even-cancel' });
      const again = button(pd, '.plate', 'Go on', { 'data-testid': 'v6-even-again', hidden: true });
      const all = button(pd, '.plate', 'Apply all', { 'data-testid': 'v6-even-all' });
      pd.listen(cancel, 'click', close);
      pd.listen(again, 'click', () => void run.go());
      pd.listen(all, 'click', () => {
        run.apply();
        close();
      });
      draw = () => {
        const plan = run.plan();
        const rows = new Map(plan.rows.map((r) => [r.id, r]));
        const left = plan.rows.filter((r) => r.by && !run.applied.has(r.id));
        let at = 0;
        for (const { s, el, was, is, word, one } of recs) {
          const r = rows.get(s.id);
          const known = s.lufs !== undefined;
          if (known || s.silent) at += 1;
          const applied = run.applied.has(s.id);
          el.classList.toggle('now', run.measuring === s.id);
          el.classList.toggle('fine', run.done && !r.by);
          was.hidden = !known || !run.done; // the middle is known at the end
          is.hidden = !known || !run.done || !r.by;
          if (known) was.style.left = place(r.off);
          if (known) is.style.left = place(r.off + r.by);
          setText(word, s.silent ? (s.silent === 'plugin' ? 'a plugin plays in it: by ear' : 'nothing to hear in it')
            : !known ? (run.measuring === s.id ? 'measuring…' : '') : !run.done ? 'measured' : applied ? `${sayRow(r)}: done` : sayRow(r));
          one.hidden = !run.done || !r.by || applied;
        }
        const total = run.songs.length;
        setText(say, run.stopped === 'played' ? 'Stopped, because you are playing. It goes on where it was.'
          : run.stopped === 'busy' ? 'It waits until nothing is held and no recording runs.'
            : run.stopped ? 'The measuring failed. Try again.'
              : !run.done ? `Every song plays the same few bars, without a sound. ${at} of ${total}`
                : !left.length ? (run.applied.size ? 'Done.' : 'These songs are equally loud already.')
                  : `${left.length} of ${many(total, 'song')} would change, each song’s own level, in every set it is in. Drones and pads stay as they are.`);
        again.hidden = !run.stopped;
        all.hidden = !!run.stopped;
        all.disabled = !run.done || !left.length;
        setText(cancel, run.done && (run.applied.size || !left.length) ? 'Close' : 'Cancel');
      };
      body.append(h('h2.v6-share-h', { text: `Even out “${run.name}”` }), say, h('div.v6-recv-body', {}, list),
        h('div.v6-dlg-btns', {}, cancel, again, all));
      draw();
      void run.go();
      return cancel;
    },
  });
}
