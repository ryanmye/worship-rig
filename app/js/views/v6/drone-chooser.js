// DRONECHOOSE (2.1.2: "make this a full screen selector too in 2.1.2, not a dropdown menu. too many sounds"):
// the drone's sound in the full-screen instrument chooser (edit/chooser.js), over the view the Drone module is in,
// as UI-1's slot-chooser.js does for an instrument. It replaced DRONEPICK's popover menu, a long list with a big
// library. What Edit › Drone's pad chooser and this one share is here: the pads-only filter (drone-sound.js
// isDronePad), the wording and the writes (applyDroneSound, Edit's onUse plus the Synth / My Pads writes the
// sidebar always made). Nothing is written until Use; Cancel, Esc and a tap outside write nothing, and you stay in
// the view.
import { h } from '../components/util.js';
import { markDialog } from '../_fallback-components.js';
import { openOverlay } from '../components/overlay.js';
import { toggleFavorite, favoritesRefused } from '../components/instrument-catalog.js';
import { openChooser } from './edit/chooser.js';
import { isDronePad } from './drone-sound.js';

/** The chooser values of the two sounds that are not instruments. */
export const DRONE_SYNTH = 'drone:synth';
export const DRONE_FILES = 'drone:files';

/** openChooser options both drone choosers use (Edit › Drone › My Pads' pad chooser and the Drone module's). */
export const DRONE_CHOOSER = Object.freeze({
  title: 'Drone sound',
  color: 'var(--drone)',
  filter: isDronePad,
  place: 'the drone',
  keepText: 'The drone holds the song’s key with it (root, fifth, octave) and glides to a new key.',
  slot: 0,
});

/**
 * The chooser value of the drone's sound: a pad instrument's 'type:id', else DRONE_SYNTH / DRONE_FILES.
 * @param {'synth'|'files'|'pad'} kind
 * @param {{type:string, id:string}|null} [ref]  the pad instrument (kind 'pad')
 * @returns {string}
 */
export function droneValue(kind, ref) {
  if (kind === 'pad' && ref) return `${ref.type}:${ref.id}`;
  return kind === 'files' ? DRONE_FILES : DRONE_SYNTH;
}

/**
 * Write a drone sound chosen in a chooser: Synth (the built-in drone: the pad instrument goes), My Pads, or a pad
 * instrument (DRONEPAD D62: drone.instrument with the mode synth). The same writes as DRONEPICK's menu and Edit's
 * Use.
 * @param {string} value  DRONE_SYNTH, DRONE_FILES or a pad's 'type:id'
 * @param {{write:(field:string, value:*) => *, song:() => (object|null), mode?:() => (string|undefined)}} w
 *   write: one song field ('drone.mode'); song: the stored song; mode: the drone's mode as it plays (a snapshot may
 *   hold it; the stored one by default)
 * @returns {boolean} something was written
 */
export function applyDroneSound(value, w) {
  const s = w.song();
  if (!s || typeof value !== 'string') return false;
  if (value === DRONE_SYNTH) {
    if (s.drone.instrument) w.write('drone.instrument', null);
    w.write('drone.mode', 'synth');
    return true;
  }
  if (value === DRONE_FILES) {
    w.write('drone.mode', 'files');
    return true;
  }
  const k = value.indexOf(':');
  if (k < 1) return false;
  w.write('drone.instrument', { type: value.slice(0, k), id: value.slice(k + 1) });
  const mode = w.mode ? w.mode() : w.song()?.drone.mode;
  if (mode !== 'synth') w.write('drone.mode', 'synth');
  return true;
}

/**
 * Open the Drone sound chooser over `root` (the Perform view, or Edit's when the module is Edit › Drone's): Synth
 * and My Pads first (with My Pads' folder line under them), then every pad as Edit's pad chooser lists them, with the
 * instrument chooser's search, kinds and stars.
 * @param {object} m  the sidebar module ctx ({store, controller, engine, ctx, toast})
 * @param {HTMLElement} root
 * @param {object} o
 * @param {string} o.current  droneValue() of the sound now
 * @param {string} o.currentName  its name in words
 * @param {() => object[]} o.instruments  the engine's list
 * @param {() => string} o.padsText  My Pads' folder state in a few words ("12 keys", "no folder yet")
 * @param {HTMLElement} [o.note]  under Synth / My Pads: My Pads' folder line
 * @param {HTMLElement} [o.footStart]  the footer's first cell ("More drone settings…")
 * @param {string} [o.webNote]  added to the footer's words (the browser plays the synth drone for a pad)
 * @param {(value:string) => void} o.onUse
 * @param {() => void} [o.onClose]
 * @returns {{close(reason?:string):boolean, refresh():void, readonly open:boolean}}
 */
export function openDroneChooser(m, root, o) {
  const { store, ctx } = m;
  const host = h('div.v6.v6-edit.v6-pchoose.v6-dchoose', { 'data-testid': 'v6-dchoose' });
  root.append(host);
  let open = true;
  let closeOverlay = null;
  const chooser = openChooser({
    ...DRONE_CHOOSER,
    keepText: o.webNote ? `${DRONE_CHOOSER.keepText} ${o.webNote}` : DRONE_CHOOSER.keepText,
    host,
    instruments: o.instruments,
    current: { instrument: refOf(o.current) },
    currentName: o.currentName,
    sources: {
      label: 'Synth & My Pads',
      items: () => [
        { value: DRONE_SYNTH, name: 'Synth', sub: 'the built-in drone' },
        { value: DRONE_FILES, name: 'My Pads', sub: o.padsText() },
      ],
      note: o.note,
    },
    footStart: o.footStart,
    onUse: (value) => o.onUse(value),
    markDialog: (on) => markDialog('v6-dchoose', on),
    favorites: () => store.get().settings?.favoriteInstruments || [],
    onFavorite: ctx?.instrumentStars === false ? null : (val) => {
      const favs = store.get().settings?.favoriteInstruments || [];
      if (store.set('settings.favoriteInstruments', toggleFavorite(favs, val))) return true;
      m.toast?.(favoritesRefused(favs), 'warn');
      return false;
    },
    outsideCancels: true,
    onClose: () => {
      open = false;
      host.remove();
      closeOverlay?.('api');
      o.onClose?.();
    },
  });
  // overlay.js (as slot-chooser.js): Esc first empties the search box, then is Cancel; it never reaches Esc = Panic
  closeOverlay = openOverlay({
    el: host,
    closeOnOutside: false,
    underModal: true,
    onEscape: () => chooser.clearSearch(),
    onClose: (reason) => {
      if (open) chooser.close(reason === 'escape' ? 'escape' : 'api');
    },
  });
  return {
    get open() {
      return open;
    },
    close: (reason = 'api') => chooser.close(reason),
    refresh: () => chooser.refresh(),
  };
}

/** 'type:id' → {type, id}. */
function refOf(value) {
  const k = value.indexOf(':');
  return { type: value.slice(0, k), id: value.slice(k + 1) };
}
