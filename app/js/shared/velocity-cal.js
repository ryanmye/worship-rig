// Per-keyboard velocity calibration, Pianoteq's model (TOUCH, DECISIONS D43). Pure: no DOM, no Web Audio.
//
// A calibration curve maps the velocity a keyboard sends (0..127) to the velocity Rig plays (0..127), piecewise
// linear through 2..12 points. It is stored as {in: number[], out: number[]} and written in Pianoteq's text format
//   Velocity = [in1, in2, …; out1, out2, …]
// so the community curves made for Pianoteq paste in as they are (the FP-10 example of native/docs/lanes/IO-2.0.md:
// `Velocity = [0, 1, 18, 32, 50, 108, 127; 0, 0, 30, 57, 84, 127, 127]`). Inputs rise strictly, outputs never fall
// (harder never plays quieter); below the first point and above the last the curve stays flat. An output of 0 is a
// silent note (Pianoteq: velocity 0 out = no sound; MIDI: a note-on with velocity 0 is a note-off).
//
// The controller applies it before the engine (controller.js noteOnFrom): the engine then gets the calibrated
// velocity on the linear curve, so app/js/engine is unchanged and it works the same on the web and the 2.0 engine.
// The output is rounded to a whole velocity because the 2.0 bridge carries integers (bridge-engine.js noteOn).
import { normalizeTouch, compileTouch, touchAt } from './touch-curve.js';

/** Fewest / most points of a curve (IO-2.0 "Lane TOUCH"). */
export const CAL_MIN_POINTS = 2;
export const CAL_MAX_POINTS = 12;
/** Highest MIDI velocity. */
export const VEL_MAX = 127;

/** @typedef {{in: number[], out: number[]}} VelocityCurve */
/** @typedef {Readonly<{xs: readonly number[], ys: readonly number[], n: number}>} CompiledCal */

const round2 = (v) => Math.round(v * 100) / 100;
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const fail = (error) => ({ ok: false, error });

/**
 * Check a curve: 2..12 points, every number 0..127 (rounded to 2 decimals), inputs strictly rising, outputs never
 * falling. Bad input is refused, not repaired, so a curve never changes meaning on its way in.
 * @param {unknown} raw  {in, out}
 * @param {number} [maxPoints] CAL_MAX_POINTS (a saved curve); TOUCH2 passes SHAPED_MAX_POINTS for a shaped result
 * @returns {{ok:true, curve:VelocityCurve} | {ok:false, error:string}}
 */
export function checkCurve(raw, maxPoints = CAL_MAX_POINTS) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.in) || !Array.isArray(raw.out)) {
    return fail('A curve needs a row of key velocities and a row of what they play.');
  }
  const xs = raw.in;
  const ys = raw.out;
  if (xs.length !== ys.length) return fail(`The two rows need the same count (${xs.length} and ${ys.length}).`);
  if (xs.length < CAL_MIN_POINTS || xs.length > maxPoints) {
    return fail(`A curve has ${CAL_MIN_POINTS} to ${maxPoints} points (this one has ${xs.length}).`);
  }
  const out = { in: [], out: [] };
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i];
    const y = ys[i];
    if (!fin(x) || !fin(y) || x < 0 || y < 0 || x > VEL_MAX || y > VEL_MAX) {
      return fail(`Point ${i + 1}: every number is a velocity from 0 to ${VEL_MAX}.`);
    }
    out.in.push(round2(x));
    out.out.push(round2(y));
    if (i > 0 && !(out.in[i] > out.in[i - 1])) {
      return fail(`Point ${i + 1}: key velocities must rise from left to right (${out.in[i - 1]}, then ${out.in[i]}).`);
    }
    if (i > 0 && out.out[i] < out.out[i - 1]) {
      return fail(`Point ${i + 1}: a harder key can't play quieter (${out.out[i - 1]}, then ${out.out[i]}).`);
    }
  }
  return { ok: true, curve: out };
}

/**
 * The checked curve, or null (store validation).
 * @param {unknown} raw
 * @returns {VelocityCurve|null}
 */
export function validCurve(raw) {
  const r = checkCurve(raw);
  return r.ok ? r.curve : null;
}

const NUM = /^(?:\d+(?:\.\d*)?|\.\d+)$/;

/**
 * Read Pianoteq's text format. Accepts `Velocity = [a, b; c, d]`, the bracketed part alone, or the two rows without
 * brackets; commas and / or spaces between numbers. The result is checked like checkCurve().
 * @param {string} text
 * @returns {{ok:true, curve:VelocityCurve} | {ok:false, error:string}}
 */
export function parseVelocity(text) {
  if (typeof text !== 'string' || !text.trim()) return fail('Paste a curve like Velocity = [0, 64, 127; 0, 64, 127].');
  let s = text.trim().replace(/^velocity\s*[=:]?\s*/i, '');
  if (s.startsWith('[')) {
    const close = s.indexOf(']');
    // touch-skeptic O2: say what is wrong when text follows the curve ("Velocity = [...];" from a forum post)
    if (close >= 0 && close < s.length - 1 && s.indexOf('[', 1) < 0) {
      return fail('Paste only the curve: there is text after its closing "]".');
    }
    if (!s.endsWith(']')) return fail('The curve is missing its closing "]".');
    s = s.slice(1, -1);
  }
  if (/[[\]]/.test(s)) return fail('Paste one curve: Velocity = [key velocities; what they play].');
  const rows = s.split(';');
  if (rows.length !== 2) return fail('Two rows are needed, split by ";": the key velocities, then what they play.');
  const nums = [];
  for (const row of rows) {
    // touch-skeptic O2: "0, , 127" is a missing number, not two points (refused, not repaired); a trailing comma is ok
    if (/^\s*,|,\s*,/.test(row)) return fail('A number is missing between two commas.');
    const toks = row.split(/[\s,]+/).filter(Boolean);
    const vals = [];
    for (const t of toks) {
      if (!NUM.test(t)) return fail(`"${t.slice(0, 12)}" is not a velocity from 0 to ${VEL_MAX}.`);
      vals.push(Number(t));
    }
    nums.push(vals);
  }
  return checkCurve({ in: nums[0], out: nums[1] });
}

/**
 * Write a curve in Pianoteq's text format (parseVelocity(formatVelocity(c)) returns c; a string in this exact form
 * comes back unchanged).
 * @param {VelocityCurve} curve
 * @returns {string}
 */
export function formatVelocity(curve) {
  const f = (v) => String(round2(v));
  return `Velocity = [${curve.in.map(f).join(', ')}; ${curve.out.map(f).join(', ')}]`;
}

/**
 * Pre-compute a checked curve for calAt() (once per configuration change; the per-note step allocates nothing).
 * @param {VelocityCurve} curve
 * @returns {CompiledCal|null} null for an invalid curve
 */
export function compileCurve(curve) {
  const c = validCurve(curve);
  if (!c) return null;
  return freezeCal(c);
}
/** @param {VelocityCurve} c a checked curve @returns {CompiledCal} */
function freezeCal(c) {
  return Object.freeze({ xs: Object.freeze(c.in.slice()), ys: Object.freeze(c.out.slice()), n: c.in.length });
}

/**
 * The curve at a key velocity (fractional): linear between points, flat outside them.
 * @param {CompiledCal} c
 * @param {number} vel
 * @returns {number} 0..127
 */
export function calAt(c, vel) {
  const v = Number(vel) || 0;
  const { xs, ys, n } = c;
  if (v <= xs[0]) return ys[0];
  if (v >= xs[n - 1]) return ys[n - 1];
  let i = 1;
  if (n > CAL_MAX_POINTS) {
    // TOUCH2: a shaped curve (up to SHAPED_MAX_POINTS): the same first i with xs[i] >= v, by halving
    let hi = n - 1;
    while (i < hi) {
      const m = (i + hi) >> 1;
      if (xs[m] < v) i = m + 1;
      else hi = m;
    }
  } else while (xs[i] < v) i++;
  const x0 = xs[i - 1];
  return ys[i - 1] + ((ys[i] - ys[i - 1]) * (v - x0)) / (xs[i] - x0);
}

/**
 * The whole velocity the engine gets for a key velocity: 0 = a silent note (not sent), else 1..127. Only an output
 * of exactly 0 is silent (Pianoteq's rule): a small positive output plays velocity 1, never rounds down to silence
 * (touch-skeptic F1: the Heavy preset turned key velocities 1..3 silent, where the old 'hard' curve played them).
 * @param {CompiledCal} c
 * @param {number} vel
 * @returns {number}
 */
export function calVelocity(c, vel) {
  const y = calAt(c, vel);
  return y > 0 ? Math.min(VEL_MAX, Math.max(1, Math.round(y))) : 0;
}

/**
 * Same points?
 * @param {VelocityCurve|null|undefined} a
 * @param {VelocityCurve|null|undefined} b
 * @returns {boolean}
 */
export function sameCurve(a, b) {
  if (!a || !b) return a === b;
  return a.in.length === b.in.length && a.in.every((x, i) => x === b.in[i] && a.out[i] === b.out[i]);
}

// ---------------------------------------------------------------------------------------------------------------
// Presets: Linear plus the old named curves (SPEC §2 soft / hard / fixed) as points

// denser at the soft end, where v^0.6 bends most: the light / heavy presets stay within 0.8 velocity of the old curves
const SAMPLE_AT = Object.freeze([0, 1, 4, 10, 20, 34, 52, 74, 100, 127]);

/**
 * An old {shape, min, max, top} curve as points (the editor's starting point for a keyboard that has one; it is only
 * saved as points when the player saves). The old curve gives a 0..1 level; ×127 is the velocity that plays it on
 * the linear curve. Sampled at 10 inputs plus `top`, so at most 11 points.
 * @param {object} spec
 * @returns {VelocityCurve}
 */
export function curveFromTouch(spec) {
  const s = normalizeTouch(spec);
  const c = compileTouch(s);
  const xs = [...new Set([...SAMPLE_AT, s.top])].sort((a, b) => a - b);
  return { in: xs, out: xs.map((x) => round2(touchAt(c, x) * VEL_MAX)) };
}

/**
 * Preset curves, in menu order. light / heavy / fixed = the old named curves soft (v^0.6), hard (v^1.6) and fixed
 * (100 for every note).
 * @type {Readonly<Record<'linear'|'light'|'heavy'|'fixed', Readonly<VelocityCurve>>>}
 */
export const CAL_PRESETS = Object.freeze({
  linear: Object.freeze({ in: [0, 127], out: [0, 127] }),
  light: Object.freeze(curveFromTouch({ shape: 0.6 })),
  heavy: Object.freeze(curveFromTouch({ shape: 1.6 })),
  fixed: Object.freeze({ in: [0, 127], out: [100, 100] }),
});
/** Preset names for the UI. */
export const CAL_PRESET_LABELS = Object.freeze({ linear: 'Linear', light: 'Light', heavy: 'Heavy', fixed: 'Fixed' });

/**
 * The preset a curve equals, or null.
 * @param {VelocityCurve|null|undefined} curve
 * @returns {string|null}
 */
export function presetOfCurve(curve) {
  for (const [k, p] of Object.entries(CAL_PRESETS)) if (sameCurve(curve, p)) return k;
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// The five-step assistant (silence, p, mp, f, fff)

/** Assistant steps, in order. */
export const CAL_STEPS = Object.freeze(['silence', 'p', 'mp', 'f', 'fff']);
/**
 * Velocity each step's median plays. p / f are Pianoteq's reference points (p 32, mf 64, f 96 on its linear curve);
 * mp sits halfway between p and mf. fff gets 120, not 127: the loudest playing still has room above it, so a note
 * harder than the player's fff median gets louder (the old fit put full level at the median hard note: everything
 * harder was clamped). Silence: notes as soft as the silence step's median play nothing.
 */
export const CAL_TARGETS = Object.freeze({ silence: 0, p: 32, mp: 48, f: 96, fff: 120 });
/** Notes the assistant asks for per step. */
export const CAL_NOTES = 6;
/** Fewest notes per step fitCalibration() accepts. */
export const CAL_MIN_NOTES = 3;
/** Medians of neighbouring steps must be at least this far apart (velocity steps). */
export const CAL_MIN_GAP = 2;
/** An fff median at or above this is a board that tops out: its fff plays full (there is nothing harder to send). */
const SATURATED = 126.5;

const median = (a) => {
  const s = a.slice().sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const velocities = (a) => (Array.isArray(a) ? a : []).map(Number).filter((v) => v >= 1 && v <= VEL_MAX);

/**
 * Fit a calibration curve from the five steps' notes. Each step's median maps to its CAL_TARGETS velocity; below the
 * silence median nothing sounds; above fff the f→fff slope carries on up to 127 (reached at fff + 7 · (fff − f) / 24,
 * or at 127 when that is past the top), so a light board that never sends 127 still reaches full level at its
 * hardest notes, and a hard board's fff still has louder notes above it.
 * @param {{silence?:number[], p?:number[], mp?:number[], f?:number[], fff?:number[]}} sets  raw velocities per step
 * @returns {{ok:true, curve:VelocityCurve, medians:Record<string, number>}
 *   | {ok:false, reason:'few'|'same'|'order', step:string, medians:Record<string, number|null>}}
 */
export function fitCalibration(sets) {
  const s = sets && typeof sets === 'object' ? sets : {};
  const medians = {};
  for (const k of CAL_STEPS) {
    const v = velocities(s[k]);
    medians[k] = v.length ? median(v) : null;
  }
  for (const k of CAL_STEPS) {
    if (velocities(s[k]).length < CAL_MIN_NOTES) return { ok: false, reason: 'few', step: k, medians };
  }
  const m = CAL_STEPS.map((k) => medians[k]);
  if (m.every((v) => Math.abs(v - m[0]) < CAL_MIN_GAP)) return { ok: false, reason: 'same', step: 'p', medians };
  for (let i = 1; i < m.length; i++) {
    if (m[i] - m[i - 1] < CAL_MIN_GAP) return { ok: false, reason: 'order', step: CAL_STEPS[i], medians };
  }
  const xs = [0];
  const ys = [0];
  CAL_STEPS.forEach((k, i) => {
    xs.push(round2(m[i]));
    ys.push(CAL_TARGETS[k]);
  });
  const f = medians.f;
  const fff = medians.fff;
  if (fff >= SATURATED) {
    xs[xs.length - 1] = VEL_MAX; // the board tops out at fff: fff is full level
    ys[ys.length - 1] = VEL_MAX;
  } else {
    const full = fff + ((VEL_MAX - CAL_TARGETS.fff) * (fff - f)) / (CAL_TARGETS.fff - CAL_TARGETS.f);
    xs.push(Math.min(VEL_MAX, round2(full)));
    ys.push(VEL_MAX);
  }
  const r = checkCurve({ in: xs, out: ys });
  // cannot fail after the order check above (kept as a guard: a refused fit is better than a wrong curve)
  if (!r.ok) return { ok: false, reason: 'order', step: 'fff', medians };
  return { ok: true, curve: r.curve, medians };
}

// ---------------------------------------------------------------------------------------------------------------
// TOUCH2 (D48): shape sliders over the points, key balance, a Fixed value, the curve library

/**
 * The shape sliders (settings.keyboards[name].adjust, every field optional; absent = the default = no change):
 *   heavier      −25..25 %: relative sensitivity (Studiologic SL88 "±25 %"). A note that played 64 plays
 *                64 · (1 − heavier / 100) (Heavier 25: 48; Lighter −25: 80); 0 and 127 stay where they are, so the
 *                hardest notes still reach full (a power bend of the output, 127 · (y / 127)^g).
 *   spread       −50..50 %: Squeeze (−) / Spread (+) around the middle (MainStage's Velocity Processor
 *                Compress / Expand): y → 64 + (y − 64) · (1 + spread / 100), kept in 1..127.
 *   silentBelow  0..64: a key velocity below it plays nothing (PianoTuner's cut-off). 0 = off.
 *   loudest      1..127: the loudest velocity Rig plays (PianoTuner's maximum velocity): a cap.
 * They transform the saved points into a shaped curve (adjustCurve); the raw velocity goes through one curve only.
 */
export const ADJUST_RANGE = Object.freeze({
  heavier: Object.freeze({ min: -25, max: 25, default: 0 }),
  spread: Object.freeze({ min: -50, max: 50, default: 0 }),
  silentBelow: Object.freeze({ min: 0, max: 64, default: 0 }),
  loudest: Object.freeze({ min: 1, max: 127, default: 127 }),
});
/** Slider fields, in display order. */
export const ADJUST_KEYS = Object.freeze(Object.keys(ADJUST_RANGE));
/** Most points of a shaped curve (the saved points, the slider bends' corners and a 4-step grid under a bend). */
export const SHAPED_MAX_POINTS = 64;
const MID = 64; // the middle Squeeze / Spread turns around and Heavier is measured at (Pianoteq's mf on linear)
const GRID = 4;

/**
 * The sliders as stored: whole numbers, clamped, only the fields off their default; null when nothing is set.
 * @param {unknown} raw
 * @returns {{heavier?:number, spread?:number, silentBelow?:number, loudest?:number}|null}
 */
export function normalizeAdjust(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const k of ADJUST_KEYS) {
    const v = raw[k];
    const r = ADJUST_RANGE[k];
    if (!fin(v)) continue;
    const c = Math.round(Math.min(r.max, Math.max(r.min, v)));
    if (c !== r.default) out[k] = c;
  }
  return Object.keys(out).length ? out : null;
}

/** The exponent that moves a mid output (64) by `w` % (Heavier > 0 = quieter). */
const bendOf = (w) => (w ? Math.log((MID * (1 - w / 100)) / VEL_MAX) / Math.log(MID / VEL_MAX) : 1);

/**
 * The curve the sliders make of a saved curve: what the keyboard plays. With no slider set it is the curve itself
 * (so a TOUCH curve plays exactly as before). Monotone by construction: every slider is a never-falling map of the
 * output (a power bend, a linear squeeze / spread kept in 1..127, a cap) or of the input (the cut-off), so harder
 * never plays quieter; a sounding output stays ≥ 1 (only the cut-off, or a 0 already in the points, is silent).
 * The bends' corners are added as points (exact), and under a Heavier / Lighter bend a 4-step grid (the bend is
 * curved). At most SHAPED_MAX_POINTS points; may be more than CAL_MAX_POINTS (simplifyCurve for export).
 * @param {VelocityCurve} curve  saved points
 * @param {object|null} [adjust]
 * @returns {VelocityCurve|null} null for an invalid curve
 */
export function adjustCurve(curve, adjust) {
  const base = validCurve(curve);
  if (!base) return null;
  const a = normalizeAdjust(adjust);
  if (!a) return base;
  const g = bendOf(a.heavier ?? 0);
  const k = 1 + (a.spread ?? 0) / 100;
  const cut = a.silentBelow ?? 0;
  const top = a.loudest ?? VEL_MAX;
  const T = (y) => {
    if (!(y > 0)) return 0;
    const u = g === 1 ? y : VEL_MAX * Math.pow(y / VEL_MAX, g);
    return Math.min(top, VEL_MAX, Math.max(1, MID + (u - MID) * k));
  };
  const cb = freezeCal(base);
  const xs = new Set(base.in);
  const n = base.in.length;
  // corners: where the squeeze / spread meets 1 or 127 and where the cap starts, as levels of the saved curve
  for (const Y of [1, VEL_MAX, top]) {
    const u = MID + (Y - MID) / k;
    if (!(u > 0 && u < VEL_MAX)) continue;
    const yb = g === 1 ? u : VEL_MAX * Math.pow(u / VEL_MAX, 1 / g);
    for (let i = 1; i < n; i++) {
      const y0 = base.out[i - 1];
      const y1 = base.out[i];
      if (y0 < yb && yb < y1) xs.add(base.in[i - 1] + ((yb - y0) * (base.in[i] - base.in[i - 1])) / (y1 - y0));
    }
  }
  // a squeeze lifts the softest sounding note off 0 at once: a point just after each place the curve leaves 0
  for (let i = 1; i < n; i++) {
    if (base.out[i - 1] === 0 && base.out[i] > 0 && base.in[i - 1] + 0.01 < base.in[i]) xs.add(base.in[i - 1] + 0.01);
  }
  if (g !== 1) {
    for (let x = 0; x < VEL_MAX; x += GRID) xs.add(x);
    xs.add(VEL_MAX);
  }
  let X = [...new Set([...xs].map(round2))];
  if (cut > 0) {
    X = X.filter((x) => x >= cut);
    X.push(cut, cut - 1);
    if (cut - 1 > 0) X.push(0);
    X = [...new Set(X)];
  }
  X.sort((p, q) => p - q);
  const Y = X.map((x) => (x < cut ? 0 : round2(T(calAt(cb, x)))));
  for (let i = 1; i < Y.length; i++) if (Y[i] < Y[i - 1]) Y[i] = Y[i - 1]; // guard against rounding (never fires)
  const r = checkCurve({ in: X, out: Y }, SHAPED_MAX_POINTS);
  return r.ok ? r.curve : base;
}

/**
 * The same curve in at most `max` points (a library curve exported as Pianoteq text, which Rig reads back with at
 * most CAL_MAX_POINTS). Drops, one at a time, the inner point whose removal moves the curve least (measured at
 * every original point it spans), but never the last silent point, so the same key velocities stay silent (a
 * cut-off survives). Removing points of a never-falling curve keeps it never falling.
 * @param {VelocityCurve} curve
 * @param {number} [max]
 * @returns {{curve:VelocityCurve, error:number}} error = the largest change at any whole velocity 1..127
 */
export function simplifyCurve(curve, max = CAL_MAX_POINTS) {
  const ox = curve.in.slice();
  const oy = curve.out.slice();
  const xs = ox.slice();
  const ys = oy.slice();
  const lineAt = (i, x) => ys[i - 1] + ((ys[i + 1] - ys[i - 1]) * (x - xs[i - 1])) / (xs[i + 1] - xs[i - 1]);
  while (xs.length > Math.max(CAL_MIN_POINTS, max)) {
    let best = -1;
    let bestErr = Infinity;
    for (let i = 1; i < xs.length - 1; i++) {
      // touch2-skeptic F1: the last silent point (where the curve leaves 0) stays, so exactly the same key velocities
      // are silent: dropping it (a 1-step "error") made the keys under a cut-off sound at 1 in the export
      if (ys[i] === 0 && ys[i + 1] > 0) continue;
      let e = 0;
      for (let j = 0; j < ox.length; j++) {
        if (ox[j] <= xs[i - 1] || ox[j] >= xs[i + 1]) continue;
        e = Math.max(e, Math.abs(oy[j] - lineAt(i, ox[j])));
      }
      if (e < bestErr) {
        bestErr = e;
        best = i;
      }
    }
    if (best < 0) break; // only the kept silent point is left inside (max < 3)
    xs.splice(best, 1);
    ys.splice(best, 1);
  }
  const out = { in: xs.map(round2), out: ys.map(round2) };
  const a = freezeCal({ in: ox, out: oy });
  const b = freezeCal(out);
  let error = 0;
  for (let v = 1; v <= VEL_MAX; v++) error = Math.max(error, Math.abs(calAt(a, v) - calAt(b, v)));
  return { curve: out, error: round2(error) };
}

/** Key-balance offsets per key and for the black keys: ± this many velocity steps. */
export const BALANCE_MAX = 20;
/** The 88-key strip: A0 (21) .. C8 (108). Offsets outside it are kept (a longer board) but not shown. */
export const KEY_LOW = 21;
export const KEY_HIGH = 108;
const BLACK = new Set([1, 3, 6, 8, 10]);
/**
 * @param {number} note MIDI note
 * @returns {boolean} a black key
 */
export const isBlackKey = (note) => BLACK.has(((note % 12) + 12) % 12);
const offset = (v) => Math.round(Math.min(BALANCE_MAX, Math.max(-BALANCE_MAX, v)));

/**
 * Key balance as stored (settings.keyboards[name].balance): {black?: ±20, keys?: {<MIDI note>: ±20}}, whole velocity
 * steps, zero offsets left out; null when nothing is set. Keys are MIDI note numbers as the keyboard sends them (the
 * physical keys: Rig's transpose and octave come later, in the engine).
 * @param {unknown} raw
 * @returns {{black?:number, keys?:Record<string, number>}|null}
 */
export function normalizeBalance(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  if (fin(raw.black) && offset(raw.black) !== 0) out.black = offset(raw.black);
  if (raw.keys && typeof raw.keys === 'object' && !Array.isArray(raw.keys)) {
    const keys = {};
    for (const [n, v] of Object.entries(raw.keys)) {
      if (!/^\d{1,3}$/.test(n) || Number(n) > VEL_MAX || !fin(v) || offset(v) === 0) continue;
      keys[String(Number(n))] = offset(v);
    }
    const sorted = Object.keys(keys).sort((p, q) => p - q);
    if (sorted.length) out.keys = Object.fromEntries(sorted.map((n) => [n, keys[n]]));
  }
  return Object.keys(out).length ? out : null;
}

/**
 * The offset of every MIDI note (its own + the black-key offset), once per configuration change.
 * @param {object|null} balance
 * @returns {Int8Array|null} 128 offsets, or null when nothing is set
 */
export function compileBalance(balance) {
  const b = normalizeBalance(balance);
  if (!b) return null;
  const off = new Int8Array(128);
  for (let n = 0; n < 128; n++) off[n] = (b.keys?.[n] ?? 0) + (b.black && isBlackKey(n) ? b.black : 0);
  return off;
}

/**
 * A raw velocity with the key's offset, kept in 1..127: an offset never turns a played note silent by itself (a
 * cut-off in the curve after it still can, which is the player's own rule for soft notes).
 * @param {Int8Array|null} off  compileBalance()
 * @param {number} note MIDI note 0..127
 * @param {number} vel raw velocity 1..127
 * @returns {number}
 */
export function balanceVelocity(off, note, vel) {
  if (!off) return vel;
  const v = vel + (off[note] || 0);
  return v < 1 ? 1 : v > VEL_MAX ? VEL_MAX : v;
}

/** Fewest keys "Even out" needs. */
export const EVEN_MIN_KEYS = 8;

/**
 * "Even out" (Kawai VPC / VelPro key offsets): the player plays each key once at the same strength. Each key's
 * median velocity (a key played more than once) is compared with the keyboard's median (the median of the keys'),
 * and the suggested offset moves it there: round(median − key − black offset), within ±BALANCE_MAX. Only the keys
 * played get a suggestion; the player keeps or undoes it.
 * @param {Record<string, number[]>|Map<number, number[]>} hits raw velocities per MIDI note
 * @param {{black?:number}} [o] the black-key offset in force (the suggestion is the key's own part)
 * @returns {{ok:true, keys:Record<string, number>, median:number, low:number, high:number, played:number,
 *   clipped:number[]} | {ok:false, reason:'few', played:number}}
 */
export function evenOut(hits, { black = 0 } = {}) {
  const entries = hits instanceof Map ? [...hits.entries()] : Object.entries(hits || {});
  const meds = [];
  for (const [n, vs] of entries) {
    const note = Number(n);
    const v = velocities(vs);
    if (!Number.isInteger(note) || note < 0 || note > VEL_MAX || !v.length) continue;
    meds.push([note, median(v)]);
  }
  if (meds.length < EVEN_MIN_KEYS) return { ok: false, reason: 'few', played: meds.length };
  const m = median(meds.map(([, v]) => v));
  const keys = {};
  const clipped = [];
  const b = fin(black) ? offset(black) : 0;
  for (const [note, v] of meds.sort((p, q) => p[0] - q[0])) {
    const want = Math.round(m - v - (isBlackKey(note) ? b : 0));
    if (Math.abs(want) > BALANCE_MAX) clipped.push(note);
    if (offset(want) !== 0) keys[String(note)] = offset(want);
  }
  const vals = meds.map(([, v]) => v);
  return { ok: true, keys, median: m, low: Math.min(...vals), high: Math.max(...vals), played: meds.length, clipped };
}

/** Fixed: the velocity every note plays at, per keyboard (settings.keyboards[name].fixed) and per layer. */
export const FIXED_DEFAULT = 100;
/**
 * @param {unknown} v
 * @returns {number|null} a whole velocity 1..127, or null (not a fixed value)
 */
export function validFixed(v) {
  return fin(v) && Number.isInteger(v) && v >= 1 && v <= VEL_MAX ? v : null;
}

/**
 * @typedef {{cal: CompiledCal|null, bal: Int8Array|null, fixed: number|null}} CompiledKeyboard
 */
/**
 * One keyboard's entry compiled for the note path (controller.js keyboardNoteOn), once per change: Fixed, else its
 * key balance, then its shaped curve (velocity + adjust). An older {touch} curve is the controller's (touch-curve.js).
 * @param {object|null|undefined} entry settings.keyboards[name]
 * @returns {CompiledKeyboard|null} null when none of these is set (the keyboard plays as before)
 */
export function compileKeyboard(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const fixed = validFixed(entry.fixed);
  const shaped = entry.velocity ? adjustCurve(entry.velocity, entry.adjust) : null;
  const cal = shaped ? freezeCal(shaped) : null;
  const bal = compileBalance(entry.balance);
  if (fixed === null && !cal && !bal) return null;
  return Object.freeze({ cal, bal, fixed });
}

/**
 * The shaped curve of an entry for drawing (Edit's sparkline, Settings): Fixed as a flat line, else the shaped
 * points; null when the entry has no points.
 * @param {object|null|undefined} entry
 * @returns {CompiledCal|null}
 */
export function keyboardCurve(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const fixed = validFixed(entry.fixed);
  if (fixed !== null) return freezeCal({ in: [0, VEL_MAX], out: [fixed, fixed] });
  const shaped = entry.velocity ? adjustCurve(entry.velocity, entry.adjust) : null;
  return shaped ? freezeCal(shaped) : null;
}

/** Curve library (settings.touchCurves, device-local): at most this many named curves, names this long. */
export const LIBRARY_MAX = 24;
export const LIBRARY_NAME_MAX = 40;

/**
 * A library name as stored (trimmed, inner spaces folded), or null.
 * @param {unknown} v
 * @returns {string|null}
 */
export function validCurveName(v) {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\s+/g, ' ').trim();
  return s && s.length <= LIBRARY_NAME_MAX ? s : null;
}

/**
 * The curve library as stored: [{name, velocity, adjust?}], names unique (case ignored; the first wins), curves
 * valid (an invalid one is dropped, never repaired), at most LIBRARY_MAX. Idempotent.
 * @param {unknown} raw
 * @returns {{name:string, velocity:VelocityCurve, adjust?:object}[]}
 */
export function normalizeLibrary(raw) {
  const out = [];
  if (!Array.isArray(raw)) return out;
  const seen = new Set();
  for (const e of raw) {
    if (out.length >= LIBRARY_MAX) break;
    if (!e || typeof e !== 'object') continue;
    const name = validCurveName(e.name);
    const velocity = validCurve(e.velocity);
    if (!name || !velocity || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const item = { name, velocity };
    const adjust = normalizeAdjust(e.adjust);
    if (adjust) item.adjust = adjust;
    out.push(item);
  }
  return out;
}

/**
 * A library curve (or a keyboard's curve) as Pianoteq text: the shaped curve, in at most CAL_MAX_POINTS points.
 * @param {{velocity:VelocityCurve, adjust?:object|null}} item
 * @returns {{text:string, error:number}|null} error = simplifyCurve's (0 when the shaped curve already fits)
 */
export function curveText(item) {
  const shaped = item && adjustCurve(item.velocity, item.adjust);
  if (!shaped) return null;
  const s = simplifyCurve(shaped);
  return { text: formatVelocity(s.curve), error: s.error };
}
