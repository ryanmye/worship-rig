// OUT (D42): the Output picker of a layer (`slots.<i>.output`) or of the drone (`drone.output`): Main, Out 3–4,
// Out 5–6, … (song pair numbers 2..8; Main is stored as absent). A layer on another pair takes its effects with it.
// It was shared by the classic Edit slot and drone panels; D64 (2.0.2) removed them, and the v6 Edit has no Output
// row yet (BACKLOG "D64 follow-ups"), so outputPick has no caller today; settings.js uses pairLabel.
//
// Native only in 2.0 (D42): the row exists only while controller.outputRouting().available is true (the 2.0 core
// answered hello with 'outputs'). The Chrome version (the web engine) never builds it, so its DOM is unchanged.
// A view never calls the engine: the routing state is the controller's, the writes go through ctx.set.
import { h, setText } from './lib.js';

/** Pairs listed even on a 2-channel output, so a song can be set up for the interface it will play on. */
const MIN_LISTED = 4;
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
 * @param {string} o.path                   'slots.<i>.output' or 'drone.output' (a ctx.set path)
 * @param {(song: object) => any} o.read    the stored pair number of a song (undefined = Main)
 * @param {string} o.testid
 * @param {string} [o.what]                 'this sound' / 'the drone' (the words of the row)
 * @param {'ev2'} [o.ns]
 * @param {Element} [o.anchor]              when the row can't be built yet (hello not answered), it goes after this
 * @returns {{el: HTMLElement|null, destroy: () => void}} el = null when output pairs aren't available (yet)
 */
export function outputPick(ctx, { path, read, testid, what = 'this sound', ns = 'ev2', anchor = null } = {}) {
  const ctl = ctx.controller;
  const routing = () => (ctl && typeof ctl.outputRouting === 'function' ? ctl.outputRouting() : null);
  const value = () => {
    const song = typeof ctx.song === 'function' ? ctx.song() : null;
    const v = song ? read(song) : undefined;
    return Number.isInteger(v) && v >= 2 && v <= MAX_PAIRS ? v : 1;
  };
  const offs = [];
  let row = null;
  let sel = null;
  let note = null;
  let lastOpts = '';

  const build = () => {
    const id = `${ns}-out-${Math.random().toString(36).slice(2, 8)}`;
    sel = h('select.select-input', { id, dataset: { outField: path } });
    sel.addEventListener('change', () => {
      const n = Number(sel.value);
      ctx.set(path, n > 1 ? n : null);
    });
    note = h(`small.${ns}-out-note`, { 'aria-live': 'polite' });
    row = h(`div.${ns}-out`, { 'data-testid': testid },
      h('div.select', {}, h('label.select-label', { for: id, text: 'Output' }), sel),
      note);
    offs.push(ctx.subscribe(render));
    render();
    return row;
  };

  function render() {
    if (!row) return;
    const r = routing();
    if (!r) return;
    const want = value();
    const shown = Math.min(MAX_PAIRS, Math.max(MIN_LISTED, r.pairs, want));
    const opts = [];
    for (let p = 1; p <= shown; p++) {
      const here = p <= r.pairs;
      opts.push({ value: String(p), label: pairLabel(p, r.names) + (here ? '' : ' (not on this output)') });
    }
    const key = JSON.stringify(opts);
    if (key !== lastOpts) {
      lastOpts = key;
      sel.replaceChildren(...opts.map((o) => h('option', { value: o.value }, o.label)));
    }
    if (sel.value !== String(want)) sel.value = String(want);
    const missing = want > r.pairs;
    let text = '';
    if (missing) text = `This output has no ${pairLabel(want)}: ${what} plays on Main until it does.`;
    else if (want > 1) {
      text = `${what[0].toUpperCase()}${what.slice(1)} plays on ${pairLabel(want, r.names)}, with its own effects.`;
    }
    setText(note, text);
    row.classList.toggle('warn', missing);
  }

  let el = null;
  const r0 = routing();
  if (r0 && r0.available) el = build();
  if (ctl && typeof ctx.listen === 'function') {
    offs.push(ctx.listen(ctl, 'output-routing', () => {
      const r = routing();
      if (!row && r && r.available && anchor && anchor.parentNode) anchor.after(build());
      else render();
    }));
  }
  return {
    el,
    destroy() {
      for (const off of offs.splice(0)) if (typeof off === 'function') off();
    },
  };
}
