// KBD (D42): a layer's "Played from" pickers, Keyboard (`slots.<i>.keyboard`, a MIDI device name) and Channel
// (`slots.<i>.channel`, 1–16); both absent = Any. Shared by the Edit slot panel (views/edit/panels/slot.js, Where it
// plays) and the v6 Edit › Range (views/v6/edit/instrument.js).
//
// Native only in 2.0 (D42): the row exists only while controller.keyboardRouting().available is true (the 2.0 core
// answered hello with 'noteSource'). The Chrome version (the web engine) never builds it, so its DOM is unchanged.
// A view never calls the engine: the routing state is the controller's, the writes go through ctx.set.
import { h, setText, wordSlider } from './lib.js';

/** The Any choice's option value (the store keeps Any as an absent field). */
const ANY = '';

/**
 * Short text for a summary ("FP-10 · channel 2"), or '' when the layer plays from any keyboard on any channel.
 * @param {object|null|undefined} slot
 * @returns {string}
 */
export function layerInputText(slot) {
  if (!slot) return '';
  const kb = typeof slot.keyboard === 'string' && slot.keyboard ? slot.keyboard : '';
  const ch = Number.isInteger(slot.channel) ? slot.channel : 0;
  if (!kb && !ch) return '';
  if (!ch) return kb;
  return kb ? `${kb} · channel ${ch}` : `Channel ${ch}`;
}

/**
 * Mount the Played from row for slot `i`.
 * @param {object} ctx  the panel ctx (set, subscribe, listen, controller, song)
 * @param {object} o
 * @param {number} o.i                      slot index
 * @param {(slot: object) => any} [o.slotOf] the slot of a song (default: song.patch.slots[i])
 * @param {'ev2'|'v6e'} [o.ns]              class prefix of the view ('ev2' Edit, 'v6e' v6 Edit)
 * @param {Element} [o.anchor]              when the row can't be built yet (hello not answered), it is inserted
 *                                          after this element once it can
 * @returns {{el: HTMLElement|null, destroy: () => void}} el = null when routing isn't available (yet)
 */
export function layerInput(ctx, { i, slotOf, ns = 'ev2', anchor = null } = {}) {
  const ctl = ctx.controller;
  const routing = () => (ctl && typeof ctl.keyboardRouting === 'function' ? ctl.keyboardRouting() : null);
  const slot = () => {
    const song = typeof ctx.song === 'function' ? ctx.song() : null;
    return slotOf ? slotOf(song) : song?.patch?.slots?.[i] ?? null;
  };
  const offs = [];
  let row = null;
  let kbSel = null;
  let chSel = null;
  let note = null;
  let lastOpts = '';

  const build = () => {
    const id = `${ns}-from-${i}-${Math.random().toString(36).slice(2, 8)}`;
    kbSel = h('select.select-input', { id: `${id}-k`, dataset: { kbdField: 'keyboard' } });
    chSel = h('select.select-input', { id: `${id}-c`, dataset: { kbdField: 'channel' } });
    chSel.append(h('option', { value: ANY }, 'Any channel'));
    for (let c = 1; c <= 16; c++) chSel.append(h('option', { value: String(c) }, `Channel ${c}`));
    kbSel.addEventListener('change', () => ctx.set(`slots.${i}.keyboard`, kbSel.value === ANY ? null : kbSel.value));
    chSel.addEventListener('change', () => {
      ctx.set(`slots.${i}.channel`, chSel.value === ANY ? null : Number(chSel.value));
    });
    note = h(`small.${ns}-from-note`, { 'aria-live': 'polite' });
    row = h(`div.${ns}-from`, { dataset: { kbd: String(i) }, 'data-testid': `${ns}-from-${i}` },
      h(`span.${ns}-from-h`, {}, h('b', { text: 'Played from' }), ' ',
        h('em', { text: '· which keyboard and MIDI channel play this sound' })),
      h(`div.${ns}-from-ctls`, {},
        h('div.select', {}, h('label.select-label', { for: kbSel.id, text: 'Keyboard' }), kbSel),
        h('div.select', {}, h('label.select-label', { for: chSel.id, text: 'Channel' }), chSel)),
      note);
    offs.push(ctx.subscribe(render));
    render();
    return row;
  };

  function render() {
    if (!row) return;
    const r = routing();
    const sl = slot();
    if (!r || !sl) return;
    const want = typeof sl.keyboard === 'string' ? sl.keyboard : '';
    const names = r.inputs.map((x) => x.name);
    const opts = [{ value: ANY, label: 'Any keyboard' }, ...names.map((n) => ({ value: n, label: n }))];
    // a keyboard this song names that isn't plugged in stays choosable (and shown), so the song keeps it
    if (want && !names.includes(want)) opts.push({ value: want, label: `${want} (not connected)` });
    const key = JSON.stringify(opts);
    if (key !== lastOpts) {
      lastOpts = key;
      kbSel.replaceChildren(...opts.map((o) => h('option', { value: o.value }, o.label)));
    }
    if (kbSel.value !== want) kbSel.value = want;
    const ch = Number.isInteger(sl.channel) ? String(sl.channel) : ANY;
    if (chSel.value !== ch) chSel.value = ch;
    const heard = r.inputs.find((x) => x.name === want);
    let text = '';
    if (want && !heard) text = `${want} isn’t connected: this sound plays from any keyboard until it is.`;
    else if (want && !heard.listened) {
      text = 'Rig listens to one keyboard: choose All inputs in Settings › Keyboards & MIDI to play this from '
        + `${want}. Until then it plays from any keyboard.`;
    } else if (want || ch) {
      // KBD2 (D50): the on-screen and computer keys play every layer, so this one can be tried from here
      text = `Only ${layerInputText(sl)} plays this sound (the on-screen keys play it too).`;
    }
    setText(note, text);
    row.classList.toggle('warn', !!want && (!heard || !heard.listened));
  }

  let el = null;
  const r0 = routing();
  if (r0 && r0.available) el = build();
  if (ctl && typeof ctx.listen === 'function') {
    offs.push(ctx.listen(ctl, 'keyboard-routing', () => {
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

/** TOUCH2 (D48): a layer's default Fixed value (absent = 100, the fixed curve of SPEC §2). */
const FIXED_DEFAULT = 100;

/**
 * TOUCH2 (D48): "Plays at", a Fixed layer's own value 1..127 (`slots.<i>.fixedVelocity`; 100 = absent). Shared by the
 * Edit slot panel (Response) and the v6 Edit › Touch. Built only while the layer's Response is Fixed (inserted after
 * `anchor`, removed when it changes), so a song without a Fixed layer has the DOM it had.
 * @param {object} ctx  the panel ctx (set, subscribe, song)
 * @param {object} o
 * @param {number} o.i
 * @param {(song: object) => any} [o.slotOf]
 * @param {Element} o.anchor  the row goes right after it
 * @returns {{readonly el: HTMLElement|null, destroy: () => void}}
 */
export function layerFixed(ctx, { i, slotOf, anchor } = {}) {
  const slot = () => {
    const song = typeof ctx.song === 'function' ? ctx.song() : null;
    return slotOf ? slotOf(song) : song?.patch?.slots?.[i] ?? null;
  };
  let ws = null;
  let row = null;
  const valueOf = (sl) => (Number.isInteger(sl?.fixedVelocity) ? sl.fixedVelocity : FIXED_DEFAULT);
  function render() {
    const sl = slot();
    const fixed = !!sl && sl.velocityCurve === 'fixed';
    if (!fixed) {
      if (row) {
        ws.destroy();
        row.remove();
        row = null;
        ws = null;
      }
      return;
    }
    if (!row) {
      if (!anchor || !anchor.parentNode) return;
      ws = wordSlider({
        label: 'Plays at', min: 1, max: 127, step: 1, default: FIXED_DEFAULT, ends: ['soft', 'loud'],
        format: (v) => `${Math.round(v)} of 127`, value: valueOf(sl),
        onChange: (v) => ctx.set(`slots.${i}.fixedVelocity`, Math.round(v) === FIXED_DEFAULT ? null : Math.round(v)),
      });
      ws.input.dataset.testid = `fixed-velocity-${i}`;
      row = h('div.layer-fixed', { dataset: { fixed: String(i) } }, ws.el,
        // touch2-skeptic O1: a press the keyboard's curve makes silent (Silent below, a curve that starts at 0)
        // sends no note at all, so it stays silent here too: said, not hidden
        h('small.layer-fixed-note', { text: 'Every note of this sound plays at this strength, whatever your keyboard '
          + 'sends (its touch curve doesn’t apply; a press its Silent below makes silent stays silent).' }));
      anchor.after(row);
    }
    if (ws.get() !== valueOf(sl)) ws.set(valueOf(sl));
  }
  const off = typeof ctx.subscribe === 'function' ? ctx.subscribe(render) : null;
  render();
  return {
    get el() {
      return row;
    },
    destroy() {
      if (typeof off === 'function') off();
      if (ws) ws.destroy();
      if (row) row.remove();
      row = null;
      ws = null;
    },
  };
}
