// SURROUND (Rig 2.5, D75): the one switch for a plugin's music around the listener: Off / Headphones / Speakers, for the
// audio output in use. Settings › Sound has it, and a plugin's panel where the plugin asks for it (panel item `surround`);
// both show and change the same setting (controller.surroundState / setSurround). Hidden where the engine has none (Chrome,
// the iPad, a remote).
import { h, setText, disposer } from './components/util.js';
import { segmented } from './components/buttons.js';

/** The three choices and the line each one shows. */
export const SURROUND_CHOICES = Object.freeze([
  { value: 'off', label: 'Off', line: 'As the song is mixed' },
  { value: 'headphones', label: 'Headphones', line: 'Sounds all around you' },
  { value: 'speakers', label: 'Speakers', line: 'Wide and deep' },
]);
/** Under Mono output nothing is placed; a press of the other two turns it off (controller.setSurround). */
export const SURROUND_MONO = 'Mono output is on. Headphones or Speakers turns it off.';

/** @param {object} st controller.surroundState() @returns {string} the line under the switch */
export function surroundLine(st) {
  if (st.mono) return SURROUND_MONO;
  return (SURROUND_CHOICES.find((c) => c.value === st.choice) || SURROUND_CHOICES[0]).line;
}

/**
 * @param {object} controller
 * @param {{className?:string, gate?:(button:HTMLElement) => void, allow?:() => boolean, onState?:(st:object) => void}} [o]
 *   gate: marks each button (the panel's Perform Lock hold); allow: whether a click counts now; onState: on every change
 * @returns {{el:HTMLElement, pick:(mode:string) => void, destroy:() => void}}
 */
export function surroundSwitch(controller, o = {}) {
  const d = disposer();
  const state = () => controller?.surroundState?.() || { available: false, choice: 'off', mode: 'off', mono: false };
  const line = h('p.surround-line', { 'data-testid': 'surround-line', role: 'status', 'aria-live': 'polite' });
  const seg = segmented({
    label: 'Surround', options: SURROUND_CHOICES.map(({ value, label }) => ({ value, label })), className: o.className,
    onChange: (v) => {
      if (o.allow && !o.allow()) return render();
      return pick(v);
    },
  });
  seg.el.dataset.testid = 'surround';
  for (const b of seg.el.querySelectorAll('button')) o.gate?.(b);
  const el = h('div.surround-switch', {}, seg.el, line);
  function render() {
    const st = state();
    el.hidden = !st.available;
    seg.set(st.mode); // what plays: Off under Mono output, so a press of the kept choice counts too
    setText(line, surroundLine(st));
    o.onState?.(st);
  }
  function pick(mode) {
    controller.setSurround(mode);
    render();
  }
  if (controller?.addEventListener) d.listen(controller, 'surround', render);
  render();
  return {
    el,
    pick,
    destroy() {
      d.dispose();
      seg.destroy();
    },
  };
}
