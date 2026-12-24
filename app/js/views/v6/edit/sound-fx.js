// SOUNDFX (D105): v6 Edit › instrument › Effects: up to two effects in a row that belong to this sound alone
// (slots.<i>.fx1, fx2 and their knobs; native/core/src/fx/sound_fx.h). With none there are only the ones to pick from.
import { h, setText, pct, wordSlider, hasParam } from '../../edit/lib.js';
import { PARAMS, describe, driveTurnOf } from '../../../shared/params.js';
import { kindOf } from '../../../shared/instrument-names.js';
import { choice } from './choice.js';

/** The effects in the order they are offered: words for the button and for the category's line. */
const EFFECTS = Object.freeze({
  rotary: { label: 'Rotary speaker', short: 'Rotary', say: 'the organ’s turning speaker, slow or fast' },
  drive: { label: 'Drive', short: 'Drive', say: 'a warm amplifier, up to rough' },
  tremolo: { label: 'Tremolo', short: 'Tremolo', say: 'moves from side to side, or louder and softer' },
  phaser: { label: 'Phaser', short: 'Phaser', say: 'a slow sweep through the sound' },
  ensemble: { label: 'Ensemble', short: 'Ensemble', say: 'one sound becomes many: strings, pads' },
  compress: { label: 'Compressor', short: 'Compressor', say: 'soft and loud notes closer together' },
});
const ORDER = Object.freeze(Object.keys(EFFECTS));

/**
 * D108: where an effect starts when somebody adds it, by kind of sound (`any` = the others): written into the song, because
 * a control that isn't there means what it meant in 2.11. An effect not listed starts at its rows' own values. An organ comes
 * loud and with a drive of its own, so it wants little; strings and pads have movement of their own, so they want much.
 */
const FIRST = Object.freeze({
  drive: { any: { fxDriveAmount: 0.25 }, organ: { fxDriveAmount: 0.1 } },
  ensemble: { any: { fxEnsembleAmount: 1 }, strings: { fxEnsembleAmount: 1.4 }, pad: { fxEnsembleAmount: 1.4 } },
  compress: { any: { fxCompAmount: 0.35, fxCompFeel: 'gentle' } },
});
/** The start of a tremolo's Depth when it is louder and softer (side to side has the row's own 0.5). */
const LEVEL_DEPTH = 0.35;
const ROWS_OF = Object.freeze({ rotary: 'fxRotary', drive: 'fxDrive', tremolo: 'fxTrem', phaser: 'fxPhaser',
  ensemble: 'fxEnsemble', compress: 'fxComp' });
const rowsOf = (kind) => PARAMS.filter((e) => e.path.startsWith(`slots.<i>.${ROWS_OF[kind]}`)).map((e) => e.path.slice(10));
/**
 * What `kind` starts with on this kind of sound. @param {string} kind @param {string} sound kindOf() @returns {object}
 */
export const firstOf = (kind, sound) => ({ ...(FIRST[kind]?.[sound] || FIRST[kind]?.any) });

/** Good places to start, by kind of sound (shared/instrument-names.js kindOf): at most three. */
export const STARTS = Object.freeze({
  organ: [{ name: 'Warm rotary', fx: { fx1: 'drive', fxDriveAmount: 0.05, fxDriveTone: 0.4, fxDriveCabinet: false,
    fx2: 'rotary', fxRotaryStrength: 0.5 } }],
  keys: [
    { name: 'Side to side', fx: { fx1: 'tremolo' } },
    { name: 'Slow phaser', fx: { fx1: 'phaser' } },
    { name: 'Warm amp', fx: { fx1: 'drive', fxDriveAmount: 0.25 } },
  ],
  strings: [{ name: 'String ensemble', fx: { fx1: 'ensemble', fxEnsembleAmount: 1.4 } }],
  pad: [{ name: 'Wide ensemble', fx: { fx1: 'ensemble', fxEnsembleAmount: 1.4, fxEnsembleRate: 0.35 } }],
  guitar: [
    { name: 'Tremolo amp', fx: { fx1: 'tremolo', fxTremPan: false, fxTremDepth: 0.35 } },
    { name: 'Warm amp', fx: { fx1: 'drive', fxDriveAmount: 0.25 } },
  ],
  piano: [{ name: 'Even touch', fx: { fx1: 'compress', fxCompAmount: 0.35, fxCompFeel: 'gentle' } }],
});

const SYNC = [
  { value: 'off', label: 'Free' }, { value: '1/2', label: '1/2' }, { value: '1/4', label: '1/4' },
  { value: '1/8', label: '1/8' }, { value: '1/8t', label: '1/8 triplet' }, { value: '1/16', label: '1/16' },
];
const SPEEDS = [
  { value: 0, label: 'Slow', title: 'Chorale: the speaker turns slowly' },
  { value: 1, label: 'Fast', title: 'Tremolo: it runs up to speed in its own time' },
];
const FEELS = [
  { value: 'gentle', label: 'Gentle', title: 'Goes with the phrase: you hardly notice it' },
  { value: 'quick', label: 'Quick', title: 'Goes with every note: tight, for a full band' },
];
/** The core's tempo for a song without one (fx/sound_fx.cpp Tremolo::kNoTempo). */
const NO_TEMPO = 90;

/**
 * The core plays them: hello capability 'soundFx', or the full remote, whose Mac does. An older core and the browser's own
 * engine: the category isn't there.
 * @param {object|null|undefined} engine ctx.engine
 * @returns {boolean}
 */
export const playsSoundFx = (engine) => hasParam('slots.0.fx1') && (engine?.soundFx === true || engine?.remote === true);

/** The effects a sound has on, in order. @param {object|null} slot @returns {string[]} */
export function soundFxOf(slot) {
  const on = [slot?.fx1, slot?.fx2].filter((k) => !!EFFECTS[k]);
  return on[0] === on[1] ? on.slice(0, 1) : on;
}

/** The category's line: "Drive › Rotary", or "None". @param {object|null} slot @returns {string} */
export const soundFxSummary = (slot) => soundFxOf(slot).map((k) => EFFECTS[k].short).join(' › ') || 'None';

/** Places ("song:place") whose organ had its own rotary off before the Rotary speaker came: it stays off after it. */
const restOff = new Set();

/**
 * @param {{binder:object, C:object, ctx:object, i:number, slotOf:(song:object) => object|null, meta:object|null}} x
 * @returns {HTMLElement}
 */
export function buildSoundFx({ binder, C, ctx, i, slotOf, meta }) {
  const P = (k) => `slots.${i}.${k}`;
  const box = h('div.v6e-sfx', { 'data-testid': 'v6e-sfx' });
  const heard = () => slotOf(ctx.view?.() || ctx.song()) || {};

  /** An organ turns by itself: its own rotary rests while the Rotary speaker does the work, which goes on at its speed. */
  function organRotary(next) {
    const slot = slotOf(ctx.song());
    const p = slot?.instrument?.type === 'organ' && meta?.params?.find((m) => m?.key === 'rotary');
    if (!p) return;
    const key = `${ctx.songId()}:${i}`;
    const own = slot.params?.rotary ?? p.default;
    const had = soundFxOf(slot).includes('rotary');
    if (next.includes('rotary') && !had) {
      if (own === 'off') restOff.add(key);
      else {
        ctx.set(P('fxRotarySpeed'), own === 'fast' ? 1 : 0);
        ctx.set(P('params.rotary'), 'off');
      }
    } else if (had && !next.includes('rotary') && own === 'off' && !restOff.delete(key) && p.default !== 'off') {
      ctx.set(P('params.rotary'), Number(slot.fxRotarySpeed) >= 0.5 ? 'fast' : 'slow');
    }
  }
  /** The row of effects as it should be (up to two). */
  function put(list) {
    organRotary(list);
    ctx.set(P('fx1'), list[0] || 'off');
    ctx.set(P('fx2'), list[1] || 'off');
  }
  const sound = kindOf(meta);
  const add = (kind) => {
    more = false;
    const slot = slotOf(ctx.song()) || {};
    if (!rowsOf(kind).some((k) => k in slot)) for (const [k, v] of Object.entries(firstOf(kind, sound))) ctx.set(P(k), v);
    put([...soundFxOf(heard()).filter((k) => k !== kind), kind].slice(0, 2));
  };
  function start(fx) {
    more = false;
    const kinds = [fx.fx1, fx.fx2].filter(Boolean);
    // every control of its effects, so that a start is what its name says whatever was tried before
    for (const k of kinds.flatMap(rowsOf)) ctx.set(P(k), fx[k] ?? describe(P(k)).default);
    put(kinds);
  }

  /** Louder and softer is heard sooner than side to side: a Depth nobody has touched goes to its own start with it. */
  function turnPan(on) {
    const depth = slotOf(ctx.song())?.fxTremDepth;
    if (!on && depth === undefined) ctx.set(P('fxTremDepth'), LEVEL_DEPTH);
    if (on && depth === LEVEL_DEPTH) ctx.set(P('fxTremDepth'), describe(P('fxTremDepth')).default);
    ctx.set(P('fxTremPan'), on);
  }

  // ---- the knobs
  const slider = (key, label, ends, extra = {}) => {
    const e = describe(P(key));
    const c = binder.ctl(P(key), (onChange) => wordSlider({
      label, min: e.min, max: e.max, curve: e.curve, default: e.default, ends, format: (v) => pct(v / e.max), onChange, ...extra,
    }), { write: (v) => ctx.set(P(key), e.curve === 'log' ? Number(v.toPrecision(3)) : Math.round(v * 100) / 100) });
    c.el.classList.add('v6e-tall');
    c.el.dataset.testid = `v6e-${key}`;
    return c.el;
  };
  const seg = (key, label, options, how) => binder.ctl(P(key), (onChange) => choice(C, {
    label, options, onChange, testid: `v6e-${key}`,
  }), how).el;
  const toggle = (key, label, title, how) => {
    const c = binder.ctl(P(key), (onChange) => C.toggle({ label, title, onChange }), how);
    c.el.dataset.testid = `v6e-${key}`;
    return c.el;
  };
  const hz = (v) => `${v < 1 ? v.toFixed(2) : v.toFixed(1)} Hz`;
  const knobs = {
    rotary: () => [
      seg('fxRotarySpeed', 'Speed', SPEEDS, { read: (s) => (Number(slotOf(s)?.fxRotarySpeed) >= 0.5 ? 1 : 0) }),
      slider('fxRotaryStrength', 'Strength', ['far', 'close']),
    ],
    drive: () => [
      slider('fxDriveAmount', 'Amount', ['warm', 'rough'], { default: firstOf('drive', sound).fxDriveAmount,
        format: (v) => pct(driveTurnOf(v)) }),
      slider('fxDriveTone', 'Tone', ['dark', 'bright'], { bipolar: true }),
      toggle('fxDriveCabinet', 'Speaker cabinet', 'Heard through an amplifier’s own speaker'),
    ],
    tremolo: () => {
      const speed = slider('fxTremRate', 'Speed', ['slow', 'fast'], { format: hz });
      const time = seg('fxTremSync', 'In time', SYNC);
      const say = h('p.v6e-hint');
      binder.fn([`patch.slots.${i}.fxTremSync`, 'tempo'], (s) => {
        const free = (slotOf(s)?.fxTremSync || 'off') === 'off';
        speed.hidden = !free;
        say.hidden = free || Number(s.tempo) > 0;
        setText(say, `At ${NO_TEMPO} BPM, as the song has no tempo.`);
      });
      return [time, speed, slider('fxTremDepth', 'Depth', ['a little', 'all the way']),
        toggle('fxTremPan', 'Side to side', 'Off: louder and softer instead', { write: turnPan }), say];
    },
    phaser: () => [
      slider('fxPhaserRate', 'Speed', ['slow', 'fast'], { format: hz }),
      slider('fxPhaserDepth', 'Depth', ['narrow', 'wide']),
      slider('fxPhaserColor', 'Color', ['soft', 'sharp']),
    ],
    ensemble: () => [
      slider('fxEnsembleAmount', 'Amount', ['a little', 'full'],
        { default: firstOf('ensemble', sound).fxEnsembleAmount }),
      slider('fxEnsembleRate', 'Movement', ['calm', 'lively']),
    ],
    compress: () => [
      slider('fxCompAmount', 'Amount', ['a little', 'a lot'], { default: 0.35 }),
      seg('fxCompFeel', 'Feel', FEELS),
    ],
  };

  // ---- cards for what is on, then what there is
  const cards = Object.fromEntries(ORDER.map((kind) => {
    const e = EFFECTS[kind];
    const first = h('button.btn.ghost', { type: 'button', text: 'Play first', 'data-testid': `v6e-sfx-first-${kind}` });
    const off = h('button.btn.ghost', { type: 'button', text: 'Remove', 'aria-label': `Remove ${e.label}`,
      'data-testid': `v6e-sfx-remove-${kind}` });
    first.addEventListener('click', () => put([kind, ...soundFxOf(heard()).filter((k) => k !== kind)]));
    off.addEventListener('click', () => put(soundFxOf(heard()).filter((k) => k !== kind)));
    const el = h('section.v6e-sfx-card', { 'aria-label': e.label, 'data-testid': `v6e-sfx-${kind}` },
      h('div.v6e-row', {}, h('b.v6e-sfx-name', { text: e.label }), first, off),
      h('div.v6e-sfx-knobs', {}, ...knobs[kind]()),
      kind === 'rotary' ? h('p.v6e-hint', { text: 'Right-click Speed, or hold it on an iPad, to put it on the mod wheel '
        + 'or a pedal.' }) : null);
    return [kind, { el, first }];
  }));
  let more = false;
  const starts = h('div.v6e-row', { 'data-testid': 'v6e-sfx-starts' });
  for (const s of (STARTS[kindOf(meta)] || [])) {
    const b = h('button.btn', { type: 'button', text: s.name });
    b.addEventListener('click', () => start(s.fx));
    starts.append(b);
  }
  const startBox = h('div.v6e-sfx-starts', {}, h('p.v6e-hint', { text: 'Good on this sound' }), starts);
  const pick = h('div.v6e-sfx-pick', { 'data-testid': 'v6e-sfx-pick' });
  const picks = ORDER.map((kind) => {
    const b = h('button.btn.v6e-sfx-add', { type: 'button', 'data-testid': `v6e-sfx-add-${kind}` },
      h('b', { text: EFFECTS[kind].label }), h('small', { text: EFFECTS[kind].say }));
    b.addEventListener('click', () => add(kind));
    pick.append(b);
    return [kind, b];
  });
  const moreBtn = h('button.btn.ghost.v6e-link', { type: 'button', text: 'Add a second effect', 'data-testid': 'v6e-sfx-more' });
  moreBtn.addEventListener('click', () => {
    more = true;
    render();
  });
  const row = h('div.v6e-sfx-row');
  function render() {
    const on = soundFxOf(heard());
    row.replaceChildren(...on.map((k) => cards[k].el));
    on.forEach((k, n) => {
      cards[k].first.hidden = n === 0;
    });
    row.hidden = !on.length;
    startBox.hidden = !!on.length || !starts.childElementCount;
    pick.hidden = on.length > 1 || (on.length === 1 && !more);
    for (const [k, b] of picks) b.hidden = on.includes(k);
    moreBtn.hidden = on.length !== 1 || more;
  }
  binder.fn([`patch.slots.${i}.fx1`, `patch.slots.${i}.fx2`], render);
  box.append(row, startBox, pick, moreBtn);
  return box;
}
