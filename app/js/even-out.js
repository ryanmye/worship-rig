// LEVELS (2.13, D112): "Even out this set": every song of a set measured one after another, what that suggests, and writing it.
// Nothing is written before apply(); one undo() takes back all that a run wrote. Measuring makes no sound and is over the moment
// somebody plays.
import { propose } from './shared/even-out.js';

/**
 * @param {{store:object, controller:object}} o
 */
export function createEvenOut({ store, controller }) {
  const locked = () => !!store.get().settings.performLock || !!store.loadInfo?.readOnly;
  return {
    /**
     * @param {string} setlistId
     * @param {() => void} changed after every song, and when it stops
     * @returns {object|null} a run: {songs, plan(), measuring, stopped, go(), stop(), apply(ids?), undo(), applied:Set}
     */
    run(setlistId, changed) {
      const sl = store.get().setlists[setlistId];
      if (!sl) return null;
      const songs = [...new Set(sl.songIds)].map((id) => store.getSong(id)).filter(Boolean)
        .map((s) => ({ id: s.id, name: s.name, volume: s.patch.fx.master.volume }));
      const wrote = new Map(); // id → {was, to}
      let turn = 0;
      const run = {
        name: sl.name,
        songs,
        measuring: null, // the id of the song it is at
        stopped: null, // null | 'played' | 'busy' | 'failed'
        done: false,
        applied: new Set(),
        plan: () => propose(songs),
        async go() {
          const mine = ++turn;
          run.stopped = null;
          const onNotes = (e) => {
            if (e.detail?.held?.size) end('played');
          };
          const end = (why) => {
            if (mine !== turn || run.done) return;
            turn += 1;
            run.measuring = null;
            run.stopped = why;
            controller.removeEventListener('notes', onNotes);
            controller.stopLoudness();
            changed();
          };
          if (controller.loudnessBusy()) return end('busy');
          controller.addEventListener('notes', onNotes);
          for (const s of songs) {
            if (s.lufs !== undefined || s.silent) continue;
            run.measuring = s.id;
            changed();
            const r = await controller.songLoudness(s.id);
            if (mine !== turn) return undefined;
            if (!r || r.stopped) return end(r ? 'played' : 'failed');
            if (Number.isFinite(r.lufs)) Object.assign(s, { lufs: r.lufs, peak: r.peak });
            else s.silent = r.plugin ? 'plugin' : 'nothing';
          }
          controller.removeEventListener('notes', onNotes);
          run.measuring = null;
          run.done = true;
          controller.stopLoudness(); // the second engine and its samples go
          changed();
          return undefined;
        },
        /** The dialog closed. */
        stop() {
          turn += 1;
          if (run.measuring) controller.stopLoudness();
          run.measuring = null;
        },
        /** @param {string[]} [ids] none = every song that is to change @returns {number} songs written */
        apply(ids) {
          if (locked()) return 0;
          let n = 0;
          for (const r of run.plan().rows) {
            if (!r.by || run.applied.has(r.id) || (ids && !ids.includes(r.id))) continue;
            const s = songs.find((x) => x.id === r.id);
            const now = store.getSong(r.id)?.patch.fx.master.volume;
            if (now !== s.volume) continue; // somebody moved it meanwhile: theirs
            if (!store.set(`songs.${r.id}.patch.fx.master.volume`, r.to)) continue;
            wrote.set(r.id, { was: s.volume, to: store.getSong(r.id).patch.fx.master.volume });
            run.applied.add(r.id);
            n += 1;
          }
          changed();
          return n;
        },
        /** Every level this run wrote goes back, unless it was moved since. @returns {number} */
        undo() {
          if (locked()) return 0;
          let n = 0;
          for (const [id, { was, to }] of wrote) {
            if (store.getSong(id)?.patch.fx.master.volume !== to) continue;
            if (store.set(`songs.${id}.patch.fx.master.volume`, was)) n += 1;
          }
          wrote.clear();
          run.applied.clear();
          changed();
          return n;
        },
      };
      return run;
    },
  };
}
