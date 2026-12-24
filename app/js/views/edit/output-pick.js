// OUT (D42): the Output picker of a layer (`slots.<i>.output`) or of the drone (`drone.output`): Main, Out 3–4,
// Out 5–6, … (song pair numbers 2..8; Main is stored as absent). A layer on another pair takes its effects with it.
// In v6 Edit › a sound › Advanced and Edit › Drone › Behaviour since 2.10: D64 (2.0.2) had removed it with the classic
// panels, and until then no screen could route a sound (D101). settings.js uses pairLabel.
//
// The row shows only while the engine plays on output pairs (the 2.0 core) and there is something to choose: an
// interface with more than two outputs, or a song that asks for one already. A view never calls the engine: the routing
// state is the controller's, the writes go through ctx.set.
import { h, setText } from './lib.js';

const MAX_PAIRS = 8;

/**
 * "Out 3–4" (pair 2), with the interface's own name when it has one ("Out 3–4: Pads to FOH").
 * @param {number} pair  song pair number 1..8 (1 = Main)
 * @param {Object<string,string>} [names] settings.outputNames of the current interface
 * @returns {string}
 */
export function pairLabel(pair, names = {}) {
  if (!(pair > 1)) return 'Main';
  const base = `Out ${2 * pair - 1}–${2 * pair}`;
  const n = names && names[String(pair)];
  return n ? `${base}: ${n}` : base;
}

/**
 * Mount the Output row.
 * @param {object} ctx  the panel ctx (set, subscribe, listen, controller, song)
 * @param {object} o
 * @param {string} o.path                   'slots.<i>.output' or 'song.drone.output' (a ctx.set path)
 * @param {(song: object) => any} o.read    the stored pair number of a song (undefined = Main)
 * @param {string} o.testid
 * @param {string} [o.what]                 'this sound' / 'the drone' (the words of the row)
 * @returns {{el: HTMLElement, destroy: () => void}} el is hidden while there is nothing to choose
 */
export function outputPick(ctx, { path, read, testid, what = 'this sound' }) {
  const ctl = ctx.controller;
  const id = `out-${Math.random().toString(36).slice(2, 8)}`;
  const sel = h('select.select-input', { id });
  const note = h('small.v6e-out-note', { 'aria-live': 'polite' });
  const row = h('div.v6e-out', { 'data-testid': testid, hidden: true },
    h('div.select', {}, h('label.select-label', { for: id, text: 'Output' }), sel), note);
  let lastOpts = '';
  sel.addEventListener('change', () => {
    const n = Number(sel.value);
    ctx.set(path, n > 1 ? n : null);
  });
  function render() {
    const r = typeof ctl?.outputRouting === 'function' ? ctl.outputRouting() : null;
    const song = ctx.song?.();
    const v = song ? read(song) : undefined;
    const want = Number.isInteger(v) && v >= 2 && v <= MAX_PAIRS ? v : 1;
    row.hidden = !r?.available || (r.pairs < 2 && want === 1);
    if (row.hidden) return;
    const missing = want > r.pairs;
    const opts = [];
    for (let p = 1; p <= Math.min(MAX_PAIRS, Math.max(r.pairs, want)); p++) {
      if (p > r.pairs && p !== want) continue;
      opts.push({ value: String(p), label: pairLabel(p, r.names) + (p > r.pairs ? ' (not on this output)' : '') });
    }
    const key = JSON.stringify(opts);
    if (key !== lastOpts) {
      lastOpts = key;
      sel.replaceChildren(...opts.map((o) => h('option', { value: o.value }, o.label)));
    }
    sel.value = String(want);
    const What = what[0].toUpperCase() + what.slice(1);
    setText(note, missing ? `This output has no ${pairLabel(want)}: ${what} plays on Main until it does.`
      : want > 1 ? `${What} plays on ${pairLabel(want, r.names)}, with its own effects.` : '');
    row.classList.toggle('warn', missing);
  }
  render();
  const offs = [ctx.subscribe(render), ctl ? ctx.listen?.(ctl, 'output-routing', render) : null];
  return {
    el: row,
    destroy() {
      for (const off of offs.splice(0)) if (typeof off === 'function') off();
    },
  };
}
