// KNOB (D109): one big knob per sound (slots.<i>.knob; shared/one-knob.js says what it moves). A small dial on every strip
// and beside the sound's name in Edit: drag it with the mouse, or tap it for the big one with its words, two buttons and
// "As saved". A finger, anybody under Perform lock, and the mouse on a narrow strip only open the big one: there the small
// dial is a few pixels from the fader's thumb, and the row of strips is swiped sideways over it.
// The dial draws and reports; who owns it writes (Perform through the shell's setSlot, Edit through ctx.set).
import { h, setText, disposer } from '../components/util.js';
import { knobEnds, knobOf, knobWord } from '../../shared/one-knob.js';
import { button, popover } from './lib.js';

const SVG = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs) => {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
};
/** Degrees from the top to either end. */
const SWEEP = 135;
/** Pixels of drag from the middle to an end. */
const TRAVEL = 110;
/** One press of an end's button, one arrow key. */
const STEP = 0.1;
const KEY_STEP = 0.05;
const point = (deg, r) => {
  const a = ((deg - 90) * Math.PI) / 180;
  return `${(50 + r * Math.cos(a)).toFixed(2)} ${(50 + r * Math.sin(a)).toFixed(2)}`;
};
const arc = (from, to, r) => (Math.abs(to - from) < 0.5 ? ''
  : `M ${point(from, r)} A ${r} ${r} 0 ${Math.abs(to - from) > 180 ? 1 : 0} ${to > from ? 1 : 0} ${point(to, r)}`);
const tidy = (v) => {
  const x = Math.round(Math.min(1, Math.max(-1, v)) * 100) / 100;
  return knobOf(x);
};

/**
 * @param {{onChange:(v:number) => void, onTap?:() => void, testid?:string, big?:boolean, tapOnly?:(touch:boolean) => boolean}} o
 *   tapOnly: this press can't turn it (asked at each one)
 * @returns {{el:HTMLElement, set(v:number, meta:object|null, name:string):void, get():number, setDisabled(b:boolean):void,
 *   cancelDrag():void, destroy():void}}
 */
export function knobDial(o) {
  const d = disposer();
  const face = svg('svg', { viewBox: '0 0 100 100', 'aria-hidden': 'true' });
  const fill = svg('path', { class: 'v6-kn-fill', d: '' });
  const hand = svg('line', { class: 'v6-kn-hand', x1: 50, y1: 24, x2: 50, y2: 38 });
  face.append(svg('path', { class: 'v6-kn-track', d: arc(-SWEEP, SWEEP, 42) }), fill,
    svg('circle', { class: 'v6-kn-cap', cx: 50, cy: 50, r: 30 }), svg('line', { class: 'v6-kn-mid', x1: 50, y1: 2, x2: 50, y2: 7 }), hand);
  const el = h(`div.v6-kn${o.big ? '.big' : ''}`, { role: 'slider', tabindex: '0', 'aria-valuemin': '-100', 'aria-valuemax': '100',
    'data-testid': o.testid });
  el.append(face);
  let value = 0;
  let meta = null;
  let off = false;
  let drag = null; // {id, x, y, from, moved}
  const paint = () => {
    const deg = value * SWEEP;
    fill.setAttribute('d', arc(0, deg, 42));
    hand.setAttribute('transform', `rotate(${deg.toFixed(1)} 50 50)`);
    el.classList.toggle('turned', value !== 0);
    el.setAttribute('aria-valuenow', String(Math.round(value * 100)));
    el.setAttribute('aria-valuetext', knobWord(value, meta));
  };
  const turn = (v) => {
    const to = tidy(v);
    if (to === value) return;
    value = to;
    paint();
    o.onChange(to);
  };
  d.listen(el, 'pointerdown', (e) => {
    // Ctrl-click is the Mac's right-click: no release may follow it
    if (off || (drag && !drag.still) || (e.pointerType === 'mouse' && (e.button !== 0 || e.ctrlKey))) return;
    const still = !!o.tapOnly?.(e.pointerType === 'touch');
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, from: value, moved: false, still };
    if (!still) el.setPointerCapture?.(e.pointerId);
  });
  d.listen(el, 'pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (e.pointerType === 'mouse' && e.buttons === 0) { // released where nobody saw it (another app, a menu)
      drag = null;
      return;
    }
    const by = (e.clientX - drag.x) - (e.clientY - drag.y);
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
    drag.moved = true;
    if (drag.still) return;
    e.preventDefault();
    turn(drag.from + by / TRAVEL);
  });
  let tapped = false;
  const end = (e, up) => {
    if (!drag || e.pointerId !== drag.id) return;
    tapped = up && !drag.moved;
    drag = null;
    // as the faders: a press leaves no focus behind, or the next ← / → of a page turner would turn it, not the song
    queueMicrotask(() => el.blur());
  };
  d.listen(el, 'pointerup', (e) => end(e, true));
  d.listen(el, 'pointercancel', (e) => end(e, false));
  // with the click, not before it: on a touch screen the click that follows would press what has opened under the finger
  d.listen(el, 'click', () => {
    if (!tapped || off) return;
    tapped = false;
    o.onTap?.();
  });
  d.listen(el, 'keydown', (e) => {
    if (off) return;
    const by = { ArrowRight: KEY_STEP, ArrowUp: KEY_STEP, ArrowLeft: -KEY_STEP, ArrowDown: -KEY_STEP }[e.key];
    if (o.tapOnly?.(false) && e.key !== 'Enter' && e.key !== ' ') return;
    if (by) turn(value + by);
    else if (e.key === 'Home') turn(-1);
    else if (e.key === 'End') turn(1);
    else if (e.key === '0' || e.key === 'Delete' || e.key === 'Backspace') turn(0);
    else if ((e.key === 'Enter' || e.key === ' ') && o.onTap) o.onTap();
    else return;
    e.preventDefault();
    e.stopPropagation(); // ← / → are Prev / Next song elsewhere
  });
  paint();
  return {
    el,
    set(v, m, name) {
      meta = m;
      el.setAttribute('aria-label', `${name} tone: ${knobEnds(meta).join(' or ')}`);
      if (!drag) value = knobOf(v);
      paint();
    },
    get: () => value,
    setDisabled(b) {
      off = !!b;
      el.setAttribute('aria-disabled', String(off));
      el.tabIndex = off ? -1 : 0;
    },
    /** A song switch or a lock under the finger: the rest of the drag does nothing. */
    cancelDrag() {
      drag = null;
    },
    destroy() {
      d.dispose();
      el.remove();
    },
  };
}

/**
 * The knob of one sound: the small dial, its word, and the big one in a popover.
 * @param {{host:HTMLElement, beside?:() => HTMLElement, color?:() => string, small?:boolean, write:(v:number) => void,
 *   testid:string, locked?:() => boolean, tight?:() => boolean}} o  tight: too near another control to drag it here; small: only the end's name under it (a strip has little room; the dial shows how far)
 * @returns {{el:HTMLElement, set(slot:object|null, meta:object|null, name:string):void, setDisabled(b:boolean):void,
 *   cancelDrag():void, close():void, destroy():void}}
 */
export function oneKnob(o) {
  let meta = null;
  let name = '';
  let pop = null;
  const dial = knobDial({ testid: o.testid, tapOnly: (touch) => touch || !!o.locked?.() || !!o.tight?.(), onTap: () => (pop ? pop.close() : open()), onChange: (v) => {
    say();
    o.write(v);
  } });
  dial.el.setAttribute('aria-haspopup', 'dialog');
  dial.el.title = 'Turn it: drag. Tap for the big one.';
  const word = h('span.v6-kn-word', { 'aria-hidden': 'true' });
  const el = h('div.v6-knob', {}, dial.el, word);
  const cap = (s) => s[0].toUpperCase() + s.slice(1);
  function say() {
    const v = dial.get();
    const end = knobEnds(meta)[v < 0 ? 0 : 1];
    setText(word, !v ? 'Tone' : o.small ? cap(end) : knobWord(v, meta));
  }
  function open() {
    pop = popover({
      host: o.host, anchor: dial.el, ...(o.beside ? { beside: o.beside() } : {}), label: `${name} tone`,
      className: 'v6-kn-pop', testid: `${o.testid}-pop`,
      build(body, pd, close) {
        const [left, right] = knobEnds(meta);
        if (o.color) body.style.setProperty('--c', o.color());
        const big = knobDial({ big: true, testid: `${o.testid}-big`, onChange: (v) => {
          dial.set(v, meta, name);
          show();
          say();
          o.write(v);
        } });
        pd.add(() => big.destroy());
        const state = h('p.v6-kn-state', { 'aria-live': 'polite', 'data-testid': `${o.testid}-state` });
        const to = (v) => {
          dial.set(v, meta, name);
          say();
          o.write(tidy(v));
          show();
        };
        const less = button(pd, '.v6-kn-end', cap(left), { 'data-testid': `${o.testid}-less` });
        const more = button(pd, '.v6-kn-end', cap(right), { 'data-testid': `${o.testid}-more` });
        pd.listen(less, 'click', () => to(tidy(dial.get() - STEP)));
        pd.listen(more, 'click', () => to(tidy(dial.get() + STEP)));
        const back = button(pd, '', 'As saved', { 'data-testid': `${o.testid}-back` });
        pd.listen(back, 'click', () => to(0));
        const done = button(pd, '.primary', 'Done', {});
        pd.listen(done, 'click', close);
        const show = () => {
          big.set(dial.get(), meta, name);
          setText(state, knobWord(dial.get(), meta));
          back.disabled = dial.get() === 0;
        };
        body.append(h('div.v6-pop-h', {}, name, h('span', { text: ' tone' })), h('div.v6-kn-row', {}, less, big.el, more), state,
          h('div.v6-prow', {}, back, done));
        show();
        return show;
      },
      onClose: () => {
        pop = null;
      },
    });
  }
  return {
    el,
    set(slot, m, n) {
      meta = m;
      name = n;
      dial.set(slot?.knob ?? 0, m, n);
      say();
      pop?.render();
    },
    setDisabled(b) {
      dial.setDisabled(b);
      if (b) pop?.close();
    },
    cancelDrag: () => dial.cancelDrag(),
    close: () => pop?.close(),
    destroy() {
      pop?.close();
      dial.destroy();
      el.remove();
    },
  };
}
