// UI v6 Edit › one instrument (U5a; native DECISIONS D15, D18; mockup native/docs/design/mockups/edit.html tabs
// "Instrument · Sound / Tone EQ / Range / iPad portrait", "Change instrument").
//
// Layout: the plain-English sentence (tappable words) + "Change instrument ▾" over three columns: the category list
// (Sound · Tone EQ · Range · Touch · Sustain · Space & Echo · Advanced; each row shows its current state under the
// name and a dot when it changed since the song began), the chosen category in the middle, and the v6 Perform strip
// on the right (views/v6/strip.js, the very same component: D15). At iPad portrait the list is a row of tabs and the
// strip is hidden (CSS).
//
// Every control writes what today's Edit slot panel (views/edit/panels/slot.js) writes, through the panel ctx
// (ctx.set → store.set) and the same lib.js widgets: no new store paths, no engine calls (reads only). The pieces of
// slot.js that are closures there (the picker, the note fields, "Set lowest / highest", the Sustain row, the shelf
// sliders) are re-built here on the same rules; slot.js stays as it is (today's Edit, flag off).
import {
  h, setText, getIn, relOf, hasParam, signed, pct, semitones, formatInstrumentParam, createBinder, wordSlider,
  sentence, spaceNoun,
} from '../../edit/lib.js';
import { PARAMS, defaultSlot, describe, formatValue } from '../../../shared/params.js';
import { noteName, keyName } from '../../../shared/music.js';
import { SPACE_PRESETS, ECHO_PRESETS, matchPreset } from '../../../shared/fx-presets.js';
import {
  smartSlidersFor, slotPath, wordFor, formatSmart, describeSlot, sendWords,
} from '../../../shared/smart-controls.js';
import { readEq, shelfWrites, eqSummary as mathSummary } from '../../../shared/eq-math.js';
import { PEDAL_HOLD_TRACK } from '../../../shared/learn.js';
import { hasChange, sameValue } from '../../../shared/song-diff.js';
import { touchWord } from '../../../shared/touch-curve.js';
import { PORTRAIT_MQ } from '../portrait.js'; // iPad portrait: the category list is a row of tabs
import { parseKey, followSlot, UNDO_MS } from '../../edit/slot-lib.js';
import { rangeKeyboard, rangeText } from '../keyboard.js';
import { createStrip } from '../strip.js';
import { slotColor, scrollCue } from '../lib.js';
import { openChooser } from './chooser.js';
import { auPanel, pickedRef } from '../audio-unit.js'; // AUHOST (D90)
import { isAu, auEntry } from '../../../shared/audio-units.js';
import { toggleFavorite, favoritesRefused } from '../../components/instrument-catalog.js'; // MENU900
import { sameWithDefaults } from './catpanel.js';
import { browserEngine } from '../drone-sound.js';
import { choice } from './choice.js'; // UI-26: ≤ 5 options = segmented buttons
import { layerInput, layerFixed } from '../../edit/layer-input.js'; // KBD (D42) Played from; TOUCH2 Fixed value
import { stepGrid } from './step-grid.js'; // SEQ (D106)
import { STEP_COUNTS, STEP_STARTS, parseSteps, formatSteps, resizeSteps, stepsUsed, startOf } from '../../../shared/step-pattern.js';
import { outputPick, pairLabel } from '../../edit/output-pick.js'; // OUT (D42)
import { oneKnob } from '../one-knob.js'; // KNOB (D109)
import { buildSoundFx, playsSoundFx, soundFxSummary } from './sound-fx.js'; // SOUNDFX (D105)
import { midiOutPick, midiOutWord } from '../../edit/midi-out-pick.js'; // MIDIOUT (D103)

/**
 * The category list (D18). `dot` = the slot-relative fields compared with the Revert snapshot for the row's dot (U5b,
 * orchestrator: "changed since the song began" over all of the category's paths, so Sound, Tone EQ, Touch and
 * Advanced dot too; UI6-U5a O1). Sound and Advanced split the instrument's own params (instCatChanged); the level
 * and ON tile are the strip's live moves and belong to no category.
 */
export const CATEGORIES = Object.freeze([
  { id: 'sound', label: 'Sound', blurb: 'how this instrument itself sounds', dot: ['instrument'] },
  { id: 'eq', label: 'Tone EQ', blurb: 'drag a point, or double-tap the curve to add one', dot: ['eq'] },
  { id: 'range', label: 'Range', blurb: 'which keys play it · drag the ends of the colour, or set by playing',
    dot: ['lowNote', 'highNote', 'octave', 'keyboard', 'channel'] },  // KBD (D42): + Played from (native only)
  { id: 'touch', label: 'Touch', blurb: 'how it answers your playing', dot: ['velocityCurve', 'touch',
    'fixedVelocity'] }, // TOUCH2 (D48): + a Fixed layer's own value
  { id: 'sustain', label: 'Sustain', blurb: 'what the sustain pedal does to it', dot: ['sustain', 'release',
    'pedalHold'] },
  { id: 'sends', label: 'Room & Echo', blurb: 'how much of it goes into the shared effects', dot: ['sends'] },
  { id: 'fx', label: 'Effects', blurb: 'only this sound goes through them', // SOUNDFX (D105): hidden without a core that
    dot: PARAMS.filter((e) => e.path.startsWith('slots.<i>.fx')).map((e) => e.path.slice(10)) }, // plays them (hasCat)
  { id: 'notes', label: 'Chord & Arp', blurb: 'one key plays a chord; held keys play in turn', // ARP (D76)
    dot: ['chord', 'chordBass', 'arp', 'arpRate', 'arpOctaves', 'arpLength', 'arpFeel', 'steps', 'arpSwing'] }, // SEQ (D106)
  { id: 'adv', label: 'Advanced', blurb: 'pan, width, fade in, transpose, voices and its own settings',
    dot: ['pan', 'width', 'attack', 'transpose', 'mono', 'keyNote', 'bendEnabled', 'output',
      'midiOut'] }, // ATTACK (D72): + Fade in
]);
export const CATEGORY_IDS = Object.freeze(CATEGORIES.map((c) => c.id));

/**
 * UI-9 (DESIGN-E): each instrument's Touch says how it relates to your keyboard's touch (Settings › Keyboards & MIDI,
 * this device's), so it is clear which wins. The stored values and what they do are unchanged (PARAMS
 * slots.<i>.velocityCurve; engine curveVelocity): 'normal' plays the keyboard's touch as it comes (its Dynamics curve,
 * else the device's Light / Normal / Heavy); 'soft' / 'hard' put this sound's lighter / heavier curve on top (they
 * were "Light" / "Heavy", the device's words, so the two scopes read alike); 'fixed' is one volume; 'custom' ("Own")
 * is this sound's own curve: shown as a fifth button only while a sound has one, else reached by "Custom curve…".
 */
export const TOUCH_WORDS = Object.freeze({
  normal: 'Follow keyboard', soft: 'Softer', hard: 'Harder', fixed: 'Fixed', custom: 'Custom',
});
const TOUCH_HINTS = {
  normal: 'Follow keyboard: this sound plays your keyboard’s touch as it is.',
  soft: 'Softer: soft playing still sounds full on this sound.',
  hard: 'Harder: you have to dig in for full volume on this sound.',
  fixed: 'Fixed: every note of this sound plays at the same volume.',
  custom: 'Custom: this sound’s own curve, set below.',
};
/** The device-level words (Settings / Quick: settings.velocitySens), for "Your keyboard: Normal". */
const DEVICE_TOUCH = Object.freeze({ soft: 'Light', normal: 'Normal', hard: 'Heavy', fixed: 'Fixed' });
const velOpts = (custom) => ['normal', 'soft', 'hard', 'fixed', ...(custom ? ['custom'] : [])]
  .map((v) => ({ value: v, label: TOUCH_WORDS[v], title: TOUCH_HINTS[v] }));
// UI-26: segmented now, so the words are short; the full sense is each button's title
const MONO_OPTS = [
  { value: 'off', label: 'Chords', title: 'Every note you hold plays' },
  { value: 'lowest', label: 'Lowest note', title: 'Single note: only the lowest note you hold plays' },
  { value: 'highest', label: 'Highest note', title: 'Single note: only the highest note you hold plays' },
];
/** SEQ (D106): Voices' fourth choice (slots.<i>.keyNote, with mono 'lowest' for a Rig that doesn't know it). */
const KEY_NOTE_OPT = { value: 'key', label: 'Key note',
  title: 'Only the song’s key note plays, and holds under every chord' };
/** SEQ (D106): what a step plays, and how long. */
const STEP_PLAY_OPTS = [
  { value: '.', label: 'Rest' }, { value: '1', label: 'Low', title: 'The lowest note you hold' },
  { value: '2', label: '2nd', title: 'The second note from below' },
  { value: '3', label: '3rd', title: 'The third note from below' },
  { value: 'h', label: 'High', title: 'The highest note you hold' }, { value: 'a', label: 'All', title: 'The whole chord' },
  { value: 'o', label: 'Octave', title: 'The lowest note, an octave up' },
  { value: '-', label: 'Hold', title: 'The note before goes on' },
];
const STEP_LENGTHS = [{ value: 3, label: 'Short' }, { value: 6, label: 'Medium' }, { value: 8, label: 'Long' },
  { value: 10, label: 'Joined' }];
// ARP (D76): the note effects, in the PARAMS enums' values
const CHORD_OPTS = [
  { value: 'off', label: 'Off', title: 'A key plays its own note' },
  { value: 'triad', label: 'Simple', title: 'The plain three-note chord' },
  { value: 'sus2', label: 'Sus2', title: 'Open and floating: the second in place of the third' },
  { value: 'add9', label: 'Add9', title: 'The chord with a ninth on top' },
  { value: 'open', label: 'Wide', title: 'The plain chord, spread out' },
];
const ARP_OPTS = [
  { value: 'up', label: 'Up' }, { value: 'down', label: 'Down' },
  { value: 'updown', label: 'Up & down' }, { value: 'played', label: 'As played', title: 'In the order you pressed them' },
  { value: 'random', label: 'Random' },
  { value: 'piano', label: 'Piano', title: 'As a pianist plays a held chord: a rolled bass, a few notes above, room' },
];
const RATE_OPTS = [
  { value: '1/4', label: '1/4' }, { value: '1/8d', label: '1/8 dotted' }, { value: '1/8', label: '1/8' },
  { value: '1/8t', label: '1/8 triplet' }, { value: '1/16', label: '1/16' },
];
const ARP_OCTAVES = [1, 2, 3].map((v) => ({ value: v, label: String(v) }));
/** ARP (D76): the core's tempo for a song without one (model/notefx.h kNoTempo). */
const ARP_NO_TEMPO = 90;
const OCTAVE_TEXT = { 1: 'an octave up', 2: 'two octaves up', '-1': 'an octave down', '-2': 'two octaves down' };
const FOCUSABLE = 'input:not([disabled]), select:not([disabled]), textarea, button:not([disabled]), [tabindex]';
const refKey = (ref) => (ref ? `${ref.type}:${ref.id}` : '');
const capital = (s) => String(s)[0].toUpperCase() + String(s).slice(1);
/** "Flat" / "Shaped · 3 bands" (slot.js eqSummary: "Custom" is not an Edit word). */
const eqSummary = (eq) => mathSummary(eq).replace(/^Custom\b/, 'Shaped');
/** "0.8 s" / "12 s" / "40 ms" (slot.js secs). */
const secs = (v) => {
  if (v < 0.1) return `${Math.round(v * 1000)} ms`;
  return v < 10 ? `${(Math.round(v * 10) / 10).toFixed(1)} s` : `${Math.round(v)} s`;
};
/** ATTACK (D72): a Fade in shorter than this is Off (the slider's first few steps). */
const FADE_LEAST = 0.01;
const HOLD_TOP = PEDAL_HOLD_TRACK.top;
const HOLD_NATURAL = PEDAL_HOLD_TRACK.natural;
/** Per-mount id prefix for the category tabs / pane (aria-controls / aria-labelledby). */
let mountSeq = 0;

/**
 * dB of the EQ's highest high shelf / lowest low shelf (slot.js shelfDb; 0 when off or absent, round3-edit m1).
 * @param {object} eq @param {'high'|'low'} which @returns {number}
 */
export function shelfDb(eq, which) {
  const type = which === 'high' ? 'highshelf' : 'lowshelf';
  const list = readEq(eq).bands.filter((b) => b.type === type);
  const b = which === 'high' ? list[list.length - 1] : list[0];
  return b && b.on !== false ? b.db : 0;
}

/**
 * The value a smart-slider spec reads from a slot (what slot.js's binder reads).
 * @param {object} spec smartSlidersFor() spec @param {object} slot @returns {number}
 */
function specValue(spec, slot) {
  if (spec.shelf) return shelfDb(slot.eq, spec.shelf);
  const rel = spec.path.replace('slots.<i>.', '');
  const v = getIn(slot, rel);
  return v === undefined ? spec.default : v;
}

/**
 * The categories whose dot is on: what differs between the slot and the same place in the Revert snapshot (U5b; the
 * shell's ctx.getBaseline). Sound = the instrument and its smart sliders' values (shelves read through readEq);
 * Tone EQ = the EQ (readEq, so an absent EQ and a flat one match); Advanced = pan … pitch bend and the instrument's
 * own params the smart sliders do not show. Positional, like today's dots and V6_DIFF_WATCH. An empty place, then or
 * now: only Sound (the instrument came or went).
 * @param {object|null} slot
 * @param {object|null} base  the same place in the baseline
 * @param {object|null} meta  listInstruments() entry of the slot's instrument
 * @param {number} i
 * @returns {Set<string>} category ids
 */
export function instCatChanges(slot, base, meta, i) {
  const out = new Set();
  if (!slot && !base) return out;
  if (!slot || !base) {
    out.add('sound');
    return out;
  }
  // skeptic UI6-U5b F3: key by key with PARAMS defaults (an optional touch object reset to {shape: 1} is no change)
  const differs = (f) => !sameWithDefaults(getIn(slot, f), getIn(base, f), `slots.${i}.${f}`);
  const sameInst = refKey(slot.instrument) === refKey(base.instrument);
  const specs = smartSlidersFor(meta);
  if (!sameInst || specs.some((sp) => !sameValue(specValue(sp, slot), specValue(sp, base)))) out.add('sound');
  if (!sameValue(readEq(slot.eq), readEq(base.eq))) out.add('eq');
  for (const c of CATEGORIES) {
    if (c.id !== 'sound' && c.id !== 'eq' && c.dot.some(differs)) out.add(c.id);
  }
  if (!out.has('adv') && sameInst) {
    // the instrument's own params outside Sound (a changed instrument resets them: that is Sound's dot)
    const mapped = new Set(specs.filter((sp) => sp.key).map((sp) => sp.key));
    const def = new Map((meta && Array.isArray(meta.params) ? meta.params : []).filter((p) => p && p.key)
      .map((p) => [p.key, p.default]));
    const keys = new Set([...Object.keys(slot.params || {}), ...Object.keys(base.params || {})]);
    for (const k of keys) {
      if (mapped.has(k)) continue;
      const a = slot.params?.[k] ?? def.get(k);
      const b = base.params?.[k] ?? def.get(k);
      if (!sameValue(a, b)) {
        out.add('adv');
        break;
      }
    }
  }
  return out;
}

/**
 * The instrument's own release in seconds (slot.js ownRelease): its `release` param (a sampler's is τ × 6.9).
 * @returns {number|null}
 */
function ownRelease(slot, meta) {
  const p = meta && Array.isArray(meta.params) ? meta.params.find((x) => x && x.key === 'release') : null;
  if (!p) return null;
  const v = Number(slot?.params?.release ?? p.default);
  if (!(v > 0)) return null;
  return slot.instrument.type === 'sampler' ? Math.min(5, v) * 6.9 : v;
}

/**
 * One category row's current state, in words (the small line under its name).
 * @param {string} cat category id
 * @param {object} slot
 * @param {object|null} meta listInstruments() entry
 * @param {number} i slot index
 * @returns {string}
 */
export function categorySummary(cat, slot, meta, i) {
  if (!slot) return '';
  switch (cat) {
    case 'sound':
      return smartSlidersFor(meta).map((sp) => wordFor(sp.role, specValue(sp, slot), sp) || formatSmart(sp,
        specValue(sp, slot))).join(' · ');
    case 'eq':
      return hasParam(`slots.${i}.eq.b1.db`) ? eqSummary(slot.eq) : 'Low · High';
    case 'range': {
      const oct = Math.round(Number(slot.octave) || 0);
      return `${rangeText(slot.lowNote, slot.highNote)}${oct ? ` · ${OCTAVE_TEXT[oct] || `${signed(oct)} oct`}` : ''}`;
    }
    case 'touch': {
      const label = TOUCH_WORDS[slot.velocityCurve || 'normal'] || TOUCH_WORDS.normal; // UI-9
      // TOUCH2 (D48): a Fixed layer's own value
      return slot.velocityCurve === 'fixed' && Number.isInteger(slot.fixedVelocity) ? `${label} · ${slot.fixedVelocity}`
        : label;
    }
    case 'sustain': {
      const pedal = slot.sustain === false ? 'pedal ignored' : 'pedal holds';
      const rel = Number.isFinite(slot.release) ? secs(slot.release) : 'own release';
      return `${pedal} · ${rel}`;
    }
    case 'sends': {
      const s = slot.sends || {};
      const ch = Number(s.chorus) || 0;
      const chorus = ch > 0.0005 ? ` · chorus ${pct(ch)}` : '';
      return `${pct(Number(s.reverb) || 0)} · ${pct(Number(s.delay) || 0)}${chorus}`;
    }
    case 'fx': return soundFxSummary(slot); // SOUNDFX (D105)
    case 'notes': { // ARP (D76)
      const on = (opts, v) => opts.find((o) => o.value === v)?.label;
      const parts = [];
      if (slot.chord) parts.push(`Chord ${on(CHORD_OPTS, slot.chord)}`);
      if (slot.arp === 'steps') parts.push(`Steps ${slot.arpRate || '1/8'}`); // SEQ (D106)
      else if (slot.arp) parts.push(`Arp ${on(ARP_OPTS, slot.arp)} ${slot.arpRate || '1/8'}`);
      return parts.join(' · ') || 'Off';
    }
    case 'adv': {
      const parts = [];
      const pan = Number(slot.pan) || 0;
      if (Math.abs(pan) >= 0.005) parts.push(`Pan ${formatValue(`slots.${i}.pan`, pan)}`);
      if (hasParam(`slots.${i}.width`)) {
        const w = typeof slot.width === 'number' ? slot.width : describe(`slots.${i}.width`).default;
        parts.push(`Width ${w < 0.005 ? 'Mono' : pct(w)}`);
      }
      if (slot.instrument.type === 'sampler' && Number(slot.attack) > 0) parts.push(`Fade in ${secs(slot.attack)}`);
      parts.push(`Transpose ${signed(Math.round(Number(slot.transpose) || 0))}`);
      if (slot.keyNote) parts.push('Key note'); // SEQ (D106)
      if (slot.output > 1) parts.push(pairLabel(slot.output)); // OUT (D42)
      if (slot.midiOut) parts.push(midiOutWord(slot.midiOut)); // MIDIOUT (D103)
      return parts.join(' · ');
    }
    default:
      return '';
  }
}

/**
 * Sentence parts for v6 (D15: no role word): "Grand Piano plays on every key, a little into the Hall, sustain on".
 * describeSlot()'s parts with the role dropped and the instrument's name moved to the front.
 * @returns {Array<string|object>}
 */
export function v6SentenceParts(slot, meta, o) {
  if (!slot) {
    return [{ text: 'Nothing plays here yet.', key: null }, ' ', { text: 'Choose a sound', key: 'instrument' }];
  }
  const parts = describeSlot(slot, meta, { ...o, role: '' }).slice(1);
  const k = parts.findIndex((p) => p && typeof p === 'object' && p.key === 'instrument');
  if (k < 0) return parts;
  const before = parts.slice(0, k).map((p, n) => (n === k - 1 && typeof p === 'string' ? p.replace(/\s+$/, '') : p));
  return [{ ...parts[k], name: true }, ...before, ...parts.slice(k + 1), '.'];
}

/**
 * Mount the v6 instrument panel.
 * @param {HTMLElement} host
 * @param {object} ctx      the panel ctx (views/edit/CONTRACT.md §3, from core.js createEditCore)
 * @param {{slot:number, focus?:string}} opts
 * @param {{prefs:{cat:string, setCat(id:string):void}, changes:() => Set<string>, stripV:object,
 *          live?:(song:object) => object, dialogHost?:HTMLElement}} env
 *   changes: the v6 changed set (song-relative paths, V6_DIFF_WATCH); stripV: the view context strip.js expects;
 *   dialogHost: where the instrument chooser opens (the Edit view's body, above the bottom row; U5b)
 * @returns {{update(opts:object):void, destroy():void, _debug:object}}
 */
export function mountInstrument(host, ctx, opts, env) {
  const C = ctx.C || {};
  let i = Math.max(0, Math.round(Number(opts.slot) || 0));
  const P = (k) => `slots.${i}.${k}`;
  const REL = () => `patch.slots.${i}`;
  const slotOf = (s) => (s && s.patch && Array.isArray(s.patch.slots) ? s.patch.slots[i] || null : null);
  const curSlot = () => slotOf(ctx.song());
  const metaOf = (slot) => (!slot ? null : isAu(slot.instrument) ? auEntry(slot.instrument) // AUHOST (D90)
    : ctx.findInstrument(slot.instrument));
  const displayName = (slot, meta) => {
    if (!slot) return 'Empty';
    if (!meta) return `${slot.instrument.id} (not available)`;
    return typeof C.stageName === 'function' ? C.stageName(meta.name, slot.instrument) : meta.name;
  };
  const silent = () => i >= (typeof ctx.controller?.engineSlots === 'function' ? ctx.controller.engineSlots() : 16);
  const slotKey = (slot) => (slot ? `${refKey(slot.instrument)}:${metaOf(slot) ? 1 : 0}` : 'empty');
  const isChangedRel = (f) => hasChange(env.changes(), `${REL()}.${f}`);

  // ---------------------------------------------------------------- frame
  const bar = h('span.v6e-ibar', { 'aria-hidden': 'true' });
  const sentHost = h('div.v6e-sent', { 'data-testid': 'v6e-sentence' });
  // U5b: Change instrument ▾ opens the chooser dialog (chooser.js; mockup "Change instrument"), which replaces
  // U5a's grouped menu: the same write and 8 s Undo (pickInstrument), Remove this sound… in its footer
  const chgBtn = h('button.btn.v6e-chg', {
    type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'data-testid': 'v6e-change',
  }, h('span', { text: 'Change instrument' }), ' ▾');
  // KNOB (D109): beside its name, on every page of Edit; the pages go on showing what is saved
  const knob = oneKnob({ host: env.stripV.host, color: () => slotColor(i), testid: 'v6e-knob', write: (x) => ctx.set(P('knob'), x) });
  const actions = h('div.v6e-iact', {}, knob.el, chgBtn);
  const confirmEl = h('div.v6e-confirm', { role: 'alertdialog', hidden: true, 'aria-label': 'Remove this sound' });
  const head = h('div.v6e-ihead', {}, bar, sentHost, actions);
  // skeptic UI6-U5a F1: a real tablist / tabpanel pair. The list is vertical (↑ / ↓) except at iPad portrait, where
  // it is a row of tabs (← / →): aria-orientation says which (renderNav); each tab controls the pane, and the pane is
  // labelled by the chosen tab (the ids are per mount: two panels never share them)
  const uid = `v6e-${(mountSeq += 1)}`;
  const portraitMq = typeof matchMedia === 'function' ? matchMedia(PORTRAIT_MQ) : null;
  const contId = `${uid}-pane`;
  const nav = h('nav.v6e-cnav', {
    role: 'tablist', 'aria-label': 'What to edit', 'aria-orientation': 'vertical', 'data-testid': 'v6e-cnav',
  });
  const navRecs = new Map();
  for (const c of CATEGORIES) {
    const dot = h('span.v6e-cd', { title: 'Changed since the song began', hidden: true });
    const sum = h('small.v6e-cn-sum');
    const b = h('button.v6e-cn', {
      type: 'button', role: 'tab', id: `${uid}-cat-${c.id}`, 'aria-controls': contId, 'aria-selected': 'false',
      tabindex: '-1', dataset: { cat: c.id }, 'data-testid': `v6e-cat-${c.id}`,
    }, h('b', {}, h('span', { text: c.label }), dot), sum);
    b.addEventListener('click', () => choose(c.id, { persist: true }));
    nav.append(b);
    navRecs.set(c.id, { el: b, dot, sum });
  }
  nav.addEventListener('keydown', (e) => {
    const ids = CATEGORY_IDS.filter(hasCat);
    const k = ids.indexOf(e.target?.dataset?.cat);
    if (k < 0) return;
    const portrait = navIsRow();
    const next = portrait ? 'ArrowRight' : 'ArrowDown';
    const prev = portrait ? 'ArrowLeft' : 'ArrowUp';
    let n = -1;
    if (e.key === next) n = (k + 1) % ids.length;
    else if (e.key === prev) n = (k - 1 + ids.length) % ids.length;
    else if (e.key === 'Home') n = 0;
    else if (e.key === 'End') n = ids.length - 1;
    if (n < 0) return;
    e.preventDefault();
    e.stopPropagation(); // ←/→ are Prev / Next song and ↑/↓ the mod wheel elsewhere
    choose(ids[n], { persist: true });
    navRecs.get(ids[n]).el.focus();
  });
  const paneTitle = h('h4.v6e-h4');
  const paneHost = h('div.v6e-pane');
  const cont = h('section.v6e-ccont', { role: 'tabpanel', id: contId, 'data-testid': 'v6e-ccont' }, paneTitle,
    paneHost);
  const stageCol = h('section.v6e-stage', { 'data-testid': 'v6e-stage' }, h('h4.v6e-h4', { text: 'On stage' }));
  const cols = h('div.v6e-ncols', {}, nav, cont, stageCol);
  const cue = scrollCue(cont, ctx.listen); // UI-18: a fade where the pane goes on below
  const root = h('div.v6e-inst', { 'data-testid': 'v6e-inst' }, head, confirmEl, cols);
  host.replaceChildren(root);

  // ---------------------------------------------------------------- the strip (D15: the same component as Perform)
  // The strip exists only while Edit shows: Perform's strips are the same component with the same test ids and
  // classes, and a second, hidden strip of slot i would double them (and run its meter) behind the stage.
  let strip = null;
  const editShown = () => ctx.store.get()?.settings?.view === 'edit';
  function makeStrip() {
    strip?.destroy();
    strip = null;
    if (!editShown()) return;
    strip = createStrip(env.stripV, i);
    // R2: the name is a button (D24.3) that opens Range here (stripV.pickRange). Edit never picks a bar, so it is a
    // plain action: no pressed state, and a title that says what it does in Edit
    const who = strip.el.querySelector('.v6-who');
    if (who) {
      who.removeAttribute('aria-pressed');
      who.title = 'Change which keys play this instrument (Range)';
    }
    stageCol.append(strip.el);
  }
  function dropStrip() {
    strip?.destroy();
    strip = null;
  }
  function renderStrip() {
    if (!editShown()) {
      dropStrip();
      return;
    }
    if (!strip) makeStrip();
    const s = ctx.song();
    const slot = slotOf(env.live ? env.live(s) : s);
    const meta = metaOf(slot);
    const base = ctx.editState.baseline;
    strip.render({
      slot, base: base ? base.patch?.slots?.[i] || null : null, changed: env.changes(),
      name: displayName(slot, meta), title: meta ? meta.name : '', meta, silent: !!slot && silent(),
      n: s ? s.patch.slots.length : 0, locked: !!ctx.store.get().settings.performLock, wheel: null,
    });
  }

  if (ctx.controller) ctx.listen(ctx.controller, 'scene-move', renderStrip); // SNAPTIME: a snapshot coming in

  // ---------------------------------------------------------------- category state
  /** SOUNDFX (D105): Effects is there only where something plays them. */
  const hasCat = (id) => id !== 'fx' || playsSoundFx(ctx.engine);
  let cat = CATEGORY_IDS.includes(env.prefs.cat) && hasCat(env.prefs.cat) ? env.prefs.cat : 'sound';
  /** The mounted pane: its binder, cleanup list and the controls a token / focus reaches. */
  let pane = null;
  let paneKey = '';
  function choose(id, { persist = false } = {}) {
    if (!CATEGORY_IDS.includes(id) || !hasCat(id)) return;
    if (persist) env.prefs.setCat(id);
    if (id === cat && pane) return;
    cat = id;
    buildPane();
    renderNav();
    revealCat();
  }

  function destroyPane() {
    if (!pane) return;
    disarm();
    for (const fn of pane.offs.splice(0).reverse()) {
      try {
        fn();
      } catch (err) {
        console.warn('[v6 edit] pane cleanup failed', err);
      }
    }
    try {
      pane.binder.destroy();
    } catch (err) {
      console.warn('[v6 edit] pane binder destroy failed', err);
    }
    pane = null;
  }

  function buildPane() {
    destroyPane();
    const slot = curSlot();
    const meta = metaOf(slot);
    const binder = createBinder(ctx);
    pane = { binder, offs: [], ctl: {}, cat };
    paneKey = `${cat}|${slotKey(slot)}|${i}`;
    const c = CATEGORIES.find((x) => x.id === cat);
    paneTitle.replaceChildren(c.label, h('small', { text: c.blurb }));
    cont.dataset.cat = cat;
    cont.setAttribute('aria-labelledby', navRecs.get(cat).el.id);
    if (!slot) {
      paneTitle.replaceChildren('Empty');
      paneHost.replaceChildren(buildEmpty());
      return;
    }
    let body;
    switch (cat) {
      case 'sound': body = buildSound(binder, slot, meta); break;
      case 'eq': body = buildEq(binder); break;
      case 'range': body = buildRange(binder, slot); break;
      case 'touch': body = buildTouch(binder); break;
      case 'sustain': body = buildSustain(binder, slot, meta); break;
      case 'sends': body = buildSends(binder); break;
      case 'fx': body = buildSoundFx({ binder, C, ctx, i, slotOf, meta }); break; // SOUNDFX (D105)
      case 'notes': body = buildNotes(binder); break;
      default: body = buildAdvanced(binder, slot, meta);
    }
    paneHost.replaceChildren(body);
    paneHost.dataset.cat = cat;
    cue();
  }

  function buildEmpty() {
    const choose1 = h('button.btn.v6e-choose', { type: 'button', 'data-testid': 'v6e-choose' }, 'Choose a sound ▾');
    choose1.addEventListener('click', () => openMenu({ focus: true }));
    const undoLine = h('p.v6e-undo', { hidden: true });
    pane.ctl.undoLine = undoLine;
    queueMicrotask(renderEmptyUndo);
    return h('div.v6e-empty', { dataset: { empty: '1' } },
      h('p.v6e-empty-q', { text: 'Nothing plays here yet.' }),
      h('p.v6e-hint', {
        text: 'Pick an instrument and it takes this place in your rig, with the usual settings for it.',
      }),
      choose1, undoLine);
  }

  // ---- Sound: the three smart sliders (slot.js THE SOUND ITSELF) ----
  function buildSound(binder, slot, meta) {
    const specs = smartSlidersFor(meta);
    const rel = REL();
    const box = h('div.v6e-sound');
    if (isAu(slot.instrument)) { // AUHOST (D90)
      const unit = auPanel({ controller: ctx.controller, place: () => i, slot: curSlot, openSettings: ctx.openSettings });
      box.append(unit.el);
      pane.offs.push(unit.destroy);
    }
    pane.ctl.smart = specs.map((spec) => {
      const addr = slotPath(spec, i);
      const how = spec.shelf ? {
        read: (s) => {
          const sl = slotOf(s);
          return sl ? shelfDb(sl.eq, spec.shelf) : undefined;
        },
        write: (v) => writeShelf(spec.shelf, v),
        rels: [`${rel}.eq`],
      } : {
        read: spec.key ? (s) => {
          const sl = slotOf(s);
          if (!sl) return undefined;
          const v = sl.params ? sl.params[spec.key] : undefined;
          return v === undefined ? spec.default : v;
        } : undefined,
      };
      const ctl = binder.ctl(addr, (onChange) => wordSlider({
        label: spec.label, min: spec.min, max: spec.max, curve: spec.curve, default: spec.default,
        bipolar: spec.bipolar, ends: spec.ends, word: (v) => wordFor(spec.role, v, spec),
        format: (v) => formatSmart(spec, v), onChange,
      }), how);
      ctl.el.dataset.smart = spec.role;
      if (spec.shelf) ctl.el.dataset.noLearn = '1';
      box.append(ctl.el);
      return ctl;
    });
    const toEq = h('button.btn.ghost.v6e-link', { type: 'button', text: 'More tone shaping: Tone EQ ▸' });
    toEq.addEventListener('click', () => choose('eq', { persist: true }));
    box.append(h('div.v6e-row', {}, toEq));
    return box;
  }
  function writeShelf(which, db) {
    const sl = curSlot();
    if (!sl) return;
    for (const [k, v] of shelfWrites(sl.eq, which, db)) ctx.set(P(`eq.${k}`), v);
  }

  // ---- Tone EQ: today's eqKeyboard, mounted only while this category shows (destroyed on leave) ----
  const toneStats = { created: 0, destroyed: 0 };
  let toneEq = null;
  function buildEq(binder) {
    const box = h('div.v6e-eq');
    if (!hasParam(P('eq.b1.db'))) {
      box.append(h('p.v6e-hint', { text: 'This build has no keyboard EQ.' }));
      return box;
    }
    const sum = h('span.v6e-eqsum');
    binder.fn([`${REL()}.eq`], (s) => setText(sum, eqSummary(slotOf(s)?.eq)));
    const toneHost = h('div.v6e-tonehost');
    box.append(h('p.v6e-hint', {}, sum, ' · Brightness and Warmth (Sound) move the high and low shelves.'), toneHost);
    if (typeof C.eqKeyboard !== 'function') {
      toneHost.append(h('p.v6e-hint', { text: 'The tone editor needs the full app.' }));
      return box;
    }
    try {
      toneEq = C.eqKeyboard({
        store: ctx.store, engine: silent() ? null : ctx.engine, controller: ctx.controller, slotIndex: i,
        toast: (msg) => ctx.toast(msg, 'info'), compactBelowHeight: 1000,
      });
      toneStats.created += 1;
      toneHost.append(toneEq.el);
    } catch (err) {
      console.warn('[v6 edit] tone editor failed to mount', err);
      toneEq = null;
    }
    pane.offs.push(() => {
      const e = toneEq;
      toneEq = null;
      if (!e) return;
      try {
        e.destroy();
      } catch (err) {
        console.warn('[v6 edit] tone editor destroy failed', err);
      }
      toneStats.destroyed += 1;
    });
    return box;
  }

  // ---- Range: U2's rangeKeyboard 'range' size + note boxes + Whole keyboard + Set by playing + Octave ----
  function buildRange(binder, slot) {
    // D24.2: the bar writes live while dragged ('live', then 'end'; ←/→ 'key'). Every write names the song it is for
    // (as the v6 Perform's setRange): a §4 'slots.<i>' address resolves to the store's current song, which a song
    // switch has already moved on by the time the leave-song hook cancels the drag (UI6-U5a review R1).
    let dragSong = null;
    const kb = rangeKeyboard({
      size: 'range', testid: 'v6e-range-kbd', label: 'Keyboard range (A0–C8)',
      onRange: (k, f, n, phase, expect) => {
        if ((f !== 'lowNote' && f !== 'highNote') || !Number.isInteger(n)) return false;
        if (phase === 'cancel') {
          // a dropped drag puts its start value back into the song and instrument it wrote (k follows a slot move,
          // remapDrag), and only while that slot still holds the value it last wrote (`expect`), so a restore never
          // lands on another instrument (R1)
          const id = dragSong || ctx.songId();
          dragSong = null;
          const sl = id ? ctx.store.getSong?.(id)?.patch.slots[k] : null;
          if (!sl || sl[f] !== expect) return false;
          return ctx.set(`songs.${id}.patch.slots.${k}.${f}`, n);
        }
        const id = ctx.songId();
        if (k !== i || !id || !slotOf(ctx.store.getSong?.(id))) return false;
        dragSong = phase === 'live' ? id : null;
        return ctx.set(`songs.${id}.patch.slots.${i}.${f}`, n);
      },
      // the keys play (as Perform's): playing one also answers "Set lowest / highest by playing"
      onNoteOn: (n, vel) => ctx.controller?.perform?.noteOn?.(n, Number.isFinite(vel) ? vel : 100),
      onNoteOff: (n) => ctx.controller?.perform?.noteOff?.(n),
    });
    pane.ctl.kb = kb;
    pane.offs.push(() => {
      kb.cancelDrag();
      kb.releaseAll();
      kb.destroy();
    });
    const renderKb = (s) => {
      const sl = slotOf(s);
      if (!sl) return;
      kb.render({
        bars: [{
          i, name: displayName(sl, metaOf(sl)), color: slotColor(i), lo: sl.lowNote, hi: sl.highNote,
          off: !!sl.muted, changed: isChangedRel('lowNote') || isChangedRel('highNote'),
        }],
        locked: false,
      });
    };
    binder.fn([`${REL()}.lowNote`, `${REL()}.highNote`, `${REL()}.muted`, `${REL()}.instrument`], renderKb);
    pane.renderKb = () => renderKb(ctx.song());
    const sayRange = h('span.v6e-rsay', { 'data-testid': 'v6e-range-text' });
    binder.fn([`${REL()}.lowNote`, `${REL()}.highNote`], (s) => {
      const sl = slotOf(s);
      if (sl) setText(sayRange, rangeText(sl.lowNote, sl.highNote));
    });
    const low = noteField(binder, 'Lowest', 'lowNote');
    const high = noteField(binder, 'Highest', 'highNote');
    pane.ctl.low = low;
    pane.ctl.high = high;
    const whole = h('button.btn.v6e-whole', { type: 'button', text: 'Whole keyboard', 'data-testid': 'v6e-whole',
      title: 'Play this instrument across the whole keyboard' });
    whole.addEventListener('click', () => {
      ctx.set(P('lowNote'), 0);
      ctx.set(P('highNote'), 127);
    });
    const armBtn = (arm) => {
      const b = h('button.btn.v6e-arm', { type: 'button', 'aria-pressed': 'false', dataset: { arm },
        'data-testid': `v6e-arm-${arm}` });
      b.addEventListener('click', () => toggleArm(arm));
      return b;
    };
    pane.ctl.armLow = armBtn('low');
    pane.ctl.armHigh = armBtn('high');
    pane.ctl.armHint = h('small.v6e-hint.v6e-armhint', { 'aria-live': 'polite' });
    renderArm();
    const octave = binder.ctl(P('octave'), (onChange) => C.stepper({
      label: 'Octave', min: -2, max: 2, step: 1, format: (v) => (v ? signed(v) : '0'), onChange,
    }));
    pane.ctl.octave = octave;
    const octRow = h('div.v6e-row.v6e-oct', {}, octave.el,
      h('small.v6e-hint', { text: 'Starts on your next note; held notes keep ringing.' }));
    // KBD (D42): Played from (Keyboard / Channel), built only where the engine routes by source (not in Chrome)
    const kbd = layerInput(ctx, { i, slotOf, ns: 'v6e', anchor: octRow });
    pane.offs.push(() => kbd.destroy());
    pane.ctl.kbd = kbd;
    return h('div.v6e-range', { dataset: { sec: `v6e-range-${i}` } },
      kb.el,
      h('div.v6e-row.v6e-fields', {}, low, h('span.v6e-to', { text: 'to' }), high, sayRange, h('span.v6e-sp'), whole),
      h('div.v6e-row.v6e-arms', {}, pane.ctl.armLow, pane.ctl.armHigh),
      pane.ctl.armHint,
      octRow,
      kbd.el);
  }

  /**
   * UI-24: the keyboard's two ends in words, not "C-1" / "G9" (MIDI note names few players know): "lowest C" and
   * "top G", which the fields also read back.
   */
  const EDGE_WORDS = { 0: 'lowest C', 127: 'top G' };
  const keyWords = (v) => EDGE_WORDS[Number(v)] || noteName(Number(v));
  const parseKeyWords = (raw) => {
    const t = String(raw ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (/^(lowest|bottom)( c)?$/.test(t)) return 0;
    if (/^(top|highest)( g)?$/.test(t)) return 127;
    return parseKey(raw);
  };
  /** Song-bound note field (slot.js noteField): "C3", "F#2", a MIDI number, or "lowest C" / "top G" (UI-24). */
  let leavingSong = false;
  function noteField(binder, label, f) {
    const addr = P(f);
    const input = h('input.v6e-note', {
      type: 'text', inputmode: 'text', spellcheck: 'false', autocomplete: 'off', size: 4, 'aria-label': `${label} key`,
      'data-testid': `v6e-${f}`,
    });
    const commit = ctx.songField(input, relOf(addr));
    const comp = {
      el: input,
      set: (v) => {
        input.value = keyWords(v);
        input.size = Math.max(4, input.value.length);
        input.title = EDGE_WORDS[Number(v)] ? `The keyboard’s ${Number(v) ? 'top' : 'lowest'} key`
          : `Key ${noteName(Number(v))}`;
      },
    };
    input.addEventListener('change', () => {
      const raw = input.value.trim();
      const n = parseKeyWords(raw);
      if (n !== null) commit(n);
      else if (!leavingSong) ctx.toast(`“${raw}” is not a key name — try C4 or F#2`, 'warn');
      if (ctx.fieldSongId(input) !== ctx.songId()) return;
      const cur = getIn(ctx.song(), relOf(addr));
      if (cur !== undefined) comp.set(cur);
    });
    input.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') input.blur();
    });
    binder.ctl(addr, () => comp, { text: 'dirty' });
    return input;
  }

  // ---- "Set lowest / highest by playing": a one-shot on the next held note (slot.js) ----
  /** @type {'low'|'high'|null} */
  let armed = null;
  let heldBefore = new Set();
  function renderArm() {
    const c = pane && pane.ctl;
    if (!c || !c.armLow) return;
    for (const [b, w, text] of [[c.armLow, 'low', 'Set lowest by playing'], [c.armHigh, 'high',
      'Set highest by playing']]) {
      const on = armed === w;
      b.setAttribute('aria-pressed', String(on));
      b.classList.toggle('armed', on);
      setText(b, on ? 'Play a key…' : text);
    }
    setText(c.armHint, armed
      ? `Play the ${armed === 'low' ? 'lowest' : 'highest'} key this instrument should play. Esc cancels.`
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

  // ---- Touch: Follow keyboard / Softer / Harder / Fixed (velocityCurve; UI-9) + Custom's four sliders ----
  function buildTouch(binder) {
    let hasCustom = false;
    const resp = binder.ctl(P('velocityCurve'), (onChange) => C.segmented({
      label: 'Touch', options: velOpts(false), onChange,
    }));
    pane.ctl.resp = resp;
    const touchSl = (k, o) => {
      const row = describe(P(`touch.${k}`));
      return binder.ctl(P(`touch.${k}`), (onChange) => wordSlider({
        min: row.min, max: row.max, default: row.default, ...o, onChange,
      }));
    };
    const own = [
      // UI6-U5a O4: a word, as today's slot panel (touchWord), not "0.50"
      touchSl('shape', {
        label: 'Feel', curve: 'log', ends: ['light', 'heavy'], word: (v) => touchWord({ shape: v }), format: () => '',
      }),
      touchSl('min', { label: 'Softest note', format: pct, ends: ['silent', 'loud'] }),
      touchSl('max', { label: 'Loudest note', format: pct, ends: ['quiet', 'full'] }),
      touchSl('top', { label: 'Full volume at', step: 1, format: (v) => `${Math.round(v)}`,
        ends: ['a light press', 'the hardest'] }),
    ];
    const ownBox = h('div.v6e-own', { hidden: true }, own.map((c) => c.el));
    const hint = h('p.v6e-hint', { 'aria-live': 'polite' });
    // UI-9: the sound's own curve stays reachable without a fifth button for everyone
    const customBtn = h('button.btn.ghost.v6e-link.v6e-touch-custom', {
      type: 'button', text: 'Custom curve…', 'data-testid': 'v6e-touch-custom',
      title: 'Give this sound its own touch curve (softest, loudest, feel)',
    });
    customBtn.addEventListener('click', () => ctx.set(P('velocityCurve'), 'custom'));
    binder.fn([`${REL()}.velocityCurve`], (s) => {
      const vc = slotOf(s)?.velocityCurve || 'normal';
      const custom = vc === 'custom';
      if (custom !== hasCustom) {
        hasCustom = custom;
        resp.setOptions(velOpts(custom));
        resp.set(vc);
      }
      ownBox.hidden = !custom;
      customBtn.hidden = custom;
      setText(hint, TOUCH_HINTS[vc] || '');
    });
    // UI-9: "Your keyboard: Normal · change in Settings": the device's touch, which Follow keyboard plays
    const kbWord = h('b', { 'data-testid': 'v6e-touch-kbword' });
    const kbBtn = h('button.btn.ghost.v6e-link', {
      type: 'button', text: 'change in Settings', 'data-testid': 'v6e-touch-settings',
      title: 'Your keyboard’s touch is this device’s: Settings › Keyboards & MIDI',
    });
    kbBtn.addEventListener('click', () => ctx.openSettings?.({ section: 'midi' }));
    const paintKb = () => setText(kbWord, DEVICE_TOUCH[ctx.store.get().settings.velocitySens] || 'Normal');
    paintKb();
    const unsub = ctx.subscribe?.((ev) => {
      if (ev.paths.some((p) => p === 'settings' || String(p).startsWith('settings.velocitySens'))) paintKb();
    });
    if (unsub) pane.offs.push(unsub);
    const kbLine = h('p.v6e-touchkb', { 'data-testid': 'v6e-touch-kb' }, 'Your keyboard: ', kbWord, ' · ', kbBtn);
    const box = h('div.v6e-touch', {}, resp.el, kbLine, hint, customBtn, ownBox);
    // TOUCH2 (D48): a Fixed layer's own value, under the choices (built only while it is Fixed)
    const fixedRow = layerFixed(ctx, { i, slotOf, anchor: resp.el });
    binder.track(fixedRow);
    pane.ctl.fixed = fixedRow;
    return box;
  }

  // ---- Sustain: the pedal switch + Release (pedal up) / Pedal hold (slot.js sustainRow) ----
  function buildSustain(binder, slot, meta) {
    const box = h('div.v6e-sustain');
    const pedal = binder.ctl(P('sustain'), (onChange) => C.toggle({
      label: 'Sustain pedal holds it', title: 'Notes hold while the sustain pedal is down', onChange,
    }));
    pane.ctl.pedal = pedal;
    box.append(h('div.v6e-row', {}, pedal.el));
    if (!hasParam(P('release')) || !hasParam(P('pedalHold'))) return box;
    const au = isAu(slot.instrument); // AUHOST (D90): its release is the plugin's
    const rd = describe(P('release'));
    const own0 = ownRelease(slot, meta) ?? 0.8;
    const ownOf = (s) => ownRelease(slotOf(s), metaOf(slotOf(s))) ?? own0;
    const release = binder.ctl(P('release'), (onChange) => wordSlider({
      label: 'Release (pedal up)', min: rd.min, max: rd.max, curve: 'log', default: own0, ends: ['short', 'long'],
      word: (v) => wordFor('ringout', v, { default: ownOf(ctx.song()) }), format: secs, onChange,
    }), {
      read: (s) => {
        const sl = slotOf(s);
        if (!sl) return undefined;
        return Number.isFinite(sl.release) ? sl.release : ownOf(s);
      },
      write: (v) => ctx.set(P('release'), v === own0 ? null : Math.round(v * 100) / 100),
    });
    const hold = binder.ctl(P('pedalHold'), (onChange) => wordSlider({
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
      write: (v) => ctx.set(P('pedalHold'),
        v >= HOLD_NATURAL ? null : Math.min(30, v < 10 ? Math.round(v * 2) / 2 : Math.round(v))),
    });
    release.el.dataset.sustain = 'release';
    hold.el.dataset.sustain = 'pedalHold';
    pane.ctl.release = release;
    pane.ctl.pedalHold = hold;
    const say = h('p.v6e-hint.v6e-sus-say', { 'aria-live': 'polite' });
    binder.fn([`${REL()}.release`, `${REL()}.pedalHold`, `${REL()}.params.release`], (s) => {
      const sl = slotOf(s);
      if (!sl) return;
      const set = Number.isFinite(sl.release);
      const r = set ? sl.release : ownOf(s);
      const a = `Rings ${secs(r)} after you lift the pedal${set ? '' : ' (the instrument’s own)'}.`;
      const natural = sl.instrument.type === 'sampler' ? 'rings to its natural end'
        : 'keeps sounding until you lift it';
      const b = Number.isFinite(sl.pedalHold)
        ? `With the pedal down it fades after ${secs(sl.pedalHold)} (over ${secs(sl.pedalHold / 4)}).`
        : `With the pedal down it ${natural}.`;
      setText(say, au ? b : `${a} ${b}`);
    });
    box.append(...(au ? [] : [release.el]), hold.el, say);
    return box;
  }

  // ---- Space & Echo: the sends (slots.<i>.sends.reverb / delay / chorus; the strip's Space / Echo chips) ----
  function buildSends(binder) {
    const send = (unit, label, ends, word) => binder.ctl(P(`sends.${unit}`), (onChange) => wordSlider({
      label, min: 0, max: 1, default: 0, ends, word, format: (v) => (Number(v) > 0.0005 ? pct(v) : ''), onChange,
    }));
    const spaceWord = (v) => capital(sendWords(v) || 'dry');
    const space = send('reverb', 'Room', ['dry', 'deep'], spaceWord); // UI-4: was "Space"
    const echo = send('delay', 'Echo', ['none', 'lots'], (v) => capital(sendWords(v) || 'off'));
    const chorus = send('chorus', 'Chorus', ['none', 'lots'], (v) => capital(sendWords(v) || 'off'));
    pane.ctl.space = space;
    pane.ctl.echo = echo;
    pane.ctl.chorus = chorus;
    const what = h('p.v6e-hint.v6e-fxsay');
    binder.fn(['patch.fx.reverb', 'patch.fx.delay'], () => {
      const sp = matchPreset(SPACE_PRESETS, ctx.valueOf);
      const ec = matchPreset(ECHO_PRESETS, ctx.valueOf);
      setText(what, `This song’s Room is ${sp ? sp.name : 'its own'}; its Echo is `
        + `${ec ? (ec.id === 'none' ? 'off' : ec.name) : 'its own'}. Every instrument shares them.`);
    });
    const toFx = h('button.btn.ghost.v6e-link', { type: 'button', text: 'Shape the Room and Echo ▸',
      'data-testid': 'v6e-to-effects' });
    toFx.addEventListener('click', () => ctx.select('effects'));
    return h('div.v6e-sends', {}, space.el, echo.el, chorus.el, what, h('div.v6e-row', {}, toFx));
  }

  // ---- ARP (2.6, D76): Easy Chord and the arpeggiator (slots.<i>.chord* / arp*; a snapshot holds both on / off) ----
  function buildNotes(binder) {
    const box = h('div.v6e-notes', { 'data-testid': 'v6e-notes' });
    if (!hasParam(P('arp'))) return box;
    const heard = () => slotOf(ctx.view?.() || ctx.song()) || {};
    const seg = (addr, label, options, testid, how) => binder.ctl(P(addr),
      (onChange) => choice(C, { label, options, onChange, testid }), how);
    const chord = seg('chord', 'Easy Chord', CHORD_OPTS, 'v6e-chord');
    const bass = binder.ctl(P('chordBass'), (onChange) => C.toggle({
      label: 'Bass note', title: 'Adds the chord’s root below it', onChange,
    }));
    bass.el.dataset.testid = 'v6e-chord-bass';
    const chordSay = h('p.v6e-hint', { 'aria-live': 'polite', 'data-testid': 'v6e-chord-say' });
    let order = 'up'; // what the switch turns on: the order it had
    const arp = binder.ctl(P('arp'), (onChange) => C.toggle({
      label: 'Arpeggiator', title: 'The keys you hold play one after another', onChange,
    }), {
      read: () => !['off', 'steps'].includes(heard().arp || 'off'),
      write: (on) => ctx.set(P('arp'), on ? order : 'off'),
    });
    arp.el.dataset.testid = 'v6e-arp';
    const how = seg('arp', 'Order', ARP_OPTS, 'v6e-arp-order', { read: () => heard().arp || order });
    const rate = seg('arpRate', 'Speed', RATE_OPTS, 'v6e-arp-rate');
    const octaves = seg('arpOctaves', 'Octaves', ARP_OCTAVES, 'v6e-arp-octaves');
    const e = describe(P('arpLength'));
    const length = binder.ctl(P('arpLength'), (onChange) => wordSlider({
      label: 'Note length', min: e.min, max: e.max, default: e.default, ends: ['short', 'joined'], format: pct,
      word: (v) => (v < 0.35 ? 'Short' : v < 0.95 ? 'Medium' : 'Joined'), onChange,
    }), { write: (v) => ctx.set(P('arpLength'), Math.round(v * 100) / 100) });
    length.el.classList.add('v6e-tall');
    length.el.dataset.testid = 'v6e-arp-length';
    const fe = describe(P('arpFeel'));
    const feel = binder.ctl(P('arpFeel'), (onChange) => wordSlider({
      label: 'Feel', min: fe.min, max: fe.max, default: fe.default, ends: ['exact', 'loose'],
      word: (v) => (v < 0.03 ? 'Exact' : v < 0.35 ? 'Steady' : v < 0.7 ? 'Played' : 'Loose'), onChange,
    }), { write: (v) => ctx.set(P('arpFeel'), v < 0.03 ? 0 : Math.round(v * 100) / 100) });
    feel.el.classList.add('v6e-tall');
    feel.el.dataset.testid = 'v6e-arp-feel';
    const arpSay = h('p.v6e-hint', { 'aria-live': 'polite', 'data-testid': 'v6e-arp-say' });
    const own = buildSteps(binder, heard); // SEQ (D106)
    const arpBox = h('div.v6e-arpbox', {}, own.el, how.el, rate.el, octaves.el, length.el, own.swing, feel.el);
    Object.assign(pane.ctl, { chord, bass, arp, arpOrder: how, arpRate: rate, arpOctaves: octaves, arpLength: length, arpFeel: feel });
    const web = browserEngine(ctx.engine) ? ' In this browser you hear your own notes; it plays in the Worship Rig app.'
      : '';
    binder.fn([`${REL()}.chord`, `${REL()}.arp`, `${REL()}.mono`, `${REL()}.sustain`, 'tempo', 'hearIn', 'minor'], () => {
      const s = ctx.view?.() || ctx.song();
      const sl = slotOf(s);
      if (!sl) return;
      const key = keyName(s.hearIn, !!s.minor);
      const single = !!sl.mono && sl.mono !== 'off';
      bass.el.hidden = !sl.chord || (single && !sl.arp);
      setText(chordSay, !sl.chord ? 'One key plays a whole chord that fits the song’s key.'
        : `${single && !sl.arp ? 'Voices is set to a single note, so a key plays the chord’s root.'
          : `One key plays a chord in ${key}.`} A key outside ${key} plays the chord just below it.${web}`);
      const steps = sl.arp === 'steps'; // SEQ (D106)
      if (sl.arp && !steps) order = sl.arp;
      for (const x of [how, octaves, length]) x.el.hidden = steps;
      own.show(steps);
      arpBox.hidden = !sl.arp;
      const bpm = Number(s.tempo) > 0 ? `at the song’s ${Math.round(s.tempo * 10) / 10} BPM`
        : `at ${ARP_NO_TEMPO} BPM, as the song has no tempo`;
      setText(arpSay, steps ? `Hold a chord: the steps play its notes ${bpm}. Drag up and down to draw them.${
        sl.sustain === false ? '' : ' The sustain pedal keeps them going.'}${web}` : !sl.arp ? 'The keys you hold play one after another, in time with the song.'
        : `Hold ${sl.chord ? 'a key' : 'a few keys'}: ${sl.arp === 'piano' ? 'the piano plays around them' : 'they play in turn'} ${bpm}.${
          sl.sustain === false ? '' : ' The sustain pedal keeps them going.'}${web}`);
    });
    box.append(chord.el, bass.el, chordSay, h('div.v6e-row', {}, arp.el, own.toggle), arpBox, arpSay);
    return box;
  }

  /** SEQ (D106): true where the engine plays a pattern (a remote drives a Mac that does). */
  const playsSteps = () => ctx.engine?.stepPatterns ?? !browserEngine(ctx.engine);

  // ---- SEQ (D106): Step pattern, the arpeggiator's order 'steps' (slots.<i>.steps, arpSwing) --------------------
  function buildSteps(binder, heard) {
    const toggle = binder.ctl(P('arp'), (onChange) => C.toggle({
      label: 'Step pattern', title: 'A pattern of your own, played with the notes you hold', onChange,
    }), { read: () => heard().arp === 'steps', write: (on) => ctx.set(P('arp'), on ? 'steps' : 'off') });
    toggle.el.dataset.testid = 'v6e-steps-on';
    const here = () => slotOf(ctx.song()) || {};
    const write = (steps) => ctx.set(P('steps'), formatSteps(steps));
    const rels = [`${REL()}.steps`, `${REL()}.arpRate`];
    const starts = binder.ctl(P('steps'), (onChange) => choice(C, { label: 'Start from', onChange,
      testid: 'v6e-steps-start', options: STEP_STARTS.map((s) => ({ value: s.id, label: s.label })) }), {
      rels, read: () => startOf(here().steps, here().arpRate)?.id || '',
      write: (id) => {
        const s = STEP_STARTS.find((x) => x.id === id);
        if (!s) return;
        ctx.set(P('arpRate'), s.rate);
        ctx.set(P('steps'), s.steps);
      },
    });
    const count = binder.ctl(P('steps'), (onChange) => choice(C, { label: 'Steps', onChange, testid: 'v6e-steps-count',
      options: STEP_COUNTS.map((v) => ({ value: v, label: String(v) })) }), {
      rels, read: () => parseSteps(here().steps).length, write: (n) => write(resizeSteps(parseSteps(here().steps), n)),
    });
    const one = (patch) => {
      const steps = parseSteps(here().steps);
      const i = Math.min(grid.selected(), steps.length - 1);
      steps[i] = { ...steps[i], ...patch };
      write(steps);
    };
    const plays = C.segmented({ label: 'This step plays', options: STEP_PLAY_OPTS, className: 'v6e-seg',
      onChange: (note) => one({ note }) });
    const long = choice(C, { label: 'Length', options: STEP_LENGTHS, onChange: (length) => one({ length }),
      testid: 'v6e-step-length' });
    const cap = h('span.v6e-choice-cap');
    const refresh = () => {
      const s = parseSteps(here().steps)[grid.selected()];
      if (!s) return;
      setText(cap, `Step ${grid.selected() + 1} plays`);
      plays.set(s.note);
      long.set(STEP_LENGTHS.reduce((a, b) => (Math.abs(b.value - s.length) < Math.abs(a - s.length) ? b.value : a), 10));
      long.setDisabled(s.note === '.');
    };
    const grid = stepGrid({ onChange: write, onSelect: refresh });
    for (const c of [grid, plays, long]) binder.track(c);
    let on = false;
    const se = describe(P('arpSwing'));
    const swing = binder.ctl(P('arpSwing'), (onChange) => wordSlider({
      label: 'Swing', min: se.min, max: se.max, default: se.default, ends: ['straight', 'swung'],
      word: (v) => (v < 0.03 ? 'Straight' : v < 0.4 ? 'A little' : v < 0.8 ? 'Swung' : 'Triplets'), onChange,
    }), { write: (v) => ctx.set(P('arpSwing'), v < 0.03 ? 0 : Math.round(v * 100) / 100) });
    swing.el.classList.add('v6e-tall');
    swing.el.dataset.testid = 'v6e-steps-swing';
    const say = h('p.v6e-hint', { 'data-testid': 'v6e-steps-say' });
    binder.fn([`${REL()}.steps`, `${REL()}.arpRate`, 'timeSig'], (s) => {
      const sl = slotOf(s);
      if (!sl) return;
      const steps = parseSteps(sl.steps);
      const { used } = stepsUsed(steps.length, sl.arpRate || '1/8', s.timeSig);
      const eighths = /\/8$/.test(s.timeSig || '');
      const perBeat = { '1/4': 1, '1/8': 2, '1/8t': 3, '1/16': 4, '1/8d': 4 }[sl.arpRate || '1/8'];
      grid.set(steps, { used, beat: eighths && sl.arpRate !== '1/8d' ? perBeat * 1.5 : perBeat });
      say.hidden = used === steps.length;
      setText(say, `In ${s.timeSig} the first ${used} steps play, so the pattern starts with the bar.`);
      swing.el.hidden = !on || eighths || !['1/8', '1/16'].includes(sl.arpRate || '1/8');
      refresh();
    });
    const el = h('div.v6e-stepbox', {}, grid.el, say, h('div.v6e-row', {},
      h('div.v6e-choice.is-seg', { 'data-testid': 'v6e-step-plays' }, cap, plays.el), long.el),
      h('div.v6e-row', {}, starts.el, count.el));
    Object.assign(pane.ctl, { stepsOn: toggle, steps: grid, stepsStart: starts, stepsCount: count, arpSwing: swing });
    return {
      toggle: toggle.el, swing: swing.el, el,
      show(yes) {
        on = yes;
        toggle.el.hidden = !yes && !playsSteps();
        el.hidden = !yes;
        const sl = here();
        swing.el.hidden = !yes || /\/8$/.test(ctx.song()?.timeSig || '') || !['1/8', '1/16'].includes(sl.arpRate || '1/8');
      },
    };
  }

  // ATTACK (2.4, D72): Fade in (slots.<i>.attack), in Advanced after Width: every note of a sampled sound swells in over
  // this long. A synth has no slider here: most have their own Fade-in (their attack) under Sound.
  function buildFadeIn(binder, slot, specs, row) {
    const say = h('p.v6e-hint.v6e-fadesay', { 'aria-live': 'polite', 'data-testid': 'v6e-fadein-say' });
    if (!hasParam(P('attack'))) return null;
    if (slot.instrument.type !== 'sampler') {
      setText(say, specs.some((sp) => sp.key === 'attack') ? 'This sound’s own Fade-in is under Sound.'
        : 'Fade in is for sampled sounds.');
      return say;
    }
    const e = describe(P('attack'));
    const fade = binder.ctl(P('attack'), (onChange) => wordSlider({
      label: 'Fade in', min: e.min, max: e.max, curve: e.curve, default: e.default, ends: ['off', 'slow'],
      word: (v) => (v < FADE_LEAST ? 'Off' : v < 0.4 ? 'Quick' : v < 1.5 ? 'Soft' : v < 4 ? 'Slow' : 'Very slow'),
      format: (v) => (v < FADE_LEAST ? '' : secs(v)), onChange,
    }), {
      write: (v) => ctx.set(P('attack'), v < FADE_LEAST ? 0 : v < 1 ? Math.round(v * 100) / 100
        : Math.round(v * 10) / 10),
    });
    fade.el.classList.add('v6e-tall');
    fade.el.dataset.testid = 'v6e-fadein';
    pane.ctl.attack = fade;
    row.append(fade.el);
    binder.fn([`${REL()}.attack`], (s) => {
      const v = Number(slotOf(s)?.attack) || 0;
      // DRONEPAD's rule (S5): only the browser's own engine lacks it; the remote drives a Mac that plays it
      setText(say, !(v > 0) ? 'Notes start with the sound’s own attack.'
        : browserEngine(ctx.engine) ? 'In this browser notes start with the sound’s own attack; Fade in plays in the '
          + 'Worship Rig app.'
          : `Each note takes ${secs(v)} to reach full level.`);
    });
    return say;
  }

  // ---- Advanced: pan, width, transpose, voices, pitch bend, the instrument's own settings (slot.js Advanced) ----
  function buildAdvanced(binder, slot, meta) {
    const specs = smartSlidersFor(meta);
    const mapped = new Set(specs.map((s) => s.path.replace('slots.<i>.', '')));
    const row = h('div.v6e-advrow');
    const ws = (addr, o) => binder.ctl(addr, (onChange) => wordSlider({ ...o, onChange }));
    pane.ctl.pan = ws(P('pan'), {
      label: 'Pan', min: -1, max: 1, default: 0, bipolar: true, ends: ['left', 'right'],
      word: (v) => (Math.abs(v) < 0.005 ? 'Center' : v < 0 ? 'Left' : 'Right'),
      format: (v) => (Math.abs(v) < 0.005 ? '' : formatValue(P('pan'), v)),
    });
    row.append(pane.ctl.pan.el);
    if (hasParam(P('width')) && !mapped.has('width')) {
      pane.ctl.width = ws(P('width'), {
        label: 'Width', min: 0, max: 1.5, default: describe(P('width')).default, ends: ['mono', 'wide'],
        word: (v) => wordFor('width', v), format: (v) => (Number(v) < 0.005 ? 'Mono' : pct(v)),
      });
      row.append(pane.ctl.width.el);
    }
    const fadeSay = buildFadeIn(binder, slot, specs, row);
    pane.ctl.transpose = binder.ctl(P('transpose'), (onChange) => C.stepper({
      label: 'Transpose', min: -12, max: 12, step: 1, format: semitones, onChange,
    }));
    const keyNote = hasParam(P('keyNote')) && (playsSteps() || slot.keyNote === true); // SEQ (D106)
    pane.ctl.voices = binder.ctl(P('mono'), (onChange) => choice(C, {
      label: 'Voices', options: keyNote ? [...MONO_OPTS, KEY_NOTE_OPT] : MONO_OPTS, onChange, testid: 'v6e-voices',
    }), !keyNote ? undefined : {
      rels: [`${REL()}.mono`, `${REL()}.keyNote`],
      read: (s) => (slotOf(s)?.keyNote ? 'key' : slotOf(s)?.mono || 'off'),
      write: (v) => {
        ctx.set(P('mono'), v === 'key' ? 'lowest' : v);
        ctx.set(P('keyNote'), v === 'key');
      },
    });
    pane.ctl.bend = binder.ctl(P('bendEnabled'), (onChange) => C.toggle({
      label: 'Pitch bend', title: 'The pitch-bend wheel bends this sound', onChange,
    }));
    const misc = h('div.v6e-row.v6e-advmisc', {}, pane.ctl.transpose.el, pane.ctl.voices.el, pane.ctl.bend.el);
    const params = (meta && Array.isArray(meta.params) ? meta.params : []).filter((p) => p && p.key);
    const mappedKeys = new Set(specs.filter((s) => s.key).map((s) => s.key));
    const grid = h('div.v6e-params');
    const readParam = (p) => (s) => {
      const sl = slotOf(s);
      if (!sl) return undefined;
      const v = sl.params ? sl.params[p.key] : undefined;
      return v === undefined ? p.default : v;
    };
    for (const p of params) {
      // UI-24: a param Sound's smart sliders already show is left out, with no "In Sound: Release (τ) → Ring-out"
      // line naming the engine's parameter
      if (mappedKeys.has(p.key)) continue;
      const addr = P(`params.${p.key}`);
      const label = p.label || capital(p.key);
      let c;
      if (p.unit === 'bool' || typeof p.default === 'boolean') {
        c = binder.ctl(addr, (onChange) => C.toggle({ label, onChange }), { read: readParam(p) });
      } else if (p.unit === 'enum' || Array.isArray(p.enum)) {
        const options = (p.enum || []).map((v) => ({ value: v, label: capital(v) }));
        c = binder.ctl(addr, (onChange) => choice(C, { label, options, onChange }), { read: readParam(p) });
      } else {
        const min = Number.isFinite(p.min) ? p.min : 0;
        const max = Number.isFinite(p.max) ? p.max : 1;
        c = binder.ctl(addr, (onChange) => wordSlider({
          label, min, max, curve: p.curve === 'log' && min > 0 ? 'log' : 'lin', step: p.step,
          default: typeof p.default === 'number' ? p.default : min, format: (v) => formatInstrumentParam(p, v),
          onChange,
        }), { read: readParam(p) });
      }
      c.el.dataset.param = p.key;
      grid.append(c.el);
    }
    const instBits = [h('b', { text: `${displayName(slot, meta)} settings` })];
    if (params.length) {
      const reset = h('button.btn.ghost.v6e-reset', { type: 'button', text: 'Reset these settings' });
      reset.addEventListener('click', () => {
        for (const p of params) {
          if (p.default !== undefined && p.default !== null) ctx.set(P(`params.${p.key}`), p.default);
        }
      });
      instBits.push(reset);
    }
    const hint = !meta ? 'Instrument details appear once sound has started.'
      : !params.length ? 'This instrument has no extra settings.' : '';
    const out = outputPick(ctx, { path: P('output'), read: (s) => slotOf(s)?.output, testid: 'v6e-output' });
    pane.offs.push(() => out.destroy());
    const midiOut = midiOutPick(ctx, { path: P('midiOut'), read: (s) => slotOf(s)?.midiOut, testid: 'v6e-midiout' });
    pane.offs.push(() => midiOut.destroy());
    return h('div.v6e-adv', {},
      row, fadeSay, misc, out.el, midiOut.el,
      h('div.v6e-row.v6e-insthead', {}, ...instBits),
      hint ? h('p.v6e-hint', { text: hint }) : null,
      grid.childElementCount ? grid : null);
  }

  // ---------------------------------------------------------------- "Change instrument ▾" (the chooser, U5b)
  // openMenu / closeMenu keep U5a's names (every caller: the button, the empty place, the sentence's instrument word,
  // focus 'instrument' from Perform's Change, Esc, a song / instrument switch, leaving Edit)
  let chooser = null;
  let chooserFor = ''; // the instrument the open chooser is for ('' = an empty place)
  let menuOpen = false;
  function openMenu() {
    cancelConfirm();
    disarm();
    if (menuOpen) return;
    const slot = curSlot();
    const host = env.dialogHost || root;
    menuOpen = true;
    chooserFor = slot ? refKey(slot.instrument) : '';
    chgBtn.setAttribute('aria-expanded', 'true');
    chgBtn.classList.add('open');
    // PREVIEW (issue #1 WALKTHROUGH item 2): a tile click plays that sound in this place at once, live only (the
    // controller's overlay on what the engine is sent; the store, so backups, the remote, Revert and Undo, never see
    // it). Use keeps it through today's write (pickInstrument); every other close goes back. Feature-detected: the
    // full remote's controller has none, and its chooser is today's (select, then Use)
    const c = ctx.controller;
    const canPreview = typeof c?.previewInstrument === 'function' && typeof c?.endPreview === 'function';
    const at = i;
    chooser = openChooser({
      host,
      instruments: () => ctx.instruments(),
      slot: i,
      current: slot,
      currentName: slot ? displayName(slot, metaOf(slot)) : '',
      color: slotColor(i),
      onUse: (value) => pickInstrument(value),
      audioUnits: c?.audioUnits || null, // AUHOST (D90)
      preview: canPreview ? (value) => c.previewInstrument(at, value) : null,
      endPreview: canPreview ? (keep) => c.endPreview({ keep }) : null,
      previewing: canPreview && typeof c.previewing === 'function' ? () => c.previewing() : null,
      onRemove: slot ? () => askRemove() : null,
      markDialog: (open) => ctx.markDialog(open, 'v6-chooser'),
      // MENU900 (Ryan: "a favorites bar"): the stars are the library's (settings.favoriteInstruments); a phone shows
      // them but does not change them (the app ctx's instrumentStars false: the full remote, see MENU900-LANE.md; a
      // panel ctx carries the app's as `app`)
      favorites: () => ctx.store.get().settings?.favoriteInstruments || [],
      onFavorite: (ctx.app || ctx).instrumentStars === false ? null : (v) => {
        const favs = ctx.store.get().settings?.favoriteInstruments || [];
        if (ctx.store.set('settings.favoriteInstruments', toggleFavorite(favs, v))) return true;
        ctx.toast?.(favoritesRefused(favs), 'warn'); // menu900-skeptic R2-N1: full
        return false;
      },
      packs: () => (typeof ctx.controller?.userSamplePacks === 'function' ? ctx.controller.userSamplePacks() : null),
      onClose: () => {
        chooser = null;
        menuOpen = false;
        chgBtn.setAttribute('aria-expanded', 'false');
        chgBtn.classList.remove('open');
      },
    });
  }
  // preview-skeptic P3: the controller can end a preview on its own (Perform lock from the iPad, a song switch while
  // the chooser stays open); the open chooser's marks follow
  const pc = ctx.controller;
  if (typeof pc?.previewInstrument === 'function' && typeof pc.addEventListener === 'function') {
    ctx.listen(pc, 'preview', () => chooser?.syncPreview?.());
  }
  /** @param {boolean} [refocus] put the focus back on the opener (Esc) @returns {boolean} it was open */
  function closeMenu(refocus = false) {
    if (!chooser) return false;
    chooser.close(refocus ? 'escape' : 'api');
    return true;
  }
  chgBtn.addEventListener('click', () => {
    if (menuOpen) closeMenu(true);
    else openMenu();
  });

  /** Fill an empty slot (defaultSlot) or swap the instrument, with today's 8 s Undo (slot.js pickInstrument). */
  function pickInstrument(value) {
    const s = ctx.song();
    if (!s || !value) return;
    const k = value.indexOf(':');
    const ref = pickedRef(ctx.controller, value) || { type: value.slice(0, k), id: value.slice(k + 1) };
    const slot = slotOf(s);
    undo = null;
    if (!slot) ctx.set(`slots.${i}`, defaultSlot(i, ref));
    else if (refKey(slot.instrument) !== value) {
      const captured = {
        songId: s.id, i, to: value, name: displayName(slot, metaOf(slot)),
        instrument: JSON.parse(JSON.stringify(slot.instrument)), params: JSON.parse(JSON.stringify(slot.params || {})),
      };
      if (!ctx.set(P('instrument'), ref)) return;
      followSlot(ctx.store, captured); // R3 (as slot.js, D23): the record follows its instrument through a move
      const next = slotOf(ctx.store.getSong?.(s.id) || ctx.song());
      const toName = next ? displayName(next, metaOf(next)) : ref.id;
      ctx.toast(`${toName} replaces ${captured.name}.`, 'info', {
        ms: UNDO_MS, action: { label: 'Undo', run: () => undoInstrument(captured) },
      });
    }
  }
  function undoInstrument(u) {
    if (u && u.i < 0) { // R3: that instrument was removed since (followSlot)
      ctx.toast('That sound is no longer in this song, so there is nothing to undo.', 'info');
      return false;
    }
    const song = u && ctx.store.get().songs[u.songId];
    const cur = song && song.patch.slots[u.i];
    if (!cur || refKey(cur.instrument) !== u.to) {
      ctx.toast('That instrument has changed since, so there is nothing to undo.', 'info');
      return false;
    }
    const restored = { ...JSON.parse(JSON.stringify(cur)), instrument: u.instrument, params: u.params };
    return ctx.set(`songs.${u.songId}.patch.slots.${u.i}`, restored);
  }

  // ---- Remove this sound… (confirm → Undo; slot.js) ----
  let confirming = false;
  /** @type {{songId:string, i:number, slot:object, name:string}|null} */
  let undo = null;
  function askRemove() {
    const slot = curSlot();
    if (!slot) return;
    const name = displayName(slot, metaOf(slot));
    confirming = true;
    const cancel = h('button.btn.v6e-cancel', { type: 'button', text: 'Cancel' });
    const yes = h('button.btn.warn.v6e-remove', { type: 'button', text: 'Remove' });
    cancel.addEventListener('click', () => cancelConfirm(true));
    yes.addEventListener('click', () => doRemove());
    confirmEl.replaceChildren(h('span', {
      text: `Remove ${name}? Its place stays, silent, until you pick a sound.`,
    }), h('span.v6e-sp'), yes, cancel);
    confirmEl.hidden = false;
    ctx.markDialog(true, 'v6-inst-confirm');
    cancel.focus();
  }
  function cancelConfirm(refocus = false) {
    if (!confirming) return false;
    confirming = false;
    confirmEl.hidden = true;
    confirmEl.replaceChildren();
    ctx.markDialog(false, 'v6-inst-confirm');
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
    followSlot(ctx.store, captured); // R3: the empty place's Undo follows it through a move
    renderEmptyUndo();
    ctx.toast(`${name} removed.`, 'info', { ms: UNDO_MS, action: { label: 'Undo', run: () => doUndo(captured) } });
  }
  function doUndo(u = undo) {
    if (!u) return false;
    const song = ctx.store.get().songs[u.songId];
    if (!song) return false;
    if (u.i < 0) { // R3 (as slot.js): that (empty) place was removed since (followSlot)
      if (undo === u) undo = null;
      renderEmptyUndo();
      return false;
    }
    if (song.patch.slots[u.i]) {
      ctx.toast('That place has a sound again, so there is nothing to undo.', 'info');
      if (undo === u) undo = null;
      renderEmptyUndo();
      return false;
    }
    const ok = ctx.set(`songs.${u.songId}.patch.slots.${u.i}`, u.slot);
    if (undo === u) undo = null;
    renderEmptyUndo();
    return ok;
  }
  function renderEmptyUndo() {
    const line = pane && pane.ctl.undoLine;
    if (!line) return;
    const show = !!(undo && undo.i === i && undo.songId === ctx.songId() && !curSlot());
    line.hidden = !show;
    if (!show) {
      line.replaceChildren();
      return;
    }
    const b = h('button.btn.ghost.v6e-undo-btn', { type: 'button', text: 'Undo' });
    b.addEventListener('click', () => doUndo());
    line.replaceChildren(h('span', { text: `${undo.name} was removed. ` }), b);
  }

  // ---------------------------------------------------------------- sentence, nav, paint
  let sentKey = '';
  const KEY_CAT = { range: 'range', octave: 'range', reverb: 'sends', sustain: 'sustain' };
  function onToken(part) {
    if (part.key === 'instrument') {
      openMenu({ focus: true });
      return;
    }
    if (part.key === 'muted') {
      const t = strip?.el.querySelector('.ontile');
      t?.focus({ preventScroll: true });
      flash(t);
      return;
    }
    const c = KEY_CAT[part.key];
    if (!c) return;
    choose(c);
    const target = part.key === 'octave' ? pane?.ctl.octave?.el : part.key === 'reverb' ? pane?.ctl.space?.el
      : part.key === 'sustain' ? pane?.ctl.pedal?.el : paneHost.firstElementChild;
    focusIn(target);
  }
  let flashTimer = 0;
  function flash(el) {
    if (!(el instanceof Element)) return;
    for (const x of root.querySelectorAll('.v6e-flash')) x.classList.remove('v6e-flash');
    el.classList.add('v6e-flash');
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => el.classList.remove('v6e-flash'), 900);
  }
  function focusIn(el) {
    if (!(el instanceof Element)) return;
    el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    const f = el.matches(FOCUSABLE) ? el : el.querySelector(FOCUSABLE);
    f?.focus({ preventScroll: true });
    flash(el);
  }
  function renderSentence(force = false) {
    const s = ctx.song();
    const slot = slotOf(s);
    const meta = metaOf(slot);
    const sp = s ? matchPreset(SPACE_PRESETS, ctx.valueOf) : null;
    const parts = v6SentenceParts(slot, meta, {
      name: slot ? displayName(slot, meta) : undefined, spaceName: spaceNoun(s ? sp : null),
      isChanged: (f) => isChangedRel(f),
    });
    setText(chgBtn.firstChild, slot ? 'Change instrument' : 'Choose a sound');
    const key = JSON.stringify(parts);
    if (!force && key === sentKey) return;
    sentKey = key;
    const sent = sentence(parts.map((p) => (p && typeof p === 'object' && p.key ? { ...p, control: () => null } : p)),
      { onToken });
    const first = sent.querySelector('.ev2-tok');
    if (first && parts[0] && parts[0].name) first.classList.add('v6e-sn');
    sentHost.replaceChildren(sent);
    sentHost.title = silent() && slot ? 'Silent here: it plays on the 2.0 engine' : '';
  }
  /** The rows' dots (instCatChanges against the Revert snapshot's same place; none without a snapshot). */
  function catDots(slot, meta) {
    const b = ctx.editState.baseline;
    if (!b || !ctx.song()) return new Set();
    return instCatChanges(slot, b.patch?.slots?.[i] || null, meta, i);
  }
  function renderNav() {
    const slot = curSlot();
    const meta = metaOf(slot);
    const dots = catDots(slot, meta);
    // UI6-snap O2: Space & Echo reads the sends as they play (a snapshot may hold them), as its sliders do
    const heard = slot ? ctx.view?.()?.patch?.slots?.[i] || slot : null;
    knob.el.hidden = !slot;
    knob.el.dataset.bind = P('knob'); // Learn: right-click, as on every slider (learn-menu.js)
    knob.set(heard, meta, displayName(slot, meta));
    for (const c of CATEGORIES) {
      const r = navRecs.get(c.id);
      const sel = c.id === cat;
      r.el.setAttribute('aria-selected', String(sel));
      r.el.classList.toggle('on', sel);
      r.el.tabIndex = sel ? 0 : -1;
      r.el.disabled = !slot;
      r.el.hidden = !hasCat(c.id);
      setText(r.sum, slot ? categorySummary(c.id, c.id === 'sends' || c.id === 'notes' || c.id === 'fx' ? heard : slot, meta, i) : '');
      r.dot.hidden = !slot || !dots.has(c.id);
    }
    const orient = navIsRow() ? 'horizontal' : 'vertical';
    if (nav.getAttribute('aria-orientation') !== orient) nav.setAttribute('aria-orientation', orient);
  }
  /** iPad portrait: the list is a row of tabs (styles-v6-edit.css, the same query; no layout read). */
  function navIsRow() {
    return !!portraitMq?.matches;
  }
  /**
   * skeptic UI6-U5a F2: the chosen category stays in sight (D18 "always visible what is being edited"). At 1024 × 700
   * the list had 308 px for 349 px of rows, so a remembered Advanced sat below its fold. Scrolls the list only (never
   * the page); run when the category changes and when Edit shows again, not on every store event (a layout read).
   */
  function revealCat() {
    const el = navRecs.get(cat)?.el;
    if (!el || !nav.clientHeight || navIsRow()) return;
    const top = el.getBoundingClientRect().top - nav.getBoundingClientRect().top + nav.scrollTop;
    if (top < nav.scrollTop) nav.scrollTop = top;
    else if (top + el.offsetHeight > nav.scrollTop + nav.clientHeight) {
      nav.scrollTop = top + el.offsetHeight - nav.clientHeight;
    }
  }
  function paint() {
    root.dataset.slot = String(i);
    root.style.setProperty('--c', slotColor(i));
  }

  // ---------------------------------------------------------------- wiring
  // registered before any pane binder, so a rebuild replaces the binder before the old one's subscription runs
  // While Perform shows, nothing here is drawn (the strip is gone, see editShown): the store events only mark the
  // panel stale, and the first event with the view back on Edit (the 'settings.view' write itself) redraws it all.
  let stale = false;
  ctx.subscribe((e) => {
    if (!editShown()) {
      stale = true;
      dropStrip();
      return;
    }
    if (stale) {
      stale = false;
      renderSentence(true);
      queueMicrotask(revealCat); // after this event's redraw, with the view laid out again
    }
    const slot = slotOf(e.song);
    // skeptic UI6-U5b F6: Revert (the bottom row stays live under the chooser, F1) or Undo swapped this place's
    // instrument: the open chooser's "playing now", title and note were for the old one
    if (chooser && (slot ? refKey(slot.instrument) : '') !== chooserFor) closeMenu(false);
    const key = `${cat}|${slotKey(slot)}|${i}`;
    if (key !== paneKey) buildPane();
    renderEmptyUndo();
    renderSentence();
    renderNav();
    renderStrip();
    pane?.renderKb?.(); // the bar's changed dot follows the baseline too
  });
  ctx.listen(ctx.editState, 'changes', () => {
    if (!editShown()) {
      stale = true;
      return;
    }
    renderSentence();
    renderNav();
    renderStrip();
    pane?.renderKb?.();
  });
  ctx.listen(ctx.editState, 'instruments', () => {
    if (`${cat}|${slotKey(curSlot())}|${i}` !== paneKey) buildPane();
    renderSentence(true);
    renderNav();
    renderStrip();
    chooser?.refresh();
  });
  ctx.listen(ctx.editState, 'notes', onNotes);
  ctx.onLeaveSong(() => {
    leavingSong = true;
    queueMicrotask(() => {
      leavingSong = false;
    });
    closeMenu(false);
    cancelConfirm(false);
    disarm();
    pane?.ctl.kb?.cancelDrag();
    strip?.cancelDrag();
    strip?.closePanels();
  });
  ctx.onLeaveView?.(() => {
    closeMenu(false);
    pane?.ctl.kb?.cancelDrag();
    dropStrip();
  });
  // UI6-U5a review R3 (as the v6 Perform, D23): a move, insert or remove of the shown song's slots (store.onSlotMap,
  // synchronous in the write) re-orders what each index holds. A range drag follows its instrument (remapDrag: its
  // restore goes there, or nowhere when it was removed), then ends, with the strip's fader drag and chip panels, after
  // the store's change notification (no store write from inside the store's own call). The selected tab follows the
  // instrument in edit.js, which then calls update() with the new index.
  const offSlotMap = typeof ctx.store?.onSlotMap === 'function'
    ? ctx.store.onSlotMap(({ id, order }) => {
      if (id !== ctx.songId()) return;
      pane?.ctl.kb?.remapDrag?.(order);
      strip?.cancelDrag();
      strip?.closePanels();
      queueMicrotask(() => pane?.ctl.kb?.cancelDrag());
    })
    : () => {};
  ctx.onEscape(() => {
    // skeptic UI6-U5a after the rebase F1 (as the v6 Perform's pick Esc, UI6-move F2): an Esc mid-drag drops the
    // live-writing range drag (its start value back, keyboard.js 'cancel'). Before, the drag went on writing live and
    // committed on release, and the Esc closed whatever else was open instead.
    const kb = pane?.ctl.kb;
    if (kb?.dragging) {
      kb.cancelDrag();
      return true;
    }
    if (cancelConfirm(true)) return true;
    if (chooser?.clearSearch()) return true; // MENU900: the first Esc empties the chooser's search box
    if (closeMenu(true)) return true;
    return disarm();
  });
  ctx.listen(document, 'pointerdown', (e) => {
    const t = e.target;
    if (armed && !(t.closest && (t.closest('.v6e-arm') || t.closest('.ev2-bottom') || t.closest('[data-note]')))) {
      disarm();
    }
  }, true);

  function applyFocus(focus) {
    if (focus === 'instrument') openMenu({ focus: true });
    else if (focus === 'range') {
      if (!curSlot()) openMenu({ focus: true });
      else {
        choose('range');
        focusIn(paneHost.firstElementChild);
      }
    }
  }

  paint();
  makeStrip();
  buildPane();
  renderSentence(true);
  renderNav();
  renderStrip();
  applyFocus(opts.focus);
  queueMicrotask(revealCat); // the panel is in the document (and laid out) once the shell has placed it

  return {
    /** Re-render the strip (a refused mute write puts its tile back). */
    refresh: () => renderStrip(),
    update(next = {}) {
      const ni = Math.max(0, Math.round(Number(next.slot) || 0));
      if (ni !== i) {
        closeMenu(false);
        cancelConfirm(false);
        disarm();
        // UI6-U5a review R1: drop a range / fader drag while `i` still names its instrument, so the live-written
        // range's restore (keyboard.js 'cancel') goes to that instrument and is not refused as another one's
        pane?.ctl.kb?.cancelDrag();
        strip?.cancelDrag();
        i = ni;
        paint();
        makeStrip();
        buildPane();
      }
      renderSentence(true);
      renderNav();
      renderStrip();
      applyFocus(next.focus);
    },
    destroy() {
      offSlotMap();
      clearTimeout(flashTimer);
      closeMenu(false);
      cancelConfirm(false);
      destroyPane();
      strip?.destroy();
      strip = null;
      knob.destroy();
      root.remove();
    },
    /** Test hooks. */
    _debug: {
      slot: () => i,
      cat: () => cat,
      choose: (id) => choose(id, { persist: true }),
      tone: () => ({ mounted: !!toneEq, ...toneStats }),
      strip: () => strip,
      kb: () => pane?.ctl.kb || null,
    },
  };
}
