// The song menu (UI v6 U7c; mockup native/docs/design/mockups/dialogs.html "Song menu (⋯)", mock_dialogs.py
// song_menu()): ⋯ next to the song name in the v6 song bar. UI-22: the list is views/song-menu-items.js SONG_MENU,
// shared with Edit's ⋯ Song: Rename…, Duplicate, Add to setlist ▸, Export this song…, Undo changes since it loaded
// (= Revert, hold), Reset to factory (hold; factory songs), Delete (hold). Each is one of today's operations:
// store.set(name), store.duplicateSong, store.addToSetlist (the Song bank's setlist picker), store.exportSong +
// download, the v6 shell's Revert, store.resetToFactory, store.deleteSong (song-menu-items.js deleteSongBackedUp).
// Lock: like Edit's menu, everything that changes the library is frozen (Edit is, under Perform lock); Undo changes
// since it loaded stays live, as Revert is. A trial song (U7a Try it): Rename / Duplicate / Export / Delete / Reset
// say "Keep it first" (the trial is not in the library; closes UI6-U7a review O3 for this menu), Add to setlist keeps
// it first (as the Trying banner's Add to setlist does).
// Delete: today's delete keeps no copy of its own. In the Mac app a backup of the whole library is written first
// (controller.backupNow, the automatic backups Settings › Library › Import latest backup… restores); if it cannot be
// written nothing is deleted. In Chrome there are no automatic backups, and the menu says so.
import { h, setText } from '../components/util.js';
import { holdButton } from '../components/holdButton.js';
import { download, afterSave, safeName } from '../edit/lib.js';
import { button, popover, HOLD_MS } from './lib.js';
import { setlistMenu } from './bank/bank.js';
import { nameDialog } from './dialogs.js';
import { songMenuItems, madeByLine, deleteSongBackedUp, hasBackups as backupsIn, deleteSmall } from '../song-menu-items.js';

const LOCK_HINT = 'Perform lock is on: unlock to change the library';
const KEEP_HINT = 'Keep it first';

/**
 * @param {object} v  the v6 view context (store, controller, ctx, toast, isLocked, host, revertSong, isSaved)
 * @returns {{open(anchor:HTMLElement):void, close():void, readonly isOpen:boolean, destroy():void}}
 */
export function songMenu(v) {
  const { store, controller } = v;
  let pop = null;
  let sub = null; // Add to setlist ▸
  let dlg = null; // Rename…
  // song id → the toast handle of its "Could not make a backup first, … was not deleted" (U7c-flake): a retry that
  // deletes it takes that toast down, so the stack never says "not deleted" about a song that is gone, and its error
  // rank (main.js TOAST_RANK) no longer squeezes the "Deleted …" toast out of a full stack
  const notDeleted = new Map();
  const hasBackups = () => backupsIn({ rig: v.ctx?.rig, controller });
  const isTrial = (s) => !!s && typeof controller.trial === 'function' && controller.trial()?.id === s.id;

  function item(pd, cls, title, small, attrs, run) {
    const smallEl = h('small', { text: small || '' });
    const b = button(pd, `.ghost.v6-mi${cls}`, [h('b', { text: title }), smallEl], { role: 'menuitem', ...attrs });
    if (run) pd.listen(b, 'click', (e) => run(e, b));
    return { b, smallEl };
  }
  function holdItem(pd, cls, title, small, testid, run) {
    const smallEl = h('small', { text: small });
    const hb = holdButton({
      content: [h('b', { text: title }), smallEl], ms: HOLD_MS, requireHold: true,
      className: `ghost v6-mi ${cls.split('.').filter(Boolean).join(' ')}`,
      testid, onActivate: run,
    });
    hb.el.setAttribute('role', 'menuitem');
    pd.add(() => hb.destroy());
    return { hb, smallEl };
  }

  function open(anchor) {
    if (pop) return close();
    const s = store.currentSong();
    if (!s) return;
    const id = s.id;
    pop = popover({
      host: v.host, anchor, label: `Song: ${s.name}`, className: 'v6-songmenu', testid: 'v6-songmenu',
      build: (body, pd, closePop) => {
        const locked = v.isLocked();
        const trial = isTrial(s);
        const refuse = (b, why) => {
          b.disabled = true;
          b.title = why;
        };
        const st = store.get();
        const setNames = st.setlistOrder.map((k) => st.setlists[k]?.name).filter(Boolean);
        const inSets = st.setlistOrder.map((k) => st.setlists[k]).filter((sl) => sl && sl.songIds.includes(id))
          .map((sl) => sl.name);
        const backups = hasBackups();
        // UI-22: one builder per item of the shared list (views/song-menu-items.js), in its order
        const build = {
          rename: (x) => item(pd, '.v6-mi-rename', x.title, '', { 'data-testid': 'v6-sm-rename' }, () => {
            closePop();
            dlg = nameDialog(v, {
              title: 'Rename song', value: s.name, maxlength: 120, testid: 'v6-rename', action: 'Rename',
              save: (nm) => {
                if (v.isLocked() || !store.getSong(id) || isTrial(store.getSong(id))) return;
                if (nm !== store.getSong(id).name && store.set(`songs.${id}.name`, nm)) v.toast(`Renamed to “${nm}”.`);
              },
            });
          }),
          duplicate: (x) => item(pd, '.v6-mi-dup', x.title, x.small, { 'data-testid': 'v6-sm-dup' }, () => {
            closePop();
            const nid = !v.isLocked() && store.duplicateSong(id);
            if (nid) v.toast(`Duplicated “${s.name}”. The copy is next to it in the list.`);
            // C-SHIP (chart-view O4): a full library is refused by the store, whose notice is the toast
            else if (v.isLocked() || trial || !store.getSong(id)) {
              v.toast(`Could not duplicate “${s.name}”.`, 'error');
            }
          }),
          setlist: (x) => item(pd, '.v6-mi-set', x.title,
            trial ? 'keeps it in your library first' : inSets.length ? `in ${inSets.join(', ')}`
              : setNames.slice(0, 2).join(', '), { 'data-testid': 'v6-sm-set', 'aria-haspopup': 'dialog' },
            (e, b) => openSets(b, s, trial)),
          export: (x) => item(pd, '.v6-mi-export', x.title, x.small, { 'data-testid': 'v6-sm-export' }, () => {
            closePop();
            const text = !v.isLocked() && store.exportSong(id);
            if (text) {
              // n3-skeptic F1: native: only once the save panel / Files picker says saved
              afterSave(download(`${safeName(s.name)}.rig-song.json`, text),
                () => v.toast(`Exported “${s.name}”.`));
            }
          }),
          revert: (x) => holdItem(pd, '.v6-mi-reset', x.title, x.small, 'v6-sm-reset', () => {
            closePop();
            v.revertSong();
          }),
          reset: (x) => holdItem(pd, '.v6-mi-factory', x.title, x.small, 'v6-sm-factory', () => {
            closePop();
            if (v.isLocked() || !store.getSong(id) || isTrial(store.getSong(id))) return;
            if (store.resetToFactory(id)) v.toast(`“${s.name}” is back to its factory sound.`);
            else v.toast('Already the factory sound');
          }),
          delete: (x) => holdItem(pd, '.v6-mi-del.warn2', x.title, deleteSmall(backups), 'v6-sm-delete', () => {
            closePop();
            deleteSong(id);
          }),
        };
        const items = Object.fromEntries(songMenuItems(s).map((x) => [x.act, build[x.act](x)]));
        const { rename, duplicate: dup, setlist: addSet, export: exp, revert: reset, reset: factory,
          delete: del } = items;
        const holdOff = (x, why, small) => {
          if (!x) return;
          x.hb.setDisabled(true);
          x.hb.el.title = why;
          if (small) setText(x.smallEl, small);
        };
        if (v.isSaved?.()) holdOff(reset, 'Nothing changed since it loaded', 'nothing changed: same as Revert');
        if (locked) {
          for (const x of [rename, dup, addSet, exp]) refuse(x.b, LOCK_HINT);
          holdOff(del, LOCK_HINT);
          holdOff(factory, LOCK_HINT);
        } else if (trial) {
          for (const x of [rename, dup, exp]) {
            refuse(x.b, `Trying a Song bank song: ${KEEP_HINT.toLowerCase()} (Keep it · add to library)`);
            setText(x.smallEl, KEEP_HINT);
          }
          holdOff(del, 'Trying a Song bank song: nothing to delete (Back ends the trial)', KEEP_HINT);
          holdOff(factory, 'Trying a Song bank song: Back ends the trial', KEEP_HINT);
        }
        if (!locked && !st.setlistOrder.length) refuse(addSet.b, 'No setlists yet: make one in Edit');
        body.append(h('div.v6-pop-h', {}, s.name, h('span', { text: trial ? ' trying' : ' song' })),
          h('div.v6-mlist', { role: 'menu', 'aria-label': `Song ${s.name}` },
            ...Object.values(items).map((x) => x.b || x.hb.el)));
        const made = madeByLine(s); // SONGMAKE (2.5)
        if (made) body.append(h('p.v6-madeby', { 'data-testid': 'v6-sm-made-by', text: made }));
      },
      onClose: () => {
        pop = null;
        sub?.close();
      },
    });
  }

  function openSets(anchor, s, trial) {
    if (sub) return sub.close();
    sub = setlistMenu(v, anchor, {
      label: trial ? 'Keep it and add it to a setlist' : `Add “${s.name}” to a setlist`,
      pick: async (slId) => {
        close();
        const sl = store.get().setlists[slId];
        const nm = sl ? sl.name : 'the setlist';
        if (trial) {
          const r = await controller.keepTrial({ setlistId: slId });
          if (r && r.ok) v.toast(r.existing ? `“${s.name}” is already in your library; added to ${nm}.`
            : `Kept “${s.name}” and added it to ${nm}.`);
          else if (r && r.error === 'perform-locked') v.toast(LOCK_HINT, 'warn');
          // CAP skeptic F2: a 'library-full' refusal (notified) is toasted already, as in banner.js
          else if (r && r.error !== 'no-trial' && !r.notified) {
            v.toast(r.error || 'The song could not be added.', 'error');
          }
        } else if (store.addToSetlist(slId, s.id)) v.toast(`Added “${s.name}” to ${nm}.`);
        else v.toast(`Could not add “${s.name}” to ${nm}.`, 'error');
      },
      onClose: () => {
        sub = null;
      },
    });
  }

  function deleteSong(id) {
    const s = store.getSong(id);
    if (!s || isTrial(s)) return;
    deleteSongBackedUp({ store, controller, rig: v.ctx?.rig, toast: v.toast, isLocked: v.isLocked, notDeleted }, id);
  }

  function close() {
    sub?.close();
    pop?.close();
  }
  return {
    open,
    close,
    get isOpen() {
      return !!pop;
    },
    destroy() {
      close();
      dlg?.close();
    },
  };
}
