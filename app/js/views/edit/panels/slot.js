// OWNER: slot agent (views/edit/CONTRACT.md §6). The H-v2 sound panel for Keys / Pad / Extra / Bass
// (design/H-v2 concept §1(1) + §3, edit.png / edit-1024.png; design/H concept §3 "Edit").
//
// Title: a sentence built by shared/smart-controls.js describeSlot() ("KEYS plays Grand Piano on every key, ● an
// octave up, a little into the Hall, sustain on"); every underlined word jumps to its control; "Change instrument ▾"
// is a grouped menu ending in "Remove this sound…" (confirm → Undo).
// Body: three columns and a footer.
//  - ON STAGE    = the Perform strip: ctx.C.onTile (the mute), vertical fader, Space / Echo / Octave / Sustain
//                  stepChips plus an Edit-only wide Chorus chip, each with setLoaded(baseline) for the white dot.
//  - THE SOUND   = three lib.wordSlider()s from smartSlidersFor(meta), each a view of exactly one PARAMS path.
//  - WHERE IT PLAYS = miniKeyboard range + note fields + Whole keyboard + "Set lowest/highest…" (armed on the next
//                  held note) + Response (velocityCurve) with the curve sparkline. v11-touch: the sparkline draws
//                  the curve that plays: the preset, the slot's own (Own: Feel / Softest / Loudest / Full volume
//                  at = slots.<i>.touch.*), or for Normal the playing keyboard's own curve (Settings › Your
//                  keyboards); its reference diagonal is the --line-2 token (themes-critic T3).
//  - Advanced    = lib.section('slot<i>-adv'): pan, width (only when hasParam and not already a smart slider),
//                  transpose, voices, pitch bend, sustain pedal, the instrument's own settings (+ Reset), the Tone
//                  block hosting ctx.C.eqKeyboard straight in Advanced (Ryan 2026-09-30: no 'Tone' disclosure), mounted
//                  only while Advanced is open and destroyed on close / rebuild / unmount (hv2-edit-integrate), and
//                  below it the Sustain row (sustain: Release (pedal up) = slots.<i>.release, Pedal hold =
//                  slots.<i>.pedalHold, with a sentence). The footer line counts this slot's changes since the song
//                  was loaded.
//  - Title bar   = ctx.C.eqMiniCurve (hidden while the EQ is flat; a click opens Advanced at the EQ) + the menu.
//  Brightness / Warmth on the strip's shelves read and write the EQ's high / low shelf through eq-math shelfWrites.
// Store → view: lib.createBinder refreshes values in place; the body is rebuilt only when the slot's instrument,
// emptiness or availability changes (ui-edit "store → view updates in place"). Views never call the engine (reads
// only: listInstruments via ctx; the sparkline evaluates shared/touch-curve.js, the engine's own curve math).
import {
  h, setText, icon, getIn, relOf, hasParam, signed, pct, semitones, formatInstrumentParam, changedDot,
  changeText, editedSince, LEVEL_KEYS, createBinder, section, wordSlider, spaceNoun, forgetSections,
} from '../lib.js';
import { defaultSlot, describe, formatValue, slotName, MAX_SLOTS } from '../../../shared/params.js';
import { noteName, parseNoteName } from '../../../shared/music.js';
import { outputPick } from '../output-pick.js'; // OUT (D42): Output (native only)
import { SPACE_PRESETS, matchPreset } from '../../../shared/fx-presets.js';
import { smartSlidersFor, slotPath, wordFor, formatSmart, describeSlot } from '../../../shared/smart-controls.js';
import { readEq, shelfWrites, eqSummary as mathSummary } from '../../../shared/eq-math.js';
import { PEDAL_HOLD_TRACK } from '../../../shared/learn.js';
import {
  COMPILED_PRESETS, LINEAR_TOUCH, COMPUTER_KEYBOARD, compileTouch, touchAt, touchWord,
} from '../../../shared/touch-curve.js';
import { keyboardCurve, calAt, validFixed } from '../../../shared/velocity-cal.js';
import { onThemeChange } from '../../components/eq-palette.js';
import { say } from '../../components/voice.js'; // v11-polish: the strip foot's words per theme
import { layerInput, layerFixed } from '../layer-input.js'; // KBD (D42): Played from; TOUCH2: Fixed value
import {
  libraryPlaces, userLibraries, searchIndex, searchInstruments, recentInstruments, noteRecentInstrument, SMALL_LIBRARY,
  BIG_LIST, CHUNK, favoritesFirst, toggleFavorite, favoritesRefused,
} from '../../components/instrument-catalog.js'; // MENU900

/** "Flat" / "Shaped · 3 bands": eq-math says "Custom · …", a word Edit keeps off screen (polish-2B, ux-round2 #5). */
const eqSummary = (eq) => mathSummary(eq).replace(/^Custom\b/, 'Shaped');


// ---------------------------------------------------------------------------------------------------------------
// constants (copied from views/edit.js so the old view keeps its exports untouched until it is retired)
/**
 * Menu group order: the engine's group string (listInstruments()[i].group); unknown groups after the known ones
 * (A–Z), 'My Samples' last. Same list as views/edit.js (includes 'Guitar & Plucks').
 */
export const INSTRUMENT_GROUPS = Object.freeze([
  'Piano', 'Electric Piano', 'Organ', 'Synth Pads', 'Synth Keys', 'Brass & Leads', 'Mallets & Bells',
  'Guitar & Plucks', 'Guitar', 'Bass', 'My Samples',
]);
/** Engine-internal patches listInstruments() may expose but a slot should not offer (the drone's own voice). */
const HIDDEN_IN_PICKER = new Set(['synth:drone-osc']);
const ROLE_COLORS = ['#ff8a3d', '#3ddc84', '#4aa8ff', '#b784ff']; // fallbacks for --slot-0..3 (styles.css)
const ROLE_ICONS = ['piano', 'pad', 'extra', 'bass'];
const GROUP_ICONS = {
  Piano: 'piano', 'Electric Piano': 'piano', 'Synth Keys': 'piano', Organ: 'piano', 'Synth Pads': 'pad', Bass: 'bass',
};
const GROUP_NOUNS = {
  Piano: 'piano', 'Electric Piano': 'electric piano', Organ: 'organ', 'Synth Pads': 'pad', 'Synth Keys': 'keys',
  'Brass & Leads': 'lead', 'Mallets & Bells': 'bells', 'Guitar & Plucks': 'pluck', Guitar: 'guitar', Bass: 'bass',
};
const TYPE_WORDS = { sampler: 'sampled', synth: 'synth', organ: 'organ' };
/** Same words as Settings ▸ Velocity (views/edit.js TOUCH_LABELS). The mockup's Soft/Hard were not adopted. */
// v11-touch: velocityCurve 'custom' reads "Own": "Custom" is not an Edit word (ux-round2 #5)
export const TOUCH_LABELS = Object.freeze({
  soft: 'Light', normal: 'Normal', hard: 'Heavy', fixed: 'Fixed', custom: 'Own',
});
const TOUCH_HINTS = {
  soft: 'Light: soft playing still sounds full.',
  normal: 'Normal: volume follows how hard you play (and your keyboard’s own touch, if you gave it one in Settings).',
  hard: 'Heavy: you have to dig in for full volume.',
  fixed: 'Fixed: every note plays at the same volume.',
  custom: 'Own: this sound’s own curve.',
};
const VEL_OPTS = ['soft', 'normal', 'hard', 'fixed', 'custom']
  .map((v) => ({ value: v, label: TOUCH_LABELS[v], title: TOUCH_HINTS[v] }));
const MONO_OPTS = [
  { value: 'off', label: 'Chords' },
  { value: 'lowest', label: 'Single note (lowest)' },
  { value: 'highest', label: 'Single note (highest)' },
];
const VOICE_WORDS = { off: 'All', lowest: 'Lowest', highest: 'Highest' };
const MINUS = '−';
/** activeCurve's `from` when several listened-to keyboards each have their own curve (v11-review-fixes R-7). */
const EACH_KEYBOARD = 'each keyboard';
const JUMP_HINT = 'click an underlined word to jump to its control';
const FOCUSABLE = 'input:not([disabled]), select:not([disabled]), textarea, button:not([disabled]), [tabindex]';

// ---------------------------------------------------------------------------------------------------------------
// pure helpers (exported for tests)
/** Picker group: the engine's group; a 'pluck' category without one → 'Guitar & Plucks'; user: → 'My Samples'. */
export function groupOf(it) {
  if (it && typeof it.group === 'string' && it.group.trim()) return it.group.trim();
  if (it && it.category === 'pluck') return 'Guitar & Plucks';
  if (it && it.ref && String(it.ref.id || '').startsWith('user:')) return 'My Samples';
  return 'Other';
}
/** Ordered group names for a list (known order, then unknown A–Z with 'Other' last, then 'My Samples'). */
export function groupOrder(list) {
  const present = new Set(list.map(groupOf));
  const known = INSTRUMENT_GROUPS.filter((g) => g !== 'My Samples' && present.has(g));
  const extra = [...present].filter((g) => !INSTRUMENT_GROUPS.includes(g))
    .sort((a, b) => (a === 'Other') - (b === 'Other') || a.localeCompare(b));
  return [...known, ...extra, ...(present.has('My Samples') ? ['My Samples'] : [])];
}
const refKey = (ref) => (ref ? `${ref.type}:${ref.id}` : '');
/** "C4", "f#2", "Bb3" or a MIDI number → 0..127, else null. */
export function parseKey(raw) {
  const t = String(raw ?? '').trim();
  if (!t) return null;
  let n = /^-?\d+$/.test(t) ? Number(t) : NaN;
  if (!Number.isInteger(n)) {
    try {
      n = parseNoteName(t.replace(/^([a-g])/, (c) => c.toUpperCase()));
    } catch {
      n = NaN;
    }
  }
  return Number.isInteger(n) && n >= 0 && n <= 127 ? n : null;
}
const capital = (s) => String(s)[0].toUpperCase() + String(s).slice(1);

// ---------------------------------------------------------------------------------------------------------------
export default {
  id: 'slot',
  icon: 'piano',
  /**
   * @param {HTMLElement} el
   * @param {object} ctx   panel ctx (CONTRACT.md §3)
   * @param {{slot:number, focus?:'instrument'|'range'}} opts
   * @returns {{destroy():void, update(opts:object):void}}
   */
  mount(el, ctx, opts = {}) {
    return mountSlot(el, ctx, opts);
  },
};

/** How long the Undo toasts of Remove and of an instrument change stay (round3-edit m3). */
export const UNDO_MS = 8000;
/**
 * D23 (U-MOVE-store review O1): an Undo record holds the index of the slot it was made for, and an instrument move,
 * insert or remove (the v6 Perform's ⋯ / drag, while this Edit stays mounted) inside the Undo's 8 s would put it back
 * into another instrument. The record follows its slot through store.onSlotMap (`u.i` → the new index, -1 when that
 * slot itself was removed) until its toast is gone.
 * @param {object} store
 * Exported for the v6 Edit's copies of these Undos (views/v6/edit/instrument.js; UI6-U5a review R3).
 * @param {{songId:string, i:number}} u
 */
export function followSlot(store, u) {
  if (typeof store?.onSlotMap !== 'function') return;
  const off = store.onSlotMap(({ id, order }) => {
    if (id === u.songId && u.i >= 0) u.i = order.indexOf(u.i);
  });
  setTimeout(off, UNDO_MS + 1000);
}

/** @returns {{destroy():void, update(opts:object):void}} */
function mountSlot(el, ctx, opts) {
  const C = ctx.C || {};
  let i = slotIndex(opts);
  const role = () => slotName(i); // UIA: Keys … Bass, then 'Sound 5' …
  /** UIA: a slot past what the engine plays (slots 5..16 on the web engine): stored and shown, silent here. */
  const silent = () => i >= (typeof ctx.controller?.engineSlots === 'function' ? ctx.controller.engineSlots() : MAX_SLOTS);
  const ROLE = () => role().toUpperCase();
  const P = (k) => `slots.${i}.${k}`;
  const REL = () => `patch.slots.${i}`;
  const slotOf = (s) => (s && s.patch && Array.isArray(s.patch.slots) ? s.patch.slots[i] || null : null);
  const curSlot = () => slotOf(ctx.song());
  const metaOf = (slot) => (slot ? ctx.findInstrument(slot.instrument) : null);
  const displayName = (slot, meta) => {
    if (!slot) return '';
    if (!meta) return `${slot.instrument.id} (not available)`;
    return typeof C.stageName === 'function' ? C.stageName(meta.name, slot.instrument) : meta.name;
  };
  const slotKey = (slot) => (slot ? `${refKey(slot.instrument)}:${metaOf(slot) ? 1 : 0}` : 'empty');
  // Ryan 2026-09-30: the 'Tone' disclosure is gone (the EQ sits in Advanced); drop its remembered open flags
  forgetSections([0, 1, 2, 3].map((k) => `slot${k}-tone`));

  // ---- static frame: confirm bar + body host (rebuilt per instrument) --------------------------------------------
  const confirmEl = h('div.ev2-slot-confirm', { role: 'alertdialog', hidden: true, 'aria-label': 'Remove this sound' });
  const bodyHost = h('div.ev2-slot-bodyhost');
  const root = h('div.ev2-slot', {}, confirmEl, bodyHost);
  const paintSlot = () => {
    root.dataset.slot = String(i);
    root.style.setProperty('--c', `var(--slot-${i}, ${ROLE_COLORS[i]})`);
  };
  paintSlot();
  el.replaceChildren(root);

  // ---- "Change instrument ▾" menu (CONTRACT.md §5 menus) --------------------------------------------------------
  const chgLabel = h('span', { text: 'Change instrument' });
  const chgBtn = h('button.ev2-btn.sm.ev2-slot-chg', {
    type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
  }, chgLabel, icon('down', 14));
  const menuEl = h('div.ev2-slot-menu', { role: 'menu', hidden: true, tabindex: '-1' });
  // MENU900: a search row above the list (only the list is rebuilt, so typing keeps the focus), My Samples by library
  // then category (components/instrument-catalog.js), folds closed by default, long lists drawn CHUNK rows at a time
  const searchEl = h('input.ev2-slot-msearch', {
    type: 'search', placeholder: 'Search sounds', 'aria-label': 'Search sounds', autocomplete: 'off',
    spellcheck: 'false', 'data-own-escape': '',
  });
  const menuList = h('div.ev2-slot-mlist');
  const searchRow = h('div.ev2-slot-msearchrow', {}, searchEl); // put in on the first open: an unopened menu is empty
  /** Search text, unfolded libraries / categories ('L' / 'L\u0001C'), and rows drawn per long list (key → n). */
  const ms = { q: '', libs: new Set(), cats: new Set(), more: new Map() };
  // the miniEq sparkline (eq-ui integration step 4): hidden while flat; a click opens Advanced at the EQ
  const miniEq = typeof C.eqMiniCurve === 'function'
    ? C.eqMiniCurve({ store: ctx.store, slotIndex: i, onOpen: () => openTone() }) : null;
  if (miniEq) miniEq.el.classList.add('ev2-slot-eqmini');
  const actions = h('div.ev2-slot-actions', {}, miniEq ? miniEq.el : null, chgBtn, menuEl);
  let menuOpen = false;
  // menu900-skeptic R2-N4: a star changes only itself; the menu re-sorts (starred first, the Favorites group) when the
  // mouse leaves it or the menu is rebuilt for another reason (a fold, a search, reopening), so the next click at the
  // same spot still lands on the row under the pointer
  let menuStale = false;
  /** round4-edit-lib n2: true while the shell runs leave-song (hooks, then the blur of the focused song field) */
  let leavingSong = false;
  const menuItems = () => [...menuList.querySelectorAll('[role^="menuitem"]:not([disabled])')];
  const pickerList = () => {
    const cur = refKey(curSlot()?.instrument);
    return ctx.instruments().filter((it) => {
      const v = refKey(it.ref);
      return (!HIDDEN_IN_PICKER.has(v) && !it.hidden) || v === cur;
    });
  };
  // MENU900 (Ryan): the starred instruments (settings.favoriteInstruments: in the library, so in backups and on the
  // phones) and the pack folders the source tags fall back to (controller.userSamplePacks, read once per rescan)
  const favList = () => ctx.store.get().settings?.favoriteInstruments || [];
  let packMap = null;
  function loadPacks() {
    const c = ctx.controller;
    if (!c || typeof c.userSamplePacks !== 'function') return;
    Promise.resolve(c.userSamplePacks()).then((m) => {
      if (!(m instanceof Map) || !m.size || m === packMap) return; // nothing new to tag
      packMap = m;
      if (menuOpen) buildMenu();
    }).catch(() => {});
  }
  /** Fold state for a fresh open: the current instrument's library and category open, small libraries open. */
  function resetMenuState() {
    const list = pickerList();
    const cur = refKey(curSlot()?.instrument);
    ms.q = '';
    searchEl.value = '';
    ms.libs.clear();
    ms.cats.clear();
    ms.more.clear();
    for (const lib of userLibraries(list)) {
      const small = lib.count <= SMALL_LIBRARY;
      if (small) ms.libs.add(lib.name);
      for (const c of lib.categories) {
        const at = c.items.findIndex((it) => refKey(it.ref) === cur);
        if (small && lib.categories.length > 1) ms.cats.add(`${lib.name}\u0001${c.name}`);
        if (at < 0) continue;
        ms.libs.add(lib.name);
        ms.cats.add(`${lib.name}\u0001${c.name}`);
        ms.more.set(`${lib.name}\u0001${c.name}`, Math.ceil((at + 1) / CHUNK) * CHUNK);
      }
    }
  }
  function buildMenu() {
    const slot = curSlot();
    const cur = slot ? refKey(slot.instrument) : '';
    const list = pickerList();
    const places = libraryPlaces(list, packMap);
    const favs = new Set(favList());
    const nodes = [];
    const item = (value, text, checked, title, sub, src) => h('button.ev2-slot-mi', {
      type: 'button', role: 'menuitemradio', 'aria-checked': String(checked), tabindex: '-1', title,
      dataset: { value },
    }, h('i.ev2-slot-mi-check', { 'aria-hidden': 'true' }), h('span', { text }),
    src ? h('small.ev2-slot-mi-src', { text: src }) : null, // MENU900 (Ryan): the source, quiet; the name ellipsizes
    sub ? h('small.ev2-slot-mi-where', { text: sub }) : null);
    // a row: the item, then its star (mouse / touch; not a menu item, so ↑ / ↓ pass it)
    const itemOf = (it, sub) => {
      const v = refKey(it.ref);
      const p = places.get(v);
      const b = item(v, (p && p.short) || it.name, v === cur, it.license ? `${it.name} — ${it.license}` : it.name, sub,
        p && p.source);
      const on = favs.has(v);
      return h('div.ev2-slot-mrow', {}, b, h('button.ev2-slot-mstar', {
        type: 'button', tabindex: '-1', 'aria-pressed': String(on), dataset: { star: v },
        'aria-label': `${on ? 'Unstar' : 'Star'} ${it.name}`, title: on ? 'Remove from Favorites' : 'Add to Favorites',
        text: on ? '★' : '☆',
      }));
    };
    // a long list: the first rows, then "Show more" (a menu item, so the keyboard reaches it)
    const chunked = (key, items, mk) => {
      const n = Math.max(CHUNK, ms.more.get(key) || 0);
      const out = items.slice(0, n).map(mk);
      if (items.length > n) {
        out.push(h('button.ev2-slot-mi.ev2-slot-mmore', { type: 'button', role: 'menuitem', tabindex: '-1',
          dataset: { more: key } }, h('i.ev2-slot-mi-check', { 'aria-hidden': 'true' }),
        h('span', { text: `Show ${Math.min(CHUNK, items.length - n)} more (${items.length - n} not shown)` })));
      }
      return out;
    };
    const fold = (key, text, count, open, level) => h(`button.ev2-slot-mi.ev2-slot-mfold.l${level}`, {
      type: 'button', role: 'menuitem', tabindex: '-1', 'aria-expanded': String(open), dataset: { fold: key },
    }, h('i.ev2-slot-mi-caret', { 'aria-hidden': 'true', text: open ? '▾' : '▸' }), h('span', { text }),
    h('small.ev2-slot-mi-n', { text: String(count) }));
    if (cur && !list.some((it) => refKey(it.ref) === cur)) {
      const missing = item(cur, `${slot.instrument.id} (not available)`, true,
        'This instrument is not available on this computer');
      missing.dataset.missing = ''; // menu900-skeptic S1: never Recent, never the search box's ↓ / Enter target
      nodes.push(h('div.ev2-slot-mg', { role: 'group', 'aria-label': 'This song' }, missing));
    }
    if (ms.q.trim()) {
      const hits = searchInstruments(searchIndex(list, places), ms.q, favs);
      nodes.push(h('div.ev2-slot-mg.ev2-slot-mresults', { role: 'group', 'aria-label': 'Search results' },
        h('div.ev2-slot-mg-head', { 'aria-hidden': 'true',
          text: hits.length ? `${hits.length} ${hits.length === 1 ? 'sound' : 'sounds'}` : 'No sound has that name' }),
        ...chunked('\u0002search', hits, (e) => itemOf(e.it, e.where))));
    } else {
      // MENU900 (Ryan: "a favorites bar"): every starred instrument, on top
      const starred = favList().map((v) => list.find((it) => refKey(it.ref) === v)).filter(Boolean);
      if (starred.length) {
        nodes.push(h('div.ev2-slot-mg.ev2-slot-mfavs', { role: 'group', 'aria-label': 'Favorites' },
          h('div.ev2-slot-mg-head', { 'aria-hidden': 'true', text: 'Favorites' }), ...starred.map((it) => itemOf(it))));
      }
      if (list.length > BIG_LIST) {
        const recent = recentInstruments().map((v) => list.find((it) => refKey(it.ref) === v)).filter(Boolean);
        if (recent.length) {
          nodes.push(h('div.ev2-slot-mg', { role: 'group', 'aria-label': 'Recent' },
            h('div.ev2-slot-mg-head', { 'aria-hidden': 'true', text: 'Recent' }), ...recent.map((it) => itemOf(it))));
        }
      }
      const builtIn = list.filter((it) => !places.has(refKey(it.ref)));
      for (const g of groupOrder(builtIn)) {
        const items = favoritesFirst(builtIn.filter((it) => groupOf(it) === g), favs).map((it) => itemOf(it));
        nodes.push(h('div.ev2-slot-mg', { role: 'group', 'aria-label': g },
          h('div.ev2-slot-mg-head', { 'aria-hidden': 'true', text: g }), ...items));
      }
      for (const lib of userLibraries(list, places, favs)) {
        const open = ms.libs.has(lib.name);
        const kids = [];
        if (open && lib.categories.length === 1) {
          kids.push(...chunked(`${lib.name}\u0001${lib.categories[0].name}`, lib.categories[0].items,
            (it) => itemOf(it)));
        } else if (open) {
          for (const c of lib.categories) {
            const key = `${lib.name}\u0001${c.name}`;
            const copen = ms.cats.has(key);
            kids.push(fold(key, c.name, c.items.length, copen, 2));
            if (copen) kids.push(...chunked(key, c.items, (it) => itemOf(it)));
          }
        }
        nodes.push(h('div.ev2-slot-mg.ev2-slot-mlib', { role: 'group', 'aria-label': lib.name },
          fold(lib.name, lib.name, lib.count, open, 1), ...kids));
      }
    }
    if (!list.length) {
      nodes.push(h('p.ev2-hint.ev2-slot-mi-none', { text: 'Instruments appear once sound has started.' }));
    }
    if (slot) {
      nodes.push(h('div.ev2-slot-msep', { role: 'separator' }),
        h('button.ev2-slot-mi.ev2-slot-mi-remove', {
          type: 'button', role: 'menuitem', tabindex: '-1', dataset: { action: 'remove' },
        }, h('i.ev2-slot-mi-check', { 'aria-hidden': 'true' }), h('span', { text: 'Remove this sound…' })));
    }
    menuEl.setAttribute('aria-label', `${role()} instrument`);
    // round4-edit-lib n3: a rebuild while the menu is open (an 'instruments' event) keeps keyboard focus on the same
    // item instead of dropping it to <body>
    const a = document.activeElement;
    const had = a && menuList.contains(a)
      ? { value: a.dataset.value, action: a.dataset.action, fold: a.dataset.fold, more: a.dataset.more,
        star: a.dataset.star, at: menuItems().indexOf(a), group: groupPathOf(a) } : null;
    const scrollAt = menuEl.scrollTop;
    menuStale = false;
    menuList.replaceChildren(...nodes);
    menuEl.scrollTop = scrollAt; // a rebuild keeps the place (menu900-skeptic R2-S2); a search puts it back to 0
    // R2-S2: a star goes back to its copy in the same group (not the Favorites group's copy at the top), without
    // scrolling; the sound's own row if that copy is gone (unstarred in Favorites)
    const stars = had && had.star !== undefined
      ? [...menuList.querySelectorAll('.ev2-slot-mstar')].filter((x) => x.dataset.star === had.star) : [];
    const star = stars.find((x) => groupPathOf(x) === had.group)
      || stars.find((x) => !x.closest('.ev2-slot-mfavs')) || stars[0];
    if (star) star.focus({ preventScroll: true });
    else if (had) {
      const items = [...menuList.querySelectorAll('.ev2-slot-mi')];
      // "Show more" gave way to the rows it drew: the first of them (same place in the list) takes the focus
      const next = had.more !== undefined ? menuItems()[had.at]
        : items.find((x) => (had.value !== undefined ? x.dataset.value === had.value
          : had.fold !== undefined ? x.dataset.fold === had.fold : x.dataset.action === had.action))
          || items.find((x) => x.getAttribute('aria-checked') === 'true') || items[0];
      next?.focus();
    }
  }
  /** The groups a menu element sits in, outermost first ("Sunday Keys › Pads"; Favorites, Recent, a built-in group). */
  function groupPathOf(el) {
    const out = [];
    let g = el.closest('[role="group"]');
    while (g && menuList.contains(g)) {
      out.unshift(g.getAttribute('aria-label') || '');
      g = g.parentElement?.closest('[role="group"]');
    }
    return out.join('\u0001');
  }
  function openMenu({ focus = true } = {}) {
    cancelConfirm();
    disarm();
    if (!menuOpen) {
      if (!menuList.isConnected) menuEl.append(searchRow, menuList);
      loadPacks();
      resetMenuState();
      buildMenu();
      menuEl.hidden = false;
      menuOpen = true;
      chgBtn.setAttribute('aria-expanded', 'true');
      chgBtn.classList.add('open');
      ctx.markDialog(true, 'slot-menu');
    }
    if (focus) {
      const items = menuItems();
      const cur = items.find((b) => b.getAttribute('aria-checked') === 'true');
      (cur || items[0])?.focus({ preventScroll: false });
    }
  }
  function closeMenu(refocus = false) {
    if (!menuOpen) return false;
    menuOpen = false;
    menuEl.hidden = true;
    chgBtn.setAttribute('aria-expanded', 'false');
    chgBtn.classList.remove('open');
    ctx.markDialog(false, 'slot-menu');
    if (refocus) chgBtn.focus();
    else if (menuEl.contains(document.activeElement)) document.activeElement.blur();
    return true;
  }
  /** Clear the search (Esc in a menu with text in it). @returns {boolean} there was some */
  function clearMenuSearch() {
    if (!menuOpen || !ms.q) return false;
    ms.q = '';
    searchEl.value = '';
    ms.more.delete('\u0002search');
    buildMenu();
    searchEl.focus();
    return true;
  }
  chgBtn.addEventListener('click', (e) => {
    if (menuOpen) closeMenu(e.detail === 0);
    else openMenu({ focus: true });
  });
  searchEl.addEventListener('input', () => {
    ms.q = searchEl.value;
    ms.more.delete('\u0002search');
    buildMenu();
    menuEl.scrollTop = 0; // the best matches are at the top
  });
  searchEl.addEventListener('keydown', (e) => {
    // menu900-skeptic S1: ↓ / Enter aim at the search results (not a "(not available)" row drawn above them)
    const best = () => menuList.querySelector('.ev2-slot-mresults .ev2-slot-mi[data-value]');
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      (best() || menuItems().find((b) => b.dataset.missing === undefined) || menuItems()[0])?.focus();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      // S3: with no query (e.g. right after Esc emptied it) Enter picks nothing; it goes to the current row
      if (ms.q.trim()) best()?.click();
      else menuItems().find((b) => b.getAttribute('aria-checked') === 'true')?.focus();
    } else if (e.key === 'Escape') {
      if (!clearMenuSearch()) closeMenu(true);
      e.preventDefault();
    } else if (e.key === 'Tab') {
      closeMenu(false);
    }
    // typed letters and arrows never reach the computer keyboard / song navigation; S2: ⌘ / Ctrl shortcuts do
    // (⌘. panics, ⌘E, ⌘R: the Chrome version hears them on document)
    if (!e.metaKey && !e.ctrlKey) e.stopPropagation();
  });
  menuEl.addEventListener('keydown', (e) => {
    if (e.target === searchEl) return;
    // type-to-search: a letter on a menu row goes to the search box
    if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      searchEl.value += e.key;
      searchEl.focus();
      searchEl.dispatchEvent(new Event('input'));
      return;
    }
    const f = document.activeElement?.dataset?.fold;
    if (f !== undefined && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      e.stopPropagation();
      if ((document.activeElement.getAttribute('aria-expanded') === 'true') !== (e.key === 'ArrowRight')) {
        document.activeElement.click();
      }
      return;
    }
    const items = menuItems();
    const k = items.indexOf(document.activeElement);
    let n = -1;
    if (e.key === 'ArrowDown') n = (k + 1) % items.length;
    else if (e.key === 'ArrowUp') n = (k - 1 + items.length) % items.length;
    else if (e.key === 'Home') n = 0;
    else if (e.key === 'End') n = items.length - 1;
    else if (e.key === 'Tab') {
      closeMenu(false);
      return;
    }
    if (n < 0 || !items.length) return;
    e.preventDefault();
    e.stopPropagation(); // ↑/↓ are the mod wheel and ←/→ the songs elsewhere
    items[n].focus();
  });
  menuEl.addEventListener('pointerleave', (e) => { // R2-N4: the mouse left the menu: re-sort now
    if (menuStale && menuOpen && e.pointerType === 'mouse') buildMenu();
  });
  menuEl.addEventListener('click', (e) => {
    const st = e.target.closest && e.target.closest('.ev2-slot-mstar');
    if (st && menuEl.contains(st)) { // MENU900: star / unstar (a library write: settings.favoriteInstruments)
      const v = st.dataset.star;
      const now = !favList().includes(v);
      if (!ctx.store.set('settings.favoriteInstruments', toggleFavorite(favList(), v))) {
        ctx.toast(favoritesRefused(favList()), 'warn'); // R2-N1: full (or an id the store doesn't keep)
        return;
      }
      for (const x of menuList.querySelectorAll(`.ev2-slot-mstar[data-star="${CSS.escape(v)}"]`)) {
        const name = x.getAttribute('aria-label').replace(/^(Un)?star /, '');
        x.setAttribute('aria-pressed', String(now));
        x.setAttribute('aria-label', `${now ? 'Unstar' : 'Star'} ${name}`);
        x.title = now ? 'Remove from Favorites' : 'Add to Favorites';
        x.textContent = now ? '★' : '☆';
      }
      menuStale = true;
      st.focus({ preventScroll: true });
      return;
    }
    const b = e.target.closest && e.target.closest('.ev2-slot-mi');
    if (!b || !menuEl.contains(b)) return;
    const keyboard = e.detail === 0;
    if (b.dataset.fold !== undefined) {
      const key = b.dataset.fold;
      const set = key.includes('\u0001') ? ms.cats : ms.libs;
      if (set.has(key)) set.delete(key);
      else set.add(key);
      if (!keyboard) b.focus(); // a pointer click keeps the place (the rebuild finds it by its key)
      buildMenu();
      return;
    }
    if (b.dataset.more !== undefined) {
      const key = b.dataset.more;
      b.focus();
      ms.more.set(key, Math.max(CHUNK, ms.more.get(key) || 0) + CHUNK);
      buildMenu();
      return;
    }
    if (b.dataset.action === 'remove') {
      closeMenu(false);
      askRemove();
      return;
    }
    closeMenu(keyboard);
    if (b.dataset.missing === undefined) noteRecentInstrument(b.dataset.value); // S1: not an id this Mac lacks
    pickInstrument(b.dataset.value);
  });

  /** Fill an empty slot (role defaults) or swap the instrument (its params reset in the store). */
  function pickInstrument(value) {
    const s = ctx.song();
    if (!s || !value) return;
    const k = value.indexOf(':');
    const ref = { type: value.slice(0, k), id: value.slice(k + 1) };
    const slot = slotOf(s);
    undo = null;
    if (!slot) ctx.set(`slots.${i}`, defaultSlot(i, ref));
    else if (refKey(slot.instrument) !== value) {
      // round3-edit m3: the store resets params on an instrument change; a mis-pick gets the same 8 s Undo as Remove
      const captured = {
        songId: s.id, i, to: value, name: displayName(slot, metaOf(slot)),
        instrument: JSON.parse(JSON.stringify(slot.instrument)), params: JSON.parse(JSON.stringify(slot.params || {})),
      };
      if (!ctx.set(P('instrument'), ref)) return;
      followSlot(ctx.store, captured);
      const next = slotOf(ctx.store.getSong?.(s.id) || ctx.song());
      const toName = next ? displayName(next, metaOf(next)) : ref.id;
      ctx.toast(`${role()} is now ${toName}.`, 'info', {
        ms: UNDO_MS, action: { label: 'Undo', run: () => undoInstrument(captured) },
      });
    }
  }
  /** Put the captured instrument and its params back (songs.<id>.patch.slots.<i>), unless the slot moved on. */
  function undoInstrument(u) {
    const song = u && ctx.store.get().songs[u.songId];
    if (u && u.i < 0) {
      ctx.toast('That sound is no longer in this song, so there is nothing to undo.', 'info');
      return false;
    }
    const cur = song && song.patch.slots[u.i];
    if (!cur || refKey(cur.instrument) !== u.to) {
      ctx.toast(`${slotName(u.i)} has changed since, so there is nothing to undo.`, 'info');
      return false;
    }
    const restored = { ...JSON.parse(JSON.stringify(cur)), instrument: u.instrument, params: u.params };
    return ctx.set(`songs.${u.songId}.patch.slots.${u.i}`, restored);
  }

  // ---- Remove this sound… (confirm → Undo; H implementation §4) ----------------------------------------------
  let confirming = false;
  /** @type {{songId:string, i:number, slot:object, name:string}|null} */
  let undo = null;
  function askRemove() {
    const slot = curSlot();
    if (!slot) return;
    const name = displayName(slot, metaOf(slot));
    confirming = true;
    const cancel = h('button.ev2-btn.sm.ev2-slot-cancel', { type: 'button', text: 'Cancel' });
    const yes = h('button.ev2-btn.sm.danger.ev2-slot-remove', { type: 'button', text: 'Remove' });
    cancel.addEventListener('click', () => cancelConfirm(true));
    yes.addEventListener('click', () => doRemove());
    confirmEl.replaceChildren(
      h('span.ev2-slot-confirm-q', {
        text: `Remove ${name} from ${role()}? ${role()} goes silent until you pick a sound.`,
      }),
      h('span.ev2-sp'), yes, cancel);
    confirmEl.hidden = false;
    ctx.markDialog(true, 'slot-confirm');
    cancel.focus();
  }
  function cancelConfirm(refocus = false) {
    if (!confirming) return false;
    confirming = false;
    confirmEl.hidden = true;
    confirmEl.replaceChildren();
    ctx.markDialog(false, 'slot-confirm');
    if (refocus) chgBtn.focus();
    return true;
  }
  function doRemove() {
    const s = ctx.song();
    const slot = slotOf(s);
    cancelConfirm(false);
    if (!slot) return;
    const name = displayName(slot, metaOf(slot));
    const captured = { songId: s.id, i, slot: JSON.parse(JSON.stringify(slot)), name };
    if (!ctx.set(`slots.${i}`, null)) return;
    undo = captured;
    followSlot(ctx.store, captured);
    renderEmptyUndo();
    const msg = `${name} removed from ${slotName(captured.i)}.`;
    ctx.toast(msg, 'info', { ms: UNDO_MS, action: { label: 'Undo', run: () => doUndo(captured) } });
  }
  /** Write the captured slot back to the song it was removed from (songs.<id>.patch.slots.<i>). */
  function doUndo(u = undo) {
    if (!u) return false;
    const st = ctx.store.get();
    const song = st.songs[u.songId];
    if (!song) return false;
    if (u.i < 0) { // D23: that (empty) slot was removed since (followSlot)
      if (undo === u) undo = null;
      renderEmptyUndo();
      return false;
    }
    if (song.patch.slots[u.i]) {
      ctx.toast(`${slotName(u.i)} has a sound again, so there is nothing to undo.`, 'info');
      if (undo === u) undo = null;
      renderEmptyUndo();
      return false;
    }
    const ok = ctx.set(`songs.${u.songId}.patch.slots.${u.i}`, u.slot);
    if (undo === u) undo = null;
    renderEmptyUndo();
    return ok;
  }

  // ---- body -------------------------------------------------------------------------------------------------------
  /** Current body: its binder, the rebuild key and the pieces the title / focus / dots reach. */
  let body = null;
  function build() {
    destroyTone();
    if (body) {
      try {
        body.binder.destroy();
      } catch (err) {
        console.warn('[edit] slot body destroy failed', err);
      }
    }
    disarm();
    const slot = curSlot();
    const binder = createBinder(ctx);
    body = { binder, key: slotKey(slot), chips: [], ctl: {} };
    bodyHost.replaceChildren(slot ? buildFilled(slot, binder) : buildEmpty());
    refreshLoaded();
    renderFoot();
    syncTone(); // a Tone section remembered open (lib.section) mounts its editor right away
  }

  function buildEmpty() {
    const choose = h('button.ev2-btn.ev2-slot-choose', { type: 'button' }, 'Choose a sound', icon('down', 14));
    choose.addEventListener('click', () => {
      openMenu({ focus: true });
    });
    const undoLine = h('p.ev2-slot-undo', { hidden: true });
    body.ctl.undoLine = undoLine;
    body.ctl.choose = choose;
    const box = h('div.ev2-slot-empty', { dataset: { empty: '1' } },
      h('p.ev2-slot-empty-q', { text: `Nothing plays on ${role()} yet.` }),
      h('p.ev2-hint', {
        text: 'Pick an instrument and it takes this part of your rig, with the usual settings for it.',
      }),
      choose, undoLine);
    queueMicrotask(renderEmptyUndo);
    return box;
  }
  function renderEmptyUndo() {
    const line = body && body.ctl.undoLine;
    if (!line) return;
    const show = !!(undo && undo.i === i && undo.songId === ctx.songId() && !curSlot());
    line.hidden = !show;
    if (!show) {
      line.replaceChildren();
      return;
    }
    const b = h('button.ev2-linkbtn.ev2-slot-undo-btn', { type: 'button', text: 'Undo' });
    b.addEventListener('click', () => doUndo());
    line.replaceChildren(h('span', { text: `${undo.name} was removed. ` }), b);
  }

  function buildFilled(slot, binder) {
    const color = `var(--slot-${i}, ${ROLE_COLORS[i]})`;
    const meta = metaOf(slot);
    const specs = smartSlidersFor(meta);
    const ctl = body.ctl;
    const rel = REL();
    const read = (f, def) => (s) => {
      const sl = slotOf(s);
      if (!sl) return undefined;
      const v = getIn(sl, f);
      return v === undefined ? def : v;
    };

    // ============ ON STAGE (= the Perform strip) ============
    const os = h('div.ev2-col.ev2-slot-os', { dataset: { sec: `slot${i}-stage` } });
    ctl.tile = binder.ctl(P('muted'), (onChange) => makeTile(C, { label: ROLE(), color, onToggle: onChange }), {
      read: (s) => (slotOf(s) ? !slotOf(s).muted : undefined),
      write: (on) => ctx.set(P('muted'), !on),
    });
    ctl.fader = binder.ctl(P('gain'), (onChange) => C.fader({
      path: P('gain'), label: `${role()} level`, vertical: true, color, onChange,
    }));
    // polish-1: the level bar beside the fader (mockup `.act`); controller.slotLevel, read only while on screen
    if (typeof C.levelMeter === 'function') {
      ctl.level = binder.track(C.levelMeter({ read: () => ctx.controller?.slotLevel?.(i) ?? null,
        label: `${role()} level meter` }));
      ctl.level.el.dataset.testid = `ev2-slot-level-${i}`;
      ctl.fader.el.querySelector('.fader-track')?.append(ctl.level.el);
    }
    const chip = (f, o) => {
      const c = binder.ctl(P(f), (onChange) => makeChip(C, {
        owner: ROLE(), color, mount: () => os, testid: `ev2-slot-${f.replace('sends.', '')}-${i}`, ...o, onChange,
      }));
      body.chips.push({ chip: c, f });
      return c;
    };
    const amount = { steps: C.AMOUNT_STEPS || AMOUNT_FALLBACK, format: formatAmount, lit: (v) => Number(v) > 0.0005,
      amount: (v) => Number(v) || 0, fine: { min: 0, max: 1, format: (v) => `${Math.round(v * 100)}%` },
      footnote: 'Tap a step: done. Slide for in-between.' };
    ctl.space = chip('sends.reverb', { label: 'Space', ...amount, hint: 'how much goes into Space' });
    ctl.echo = chip('sends.delay', { label: 'Echo', ...amount, hint: 'how much goes into the Echo' });
    ctl.octave = chip('octave', {
      label: 'Octave', steps: C.OCTAVE_STEPS || OCTAVE_FALLBACK, format: formatOctave, lit: (v) => Number(v) !== 0,
      hint: `shifts only the ${role().toLowerCase()}`,
      footnote: 'Tap one: done. Starts on your next note; held notes keep ringing.',
    });
    ctl.sustain = chip('sustain', {
      label: 'Sustain', steps: C.SUSTAIN_STEPS || SUSTAIN_FALLBACK, format: (v) => (v ? 'Sustain' : 'Sustain off'),
      lit: (v) => v === true, title: 'Does the sustain pedal hold this sound? Tap to switch.',
    });
    ctl.chorus = chip('sends.chorus', {
      label: 'Chorus', ...amount, hint: 'how much goes into the Chorus', className: 'ev2-slot-wide',
    });
    binder.fn(['patch.fx.reverb'], () => {
      const sp = matchPreset(SPACE_PRESETS, ctx.valueOf);
      ctl.space.setHint?.(`how much goes into the ${spaceNoun(sp)}`);
    });
    binder.fn([rel], (s) => {
      const sl = slotOf(s);
      if (!sl) return;
      ctl.fader.setMuted?.(!!sl.muted);
      os.classList.toggle('off', !!sl.muted);
    });
    const osb = h('div.ev2-slot-osb', {},
      h('div.ev2-slot-fz', {}, ctl.fader.el),
      h('div.ev2-slot-mods', {}, ctl.space.el, ctl.echo.el, ctl.octave.el, ctl.sustain.el, ctl.chorus.el));
    // OUT (D42): Output (Main, Out 3–4, …) under the strip; built only where the engine has output pairs (not Chrome)
    const outPick = outputPick(ctx, { path: `slots.${i}.output`, read: (song) => slotOf(song)?.output,
      testid: `ev2-slot-out-${i}`, anchor: osb });
    binder.track(outPick);
    ctl.out = outPick;
    os.append(h('span.ev2-cap', { text: 'On stage' }), ctl.tile.el, osb);
    if (outPick.el) os.append(outPick.el);
    os.append(h('p.ev2-slot-same', { text: say('editStripFoot') })); // v11-polish: Studio's voice; shell.js re-words it

    // ============ THE SOUND ITSELF ============
    const noun = (meta && GROUP_NOUNS[meta.group]) || 'sound';
    const wsl = h('div.ev2-slot-wsl');
    ctl.smart = specs.map((spec) => {
      const addr = slotPath(spec, i);
      // a shelf spec (eq.high / eq.low) is the EQ's high / low shelf: the legacy row stops acting once the Tone
      // editor has written b1 / b8 rows, so read readEq's shelf and write shelfWrites (eq-ui integration step 5)
      const how = spec.shelf ? {
        read: (s) => {
          const sl = slotOf(s);
          return sl ? shelfDb(sl.eq, spec.shelf) : undefined;
        },
        write: (v) => writeShelf(spec.shelf, v),
        rels: [`${rel}.eq`],
      } : { read: spec.key ? read(`params.${spec.key}`, spec.default) : undefined };
      const c = binder.ctl(addr, (onChange) => slider({
        label: spec.label, min: spec.min, max: spec.max, curve: spec.curve, default: spec.default,
        bipolar: spec.bipolar, ends: spec.ends, word: (v) => wordFor(spec.role, v, spec),
        format: (v) => formatSmart(spec, v), onChange,
      }), how);
      c.el.dataset.smart = spec.role;
      if (spec.shelf) c.el.dataset.noLearn = '1'; // O-AW-ML: the legacy shelf row stops acting once the EQ has bands
      wsl.append(c.el);
      return c;
    });
    const snd = h('div.ev2-col.ev2-slot-snd', { dataset: { sec: `slot${i}-sound` } },
      h('span.ev2-cap', { text: 'The sound itself' }),
      h('span.ev2-col-sub', { text: `Shape the ${noun}. Words first, numbers beside them.` }),
      wsl);

    // ============ WHERE IT PLAYS ============
    const rangeNote = h('em.ev2-slot-rnote');
    const mini = C.miniKeyboard({
      low: slot.lowNote, high: slot.highNote, label: role(), color,
      onRange: (a, b) => {
        const r = a && typeof a === 'object' ? a : { low: a, high: b };
        let lo = Math.round(Number(r.low ?? r.lowNote ?? r[0]));
        let hi = Math.round(Number(r.high ?? r.highNote ?? r[1]));
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) return;
        if (lo > hi) [lo, hi] = [hi, lo];
        ctx.set(P('lowNote'), lo);
        ctx.set(P('highNote'), hi);
      },
    });
    mini.el.dataset.bind = P('split');
    binder.track(mini);
    ctl.mini = mini;
    binder.fn([`${rel}.lowNote`, `${rel}.highNote`], (s) => {
      const sl = slotOf(s);
      if (!sl) return;
      mini.set({ low: sl.lowNote, high: sl.highNote });
      const whole = sl.lowNote <= 0 && sl.highNote >= 127;
      setText(rangeNote, whole ? '· every key' : `· ${noteName(sl.lowNote)} to ${noteName(sl.highNote)}`);
    });
    ctl.low = noteField(binder, 'Lowest', 'lowNote');
    ctl.high = noteField(binder, 'Highest', 'highNote');
    const whole = h('button.ev2-linkbtn.ev2-slot-whole', {
      type: 'button', title: 'Play this sound across the whole keyboard', text: 'Whole keyboard',
    });
    whole.addEventListener('click', () => {
      ctx.set(P('lowNote'), 0);
      ctx.set(P('highNote'), 127);
    });
    const armBtn = (arm) => h('button.ev2-btn.sm.ev2-slot-arm', {
      type: 'button', 'aria-pressed': 'false', dataset: { arm },
    });
    ctl.armLow = armBtn('low');
    ctl.armHigh = armBtn('high');
    ctl.armLow.addEventListener('click', () => toggleArm('low'));
    ctl.armHigh.addEventListener('click', () => toggleArm('high'));
    ctl.armHint = h('small.ev2-slot-rhint', { 'aria-live': 'polite' });
    renderArm();
    const rangeBox = h('div.ev2-slot-row.ev2-slot-range', { dataset: { sec: `slot${i}-range` } },
      h('span.ev2-slot-rh', {}, h('b', { text: 'Keyboard range' }), ' ', rangeNote),
      mini.el,
      h('div.ev2-slot-fields', {}, ctl.low, h('span.ev2-slot-to', { text: 'to' }), ctl.high, h('span.ev2-sp'), whole),
      h('div.ev2-slot-rbtns', {}, ctl.armLow, ctl.armHigh),
      ctl.armHint);
    ctl.rangeBox = rangeBox;
    // KBD (D42): Played from (Keyboard / Channel) under the range; built only where the engine routes by source
    const kbd = layerInput(ctx, { i, slotOf, ns: 'ev2', anchor: rangeBox });
    binder.track(kbd);
    ctl.kbd = kbd;

    const spark = curveSpark();
    binder.track(spark);
    ctl.resp = binder.ctl(P('velocityCurve'), (onChange) => C.segmented({
      label: 'Response', options: VEL_OPTS, onChange,
    }));
    // v11-touch: Own ('custom') = this sound's own curve (slots.<i>.touch.*; absent rows = the linear defaults)
    const touchSl = (k, o) => {
      const row = describe(P(`touch.${k}`));
      return binder.ctl(P(`touch.${k}`), (onChange) => slider({
        min: row.min, max: row.max, default: row.default, ...o, onChange,
      }));
    };
    ctl.touch = [
      touchSl('shape', { label: 'Feel', curve: 'log', ends: ['light', 'heavy'], word: (v) => touchWord({ shape: v }),
        format: () => '' }),
      touchSl('min', { label: 'Softest note', format: pct, ends: ['silent', 'loud'] }),
      touchSl('max', { label: 'Loudest note', format: pct, ends: ['quiet', 'full'] }),
      touchSl('top', { label: 'Full volume at', step: 1, format: (v) => `${Math.round(v)}`,
        ends: ['a light press', 'the hardest'] }),
    ];
    const respNote = h('small.ev2-slot-rnote2', { 'aria-live': 'polite' });
    const customBox = h('div.ev2-slot-touch', { hidden: true }, ctl.touch.map((c) => c.el));
    let sparkKey = '';
    const drawSpark = () => {
      const sl = curSlot();
      if (!sl) return;
      const a = activeCurve(sl);
      const key = JSON.stringify([a.c, a.curve, a.from, !!a.cal]);
      if (key !== sparkKey) {
        sparkKey = key;
        spark.draw(a.c, a.curve, a.from, !!a.cal);
      }
      customBox.hidden = a.curve !== 'custom';
      const whose = a.from === 'the on-screen keys' ? 'the on-screen keys’' : a.from === EACH_KEYBOARD
        ? 'each keyboard’s' : `${a.from}’s`;
      setText(respNote, a.from ? `Normal follows ${whose} own touch (Settings).` : '');
    };
    binder.fn([`${rel}.velocityCurve`, `${rel}.touch`, `${rel}.fixedVelocity`], drawSpark);
    // settings.keyboards (a keyboard's own curve) is outside the song, and the playing keyboard can change; both
    // listeners belong to this body (released with its binder on a rebuild)
    // skeptic UI6-cvd F3: a theme / Colour-blind colours change recolours --c; redraw the curve in the new colour
    const respark = () => {
      sparkKey = '';
      drawSpark();
    };
    const offs = [ctx.subscribe(drawSpark), ctx.listen(ctx.controller, 'status', drawSpark), onThemeChange(respark)];
    binder.track({ destroy: () => offs.forEach((off) => typeof off === 'function' && off()) });
    const play = h('div.ev2-col.ev2-slot-play', {},
      h('span.ev2-cap', { text: 'Where it plays' }),
      h('span.ev2-col-sub', { text: 'Only for this sound.' }),
      rangeBox,
      kbd.el,
      h('div.ev2-slot-row.ev2-slot-resp', {},
        h('div.ev2-slot-rhead', {},
          h('span.ev2-slot-rh', {},
            h('b', { text: 'Response' }), ' ', h('em', { text: '· how it answers your touch' })),
          spark.el),
        h('div.ev2-slot-respctl', {}, ctl.resp.el),
        customBox,
        respNote));
    // TOUCH2 (D48): a Fixed layer's own value, under the Response choices (built only while it is Fixed)
    const fixedRow = layerFixed(ctx, { i, slotOf, anchor: ctl.resp.el });
    binder.track(fixedRow);
    ctl.fixed = fixedRow;

    // ============ Advanced ============
    const mapped = new Set(specs.map((s) => s.path.replace('slots.<i>.', '')));
    const strip = h('div.ev2-slot-adv-row');
    const ws = (addr, o) => binder.ctl(addr, (onChange) => slider({ ...o, onChange }));
    ctl.pan = ws(P('pan'), {
      label: 'Pan', min: -1, max: 1, default: 0, bipolar: true, ends: ['left', 'right'],
      word: (v) => (Math.abs(v) < 0.005 ? 'Center' : v < 0 ? 'Left' : 'Right'),
      format: (v) => (Math.abs(v) < 0.005 ? '' : formatValue(P('pan'), v)),
    });
    strip.append(ctl.pan.el);
    const toneNames = [];
    if (hasParam(P('width')) && !mapped.has('width')) {
      ctl.width = ws(P('width'), {
        label: 'Width', min: 0, max: 1.5, default: describe(P('width')).default, ends: ['mono', 'wide'],
        word: (v) => wordFor('width', v), format: (v) => (Number(v) < 0.005 ? 'Mono' : pct(v)),
      });
      strip.append(ctl.width.el);
    }
    // Lows / Highs became the Tone section below (eq-ui integration step 3); the smart sliders move its shelves
    const shelfNames = specs.filter((sp) => sp.shelf).map((sp) => `${sp.label} = the ${sp.shelf} shelf`);
    ctl.transpose = binder.ctl(P('transpose'), (onChange) => C.stepper({
      label: 'Transpose', min: -12, max: 12, step: 1, format: semitones, onChange,
    }));
    ctl.voices = binder.ctl(P('mono'), (onChange) => C.select({ label: 'Voices', options: MONO_OPTS, onChange }));
    ctl.bend = binder.ctl(P('bendEnabled'), (onChange) => C.toggle({
      label: 'Pitch bend', title: 'The pitch-bend wheel bends this sound', onChange,
    }));
    ctl.pedal = binder.ctl(P('sustain'), (onChange) => C.toggle({
      label: 'Sustain pedal', title: 'Notes hold while the sustain pedal is down', onChange,
    }));
    const misc = h('div.ev2-slot-adv-row.ev2-slot-adv-misc', {},
      ctl.transpose.el, ctl.voices.el, ctl.bend.el, ctl.pedal.el);

    // the instrument's own settings (Advanced › engine); the smart-mapped ones live in THE SOUND ITSELF
    const params = (meta && Array.isArray(meta.params) ? meta.params : []).filter((p) => p && p.key);
    const mappedKeys = new Set(specs.filter((s) => s.key).map((s) => s.key));
    const grid = h('div.ev2-slot-params');
    const readParam = (p) => (s) => {
      const sl = slotOf(s);
      if (!sl) return undefined;
      const v = sl.params ? sl.params[p.key] : undefined;
      return v === undefined ? p.default : v;
    };
    for (const p of params) {
      if (mappedKeys.has(p.key)) {
        const sp = specs.find((s) => s.key === p.key);
        toneNames.push(`${p.label || capital(p.key)} → ${sp.label}`);
        continue;
      }
      const addr = P(`params.${p.key}`);
      const label = p.label || capital(p.key);
      let c;
      if (p.unit === 'bool' || typeof p.default === 'boolean') {
        c = binder.ctl(addr, (onChange) => C.toggle({ label, onChange }), { read: readParam(p) });
      } else if (p.unit === 'enum' || Array.isArray(p.enum)) {
        const options = (p.enum || []).map((v) => ({ value: v, label: capital(v) }));
        c = binder.ctl(addr, (onChange) => C.select({ label, options, onChange }), { read: readParam(p) });
      } else {
        const min = Number.isFinite(p.min) ? p.min : 0;
        const max = Number.isFinite(p.max) ? p.max : 1;
        c = binder.ctl(addr, (onChange) => slider({
          label, min, max, curve: p.curve === 'log' && min > 0 ? 'log' : 'lin', step: p.step,
          default: typeof p.default === 'number' ? p.default : min, format: (v) => formatInstrumentParam(p, v),
          onChange,
        }), { read: readParam(p) });
      }
      c.el.dataset.param = p.key;
      grid.append(c.el);
    }
    const instName = meta ? displayName(slot, meta) : slot.instrument.id;
    const instBits = [h('b.ev2-slot-adv-h', { text: `${instName} settings` })];
    if (params.length) {
      const reset = h('button.ev2-btn.sm.ghost.ev2-slot-preset', { type: 'button', text: 'Reset these settings' });
      reset.addEventListener('click', () => {
        // write every default explicitly (removing keys would not reach an older controller; views/edit.js)
        for (const p of params) {
          if (p.default !== undefined && p.default !== null) ctx.set(P(`params.${p.key}`), p.default);
        }
      });
      instBits.push(reset);
    }
    const hint = !meta ? 'Instrument details appear once sound has started.'
      : !params.length ? 'This instrument has no extra settings.' : '';
    const movedNote = toneNames.length
      ? h('p.ev2-hint.ev2-slot-moved', { text: `In The sound itself above: ${toneNames.join(' · ')}.` }) : null;
    const inst = h('div.ev2-slot-inst', {},
      h('div.ev2-slot-inst-head', {}, ...instBits),
      hint ? h('p.ev2-hint.ev2-slot-inst-hint', { text: hint }) : null,
      movedNote,
      grid.childElementCount ? grid : null);
    // Tone: the keyboard EQ (ctx.C.eqKeyboard) straight in Advanced (Ryan 2026-09-30), lazy — see syncTone()
    let tone = null;
    if (hasParam(P('eq.b1.db'))) {
      const toneHost = h('div.ev2-slot-tone-host');
      const toneSum = h('span.ev2-slot-tone-sum');
      binder.fn([`${rel}.eq`], (s) => setText(toneSum, eqSummary(slotOf(s)?.eq)));
      tone = h('div.ev2-slot-tone', { dataset: { sec: `slot${i}-tone` } },
        h('div.ev2-slot-inst-head', {}, h('b.ev2-slot-adv-h', { text: 'Tone' }), toneSum),
        h('p.ev2-hint.ev2-slot-tone-hint', {
          text: 'Double-tap the curve to add a band, drag it to shape the sound.'
            + (shelfNames.length ? ` ${shelfNames.join(', ')} (The sound itself, above).` : '')
            + (shelfNames.length ? ' Moving one of those sliders switches its shelf back on.' : ''),
        }), toneHost);
      ctl.tone = tone;
      ctl.toneHost = toneHost;
    }
    const sustain = sustainRow(binder, slot, meta);
    const adv = section(`slot${i}-adv`, 'Advanced', {
      binder, rels: [rel], cls: 'ev2-slot-adv', summary: (s) => advSummary(slotOf(s), mapped),
    }, strip, misc, inst, tone, sustain);
    ctl.adv = adv;
    adv.addEventListener('toggle', () => {
      syncTone();
      if (adv.open) requestAnimationFrame(() => adv.scrollIntoView?.({ block: 'nearest' }));
    });
    ctl.chg = h('span.ev2-chg.ev2-slot-chgline', {}, changedDot(), h('span.ev2-slot-chgtext'));
    const foot = h('div.ev2-foot.ev2-slot-foot', {}, adv, ctl.chg);

    return h('div.ev2-slot-filled', {},
      h('div.ev2-cols.ev2-slot-cols', {}, os, snd, play),
      foot);
  }

  /** A word slider (lib.wordSlider; its cancelDrag only acts on a running drag since hv2-edit-integrate). */
  function slider(o) {
    return wordSlider(o);
  }

  // ---- Advanced › Sustain (sustain: slots.<i>.release / slots.<i>.pedalHold) ------------------------------------
  /**
   * The instrument's own release in seconds to −60 dB (what `slots.<i>.release` replaces): its `release` param
   * (the song's value, else the default); a sampler's is τ (sampler.js: × 6.9). null when the instrument has none.
   */
  function ownRelease(slot, meta) {
    const p = meta && Array.isArray(meta.params) ? meta.params.find((x) => x && x.key === 'release') : null;
    if (!p) return null;
    const v = Number(slot?.params?.release ?? p.default);
    if (!(v > 0)) return null;
    return slot.instrument.type === 'sampler' ? Math.min(5, v) * 6.9 : v;
  }
  /** "0.8 s" / "12 s". */
  const secs = (v) => {
    if (v < 0.1) return `${Math.round(v * 1000)} ms`;
    return v < 10 ? `${(Math.round(v * 10) / 10).toFixed(1)} s` : `${Math.round(v)} s`;
  };
  /**
   * Pedal hold slider: 2–30 s on a log track, the top end (≥ HOLD_NATURAL) = 'natural'. The track is
   * shared/learn.js PEDAL_HOLD_TRACK, so a learned knob sits where the thumb does (skeptic midi-learn-any L1).
   */
  const HOLD_TOP = PEDAL_HOLD_TRACK.top;
  const HOLD_NATURAL = PEDAL_HOLD_TRACK.natural;
  /**
   * "Sustain" row: two word sliders and one sentence ("Rings 0.8 s after you lift the pedal. With the pedal down it
   * rings to its natural end."). Absent fields mean today's sound: the instrument's release and 'natural'; a
   * double-click on either slider removes the field again. Only when this build's PARAMS table has the rows.
   */
  function sustainRow(binder, slot, meta) {
    if (!hasParam(P('release')) || !hasParam(P('pedalHold'))) return null;
    const ctl = body.ctl;
    const rd = describe(P('release'));
    const own0 = ownRelease(slot, meta) ?? 0.8;
    const ownOf = (s) => ownRelease(slotOf(s), metaOf(slotOf(s))) ?? own0;
    ctl.release = binder.ctl(P('release'), (onChange) => slider({
      label: 'Release (pedal up)', min: rd.min, max: rd.max, curve: 'log', default: own0, ends: ['short', 'long'],
      word: (v) => wordFor('ringout', v, { default: ownOf(ctx.song()) }), format: secs, onChange,
    }), {
      read: (s) => {
        const sl = slotOf(s);
        if (!sl) return undefined;
        return Number.isFinite(sl.release) ? sl.release : ownOf(s);
      },
      // the double-click value (the instrument's own at build time) removes the field: back to the instrument
      write: (v) => ctx.set(P('release'), v === own0 ? null : Math.round(v * 100) / 100),
    });
    ctl.pedalHold = binder.ctl(P('pedalHold'), (onChange) => slider({
      label: 'Pedal hold', min: PEDAL_HOLD_TRACK.min, max: HOLD_TOP, curve: 'log', default: HOLD_TOP,
      ends: ['fades soon', 'natural'],
      word: (v) => (v >= HOLD_NATURAL ? 'Natural' : 'Fades'), format: (v) => (v >= HOLD_NATURAL ? '' : secs(v)),
      onChange,
    }), {
      read: (s) => {
        const sl = slotOf(s);
        if (!sl) return undefined;
        return Number.isFinite(sl.pedalHold) ? sl.pedalHold : HOLD_TOP;
      },
      // the top of the track = 'natural' (the field is removed); else whole seconds, half seconds below 10 s
      write: (v) => ctx.set(P('pedalHold'),
        v >= HOLD_NATURAL ? null : Math.min(30, v < 10 ? Math.round(v * 2) / 2 : Math.round(v))),
    });
    ctl.release.el.dataset.sustain = 'release';
    ctl.pedalHold.el.dataset.sustain = 'pedalHold';
    const say = h('p.ev2-hint.ev2-slot-sus-say', { 'aria-live': 'polite' });
    binder.fn([`${REL()}.release`, `${REL()}.pedalHold`, `${REL()}.params.release`], (s) => {
      const sl = slotOf(s);
      if (!sl) return;
      const set = Number.isFinite(sl.release);
      const r = set ? sl.release : ownOf(s);
      const a = `Rings ${secs(r)} after you lift the pedal${set ? '' : ' (the instrument’s own)'}.`;
      const natural = sl.instrument.type === 'sampler' ? 'rings to its natural end' : 'keeps sounding until you lift it';
      const b = Number.isFinite(sl.pedalHold)
        ? `With the pedal down it fades after ${secs(sl.pedalHold)} (over ${secs(sl.pedalHold / 4)}).`
        : `With the pedal down it ${natural}.`;
      setText(say, `${a} ${b}`);
    });
    ctl.sustainSay = say;
    return h('div.ev2-slot-sustain', { dataset: { sec: `slot${i}-sustain` } },
      h('div.ev2-slot-inst-head', {}, h('b.ev2-slot-adv-h', { text: 'Sustain' })),
      h('div.ev2-slot-adv-row', {}, ctl.release.el, ctl.pedalHold.el),
      say);
  }

  // ---- the strip EQ's shelves (Brightness / Warmth) and the Tone editor -------------------------------------------
  /**
   * dB of the EQ's highest high shelf / lowest low shelf (the band shelfWrites targets); 0 when there is none or the
   * Tone editor switched it off (round3-edit m1: the engine hears it flat, so the slider must not say "+6 dB").
   */
  function shelfDb(eq, which) {
    const type = which === 'high' ? 'highshelf' : 'lowshelf';
    const list = readEq(eq).bands.filter((b) => b.type === type);
    const b = which === 'high' ? list[list.length - 1] : list[0];
    return b && b.on !== false ? b.db : 0;
  }
  function writeShelf(which, db) {
    const sl = curSlot();
    if (!sl) return;
    for (const [k, v] of shelfWrites(sl.eq, which, db)) ctx.set(P(`eq.${k}`), v);
  }
  /** @type {object|null} the mounted eqKeyboard */
  let toneEq = null;
  const toneStats = { created: 0, destroyed: 0 };
  /** Mount the EQ while Advanced is open; destroy it otherwise (and before any rebuild). */
  function syncTone() {
    const c = body && body.ctl;
    const want = !!(c && c.adv && c.tone && c.adv.open);
    if (want && !toneEq) mountTone(c);
    else if (!want && toneEq) destroyTone();
  }
  function mountTone(c) {
    if (typeof C.eqKeyboard !== 'function') {
      c.toneHost.replaceChildren(h('p.ev2-hint', { text: 'The tone editor needs the full app.' }));
      return;
    }
    try {
      toneEq = C.eqKeyboard({
        // UIA: no engine for a slot it does not play (the editor then draws from the stored EQ, as without one)
        store: ctx.store, engine: silent() ? null : ctx.engine, controller: ctx.controller, slotIndex: i,
        toast: (msg) => ctx.toast(msg, 'info'),
        compactBelowHeight: 1000, // polish-2B: full layout only where the table still fits under the graph
      });
    } catch (err) {
      console.warn('[edit] tone editor failed to mount', err);
      toneEq = null;
      return;
    }
    toneStats.created += 1;
    c.toneHost.replaceChildren(toneEq.el);
  }
  function destroyTone() {
    const e = toneEq;
    toneEq = null;
    if (!e) return;
    try {
      e.destroy();
    } catch (err) {
      console.warn('[edit] tone editor destroy failed', err);
    }
    toneStats.destroyed += 1;
  }
  /** The mini curve's click / a jump: open Advanced and bring its EQ into view. */
  function openTone() {
    const c = body && body.ctl;
    if (!c || !c.tone) return;
    c.adv.open = true;
    syncTone();
    focusEl(c.tone);
  }

  /** Song-bound note field: "C3", "F#2" or a MIDI number (round2-ui #3: writes the song it was focused on). */
  function noteField(binder, label, f) {
    const addr = P(f);
    const input = h('input.ev2-slot-note', {
      type: 'text', inputmode: 'text', spellcheck: 'false', autocomplete: 'off', size: 4, 'aria-label': `${label} key`,
    });
    const commit = ctx.songField(input, relOf(addr));
    const comp = {
      el: input,
      set: (v) => {
        input.value = noteName(Number(v));
        input.title = `Key ${noteName(Number(v))} (MIDI note ${v})`;
      },
    };
    input.addEventListener('change', () => {
      const raw = input.value.trim();
      const n = parseKey(raw);
      if (n !== null) commit(n);
      // round4-edit-lib n2: a half-typed name blurred by a song switch just reverts (no toast as the song changes)
      else if (!leavingSong) ctx.toast(`“${raw}” is not a key name — try C4 or F#2`, 'warn');
      if (ctx.fieldSongId(input) !== ctx.songId()) return; // written to the song we just left
      const cur = getIn(ctx.song(), relOf(addr));
      if (cur !== undefined) comp.set(cur);
    });
    input.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return; // round4-edit-lib m2: the IME's own Enter
      if (e.key === 'Enter') input.blur();
    });
    // round4-edit-lib m1: 'dirty', like the other song-bound fields. text:true held back every write while focused
    // (Set lowest… answered by a MIDI key, a mini-keyboard drag, which keeps focus here) and never re-applied it, so
    // the field showed a stale key after blur.
    binder.ctl(addr, () => comp, { text: 'dirty' });
    return input;
  }

  /**
   * v11-touch: the curve this slot plays with: its preset, its own (custom), or for 'normal' the playing keyboard's
   * own curve from settings.keyboards (the MIDI keyboard the controller is listening to; with none connected, the
   * on-screen + computer keys' entry), else linear. TOUCH (D43): a keyboard's calibration points (`velocity`) take the
   * place of its `touch` (as in the controller); `c` is then the compiled calibration and `cal` is true.
   * @returns {{c:object, curve:string, from:string|null, cal?:boolean}}
   */
  function activeCurve(slot) {
    const curve = slot.velocityCurve || 'normal';
    if (curve === 'custom') return { c: compileTouch(slot.touch), curve, from: null };
    // TOUCH2 (D48): a Fixed layer's own value (absent = 100, the preset)
    const fv = curve === 'fixed' ? validFixed(slot.fixedVelocity) : null;
    if (fv !== null) return { c: compileTouch({ shape: 1, min: fv / 127, max: fv / 127 }), curve, from: null };
    if (curve !== 'normal') return { c: COMPILED_PRESETS[curve] || LINEAR_TOUCH, curve, from: null };
    const kb = (ctx.store && ctx.store.get().settings.keyboards) || {};
    const m = ctx.controller && ctx.controller.status ? ctx.controller.status.midi : null;
    // v11-review-fixes R-7: the controller gives each listened-to input its own device's curve, so look the inputs
    // up one by one (status.midi.name joins them, "Keystation, nanoKEY", in 'All' mode or the all-ports fallback)
    const sel = m && m.connected && Array.isArray(m.inputs) ? m.inputs.filter((x) => x && x.selected) : [];
    const names = [...new Set(sel.map((x) => x.name || ''))];
    const ownOf = (n) => {
      const e = kb[n];
      const cal = keyboardCurve(e); // TOUCH2: the shaped points, or the keyboard's Fixed value as a flat line
      if (cal) return { c: cal, cal: true };
      return e && e.touch ? { c: compileTouch(e.touch) } : null;
    };
    if (names.length > 1) {
      const withOwn = names.filter((n) => ownOf(n));
      if (withOwn.length > 1) return { c: LINEAR_TOUCH, curve, from: EACH_KEYBOARD };
      if (!withOwn.length) return { c: LINEAR_TOUCH, curve, from: null };
      return { ...ownOf(withOwn[0]), curve, from: withOwn[0] };
    }
    const name = names[0] ?? (m && m.connected && m.name ? m.name : COMPUTER_KEYBOARD);
    const own = ownOf(name);
    if (!own) return { c: LINEAR_TOUCH, curve, from: null };
    return { ...own, curve, from: name === COMPUTER_KEYBOARD ? 'the on-screen keys' : name };
  }

  /** Tiny velocity-curve graph (x = how hard you play, y = how loud it sounds), drawn in the slot colour. */
  function curveSpark() {
    const cv = h('canvas.ev2-slot-spark', { width: 128, height: 56, role: 'img', 'aria-label': 'Response curve' });
    return {
      el: cv,
      /**
       * @param {object} c compiled curve (shared/touch-curve.js), or with `cal` a compiled calibration (velocity-cal)
       * @param {string} curve @param {string|null} from @param {boolean} [cal]
       */
      draw(c, curve, from, cal = false) {
        cv.dataset.curve = curve;
        cv.dataset.from = from || '';
        cv.dataset.cal = cal ? 'points' : ''; // TOUCH: a keyboard's calibration curve
        cv.title = `${TOUCH_HINTS[curve] || ''} Left = soft key press, right = hard.`;
        const g = cv.getContext && cv.getContext('2d');
        if (!g) return;
        const W = cv.width;
        const H = cv.height;
        const pad = 5;
        g.clearRect(0, 0, W, H);
        // themes-critic T3: a theme token, so the reference shows on the Day themes' paper too
        const css = getComputedStyle(root);
        g.strokeStyle = (css.getPropertyValue('--line-2') || '').trim() || 'rgba(128,128,128,.45)';
        cv.dataset.ref = g.strokeStyle;
        g.lineWidth = 1.5;
        g.beginPath();
        g.moveTo(pad, H - pad);
        g.lineTo(W - pad, pad); // the "Normal" diagonal for reference
        g.stroke();
        g.strokeStyle = (css.getPropertyValue('--c') || '').trim() || ROLE_COLORS[i];
        g.lineWidth = 4;
        g.lineJoin = 'round';
        g.beginPath();
        for (let v = 1; v <= 127; v += 2) {
          const x = pad + ((v - 1) / 126) * (W - 2 * pad);
          const y = H - pad - (cal ? calAt(c, v) / 127 : touchAt(c, v)) * (H - 2 * pad); // TOUCH: points
          if (v === 1) g.moveTo(x, y);
          else g.lineTo(x, y);
        }
        g.stroke();
      },
      destroy() {
        cv.remove();
      },
    };
  }

  /** "Pan Center · Width 100% · Highs 0 dB · Transpose 0 · Voices All · Pitch bend Off" (+ "Light touch"). */
  function advSummary(slot, mapped) {
    if (!slot) return '';
    const parts = [];
    const pan = Number(slot.pan) || 0;
    parts.push(`Pan ${Math.abs(pan) < 0.005 ? 'Center' : formatValue(P('pan'), pan)}`);
    if (hasParam(P('width')) && !mapped.has('width')) {
      const w = typeof slot.width === 'number' ? slot.width : describe(P('width')).default;
      parts.push(`Width ${w < 0.005 ? 'Mono' : pct(w)}`);
    }
    if (hasParam(P('eq.b1.db'))) parts.push(`Tone ${eqSummary(slot.eq)}`);
    parts.push(`Transpose ${signed(Math.round(Number(slot.transpose) || 0))}`);
    parts.push(`Voices ${VOICE_WORDS[slot.mono] || 'All'}`);
    parts.push(`Pitch bend ${slot.bendEnabled ? 'On' : 'Off'}`);
    const vc = slot.velocityCurve;
    if (vc && vc !== 'normal') {
      // TOUCH2 (D48): a Fixed layer's own value
      const fv = vc === 'fixed' && Number.isInteger(slot.fixedVelocity) ? ` (${slot.fixedVelocity})` : '';
      parts.push(`${TOUCH_LABELS[vc] || 'Own'} touch${fv}`);
    }
    // sustain: only when set (absent = today's sound)
    if (Number.isFinite(slot.release)) parts.push(`Release ${secs(slot.release)}`);
    if (Number.isFinite(slot.pedalHold)) parts.push(`Pedal hold ${secs(slot.pedalHold)}`);
    return parts.join(' · ');
  }

  // ---- "Set lowest… / Set highest…": a one-shot on the next held note (editState 'notes') ---------------------
  /** @type {'low'|'high'|null} */
  let armed = null;
  let heldBefore = new Set();
  function renderArm() {
    const c = body && body.ctl;
    if (!c || !c.armLow) return;
    for (const [b, w, text] of [[c.armLow, 'low', 'Set lowest…'], [c.armHigh, 'high', 'Set highest…']]) {
      const on = armed === w;
      b.setAttribute('aria-pressed', String(on));
      b.classList.toggle('armed', on);
      setText(b, on ? 'Play a key…' : text);
      b.title = on ? 'Play the key on your keyboard now (Esc or a click cancels)'
        : `${text.slice(0, -1)} key: tap, then play it`;
    }
    setText(c.armHint, armed
      ? `Play the ${armed === 'low' ? 'lowest' : 'highest'} key ${role()} should play. Esc cancels.`
      : 'Tap Set, then play the key on your keyboard.');
  }
  function toggleArm(which) {
    if (armed === which) {
      disarm();
      return;
    }
    closeMenu(false);
    armed = which;
    heldBefore = new Set(ctx.held());
    renderArm();
  }
  function disarm() {
    if (!armed) return false;
    armed = null;
    renderArm();
    return true;
  }
  function onNotes(e) {
    const held = (e && e.detail && e.detail.held) || ctx.held();
    if (!armed) {
      heldBefore = new Set(held);
      return;
    }
    const fresh = [...held].filter((n) => !heldBefore.has(n));
    heldBefore = new Set(held);
    if (!fresh.length) return;
    const sl = curSlot();
    const which = armed;
    disarm();
    if (!sl) return;
    if (which === 'low') {
      const n = Math.min(...fresh);
      ctx.set(P('lowNote'), n);
      if (n > sl.highNote) ctx.set(P('highNote'), 127);
    } else {
      const n = Math.max(...fresh);
      ctx.set(P('highNote'), n);
      if (n < sl.lowNote) ctx.set(P('lowNote'), 0);
    }
  }

  // ---- sentence title ----------------------------------------------------------------------------------------------
  let titleKey = '';
  const controlFor = (key) => {
    const c = () => body && body.ctl;
    switch (key) {
      case 'instrument':
        return () => {
          openMenu({ focus: false });
          return menuEl;
        };
      case 'muted':
        return () => c()?.tile?.el;
      case 'range':
        return () => c()?.rangeBox;
      case 'octave':
        return () => c()?.octave?.el;
      case 'reverb':
        return () => c()?.space?.el;
      case 'sustain':
        return () => c()?.sustain?.el;
      default:
        return null;
    }
  };
  function renderTitle(force = false) {
    const s = ctx.song();
    const slot = slotOf(s);
    const meta = metaOf(slot);
    const sp = s ? matchPreset(SPACE_PRESETS, ctx.valueOf) : null;
    const parts = describeSlot(slot, meta, {
      role: role(), name: slot ? displayName(slot, meta) : undefined, spaceName: spaceNoun(s ? sp : null),
      isChanged: (f) => ctx.editState.isChanged(`${REL()}.${f}`),
    });
    let sub;
    if (!slot) sub = 'Pick a sound for this part of your rig';
    else if (!meta) {
      sub = `${slot.instrument.id} isn’t available on this computer · ${JUMP_HINT}`;
    }
    else {
      const credit = /\(([^)]+)\)\s*$/.exec(meta.name);
      const type = String(meta.ref?.id || '').startsWith('user:') ? 'your samples' : TYPE_WORDS[meta.ref?.type] || '';
      const shown = displayName(slot, meta);
      const what = `${type}${credit && shown !== meta.name ? ` (${credit[1]})` : ''}`;
      sub = `${[groupOf(meta), what].filter(Boolean).join(' · ')} · ${JUMP_HINT}`;
    }
    // UIA: the one-line note on a slot the web engine does not play
    if (silent()) sub = `${SILENT_SUB} · ${sub}`;
    const ic = (meta && GROUP_ICONS[meta.group]) || ROLE_ICONS[i] || 'piano';
    setText(chgLabel, slot ? 'Change instrument' : 'Add a sound');
    const key = JSON.stringify([parts, sub, ic, i]);
    if (!force && key === titleKey) return;
    titleKey = key;
    const hadFocus = menuOpen && menuEl.contains(document.activeElement) ? document.activeElement : null;
    ctx.setTitle(parts.map((p) => (p && p.key ? { ...p, control: controlFor(p.key) } : p)), {
      sub, icon: ic, actions: actions,
    });
    hadFocus?.focus({ preventScroll: true }); // re-appending the actions node blurs an open menu's item
  }

  // ---- changed dots + footer ----------------------------------------------------------------------------------------
  function refreshLoaded() {
    if (!body) return;
    const base = ctx.editState.baseline;
    for (const { chip, f } of body.chips) chip.setLoaded?.(getIn(base, `${REL()}.${f}`));
  }
  function renderFoot() {
    const c = body && body.ctl;
    if (!c || !c.chg) return;
    const n = ctx.editState.changeCount([REL()]);
    const edited = n === 0 && editedSince(ctx.song(), ctx.editState.baseline, [REL()], LEVEL_KEYS);
    setText(c.chg.querySelector('.ev2-slot-chgtext'), changeText(n, edited));
    c.chg.classList.toggle('none', n === 0);
  }

  // ---- focus (opts.focus: 'instrument' | 'range') ------------------------------------------------------------------
  let flashTimer = 0;
  function focusEl(target) {
    if (!(target instanceof Element)) return;
    const det = target.closest('details');
    if (det && !det.open) det.open = true;
    target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    const f = target.matches(FOCUSABLE) ? target : target.querySelector(FOCUSABLE);
    f?.focus({ preventScroll: true });
    for (const x of root.querySelectorAll('.ev2-flash')) x.classList.remove('ev2-flash');
    target.classList.add('ev2-flash');
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => target.classList.remove('ev2-flash'), 900);
  }
  function applyFocus(focus) {
    if (focus === 'instrument') openMenu({ focus: true });
    else if (focus === 'range') {
      if (body && body.ctl.rangeBox) focusEl(body.ctl.rangeBox);
      else openMenu({ focus: true }); // an empty slot has no range yet: offer the picker
    }
  }

  // ---- wiring ------------------------------------------------------------------------------------------------------
  // registered before any binder, so on a store batch this runs first and a rebuild replaces the binder before the
  // old one's (then empty) subscription runs
  ctx.subscribe((e) => {
    const slot = slotOf(e.song);
    if (slotKey(slot) !== (body && body.key)) build();
    else if (e.songChanged || e.full) refreshLoaded();
    renderEmptyUndo();
    renderTitle();
    renderFoot();
  });
  ctx.listen(ctx.editState, 'changes', () => {
    refreshLoaded();
    renderTitle();
    renderFoot();
  });
  ctx.listen(ctx.editState, 'instruments', () => {
    if (slotKey(curSlot()) !== (body && body.key)) build();
    renderTitle();
    if (menuOpen) buildMenu();
  });
  ctx.listen(ctx.editState, 'notes', onNotes);
  ctx.onLeaveSong(() => {
    // n2: the shell blurs the focused song field right after these hooks, in the same task
    leavingSong = true;
    queueMicrotask(() => {
      leavingSong = false;
    });
    closeMenu(false);
    cancelConfirm(false);
    disarm();
    // round3-edit M2: a step panel (and its fine-slider drag) must not survive into the next song
    for (const { chip } of body?.chips || []) chip.close?.();
  });
  ctx.onLeaveView?.(() => {
    closeMenu(false);
    for (const { chip } of body?.chips || []) chip.close?.();
  });
  ctx.onEscape(() => {
    if (cancelConfirm(true)) return true;
    if (clearMenuSearch()) return true; // MENU900: the first Esc empties the search box
    if (closeMenu(true)) return true;
    return disarm();
  });
  // an outside pointer closes the menu and disarms "Set lowest/highest" (the on-screen keyboard is not "outside":
  // playing a key there is how the one-shot is answered)
  ctx.listen(document, 'pointerdown', (e) => {
    const t = e.target;
    if (menuOpen && !actions.contains(t)) closeMenu(false);
    if (armed && !(t.closest && (t.closest('.ev2-slot-arm') || t.closest('.ev2-bottom') || t.closest('[data-note]')))) {
      disarm();
    }
  }, true);

  build();
  renderTitle(true);
  applyFocus(opts.focus);

  return {
    update(next = {}) {
      const ni = slotIndex(next);
      if (ni !== i) {
        closeMenu(false);
        cancelConfirm(false);
        disarm();
        i = ni;
        paintSlot();
        miniEq?.setSlot(ni);
        build();
      }
      renderTitle(true);
      renderFoot();
      applyFocus(next.focus);
    },
    destroy() {
      clearTimeout(flashTimer);
      closeMenu(false);
      cancelConfirm(false);
      destroyTone();
      miniEq?.destroy();
      body?.binder.destroy();
      body = null;
      root.remove();
    },
    /** Test hooks. */
    _debug: {
      slot: () => i,
      bodyKey: () => body && body.key,
      undo: () => undo,
      /** the Tone editor: mounted instance (or null) and how many were created / destroyed */
      tone: () => ({ inst: toneEq, mounted: !!toneEq, ...toneStats }),
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
/** @param {{slot?:number}} o @returns {number} 0..MAX_SLOTS-1 (UIA) */
function slotIndex(o) {
  const n = Math.round(Number(o && o.slot));
  return Number.isInteger(n) && n >= 0 && n < MAX_SLOTS ? n : 0;
}
/** UIA: the title's note on a slot the web engine does not play. */
const SILENT_SUB = 'Silent here: it plays on the 2.0 engine';
const formatAmount = (v) => (Number(v) > 0.0005 ? `${Math.round(Number(v) * 100)}%` : 'off');
const formatOctave = (v) => (v > 0 ? `+${v}` : v < 0 ? `${MINUS}${-v}` : 'normal');
const AMOUNT_FALLBACK = [1, 0.75, 0.5, 0.25, 0].map((v) => ({ value: v, label: v ? `${v * 100}%` : 'Off' }));
const OCTAVE_FALLBACK = [2, 1, 0, -1, -2].map((v) => ({ value: v, label: v === 0 ? 'Normal' : `${signed(v)} oct` }));
const SUSTAIN_FALLBACK = [{ value: true, label: 'Sustain' }, { value: false, label: 'Sustain off' }];

/** ctx.C.onTile, or a toggle stand-in when the fallback component set lacks it (CONTRACT.md §3.2). */
function makeTile(C, o) {
  if (typeof C.onTile === 'function') return C.onTile(o);
  const t = C.toggle({ label: o.label, value: true, onChange: o.onToggle });
  t.el.classList.add('ev2-slot-tile-fb');
  return t;
}
/** ctx.C.stepChip, or a cycling button stand-in (fallback components). */
function makeChip(C, o) {
  if (typeof C.stepChip === 'function') return C.stepChip(o);
  let value = o.value;
  const b = h('button.ev2-btn.sm.ev2-slot-chip-fb', { type: 'button' });
  const render = () => setText(b, `${o.label} ${o.format ? o.format(value) : value}`);
  b.addEventListener('click', () => {
    const k = o.steps.findIndex((s) => s.value === value);
    value = o.steps[(k + 1) % o.steps.length].value;
    render();
    o.onChange && o.onChange(value);
  });
  render();
  return {
    el: b,
    set(v) {
      value = v;
      render();
    },
    setLoaded() {},
    setHint() {},
    destroy() {
      b.remove();
    },
  };
}
