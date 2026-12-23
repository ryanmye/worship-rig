// UI v6 Edit › Change instrument (U5b; native DECISIONS D15 "kinds of sound appear only in the instrument chooser";
// mockup native/docs/design/mockups/edit.html "Change instrument", mock_edit.py chooser).
//
// A dialog over the Edit view: the kinds of sound on the left (the groups the engine's instrument list really has,
// slot.js groupOf / groupOrder, in plain plural words; 'Guitar' and 'Guitar & Plucks' share one row), the sounds of
// the chosen kind as tiles (the one playing now marked), a search box, the note on what is kept, and Use <name> /
// Cancel. Nothing is written until Use: the caller (instrument.js) then does today's picker write with its 8 s Undo.
// PREVIEW (issue #1 WALKTHROUGH item 2): with `o.preview`, a click on a tile also plays that sound in the place at
// once (live only, through the controller: never written), saying "loading…" until it can play; Cancel, Esc, a click
// outside or any close but Use go back to the place's own sound (`o.endPreview(false)`), Use keeps it
// (`o.endPreview(true)` after onUse's write). Without `o.preview` it is today's chooser (the full remote, other
// callers). The mockup's ▶ stays out: the click is the preview.
import { h, setText } from '../../edit/lib.js';
import { groupOf, groupOrder } from '../../edit/slot-lib.js';
import {
  libraryPlaces, userLibraries, searchIndex, searchInstruments, recentInstruments, noteRecentInstrument, BIG_LIST,
  CHUNK, favoritesFirst,
} from '../../components/instrument-catalog.js'; // MENU900
import { AU_GROUP, isAu, auEntry } from '../../../shared/audio-units.js'; // AUHOST (D90)

/** The engine's group → the chooser's words (mockup cats). Unknown groups keep their own name. */
export const KIND_LABELS = Object.freeze({
  Piano: 'Pianos', 'Electric Piano': 'Electric pianos', Organ: 'Organs', 'Synth Pads': 'Pads',
  'Synth Keys': 'Synth keys',
  'Brass & Leads': 'Brass & leads', 'Mallets & Bells': 'Mallets & bells', 'Guitar & Plucks': 'Guitars & plucks',
  Guitar: 'Guitars & plucks', Bass: 'Bass', 'My Samples': 'My Samples', Other: 'Other',
});
const TYPE_WORDS = { sampler: 'sampled', synth: 'synth', organ: 'organ', au: 'Audio Unit' };
const HIDDEN = new Set(['synth:drone-osc']);
const refKey = (ref) => (ref ? `${ref.type}:${ref.id}` : '');
const kindOf = (it) => KIND_LABELS[groupOf(it)] || groupOf(it);
const ORD = ['1st', '2nd', '3rd'];
/**
 * PREVIEW: a pointerdown outside the dialog is Cancel, except on these: the Edit view's bottom row (range bars,
 * Revert / Fade out / PANIC / Lock stay live under the chooser: skeptic UI6-U5b F1), the on-screen keys (playing the
 * preview) and the toasts.
 */
const OUTSIDE_KEEPS = '.ev2-bottom, [data-note], #toasts';
const ordinal = (n) => ORD[n - 1] || `${n}th`;
// the controller's text controls (controller.js isTextControl): their arrows move the caret / the value, never a song
const TEXT_TYPES = new Set(['text', 'search', 'email', 'number', 'password', 'tel', 'url', 'range', 'date', 'time',
  'color', 'month', 'week', 'datetime-local', '']);
const typingIn = (el) => !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || !!el.isContentEditable
  || (el.tagName === 'INPUT' && TEXT_TYPES.has(String(el.type || '').toLowerCase())));
let seq = 0;

/**
 * The chooser's kinds, in today's picker order, for an instrument list.
 * @param {object[]} list  listInstruments() entries
 * @returns {Array<{label:string, items:object[]}>}
 */
export function chooserKinds(list) {
  const out = [];
  for (const g of groupOrder(list)) {
    const label = KIND_LABELS[g] || g;
    let k = out.find((x) => x.label === label);
    if (!k) out.push((k = { label, items: [] }));
    k.items.push(...list.filter((it) => groupOf(it) === g));
  }
  return out;
}

/**
 * Open the chooser.
 * @param {object} o
 * @param {HTMLElement} o.host            the Edit view's body (the dialog covers it; the bottom row stays live)
 * @param {() => object[]} o.instruments  the engine's list (ctx.instruments)
 * @param {number} o.slot                 the instrument's place (0-based)
 * @param {{instrument:object}|null} o.current  the slot (null: an empty place)
 * @param {string} [o.currentName]        its display name
 * @param {string} [o.color]              the place's colour (--c: the chosen kind, tile and Use)
 * @param {(value:string) => void} o.onUse   'type:id' of the chosen sound (only when it differs from the current one)
 * @param {((value:string) => (Promise<{ok:boolean, reason?:string, silent?:boolean}>|null))|null} [o.preview]
 *   PREVIEW: play this sound in the place now, live only; settles {ok} once it can play. Absent, or a call that does
 *   not return a promise: no preview (today's chooser)
 * @param {((keep:boolean) => void)|null} [o.endPreview]  PREVIEW: the preview is over: false = back to the place's
 *   own sound (any close but Use, or its own tile clicked again), true = Use (called after onUse)
 * @param {(() => ({slot:number, value:string}|null))|null} [o.previewing]  PREVIEW (preview-skeptic P3): what the
 *   controller previews now; syncPreview() reads it when the controller ended a preview on its own
 * @param {(() => void)|null} [o.onRemove]  "Remove this sound…" (filled places)
 * @param {(reason:string) => void} [o.onClose]  'use' | 'cancel' | 'escape' | 'remove' | 'api'
 * @param {(open:boolean) => void} [o.markDialog]
 * @param {() => string[]} [o.favorites]  MENU900: the starred 'type:id's (settings.favoriteInstruments)
 * @param {((value:string) => void)|null} [o.onFavorite]  star / unstar one; null: the stars only show (a phone)
 * @param {() => (Map<string,string>|Promise<Map<string,string>>|null)} [o.packs]  user instrument id → pack folder
 *   (controller.userSamplePacks: the source tag's last resort)
 * @param {(it:object) => boolean} [o.filter]  DRONEPAD (D62): only these sounds (the drone's pads); the current one
 *   always shows
 * @param {string} [o.place]  DRONEPAD: what the sound is for, in place of "the 2nd instrument" (e.g. 'the drone')
 * @param {string} [o.keepText]  DRONEPAD: the note on what is kept, in place of the instrument's
 * @param {boolean} [o.outsideCancels]  DRONEPAD (skeptic S1): a click outside is Cancel without a preview too
 * @param {string} [o.title]  DRONECHOOSE: the heading, in place of "Change instrument" / "Choose a sound"
 * @param {{label:string, items:() => Array<{value:string, name:string, sub?:string}>, note?:HTMLElement}} [o.sources]
 *   DRONECHOOSE (2.1.2): choices that are not instruments (the drone's Synth and My Pads), as the first kind: tiles
 *   with their own small words, no star, not in Recent, found by the search; `note` sits under their tiles. A value
 *   is 'type:id' as an instrument's is ('drone:synth'), and o.current may name one
 * @param {{on:boolean, list():object[]|null, load():Promise<object[]>}|null} [o.audioUnits]  AUHOST (D90): the Mac's
 *   Audio Units (controller.audioUnits), a kind of their own by maker, scanned when it is first unfolded
 * @param {HTMLElement} [o.footStart]  DRONECHOOSE: the footer's first cell, where "Remove this sound…" goes
 * @returns {{el:HTMLElement, close(reason?:string):boolean, clearSearch():boolean, refresh():void, _debug:object}}
 */
export function openChooser(o) {
  const uid = `v6e-ch-${(seq += 1)}`;
  const cur = o.current ? refKey(o.current.instrument) : '';
  let selected = cur;
  let query = '';
  let kind = null;
  let open = true;
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  // PREVIEW: the sound the chooser plays in the place ('' = the place's own), how it is going ('loading' | 'ready' |
  // 'silent' (muted place) | 'failed' | ''), why it failed, and whether an o.endPreview is owed
  let pvValue = '';
  let pvState = '';
  let pvReason = '';
  let pvSeq = 0;
  let pvOn = false;
  let pvPending = false; // the latest click's promise has not settled yet (it will say how it ended)
  let pvCalling = false; // inside o.preview(): the controller's own events then are about this very click

  const title = h('h3.v6e-ch-title', { id: `${uid}-t`,
    text: o.title || (o.current ? 'Change instrument' : 'Choose a sound') });
  const sub = h('span.v6e-ch-sub', {
    text: o.current ? `for ${o.place || `the ${ordinal(o.slot + 1)} instrument`}, now ${o.currentName || ''}`
      : `for ${o.place || `the ${ordinal(o.slot + 1)} instrument`}, empty now`,
  });
  const search = h('input.v6e-ch-search', {
    type: 'search', placeholder: 'Search sounds', 'aria-label': 'Search sounds', autocomplete: 'off',
    spellcheck: 'false', 'data-testid': 'v6e-ch-search',
  });
  const cats = h('div.v6e-ch-cats', { role: 'tablist', 'aria-orientation': 'vertical', 'aria-label': 'Kinds of sound',
    'data-testid': 'v6e-ch-cats' });
  const tiles = h('div.v6e-ch-tiles', { role: 'tabpanel', id: `${uid}-tiles`, 'data-testid': 'v6e-ch-tiles' });
  const KEEP_TEXT = o.keepText ? o.keepText : o.current
    ? 'Keeps its level, Room and Echo, range and Sustain; its own sound settings start fresh.'
    : 'It takes this place with the usual settings for it.';
  // PREVIEW: the same line says how the preview is going (role=status), so the footer keeps its height
  const keep = h('small.v6e-ch-keep', { 'data-testid': 'v6e-ch-keep', text: KEEP_TEXT,
    role: o.preview ? 'status' : undefined });
  const cancel = h('button.btn.ghost.v6e-ch-cancel', {
    type: 'button', text: 'Cancel', 'data-testid': 'v6e-ch-cancel',
  });
  const use = h('button.btn.v6e-ch-use', { type: 'button', 'data-testid': 'v6e-ch-use' });
  const remove = o.current && o.onRemove ? h('button.btn.ghost.v6e-ch-remove', {
    type: 'button', text: 'Remove this sound…', 'data-testid': 'v6e-ch-remove',
  }) : null;
  // UI6-U5b O3: the place's instrument is not in the engine's list (its manifest is gone): say so, as U5a's menu did
  // (slot.js "<id> (not available)"), instead of opening on the first kind with nothing marked as playing
  const missing = h('p.v6e-ch-missing', { role: 'note', 'data-testid': 'v6e-ch-missing', hidden: true });
  const dlg = h('div.v6e-chooser', {
    role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': title.id, 'data-testid': 'v6e-chooser', tabindex: '-1',
  },
  h('div.v6e-ch-h', {}, title, sub, h('span.v6e-sp'), search),
  missing,
  h('div.v6e-ch-b', {}, cats, tiles),
  h('div.v6e-ch-f', {}, remove || o.footStart || h('span'), keep, cancel, use));
  const back = h('div.v6e-ch-back', { 'data-testid': 'v6e-chooser-back',
    style: o.color ? { '--c': o.color } : undefined }, dlg);
  o.host.append(back);
  o.markDialog?.(true);

  // DRONECHOOSE: o.sources' choices, as list entries (`fixed`), ahead of the instruments
  const fixedList = () => (o.sources ? o.sources.items() : []).map((x) => {
    const k = x.value.indexOf(':');
    return { ref: { type: x.value.slice(0, k), id: x.value.slice(k + 1) }, name: x.name, sub: x.sub || '',
      group: o.sources.label, fixed: true };
  });
  // AUHOST (D90): the scanned ones, and the place's own although it isn't scanned (or isn't on this computer)
  const au = o.audioUnits && o.audioUnits.on ? o.audioUnits : null;
  const auList = () => {
    const l = (au && au.list()) || [];
    const own = o.current && isAu(o.current.instrument) && !l.some((it) => refKey(it.ref) === cur)
      ? auEntry(o.current.instrument) : null;
    return own ? [own, ...l] : l;
  };
  const list = () => [...fixedList(), ...auList(), ...o.instruments().filter((it) => {
    const v = refKey(it.ref);
    return (!HIDDEN.has(v) && !it.hidden && (!o.filter || o.filter(it))) || v === cur;
  })];
  const nameOf = (v) => list().find((it) => refKey(it.ref) === v)?.name || '';

  // MENU900: the kinds are the built-in ones, then each My Samples library (folded by default; its categories under
  // it when unfolded; a library of one category is a kind itself). A kind's key: the built-in label, 'recent',
  // 'lib\u0001<L>' (one category) or 'cat\u0001<L>\u0001<C>'. Tiles are drawn CHUNK at a time.
  const openLibs = new Set();
  const favList = () => (typeof o.favorites === 'function' ? o.favorites() || [] : []);
  let packMap = null;
  Promise.resolve(typeof o.packs === 'function' ? o.packs() : null).then((m) => {
    if (!(m instanceof Map) || !m.size || !open) return; // nothing new to tag: leave the chooser as it is
    packMap = m;
    rebuild();
  }).catch(() => {});
  /**
   * Rebuild the model and redraw (the stars re-sorted, the pack folders, refresh()), keeping the place: at least as
   * many tiles as were drawn, and the focused one, are drawn again before the scroll is put back (menu900-skeptic
   * R2-S1), and the focus goes back to the same star / tile / kind, else that sound's tile, else the search box:
   * never <body> under the open dialog (letters would play the computer keyboard).
   */
  function rebuild() {
    stale = false;
    const a = document.activeElement;
    const inDlg = a instanceof HTMLElement && dlg.contains(a);
    const had = inDlg && a !== search
      ? { star: a.dataset.star, value: a.dataset.value, kind: a.dataset.kind, lib: a.dataset.lib } : null;
    const at = tiles.scrollTop;
    model = null;
    render({ need: drawn, show: had?.star ?? had?.value });
    tiles.scrollTop = at;
    if (!had) return;
    const v = had.star ?? had.value;
    const n = (had.star !== undefined && tiles.querySelector(`[data-star="${CSS.escape(had.star)}"]`))
      || (v !== undefined && tiles.querySelector(`.v6e-ch-tile[data-value="${CSS.escape(v)}"]`))
      || (had.kind !== undefined && cats.querySelector(`[data-kind="${CSS.escape(had.kind)}"]:not([disabled])`))
      || (had.lib !== undefined && cats.querySelector(`[data-lib="${CSS.escape(had.lib)}"]:not([disabled])`))
      || search;
    n.focus({ preventScroll: true });
  }
  // menu900-skeptic R2-N4: a star changes only itself; the list re-sorts (starred first, the Favorites kind) when the
  // mouse leaves the tiles or the view changes (a kind, a search, reopening), so the next click at the same spot
  // still lands on the sound under the pointer. A touch has no hover: its re-sort waits for the view to change.
  let stale = false;
  /** @type {{all:object[], places:Map, index:object[], where:Map, kinds:Map, rows:object[], libOf:Map}|null} */
  let model = null;
  let tilesFor = []; // what the tiles show now: [{it, where?}] (where: the search / Recent line under the name)
  let drawn = 0;
  let io = null;
  let first = true;
  function buildModel() {
    const all = list();
    const places = libraryPlaces(all, packMap);
    const favs = new Set(favList());
    const builtIn = all.filter((it) => !it.fixed && !isAu(it.ref) && !places.has(refKey(it.ref)));
    const kinds = new Map();
    const rows = [];
    const libOf = new Map();
    // DRONECHOOSE: o.sources first (the drone's Synth / My Pads: the sounds it plays most)
    const fixed = all.filter((it) => it.fixed);
    if (fixed.length) {
      kinds.set('src', { label: o.sources.label, items: fixed });
      rows.push({ key: 'src' });
    }
    // MENU900 (Ryan: "a favorites bar"): every starred instrument, the first kind
    const starred = favList().map((v) => all.find((it) => refKey(it.ref) === v)).filter(Boolean);
    if (starred.length) {
      kinds.set('favs', { label: 'Favorites', items: starred });
      rows.push({ key: 'favs' });
    }
    const recent = all.length > BIG_LIST
      ? recentInstruments().map((v) => all.find((it) => refKey(it.ref) === v)).filter(Boolean) : [];
    if (recent.length) {
      kinds.set('recent', { label: 'Recent', items: recent });
      rows.push({ key: 'recent' });
    }
    for (const k of chooserKinds(builtIn)) {
      kinds.set(k.label, { ...k, items: favoritesFirst(k.items, favs) });
      rows.push({ key: k.label });
    }
    for (const lib of userLibraries(all, places, favs)) {
      const keys = lib.categories.map((c) => (lib.categories.length === 1 ? `lib\u0001${lib.name}`
        : `cat\u0001${lib.name}\u0001${c.name}`));
      lib.categories.forEach((c, j) => {
        kinds.set(keys[j], { label: lib.categories.length === 1 ? lib.name : c.name, items: c.items, lib: lib.name,
          cat: c.name });
        libOf.set(keys[j], lib.name);
      });
      rows.push(lib.categories.length === 1 ? { key: keys[0] } : { lib: lib.name, count: lib.count, cats: keys });
    }
    // AUHOST (D90): last, by maker; before its scan only the row
    const units = all.filter((it) => isAu(it.ref));
    if (au && !au.list()) rows.push({ lib: AU_GROUP, count: null, cats: [], scan: true });
    else if (units.length) {
      const makers = [...new Set(units.map((it) => it.maker))];
      const keys = makers.map((m) => `au\u0001${m}`);
      makers.forEach((m, j) => {
        kinds.set(keys[j], { label: m, items: favoritesFirst(units.filter((it) => it.maker === m), favs), lib: AU_GROUP,
          cat: m });
        libOf.set(keys[j], AU_GROUP);
      });
      rows.push({ lib: AU_GROUP, count: units.length, cats: keys });
    }
    const index = searchIndex(all, places, (it) => (isAu(it.ref) ? `${AU_GROUP} · ${it.maker}` : kindOf(it)));
    model = { all, places, favs, index, where: new Map(index.map((e) => [e.key, e.where])), kinds, rows, libOf };
  }
  const shortOf = (it) => model.places.get(refKey(it.ref))?.short || it.name;

  function tileOf({ it, where }) {
    const v = refKey(it.ref);
    const isCur = v === cur;
    const src = model.places.get(v)?.source; // MENU900 (Ryan): the source, quiet, on its own (the name ellipsizes)
    const b = h('button.v6e-ch-tile', {
      type: 'button', 'aria-pressed': String(v === selected), class: `${v === selected ? 'sel' : ''}${isCur
        ? ' cur' : ''}`, dataset: { value: v }, title: it.license ? `${it.name} — ${it.license}` : it.name,
    }, h('b', { text: shortOf(it) }),
    h('small', { text: it.fixed ? it.sub : where ? `${TYPE_WORDS[it.ref.type] || it.ref.type} · ${where}`
      : TYPE_WORDS[it.ref.type] || it.ref.type }),
    src ? h('span.v6e-ch-src', { text: src }) : null);
    paintTile(b);
    b.addEventListener('click', () => {
      selected = v;
      startPreview(v);
      render({ keepOrder: true, need: drawn });
      tiles.querySelector(`[data-value="${CSS.escape(v)}"]`)?.focus();
    });
    b.addEventListener('dblclick', () => doUse());
    // the star: a toggle beside the tile (mouse / touch), or only a mark where stars are read-only (a phone)
    const on = model.favs.has(v);
    let star = null;
    if (it.fixed) star = null; // DRONECHOOSE: Favorites are instruments (settings.favoriteInstruments)
    else if (o.onFavorite) {
      star = h('button.v6e-ch-star', { type: 'button', tabindex: '-1', 'aria-pressed': String(on),
        'aria-label': `${on ? 'Unstar' : 'Star'} ${it.name}`, title: on ? 'Remove from Favorites' : 'Add to Favorites',
        dataset: { star: v }, text: on ? '★' : '☆' });
      star.addEventListener('click', (e) => {
        e.stopPropagation();
        if (o.onFavorite(v) === false) return; // refused (Favorites full): the caller said why
        const now = !model.favs.has(v);
        if (now) model.favs.add(v);
        else model.favs.delete(v);
        for (const s of tiles.querySelectorAll(`button.v6e-ch-star[data-star="${CSS.escape(v)}"]`)) {
          s.setAttribute('aria-pressed', String(now));
          s.setAttribute('aria-label', `${now ? 'Unstar' : 'Star'} ${it.name}`);
          s.title = now ? 'Remove from Favorites' : 'Add to Favorites';
          s.textContent = now ? '★' : '☆';
        }
        stale = true;
        star.focus({ preventScroll: true });
      });
    } else if (on) star = h('span.v6e-ch-star', { 'aria-label': 'Favorite', text: '★' });
    return h('div.v6e-ch-cell', {}, b, star);
  }
  // ---------------------------------------------------------------- PREVIEW
  /** What a tile's mark says: the sound you hear now, the one loading, the one you heard before. */
  function markOf(v) {
    const heard = !!pvValue && ['ready', 'silent', 'broken', 'partial'].includes(pvState);
    if (pvValue && v === pvValue) {
      return { loading: 'loading…', ready: 'playing now', silent: 'muted', broken: 'could not load',
        partial: 'partly loaded', failed: pvReason === 'failed' ? 'could not load' : '' }[pvState] || '';
    }
    if (cur && v === cur) return heard ? 'was playing' : 'playing now';
    return '';
  }
  /** A tile's preview mark, class and busy state (a click redraws nothing else). */
  function paintTile(b) {
    const v = b.dataset.value;
    const mk = markOf(v);
    let em = b.querySelector('.v6e-ch-now');
    if (!mk) em?.remove();
    else {
      if (!em) b.append((em = h('em.v6e-ch-now')));
      setText(em, mk);
    }
    const on = !!pvValue && v === pvValue;
    b.classList.toggle('pv', on);
    if (on) b.dataset.preview = pvState;
    else delete b.dataset.preview;
    if (on && pvState === 'loading') b.setAttribute('aria-busy', 'true');
    else b.removeAttribute('aria-busy');
  }
  /** The footer line: what the preview is doing, or (none) the note on what is kept. */
  function statusText() {
    if (!pvValue) return KEEP_TEXT;
    const nm = nameOf(pvValue) || pvValue;
    const own = o.current ? o.currentName || 'its own sound' : '';
    if (pvState === 'loading') {
      return own ? `Loading ${nm}… you hear ${own} until it is ready.`
        : `Loading ${nm}… nothing plays here until it is ready.`;
    }
    if (pvState === 'ready') {
      return `Playing ${nm}: try it. Use keeps it; Cancel ${own ? `goes back to ${own}` : 'leaves this place empty'}.`;
    }
    if (pvState === 'silent') return `${nm} is ready, but this instrument is muted, so you won’t hear it.`;
    // preview-skeptic P2: the engine played on without the samples it could not read
    if (pvState === 'broken') {
      return `${nm} could not be loaded, so it makes no sound here.${own ? ` Cancel goes back to ${own}.` : ''}`;
    }
    if (pvState === 'partial') return `Some of ${nm}’s notes could not be loaded; those keys stay silent.`;
    const still = own ? ` You still hear ${own}.` : '';
    if (pvReason === 'failed') return `${nm} could not be loaded.${still}`;
    if (pvReason === 'not-ready') return `The song is still loading: pick ${nm} again in a moment.${still}`;
    if (pvReason === 'not-played') {
      return `This computer does not play the ${ordinal(o.slot + 1)} instrument, so there is nothing to hear.`;
    }
    if (pvReason === 'perform-locked') return `Perform lock is on, so ${nm} cannot be tried.${still}`;
    return `${nm} cannot be tried here.${still}`;
  }
  function paintPreview() {
    for (const t of tiles.querySelectorAll('.v6e-ch-tile')) paintTile(t);
    dlg.dataset.preview = pvValue ? pvState : '';
    setText(keep, statusText());
  }
  /** The ends of a preview that came from elsewhere (a song switch, the lock, a move): nothing is owed. */
  const ENDED = new Set(['superseded', 'ended', 'kept', 'song', 'removed']);
  /** A click on tile `v`: play it in the place now (o.preview), or the place's own sound again. */
  function startPreview(v) {
    if (typeof o.preview !== 'function' || !open) return;
    if (v === cur) {
      pvSeq += 1;
      pvPending = false;
      pvValue = '';
      pvState = '';
      pvReason = '';
      if (pvOn) {
        pvOn = false;
        o.endPreview?.(false);
      }
      paintPreview();
      return;
    }
    if (v === pvValue && pvState !== 'failed') return; // already playing (or loading) it
    let r = null;
    pvCalling = true;
    try {
      r = o.preview(v);
    } catch {
      r = null;
    } finally {
      pvCalling = false;
    }
    if (!r || typeof r.then !== 'function') return; // no preview here (the full remote's controller): today's chooser
    const my = (pvSeq += 1);
    pvOn = true;
    pvPending = true;
    pvValue = v;
    pvState = 'loading';
    pvReason = '';
    paintPreview();
    r.then((res) => {
      if (my !== pvSeq || !open) return;
      pvPending = false;
      if (res && res.ok) {
        pvState = res.silent ? 'silent' : res.missing === 'all' ? 'broken' : res.missing === 'some' ? 'partial'
          : 'ready';
      } else {
        // the controller went back to the place's own sound (a failed load or a refusal), or ended the preview
        pvOn = false;
        const why = (res && res.reason) || 'failed';
        if (ENDED.has(why)) {
          pvValue = '';
          pvState = '';
        } else {
          pvState = 'failed';
          pvReason = why;
        }
      }
      paintPreview();
    }, () => {
      if (my !== pvSeq || !open) return;
      pvPending = false;
      pvOn = false;
      pvState = 'failed';
      pvReason = 'failed';
      paintPreview();
    });
  }
  /**
   * preview-skeptic P3: the controller ended the preview on its own (Perform lock from the iPad, a song switch while
   * the chooser stays open): the marks and the footer go back to the place's own sound. A click still settling says
   * how it ended itself (its promise), so it is left alone.
   */
  function syncPreview() {
    if (!open || !pvOn || pvPending || pvCalling || typeof o.previewing !== 'function') return;
    const st = o.previewing();
    if (st && st.value === pvValue && st.slot === o.slot) return;
    pvSeq += 1;
    pvOn = false;
    pvValue = '';
    pvState = '';
    pvReason = '';
    paintPreview();
  }
  /** Any close but Use: the place's own sound again. */
  function endPreview() {
    pvSeq += 1;
    if (!pvOn) return;
    pvOn = false;
    o.endPreview?.(false);
  }

  /** Draw the next CHUNK tiles (the "Show more" tile, or scrolling near it). */
  function drawMore() {
    const old = tiles.querySelector('.v6e-ch-more');
    if (old) {
      io?.unobserve(old);
      old.remove();
    }
    const next = tilesFor.slice(drawn, drawn + CHUNK);
    drawn += next.length;
    tiles.append(...next.map(tileOf));
    if (drawn >= tilesFor.length) return;
    const rest = tilesFor.length - drawn;
    const m = h('button.v6e-ch-more', { type: 'button', 'data-testid': 'v6e-ch-more',
      text: `Show ${Math.min(CHUNK, rest)} more (${rest} not shown)` });
    m.addEventListener('click', () => {
      const at = drawn;
      drawMore();
      tiles.querySelectorAll('.v6e-ch-tile')[at]?.focus();
    });
    tiles.append(m);
    io?.observe(m);
  }

  function kindButton(key, text, n, sub, q) {
    const on = !q && key === kind;
    const b = h('button.v6e-ch-cat', {
      type: 'button', role: 'tab', 'aria-selected': String(on), 'aria-controls': tiles.id, tabindex: on ? '0' : '-1',
      class: `${on ? 'on' : ''}${sub ? ' sub' : ''}`, dataset: { kind: key }, disabled: !!q && !n,
    }, h('span', { text }), h('small', { text: String(n) }));
    b.addEventListener('click', (e) => {
      kind = key;
      if (query) {
        query = '';
        search.value = '';
      }
      render();
      // skeptic UI6-U5b F2: the render replaced this button; a keyboard press (Enter / Space) keeps the focus on
      // the kind, else it fell to <body>, where ← / → are Prev / Next song under the open dialog. A pointer click
      // leaves nothing focused, as every Edit button (shell.js blur)
      if (e.detail === 0) cats.querySelector(`[data-kind="${CSS.escape(key)}"]`)?.focus();
    });
    return b;
  }
  /** AUHOST (D90): the first look at the Mac's Audio Units; then their first maker shows. */
  let scanning = false;
  function scan(quiet = false) {
    if (scanning) return;
    scanning = true;
    render();
    au.load().then(() => {
      scanning = false;
      if (!open) return undefined;
      model = null;
      buildModel();
      openLibs.add(AU_GROUP);
      const row = model.rows.find((r) => r.lib === AU_GROUP);
      if (quiet) return rebuild(); // the place has one: its maker's list, opened with the chooser
      if (row && row.cats.length && !query) kind = row.cats[0];
      render({ need: drawn });
      cats.querySelector(`[data-lib="${CSS.escape(AU_GROUP)}"]`)?.focus();
      return undefined;
    });
  }
  function libButton(r, n, unfolded, q) {
    const b = h('button.v6e-ch-cat.v6e-ch-lib', {
      type: 'button', 'aria-expanded': String(unfolded), tabindex: '-1', dataset: { lib: r.lib }, disabled: !!q && !n && !r.scan,
    }, h('span', {}, h('i.v6e-ch-caret', { 'aria-hidden': 'true', text: unfolded ? '▾' : '▸' }), ` ${r.lib}`),
    h('small', { text: scanning ? '…' : n === null ? '' : String(n) }));
    if (r.scan) b.dataset.scan = '1';
    b.addEventListener('click', (e) => {
      if (r.scan) {
        scan();
        return;
      }
      if (unfolded) openLibs.delete(r.lib);
      else {
        openLibs.add(r.lib);
        if (!q && !r.cats.includes(kind)) kind = r.cats[0];
      }
      render();
      if (e.detail === 0) cats.querySelector(`[data-lib="${CSS.escape(r.lib)}"]`)?.focus();
    });
    return b;
  }

  /**
   * @param {{focusTile?:boolean, need?:number, show?:string, keepOrder?:boolean}} [r]  need: draw at least this many
   *   tiles; show: and this sound's tile; keepOrder: a tile was chosen, so a pending re-sort (stale) still waits
   */
  function render({ focusTile = false, need = 0, show = undefined, keepOrder = false } = {}) {
    if (stale && !keepOrder) {
      stale = false;
      model = null;
    }
    if (!model) buildModel();
    const { all, kinds, rows } = model;
    // (DRONECHOOSE: the instruments only; o.sources' choices are there before the engine lists anything)
    const gone = !!cur && all.some((it) => !it.fixed) && !all.some((it) => refKey(it.ref) === cur);
    missing.hidden = !gone;
    if (gone) {
      missing.replaceChildren(h('b', { text: `${o.current.instrument.id} (not available)` }),
        ' · This instrument is not available on this computer. Pick a sound to replace it.');
    }
    if (!kind || !kinds.has(kind)) {
      kind = null;
      for (const [key, v] of kinds) {
        if (!kind && cur && key !== 'recent' && key !== 'favs' && v.items.some((it) => refKey(it.ref) === cur)) {
          kind = key;
        }
      }
      kind = kind || rows.find((r) => r.key && r.key !== 'recent' && r.key !== 'favs')?.key
        || rows.find((r) => r.cats)?.cats[0] || null;
    }
    if (first && kind && model.libOf.has(kind)) openLibs.add(model.libOf.get(kind)); // the current sound's library
    first = false;
    const q = query.trim();
    const hits = q ? searchInstruments(model.index, q, model.favs) : null;
    const hitKeys = hits ? new Set(hits.map((e) => e.key)) : null;
    const countIn = (items) => (hitKeys ? items.filter((it) => hitKeys.has(refKey(it.ref))).length : items.length);
    const out = [];
    for (const r of rows) {
      if (r.key) {
        const k = kinds.get(r.key);
        if ((r.key !== 'recent' && r.key !== 'favs') || !q) {
          out.push(kindButton(r.key, k.label, countIn(k.items), false, q));
        }
        continue;
      }
      const unfolded = openLibs.has(r.lib);
      out.push(libButton(r, hitKeys ? r.cats.reduce((s, c) => s + countIn(kinds.get(c).items), 0) : r.count,
        unfolded, q));
      if (!unfolded) continue;
      for (const c of r.cats) out.push(kindButton(c, kinds.get(c).label, countIn(kinds.get(c).items), true, q));
    }
    cats.replaceChildren(...out);
    // the chosen kind in sight (a phone's kinds are one row that scrolls sideways; an unfolded library's list too)
    const onEl = cats.querySelector('.v6e-ch-cat.on');
    if (onEl) {
      const c = cats.getBoundingClientRect();
      const r = onEl.getBoundingClientRect();
      if (r.left < c.left || r.right > c.right) cats.scrollLeft += r.left - c.left - 8;
      if (r.top < c.top || r.bottom > c.bottom) cats.scrollTop += r.top - c.top - 8;
    }

    const k = kind ? kinds.get(kind) : null;
    tilesFor = hits ? hits.map((e) => ({ it: e.it, where: e.where }))
      : (k?.items || []).map((it) => ({ it, where: kind === 'recent' || kind === 'favs'
        ? model.where.get(refKey(it.ref)) : '' }));
    tiles.setAttribute('aria-label', q ? `Sounds matching “${q}”`
      : k?.lib ? [k.lib, k.cat].filter((x) => x && x !== 'Other' && x !== k.lib).join(' · ') : k?.label || 'Sounds');
    io?.disconnect();
    tiles.replaceChildren();
    drawn = 0;
    if (!all.length) tiles.append(h('p.v6e-hint', { text: 'Instruments appear once sound has started.' }));
    else if (!tilesFor.length) tiles.append(h('p.v6e-hint', { text: 'No sound has that name.' }));
    else {
      // the chosen tile (at first the one playing now) is drawn, however far down its list it is
      const at = (v) => (v === undefined ? -1 : tilesFor.findIndex(({ it }) => refKey(it.ref) === v));
      const want = Math.max(CHUNK, at(selected) + 1, need, at(show) + 1);
      while (drawn < Math.min(want, tilesFor.length)) drawMore();
      if (!q && kind === 'src' && o.sources?.note) tiles.append(o.sources.note); // DRONECHOOSE: My Pads' folder
    }
    const nm = nameOf(selected);
    const can = !!selected && selected !== cur && !!nm;
    use.disabled = !can;
    setText(use, can ? `Use ${nm}` : 'Pick a sound');
    if (focusTile) {
      const t = tiles.querySelector('.v6e-ch-tile.sel') || tiles.querySelector('.v6e-ch-tile');
      (t || search).focus({ preventScroll: true });
      t?.scrollIntoView?.({ block: 'nearest' });
    }
  }
  tiles.addEventListener('pointerleave', (e) => { // R2-N4: the mouse left the tiles: re-sort now
    if (stale && open && e.pointerType === 'mouse') rebuild();
  });
  if (typeof IntersectionObserver === 'function') {
    io = new IntersectionObserver((es) => {
      if (open && es.some((e) => e.isIntersecting)) drawMore();
    }, { root: tiles, rootMargin: '300px' });
  }

  function close(reason = 'api') {
    if (!open) return false;
    if (reason !== 'use') endPreview(); // PREVIEW: Cancel / Esc / a click outside / Remove / the caller: back
    open = false;
    io?.disconnect();
    document.removeEventListener('keydown', holdSong, true);
    document.removeEventListener('pointerdown', outside, true);
    back.remove();
    o.markDialog?.(false);
    o.onClose?.(reason);
    if ((reason === 'cancel' || reason === 'escape') && opener && document.contains(opener)) {
      opener.focus({ preventScroll: true });
    }
    return true;
  }
  function doUse() {
    const v = selected;
    if (!v || v === cur || !nameOf(v)) return;
    const kept = pvOn;
    pvOn = false;
    close('use');
    if (!fixedList().some((it) => refKey(it.ref) === v)) noteRecentInstrument(v); // DRONECHOOSE: instruments only
    o.onUse(v);
    if (kept) o.endPreview?.(true); // PREVIEW: after the write, so the controller sees the store hold it
  }

  search.addEventListener('input', () => {
    query = search.value;
    render();
  });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      tiles.querySelector('.v6e-ch-tile')?.focus();
    } else if (e.key === 'Enter') {
      // MENU900: Enter picks the best match (a second Enter on it uses it)
      e.preventDefault();
      tiles.querySelector('.v6e-ch-tile')?.click();
    }
    // typed letters never reach the computer keyboard / song navigation; menu900-skeptic S2: ⌘ / Ctrl shortcuts
    // do (⌘. panics, ⌘E, ⌘R: the Chrome version hears them on document)
    if (!e.metaKey && !e.ctrlKey) e.stopPropagation();
  });
  cancel.addEventListener('click', () => close('cancel'));
  use.addEventListener('click', doUse);
  remove?.addEventListener('click', () => {
    close('remove');
    o.onRemove();
  });
  back.addEventListener('pointerdown', (e) => {
    if (e.target === back) close('cancel');
  });
  // PREVIEW (Ryan: "Esc or a click outside acts as Cancel"): outside the backdrop too (the top bar, the sidebar),
  // except where the chooser has always let you play and stop sound (OUTSIDE_KEEPS)
  function outside(e) {
    if (!back.isConnected) {
      document.removeEventListener('pointerdown', outside, true);
      return;
    }
    const t = e.target;
    if (!(t instanceof Element) || back.contains(t) || t.closest(OUTSIDE_KEEPS)) return;
    close('cancel');
  }
  // preview-skeptic P5: only with a preview, so a chooser without one (the full remote) is today's; DRONEPAD (skeptic
  // S1): the drone's pad chooser asks for it (o.outsideCancels) and has no preview
  if (typeof o.preview === 'function' || o.outsideCancels === true) {
    document.addEventListener('pointerdown', outside, true);
  }
  // arrows move through the tiles (and the kinds), Enter on a chosen tile uses it; Tab stays inside the dialog
  dlg.addEventListener('keydown', (e) => {
    // MENU900 type-to-search: a letter typed on a tile or a kind goes to the search box
    if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey && e.target !== search
      && e.target instanceof HTMLButtonElement) {
      e.preventDefault();
      e.stopPropagation();
      search.value += e.key;
      search.focus();
      search.dispatchEvent(new Event('input'));
      return;
    }
    if (e.key === 'Tab') {
      const f = [...dlg.querySelectorAll('button:not([disabled]), input')].filter((x) => x.offsetParent !== null
        && x.tabIndex >= 0);
      if (!f.length) return;
      const k = f.indexOf(document.activeElement);
      if (e.shiftKey && k <= 0) {
        e.preventDefault();
        f[f.length - 1].focus();
      } else if (!e.shiftKey && k === f.length - 1) {
        e.preventDefault();
        f[0].focus();
      }
      return;
    }
    const t = e.target;
    if (t.classList?.contains('v6e-ch-tile')) {
      const all = [...tiles.querySelectorAll('.v6e-ch-tile')];
      const k = all.indexOf(t);
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (step) {
        e.preventDefault();
        e.stopPropagation();
        all[Math.max(0, Math.min(all.length - 1, k + step))]?.focus();
      } else if (e.key === 'Enter' && t.dataset.value === selected && selected !== cur) {
        e.preventDefault();
        doUse();
      }
      return;
    }
    // MENU900: → / ← unfold / fold a library row; ↑ / ↓ pass over it without opening it
    if (t.classList?.contains('v6e-ch-lib') && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      e.stopPropagation();
      if ((t.getAttribute('aria-expanded') === 'true') !== (e.key === 'ArrowRight')) t.click();
      return;
    }
    if (t.classList?.contains('v6e-ch-cat') && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      const all = [...cats.querySelectorAll('.v6e-ch-cat:not([disabled])')];
      const k = all.indexOf(t);
      const n = all[(k + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length];
      e.preventDefault();
      e.stopPropagation();
      if (n?.dataset.lib !== undefined) {
        n.focus();
        return;
      }
      n?.click();
      cats.querySelector(`[data-kind="${CSS.escape(n?.dataset.kind || '')}"]`)?.focus();
    }
  });

  // UI6-U5b O2: no song change under the open chooser, whatever has the focus. A pointer click on a kind leaves
  // nothing focused (app-wide), and ← / → on <body> were Prev / Next song (Shift: the cue, ⌘ / Ctrl: the song too),
  // which closed the chooser. The controller skips a defaultPrevented key; typing keeps its arrows (the search box),
  // and the dialog's own arrow keys (tiles, kinds) still run. Enter with nothing focused is GO on Perform.
  function holdSong(e) {
    if (!back.isConnected) {
      document.removeEventListener('keydown', holdSong, true);
      return;
    }
    if (e.altKey || e.defaultPrevented || typingIn(e.target)) return;
    const t = e.target;
    const none = !(t instanceof Element) || t === document.body || t === document.documentElement;
    const arrow = e.code === 'ArrowLeft' || e.code === 'ArrowRight';
    if (arrow || (none && (e.key === 'Enter' || e.code === 'NumpadEnter'))) e.preventDefault();
  }
  document.addEventListener('keydown', holdSong, true);

  render({ focusTile: true });
  if (au && !au.list() && o.current && isAu(o.current.instrument)) scan(true); // AUHOST (D90)

  return {
    el: back,
    close,
    /** MENU900: empty the search box (the first Esc). @returns {boolean} it had text */
    clearSearch: () => {
      if (!open || !query) return false;
      query = '';
      search.value = '';
      render();
      search.focus();
      return true;
    },
    /** The instrument list changed (the engine started, a My Samples rescan). */
    refresh: () => {
      if (open) rebuild();
    },
    /** PREVIEW (preview-skeptic P3): the controller's 'preview' event; see syncPreview. */
    syncPreview: () => syncPreview(),
    _debug: { selected: () => selected, kind: () => kind, preview: () => ({ value: pvValue, state: pvState,
      reason: pvReason, owed: pvOn }) },
  };
}
