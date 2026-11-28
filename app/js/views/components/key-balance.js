// Settings › Keyboards & MIDI › Your keyboards › Touch… › Key balance (TOUCH2, DECISIONS D48; the Studiologic SL88's
// black / white balance and per-key sensitivity, Kawai VPC / VelPro key offsets). One MIDI keyboard's:
//   - Black keys: one offset for every black key (±20 velocity steps);
//   - the 88-key strip (A0..C8): each key's own offset (±20), shown as a bar up (louder) or down (softer). A key is
//     picked by a click, the arrow keys (roving focus: ← → move, ↑ ↓ ±1, Shift ±5) or by playing it;
//   - Even out…: the player plays each key once at the same strength; each key's offset is suggested toward the
//     keyboard's median (shared/velocity-cal.js evenOut). Keep saves it (Undo puts the old offsets back), Discard
//     drops it.
// The offsets apply to the raw velocity by the MIDI note as the keyboard sends it (physical keys, not transposed
// notes), before the keyboard's curve (controller.js keyboardNoteOn). Saved through store.setKeyboard(name,
// {balance}) only; settings.keyboards is device-local. Theme tokens only (styles-settings.css "TOUCH2").
import { h, setText } from './util.js';
import {
  normalizeBalance, evenOut, isBlackKey, BALANCE_MAX, KEY_LOW, KEY_HIGH, EVEN_MIN_KEYS,
} from '../../shared/velocity-cal.js';

const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
/**
 * A MIDI note as a key name (60 → "C4").
 * @param {number|null|undefined} n
 * @returns {string}
 */
export function keyName(n) {
  if (!Number.isInteger(n)) return 'key';
  return `${NAMES[((n % 12) + 12) % 12]}${Math.floor(n / 12) - 1}`;
}
const signedSteps = (v) => (v ? `${v > 0 ? '+' : '−'}${Math.abs(v)}` : '0');

/**
 * @param {{name:string, label:string, store:object, toast?:(m:string)=>void, say?:(m:string, k?:string)=>void}} o
 * @returns {{el:HTMLElement, update():void, onNote(n:{velocity:number, note:number|null}):void, close():void,
 *   destroy():void}}
 */
export function keyBalance({ name, label, store, toast = () => {}, say = () => {} }) {
  const saved = () => normalizeBalance(((store.get().settings.keyboards || {})[name] || {}).balance) || {};
  let sel = 60;
  let even = null; // {hits: Map<note, number[]>, result?}
  let undo = undefined; // the balance before the last Keep (undefined = nothing to undo)

  const black = h('input.st-kbal-blackin', { type: 'range', min: -BALANCE_MAX, max: BALANCE_MAX, step: 1,
    'aria-label': `Black keys offset for ${label}`, dataset: { testid: 'kbal-black' } });
  const blackOut = h('output.st-cal-adjval');
  black.addEventListener('input', () => setText(blackOut, blackWord(Number(black.value))));
  black.addEventListener('change', () => write({ ...saved(), black: Number(black.value) }));
  const blackWord = (v) => (v ? `${signedSteps(v)} (${v > 0 ? 'louder' : 'softer'} than the white keys)` : 'As white');

  const keys = [];
  const strip = h('div.st-kbal-strip', { role: 'group', dataset: { testid: 'kbal-strip' },
    'aria-label': `Key offsets for ${label}, ${keyName(KEY_LOW)} to ${keyName(KEY_HIGH)}: arrows pick a key, up and `
      + 'down change it' });
  for (let n = KEY_LOW; n <= KEY_HIGH; n++) {
    const bar = h('span.st-kbal-bar');
    const b = h('button.st-kbal-key', { type: 'button', tabindex: '-1', dataset: { note: String(n) },
      class: isBlackKey(n) ? 'black' : 'white' }, bar);
    b.addEventListener('click', () => pick(n, true));
    keys.push({ n, b, bar });
    strip.append(b);
  }
  strip.addEventListener('keydown', onStripKey);

  const selName = h('strong.st-kbal-selname');
  const selIn = h('input.st-kbal-selin', { type: 'range', min: -BALANCE_MAX, max: BALANCE_MAX, step: 1,
    dataset: { testid: 'kbal-key' } });
  const selOut = h('output.st-cal-adjval');
  selIn.addEventListener('input', () => setText(selOut, signedSteps(Number(selIn.value))));
  selIn.addEventListener('change', () => setKey(sel, Number(selIn.value)));
  const selClear = h('button.ed-btn.st-kbal-selclear', { type: 'button', on: { click: () => setKey(sel, 0) } },
    'Clear key');
  const evenBtn = h('button.ed-btn.st-kbal-even', { type: 'button', on: { click: () => startEven() } }, 'Even out…');
  const clearAll = h('button.ed-btn.st-kbal-clear', { type: 'button', on: { click: () => {
    undo = saved();
    write(null);
    toast(`${label}: key balance cleared`);
  } } }, 'Clear all');
  const undoBtn = h('button.ed-btn.st-kbal-undo', { type: 'button', hidden: true, on: { click: () => {
    const u = undo;
    undo = undefined;
    write(u && Object.keys(u).length ? u : null);
    toast(`${label}: key balance put back`);
  } } }, 'Undo');
  const evenBox = h('div.st-kbal-evenbox', { 'aria-live': 'polite', dataset: { testid: 'kbal-even' } });
  const sum = h('small.st-hint.st-kbal-sum', { 'aria-live': 'polite' });

  const el = h('div.st-kbal', { role: 'group', 'aria-label': `Key balance for ${label}`,
    dataset: { testid: 'key-balance' } },
  h('strong.st-cal-h', { text: 'Key balance' }),
  h('small.st-hint', { text: 'For keys that come in louder or softer than their neighbours: an offset in velocity '
    + 'steps, added to what the key sends before the curve. It follows the keys you press, not transposed notes.' }),
  h('label.st-cal-adjrow', {}, h('span.st-cal-adjname', { text: 'Black keys' }), black, blackOut),
  strip,
  h('div.st-kbal-sel', {}, selName, selIn, selOut, selClear),
  h('div.st-cal-row', {}, evenBtn, clearAll, undoBtn),
  sum,
  evenBox);

  function write(b) {
    if (!store.setKeyboard(name, { balance: b })) {
      say('The key balance could not be saved.', 'error');
      return;
    }
    render();
  }
  function setKey(n, v) {
    const b = saved();
    const k = { ...(b.keys || {}) };
    if (v) k[n] = v;
    else delete k[n];
    write({ ...b, keys: k });
  }
  function pick(n, focus = false) {
    if (n < KEY_LOW || n > KEY_HIGH) return;
    sel = n;
    render();
    if (focus) keys[n - KEY_LOW].b.focus({ preventScroll: true });
  }
  function onStripKey(e) {
    const step = e.shiftKey ? 5 : 1;
    const cur = saved().keys?.[sel] ?? 0;
    if (e.key === 'ArrowLeft') pick(Math.max(KEY_LOW, sel - 1), true);
    else if (e.key === 'ArrowRight') pick(Math.min(KEY_HIGH, sel + 1), true);
    else if (e.key === 'ArrowUp') setKey(sel, Math.min(BALANCE_MAX, cur + step));
    else if (e.key === 'ArrowDown') setKey(sel, Math.max(-BALANCE_MAX, cur - step));
    else if (e.key === 'Home') pick(KEY_LOW, true);
    else if (e.key === 'End') pick(KEY_HIGH, true);
    else return;
    e.preventDefault();
  }

  function render() {
    const b = saved();
    const preview = even && even.result && even.result.ok ? even.result.keys : null;
    if (document.activeElement !== black) black.value = String(b.black ?? 0);
    setText(blackOut, blackWord(Number(black.value)));
    for (const { n, b: btn, bar } of keys) {
      const own = preview && even.hits.has(n) ? preview[n] ?? 0 : b.keys?.[n] ?? 0;
      const total = own + (b.black && isBlackKey(n) ? b.black : 0);
      const f = Math.min(1, Math.abs(total) / BALANCE_MAX);
      bar.style.height = `${(f * 50).toFixed(1)}%`;
      bar.classList.toggle('up', total > 0);
      bar.classList.toggle('down', total < 0);
      btn.classList.toggle('preview', !!preview && even.hits.has(n));
      btn.classList.toggle('heard', !!even && !even.result && even.hits.has(n));
      btn.classList.toggle('sel', n === sel);
      btn.tabIndex = n === sel ? 0 : -1;
      btn.setAttribute('aria-pressed', String(n === sel));
      btn.setAttribute('aria-label', `${keyName(n)}: ${signedSteps(total)}${own !== total ? ` (own ${signedSteps(own)})`
        : ''}`);
      btn.dataset.offset = String(total);
    }
    const own = b.keys?.[sel] ?? 0;
    setText(selName, `${keyName(sel)} (${sel})`);
    if (document.activeElement !== selIn) selIn.value = String(own);
    setText(selOut, signedSteps(Number(selIn.value)));
    selIn.setAttribute('aria-label', `Offset of ${keyName(sel)} for ${label}`);
    selClear.disabled = !own;
    const n = Object.keys(b.keys || {}).length;
    clearAll.disabled = !n && !b.black;
    undoBtn.hidden = undo === undefined;
    setText(sum, n || b.black ? `${n} key${n === 1 ? '' : 's'} with an offset${b.black ? `; black keys ${
      signedSteps(b.black)}` : ''}.` : 'No offsets: every key plays as it comes in.');
    el.dataset.keys = String(n);
  }

  // ---- Even out
  function startEven() {
    even = { hits: new Map(), result: null };
    renderEven();
    render();
  }
  function stopEven() {
    even = null;
    evenBox.replaceChildren();
    render();
  }
  function renderEven() {
    if (!even) return;
    const cancel = h('button.ed-btn.st-kbal-cancel', { type: 'button', on: { click: () => stopEven() } }, 'Cancel');
    if (!even.result) {
      const heard = even.hits.size;
      const done = h('button.ed-btn.st-kbal-done', { type: 'button', disabled: heard < EVEN_MIN_KEYS,
        on: { click: () => {
          even.result = evenOut(even.hits, { black: saved().black ?? 0 });
          renderEven();
          render();
        } } }, 'Done');
      evenBox.replaceChildren(h('strong.st-kb-prompt', { text: 'Play each key once, all at the same medium '
        + `strength (as many keys as you can; at least ${EVEN_MIN_KEYS}). ${heard} key${heard === 1 ? '' : 's'} `
        + 'heard.' }), done, cancel);
      return;
    }
    const r = even.result;
    if (!r.ok) {
      evenBox.replaceChildren(h('span.st-kb-result', { dataset: { result: 'few' },
        text: `Only ${r.played} keys came in: play at least ${EVEN_MIN_KEYS}.` }), cancel);
      return;
    }
    const changed = Object.keys(r.keys).length;
    const needs = r.clipped.length === 1 ? 'needs' : 'need';
    const clip = r.clipped.length ? ` ${r.clipped.map(keyName).join(', ')} ${needs} more than ${BALANCE_MAX} (set to `
      + `${BALANCE_MAX}).` : '';
    const keep = h('button.ed-btn.st-kbal-keep', { type: 'button', on: { click: () => {
      const b = saved();
      const k = { ...(b.keys || {}) };
      for (const n of even.hits.keys()) delete k[n];
      Object.assign(k, r.keys);
      undo = b;
      even = null;
      evenBox.replaceChildren();
      write({ ...b, keys: k });
      toast(`${label}: keys evened out`);
    } } }, 'Keep');
    const discard = h('button.ed-btn.st-kbal-discard', { type: 'button', on: { click: () => stopEven() } }, 'Discard');
    evenBox.replaceChildren(h('span.st-kb-result', { dataset: { result: 'ok' },
      text: `${r.played} keys came in from ${Math.round(r.low)} to ${Math.round(r.high)}, median ${
        Math.round(r.median)}. ${changed ? `${changed} key${changed === 1 ? ' gets' : 's get'} an offset toward it `
        + '(dashed bars).' : 'They are already even: nothing to change.'}${clip}` }), keep, discard);
  }

  return {
    el,
    update: render,
    /** A note from this keyboard (the editor's one capture listener): Even out hears it, else it picks the key. */
    onNote(n) {
      if (!n || !Number.isInteger(n.note)) return;
      if (even && !even.result) {
        const l = even.hits.get(n.note) || [];
        l.push(n.velocity);
        even.hits.set(n.note, l);
        renderEven();
        render();
        return;
      }
      if (!even) pick(n.note);
    },
    /** The editor is hidden: a running Even out is dropped (nothing saved). */
    close() {
      if (even) stopEven();
      undo = undefined;
    },
    destroy() {
      this.close();
      el.remove();
    },
  };
}
