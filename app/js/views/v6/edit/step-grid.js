// SEQ (D106): the row of steps of a place's own pattern (Edit › an instrument › Chord & Arp › Step pattern). One draws
// with a finger: a bar's height is the step's strength, dragged down to the floor it rests. A tap picks a step; what it
// plays and how long is chosen under the row (instrument.js). The pattern's words are shared/step-pattern.js.
import { h, setText } from '../../edit/lib.js';
import { STEP_REST, STEP_HOLD } from '../../../shared/step-pattern.js';

/** Short words under the bars, long ones for a screen reader. */
export const STEP_WORDS = Object.freeze({
  1: ['Low', 'lowest note'], 2: ['2nd', 'second note'], 3: ['3rd', 'third note'], h: ['High', 'highest note'],
  a: ['All', 'all notes'], o: ['Oct', 'lowest note, an octave up'], [STEP_REST]: ['', 'rest'],
  [STEP_HOLD]: ['', 'goes on'],
});
const FLOOR = 6; // drawn lower than this, a step rests
const MOVE = 5; // px a finger may shake and still tap

/**
 * @param {{onChange:(steps:Array) => void, onSelect:(i:number) => void}} o
 * @returns {{el:HTMLElement, set(steps:Array, o:{used:number, beat:number}):void, select(i:number):void,
 *   selected():number, cancelDrag():void, destroy():void}}  used: the steps that play in the song's meter; beat: steps
 *   per beat
 */
export function stepGrid({ onChange, onSelect }) {
  const el = h('div.v6e-steps', { role: 'group', 'aria-label': 'Steps', 'data-testid': 'v6e-steps' });
  let steps = [];
  let cells = [];
  let sel = 0;
  let drag = null;

  const strengthOf = (i) => {
    for (let k = i; k >= 0; k--) if (steps[k].note !== STEP_HOLD) return steps[k].note === STEP_REST ? 0 : steps[k].strength;
    return 0;
  };
  const paint = (o) => {
    cells.forEach((c, i) => {
      const s = steps[i];
      const rest = s.note === STEP_REST;
      const hold = s.note === STEP_HOLD;
      const goesOn = steps[i + 1]?.note === STEP_HOLD && !rest;
      if (o) {
        c.classList.toggle('unused', i >= o.used);
        c.classList.toggle('beat', Math.abs(i / o.beat - Math.round(i / o.beat)) < 1e-6);
      }
      c.classList.toggle('rest', rest);
      c.classList.toggle('hold', hold);
      c.classList.toggle('on', i === sel);
      c.style.setProperty('--h', `${strengthOf(i)}%`);
      c.style.setProperty('--w', `${goesOn ? 100 : s.length * 10}%`);
      c.classList.toggle('joined', goesOn);
      setText(c._word, STEP_WORDS[s.note][0]);
      c.tabIndex = i === sel ? 0 : -1;
      c.setAttribute('aria-valuenow', String(rest || hold ? 0 : s.strength));
      c.setAttribute('aria-valuetext', `${STEP_WORDS[s.note][1]}${rest || hold ? '' : `, strength ${s.strength}`}${
        i >= (o ? o.used : cells.length) ? ', not played in this meter' : ''}`);
    });
  };
  const build = (n) => {
    cells = Array.from({ length: n }, (_, i) => {
      const word = h('span.v6e-step-w');
      const c = h('div.v6e-step', { role: 'slider', 'aria-label': `Step ${i + 1}`, 'aria-valuemin': '0',
        'aria-valuemax': '99', 'aria-orientation': 'vertical', dataset: { step: String(i) } },
      h('span.v6e-step-t', {}, h('i')), word);
      c._word = word;
      return c;
    });
    el.replaceChildren(...Array.from({ length: n / 8 }, (_, g) => h('div.v6e-step8', {}, ...cells.slice(8 * g, 8 * g + 8))));
  };
  const change = (i, patch) => {
    steps = steps.map((s, k) => (k === i ? { ...s, ...patch } : s));
  };
  /** What a rest drawn up again plays: the nearest note before it, else after it. */
  const noteNear = (i) => {
    for (let d = 1; d < steps.length; d++) {
      const s = steps[(i - d + steps.length) % steps.length];
      if (s.note !== STEP_REST && s.note !== STEP_HOLD) return s.note;
    }
    return 'a';
  };
  const strength = (i, v) => {
    if (steps[i].note === STEP_HOLD) return false; // it has no strike of its own
    const now = Math.min(99, Math.max(0, Math.round(v)));
    if (now < FLOOR) {
      if (steps[i].note === STEP_REST) return false;
      change(i, { note: STEP_REST });
      return true;
    }
    if (steps[i].note !== STEP_REST && steps[i].strength === now) return false;
    change(i, { strength: now, ...(steps[i].note === STEP_REST ? { note: noteNear(i) } : {}) });
    return true;
  };
  const pick = (i, focus) => {
    sel = i;
    paint();
    if (focus) cells[i].focus();
    onSelect(i);
  };

  // drawing: the boxes are read once at the start, so a finger that runs fast still finds every step on its way
  const at = (x, y) => {
    let best = 0;
    let far = Infinity;
    drag.boxes.forEach((b, i) => {
      const d = Math.hypot(Math.max(b.left - x, 0, x - b.right), 2 * Math.max(b.top - y, 0, y - b.bottom));
      if (d < far) [far, best] = [d, i];
    });
    return best;
  };
  const draw = (x, y) => {
    const i = at(x, y);
    const level = (k) => {
      const t = drag.tracks[k];
      return ((t.bottom - y) / t.height) * 100;
    };
    let did = strength(i, level(i));
    const from = drag.last;
    if (from !== null && drag.boxes[from].top === drag.boxes[i].top) {
      for (let k = Math.min(from, i) + 1; k < Math.max(from, i); k++) did = strength(k, level(k)) || did;
    }
    drag.last = i;
    sel = i;
    if (did) onChange(steps);
    paint();
  };
  const down = (ev) => {
    const c = ev.target.closest?.('.v6e-step');
    if (!c || drag || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
    ev.preventDefault();
    drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, cell: Number(c.dataset.step), moved: false, last: null,
      boxes: cells.map((k) => k.getBoundingClientRect()),
      tracks: cells.map((k) => k.firstElementChild.getBoundingClientRect()) };
    try {
      el.setPointerCapture(ev.pointerId);
    } catch {
      /* a pointer that is gone already */
    }
  };
  const move = (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    if (!drag.moved) {
      if (Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) < MOVE) return;
      drag.moved = true;
    }
    draw(ev.clientX, ev.clientY);
  };
  const up = (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    const { moved, cell } = drag;
    drag = null;
    if (!moved && ev.type === 'pointerup') pick(cell, true);
    else onSelect(sel);
  };
  const key = (ev) => {
    const c = ev.target.closest?.('.v6e-step');
    if (!c || ev.metaKey || ev.ctrlKey || ev.altKey) return;
    const i = Number(c.dataset.step);
    const to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: cells.length - 1 }[ev.key];
    const by = { ArrowUp: 5, ArrowDown: -5 }[ev.key];
    if (to === undefined && by === undefined) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (to !== undefined) pick(Math.min(cells.length - 1, Math.max(0, to)), true);
    else if (strength(i, (steps[i].note === STEP_REST ? 0 : steps[i].strength) + (steps[i].note === STEP_REST && by > 0
      ? FLOOR : by))) {
      onChange(steps);
      paint();
      onSelect(i);
    }
  };
  const on = [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', up], ['keydown', key]];
  for (const [t, fn] of on) el.addEventListener(t, fn);

  return {
    el,
    set(next, o) {
      if (drag && next.length !== steps.length) drag = null;
      steps = next.map((s) => ({ ...s }));
      if (cells.length !== steps.length) build(steps.length);
      sel = Math.min(sel, steps.length - 1);
      paint(o);
    },
    select: (i) => pick(i, false),
    selected: () => sel,
    cancelDrag() {
      drag = null;
    },
    destroy() {
      for (const [t, fn] of on) el.removeEventListener(t, fn);
      el.remove();
    },
  };
}
