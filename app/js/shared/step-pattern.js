// SEQ (D106): a place's own step pattern (slots.<i>.steps), played by the native core while keys are held
// (native/core/src/model/notefx, arp 'steps'). A pattern names places in the chord, not pitches, so one pattern fits a
// whole song. Pure: no DOM, no Web Audio. The core's reader is model/patch.cpp parseSteps; both take the same words.
//
// Stored as one word of 8, 16 or 32 steps, four characters each (at most 128):
//   1 which of the held notes: 1 lowest, 2, 3, h highest, a all, o the lowest an octave up; . a rest; - the note before
//     goes on
//   2–3 strength 01..99 (80 = as the key was struck)
//   4 length in tenths of the step, 1..9, 0 = all of it (a held note's last step has its own)
// A rest keeps its strength and length, so one that is switched on again plays as it did.

export const STEP_COUNTS = Object.freeze([8, 16, 32]);
export const STEP_NOTES = Object.freeze(['1', '2', '3', 'h', 'a', 'o']);
export const STEP_REST = '.';
export const STEP_HOLD = '-';
/** The strength at which a step plays as the key was struck. */
export const STEP_EVEN = 80;
const ONE = '[123hao.\\-](?!00)[0-9]{2}[0-9]';
/** The words `slots.<i>.steps` takes; anything else is refused. */
export const STEPS_RE = new RegExp(`^(?:(?:${ONE}){8}|(?:${ONE}){16}|(?:${ONE}){32})$`);
export const STEPS_MAX = 4 * 32;

/** Rig's own starting patterns: `rate` = the speed each is meant for (slots.<i>.arpRate). */
export const STEP_STARTS = Object.freeze([
  { id: 'steady', label: 'Steady eighths', rate: '1/8', steps: 'a847a607a707a627a807a607a727a647' },
  { id: 'dotted', label: 'Dotted pulse', rate: '1/16',
    steps: 'a861-801-807a641-801-807a741-801-807a621-801-807a781-801-801-807' },
  { id: 'offbeat', label: 'Offbeat', rate: '1/8', steps: '.807a766.807a686.807a806.807a706' },
  { id: 'rise', label: 'Slow rise', rate: '1/4', steps: '1580-8002620-8003680-800h760-800' },
  { id: 'line', label: 'Two-bar line', rate: '1/8',
    steps: '1840-8092647h7083667.807260736881800-8093647o7403627h70826073648' },
].map((p) => Object.freeze(p)));
/** What plays when a song has no pattern of its own: absent = this one. */
export const STEPS_DEFAULT = STEP_STARTS[0].steps;

export const validSteps = (v) => typeof v === 'string' && v.length <= STEPS_MAX && STEPS_RE.test(v);

/**
 * @param {*} text a stored pattern; anything else reads as the default one
 * @returns {Array<{note:string, strength:number, length:number}>} strength 1..99, length 1..10 tenths
 */
export function parseSteps(text) {
  const s = validSteps(text) ? text : STEPS_DEFAULT;
  const out = [];
  for (let i = 0; i < s.length; i += 4) {
    out.push({ note: s[i], strength: Number(s.slice(i + 1, i + 3)), length: Number(s[i + 3]) || 10 });
  }
  return out;
}

/** The word of a list of steps (parseSteps' shape); values out of range are brought into it. */
export function formatSteps(steps) {
  const int = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(v) || 0)));
  return steps.map((s) => `${s.note}${String(int(s.strength, 1, 99)).padStart(2, '0')}${int(s.length, 1, 10) % 10}`)
    .join('');
}

/** The pattern at another length: cut, or played again to fill it. */
export function resizeSteps(steps, count) {
  return Array.from({ length: count }, (_, i) => ({ ...steps[i % steps.length] }));
}

/** Quarter notes per step (slots.<i>.arpRate), as the core has them. */
const QUARTERS = Object.freeze({ '1/4': 1, '1/8': 0.5, '1/8t': 1 / 3, '1/16': 0.25, '1/8d': 0.75 });

/**
 * Which steps a song's time signature reaches: a pattern starts again with a bar, so in 3/4 eighths a pattern of 8
 * plays its first 6 (the core's rule, NoteFx::patternPlace).
 * @returns {{used:number, bars:number|null}} bars: whole bars it lasts, null when a step isn't a part of the bar
 */
export function stepsUsed(count, rate, timeSig) {
  const [n, d] = String(timeSig || '4/4').split('/').map(Number);
  const perBar = ((n || 4) * 4) / (d || 4) / (QUARTERS[rate] || 0.5);
  if (Math.abs(perBar - Math.round(perBar)) > 1e-6) return { used: count, bars: null };
  const bar = Math.round(perBar);
  if (count <= bar) return { used: count, bars: 1 };
  const bars = Math.floor(count / bar);
  return { used: bars * bar, bars };
}

/** The starting pattern a song's pattern still is, or null. */
export const startOf = (steps, rate) => STEP_STARTS.find((p) => p.steps === (steps || STEPS_DEFAULT)
  && p.rate === (rate || '1/8')) || null;
