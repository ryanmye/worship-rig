// UI-8 (DESIGN-E): Wheels & pedal in Edit › Song. It was a category of Edit › Master, but the wheels and pedals are
// the song's (song.patch.modWheel / expression / volume / bend / swell), not the master bus. The controls are the ones
// Master had (same addresses, same writes through the panel ctx); the Perform wheel caption's picker (left.js, UIFIX)
// still changes the mod wheel, the expression pedal and the swell time without leaving Perform.
// UI-26: a choice of five or fewer is segmented buttons (choice.js): the pedal curve and the pitch-bend wheel; the
// targets are longer lists and stay dropdowns.
import { h, wordSlider, hasParam, pct, createBinder, changedDot, TARGET_LABELS, BEND_LABELS } from '../../edit/lib.js';
import { describe, SLOT_COUNT, slotGainIndex } from '../../../shared/params.js';
import { WHEEL_TARGETS, BEND_MODES } from '../../../presets.js';
import { relsDiffer } from './catpanel.js';
import { choice } from './choice.js';

/** Song-relative paths Wheels & pedal shows (its changed dot; Master's tab no longer counts them). */
export const WHEEL_RELS = Object.freeze(['patch.modWheel', 'patch.expression', 'patch.volume', 'patch.bend',
  'patch.swell']);
// UI-26: button words (the dropdown said "Linear (even)" / "Log (fine when quiet)"; those stay as the titles)
const PEDAL_CURVE_OPTS = Object.freeze([
  { value: 'linear', label: 'Even', title: 'Linear: the same change all the way down the pedal' },
  { value: 'log', label: 'Fine when quiet', title: 'Log: finer control at the quiet end of the pedal' },
]);
/** UI-26: the pitch-bend wheel's five modes as short button words (the long words stay as each button's title). */
const BEND_SHORT = Object.freeze({
  pitch: 'Pitch', morph: 'Character', 'drone-swell': 'Drone swell', tape: 'Tape stop', none: 'Nothing',
});
const seconds = (v) => `${Number(v).toFixed(Number(v) < 10 ? 1 : 0)} s`;
const semis = (v) => `${v} semitone${Number(v) === 1 ? '' : 's'}`;
const defOf = (addr, fallback) => (hasParam(addr) ? describe(addr).default : fallback);

/**
 * Mount Wheels & pedal (a section of Edit › Song) into `host`.
 * @param {HTMLElement} host
 * @param {object} ctx  the Song panel's ctx (C, set, song, subscribe, editState …)
 * @param {{names:{name(ref:object):string}}} env
 * @returns {{el:HTMLElement, focus():void, destroy():void}}
 */
export function mountWheels(host, ctx, env) {
  const C = ctx.C || {};
  const binder = createBinder(ctx);
  /** UIA: 'slots.4.gain' → "Grand Piano level" (D15: the instrument's name, never Keys / Pad …). */
  const targetName = (t, s) => {
    const i = slotGainIndex(t);
    if (i === null) return TARGET_LABELS[t] || t;
    const slot = s?.patch?.slots?.[i];
    return slot ? `${env.names.name(slot.instrument)} level` : `Instrument ${i + 1} level`;
  };
  const targetOpts = (s) => {
    const n = s?.patch?.slots?.length || SLOT_COUNT;
    return [...Array.from({ length: n }, (_, i) => `slots.${i}.gain`),
      ...WHEEL_TARGETS.filter((t) => !t.startsWith('slots.'))].map((t) => ({ value: t, label: targetName(t, s) }));
  };
  const ws = (addr, o) => binder.ctl(addr, (onChange) => wordSlider({
    min: hasParam(addr) ? describe(addr).min : 0, max: hasParam(addr) ? describe(addr).max : 1,
    default: defOf(addr, o.default), ...o, onChange,
  }));
  const targets = [];
  const target = (label, key) => {
    const c = binder.ctl(`song.patch.${key}.target`, (onChange) => choice(C, {
      label, options: targetOpts(ctx.song()), onChange, testid: `v6e-wheels-${key}-target`,
    }));
    targets.push(c);
    return c;
  };
  const range = (who, end, addr, def) => {
    const c = ws(addr, { label: end, min: 0, max: 1, default: def, format: pct });
    c.input.setAttribute('aria-label', `${who} ${end.toLowerCase()}`);
    return c;
  };
  const wheelRow = (who, key, extra = []) => {
    const t = target(`${who} controls`, key);
    const from = range(who, 'From', `song.patch.${key}.min`, 0);
    const to = range(who, 'To', `song.patch.${key}.max`, 1);
    binder.fn([`patch.${key}.target`], (s) => {
      const none = s.patch[key].target === 'none';
      from.setDisabled(none);
      to.setDisabled(none);
      for (const x of extra) x.setDisabled?.(none);
    });
    return h('div.v6e-mroute', { dataset: { route: key } }, t.el, from.el, to.el, ...extra.map((x) => x.el));
  };
  const pedalCurve = binder.ctl('song.patch.expression.curve', (onChange) => choice(C, {
    label: 'Pedal curve', options: PEDAL_CURVE_OPTS, onChange, testid: 'v6e-wheels-curve',
  }), { read: (s) => s.patch.expression.curve || 'linear', rels: ['patch.expression'] });
  const pedalSwell = binder.ctl('song.patch.swell.pedal', (onChange) => C.toggle({
    label: 'Sustain pedal also swells the drone',
    title: 'While you hold the sustain pedal, the drone rises toward full level; it sinks back when you let go',
    onChange,
  }), { read: (s) => s.patch.swell.pedal === true, write: (v) => ctx.set('song.patch.swell.pedal', !!v),
    rels: ['patch.swell'] });
  const bendMode = binder.ctl('song.patch.bend.mode', (onChange) => choice(C, {
    label: 'Pitch-bend wheel', onChange, testid: 'v6e-wheels-bend',
    options: BEND_MODES.map((m) => ({ value: m, label: BEND_SHORT[m] || BEND_LABELS[m] || m, title: BEND_LABELS[m] })),
  }));
  const bendRange = binder.ctl('song.patch.bend.range', (onChange) =>
    C.stepper({ label: 'Bend range', min: 0, max: 24, step: 1, format: semis, onChange }));
  const swell = ws('song.patch.swell.seconds', {
    label: 'Swell time', min: 1, max: 60, curve: 'log', default: 8,
    word: (v) => (v < 3 ? 'Quick' : v < 12 ? 'Medium' : 'Slow'), format: seconds, ends: ['1 s', '60 s'],
  });
  swell.el.dataset.testid = 'v6e-wheels-swell';
  const volume = target('Volume knob controls', 'volume');

  // UIA: the target lists name the song's instruments, so they follow an added, removed or changed instrument
  let optsKey = '';
  binder.fn(['patch.slots'], (s) => {
    const opts = targetOpts(s);
    const key = opts.map((o) => o.label).join('\u0001');
    if (key === optsKey) return;
    optsKey = key;
    for (const c of targets) {
      c.setOptions?.(opts);
      c.set(s.patch[c.el.dataset.bind.split('.')[2]]?.target);
    }
  });

  const dot = changedDot();
  const renderDot = () => {
    dot.hidden = !relsDiffer(ctx.song(), ctx.editState?.baseline, WHEEL_RELS);
  };
  binder.fn(WHEEL_RELS, renderDot);
  ctx.listen?.(ctx.editState, 'changes', renderDot);
  ctx.listen?.(ctx.editState, 'baseline', renderDot);
  renderDot();

  const el = h('section.ev2-song-wheels.v6e-wheels', { dataset: { sec: 'song-wheels' },
    'data-testid': 'v6e-song-wheels', 'aria-label': 'Wheels & pedal' },
  h('h3.ev2-cap', {}, 'Wheels & pedal ', dot),
  h('p.ev2-col-sub', { text: 'What your keyboard’s wheels and pedals do in this song. Saved with the song.' }),
  wheelRow('Mod wheel', 'modWheel'),
  wheelRow('Expression pedal', 'expression', [pedalCurve]),
  h('div.v6e-mroute', { dataset: { route: 'volume' } }, volume.el),
  h('div.v6e-mroute', { dataset: { route: 'bend' } }, bendMode.el, bendRange.el),
  swell.el,
  h('div.v6e-row', { dataset: { route: 'pedal' } }, pedalSwell.el),
  h('p.v6e-hint.v6e-wheels-foot', { text: 'Swell time is how long the Swell button takes to bring the sound in. '
    + 'Which instruments the sustain pedal holds is each strip’s Sustain button.' }));
  host.append(el);
  let flash = 0;
  return {
    el,
    /** Scroll to the section, focus its first control and flash it (the header's or Perform's "wheels" focus). */
    focus() {
      el.scrollIntoView?.({ block: 'start', inline: 'nearest' });
      el.querySelector('select:not([disabled]), button:not([disabled]), input:not([disabled])')
        ?.focus({ preventScroll: true });
      el.classList.add('ev2-flash');
      clearTimeout(flash);
      flash = setTimeout(() => el.classList.remove('ev2-flash'), 900);
    },
    destroy() {
      clearTimeout(flash);
      binder.destroy();
      el.remove();
    },
  };
}
