// UI-1 (2.1.x UI review): Perform's Change / Choose / "+ Add instrument" open Edit's instrument chooser
// (edit/chooser.js, the same sheet) over the Perform view, and you stay in Perform after Use, Cancel or Esc. Before,
// each of them switched the whole app to Edit and left you there, a trip into Edit for a quick change on stage.
// ⋯ › Open in Edit still goes to Edit for deep editing.
//
// Writes are Edit's (views/v6/edit/instrument.js pickInstrument): an empty place takes params.js defaultSlot, a
// filled one swaps its instrument with the 8 s Undo toast, and the Undo follows its instrument through a move
// (slot-lib.js followSlot). The preview (controller.previewInstrument) and the stars (settings.favoriteInstruments)
// are feature-detected as Edit does, so the full remote's Perform gets today's chooser.
import { h } from '../components/util.js';
import { markDialog } from '../_fallback-components.js';
import { openOverlay } from '../components/overlay.js';
import { toggleFavorite, favoritesRefused } from '../components/instrument-catalog.js';
import { defaultSlot } from '../../shared/params.js';
import { followSlot, UNDO_MS } from '../edit/slot-lib.js';
import { openChooser } from './edit/chooser.js';
import { slotColor } from './lib.js';
import { pickedRef } from './audio-unit.js'; // AUHOST (D90)

const refKey = (ref) => (ref ? `${ref.type}:${ref.id}` : '');
const clone = (x) => JSON.parse(JSON.stringify(x));

/**
 * Open the instrument chooser for place `i` of song `songId`, over `root` (the v6 Perform's element).
 * @param {object} v  perform.js's view context ({store, controller, engine, ctx, toast, names})
 * @param {HTMLElement} root
 * @param {string} songId
 * @param {number} i
 * @returns {{close(reason?:string):boolean, songId:string, slot:number, readonly open:boolean}}
 */
export function openSlotChooser(v, root, songId, i) {
  const { store, controller: c, engine, ctx } = v;
  const list = () => {
    try {
      const l = engine?.listInstruments?.() || [];
      return Array.isArray(l) ? l : [];
    } catch {
      return [];
    }
  };
  const slotNow = () => store.getSong(songId)?.patch.slots[i] || null;
  const slot = slotNow();
  // the chooser's CSS lives under `.v6.v6-edit` (styles-v6-edit.css, linked with the Edit view, which is always
  // mounted); this host carries those classes and covers the Perform view only, so the top bar's PANIC stays live
  const host = h('div.v6.v6-edit.v6-pchoose', { 'data-testid': 'v6-pchoose' });
  root.append(host);
  const canPreview = typeof c?.previewInstrument === 'function' && typeof c?.endPreview === 'function';
  let closeOverlay = null;
  let open = true;
  const chooser = openChooser({
    host,
    instruments: list,
    slot: i,
    current: slot,
    currentName: slot ? v.names.name(slot.instrument) : '',
    color: slotColor(i),
    onUse: (value) => pick(value),
    audioUnits: c?.audioUnits || null, // AUHOST (D90)
    preview: canPreview ? (value) => c.previewInstrument(i, value) : null,
    endPreview: canPreview ? (keep) => c.endPreview({ keep }) : null,
    previewing: canPreview && typeof c.previewing === 'function' ? () => c.previewing() : null,
    markDialog: (on) => markDialog('v6-pchoose', on),
    favorites: () => store.get().settings?.favoriteInstruments || [],
    onFavorite: ctx.instrumentStars === false ? null : (val) => {
      const favs = store.get().settings?.favoriteInstruments || [];
      if (store.set('settings.favoriteInstruments', toggleFavorite(favs, val))) return true;
      v.toast(favoritesRefused(favs), 'warn');
      return false;
    },
    packs: () => (typeof c?.userSamplePacks === 'function' ? c.userSamplePacks() : null),
    onClose: () => {
      open = false;
      host.remove();
      closeOverlay?.('api');
    },
  });
  // overlay.js: Esc first empties the search box, then closes (Cancel); it never reaches main.js's Esc = Panic.
  // Outside taps are the chooser's own (its backdrop, and outside it while a preview can play).
  closeOverlay = openOverlay({
    el: host,
    closeOnOutside: false,
    underModal: true,
    onEscape: () => chooser.clearSearch(),
    onClose: (reason) => {
      if (open) chooser.close(reason === 'escape' ? 'escape' : 'api');
    },
  });
  const onPreview = () => chooser.syncPreview?.();
  if (canPreview && typeof c.addEventListener === 'function') c.addEventListener('preview', onPreview);

  /** Edit's pickInstrument on the Perform side: fill the place, or swap with an Undo. */
  function pick(value) {
    if (!value) return;
    const k = value.indexOf(':');
    const ref = pickedRef(c, value) || { type: value.slice(0, k), id: value.slice(k + 1) };
    const cur = slotNow();
    const base = `songs.${songId}.patch.slots.${i}`;
    if (!cur) {
      store.set(base, defaultSlot(i, ref));
      return;
    }
    if (refKey(cur.instrument) === value) return;
    const captured = { songId, i, to: value, name: v.names.name(cur.instrument),
      instrument: clone(cur.instrument), params: clone(cur.params || {}) };
    if (!store.set(`${base}.instrument`, ref)) return;
    followSlot(store, captured);
    v.toast(`${v.names.name(ref)} replaces ${captured.name}.`, 'info', {
      ms: UNDO_MS, action: { label: 'Undo', run: () => undo(captured) },
    });
  }
  function undo(u) {
    if (u.i < 0) {
      v.toast('That sound is no longer in this song, so there is nothing to undo.', 'info');
      return false;
    }
    const cur = store.getSong(u.songId)?.patch.slots[u.i];
    if (!cur || refKey(cur.instrument) !== u.to) {
      v.toast('That instrument has changed since, so there is nothing to undo.', 'info');
      return false;
    }
    return store.set(`songs.${u.songId}.patch.slots.${u.i}`, { ...clone(cur), instrument: u.instrument,
      params: u.params });
  }

  return {
    songId,
    slot: i,
    get open() {
      return open;
    },
    close(reason = 'api') {
      if (canPreview && typeof c.removeEventListener === 'function') c.removeEventListener('preview', onPreview);
      return chooser.close(reason);
    },
  };
}
