// Settings › Keyboards & MIDI › Your keyboards › Touch…: one keyboard's velocity calibration curve (TOUCH, DECISIONS
// D43; Pianoteq's model). Parts:
//   - a graph (x = how hard the key was played, y = the velocity Rig plays), with the reference diagonal, a histogram
//     of the keyboard's last ~200 notes (controller.recentVelocities), the curve, draggable points (mouse, touch or
//     the arrow keys on a focused point; Delete removes it; a double click on the graph adds one) and a live marker of
//     the last note played;
//   - numbers for each point, presets (Linear plus the old named curves as points), Add point;
//   - Pianoteq's text format both ways (Copy, and paste + Use);
//   - the five-step assistant (silence, p, mp, f, fff; shared/velocity-cal.js fitCalibration).
// Writes go through store.setKeyboard(name, {velocity, touch: null}) only: a curve is saved when the player changes
// something (a drag on release, a number, a preset, a paste, the assistant's "Use this"); just opening the editor
// saves nothing, so an older {shape,min,max,top} curve keeps playing until then (it is shown converted to points).
// Notes reach the editor through controller.captureTouch while it is open (one listener: readout + assistant).
// TOUCH2 (D48) adds, all saved through store.setKeyboard:
//   - Shape: Lighter ↔ Heavier, Squeeze ↔ Spread, Silent below, Loudest (`adjust`, next to the points: Reset shape
//     undoes them); the graph draws the shaped curve (what plays) over the saved points (dashed) while a slider moves;
//   - Fixed: every note from this keyboard at one velocity (`fixed`; the curve stays saved underneath);
//   - the curve library (settings.touchCurves, this device): pick a saved curve, save this one by name, add pasted
//     Pianoteq text, copy a saved curve as Pianoteq text, delete;
//   - Key balance (MIDI keyboards: components/key-balance.js), fed the same notes.
// TOUCH3 (D51) adds:
//   - "Start from a keyboard model": a starter curve other players posted for their keyboard (shared/
//     keyboard-models.js), preselected when the port name names the model; it writes the points only (Shape, Key
//     balance and Fixed stay), says where the numbers come from and that they are unchecked, with Undo;
//   - "Shape is on" next to Calibrate while a Shape slider is off its middle, so a fresh calibration (which keeps the
//     sliders, D51) isn't mistaken for the whole curve.
import { os } from '../../shared/platform.js';
import { h, setText } from './util.js';
import {
  checkCurve, parseVelocity, formatVelocity, compileCurve, calAt, calVelocity, curveFromTouch, CAL_PRESETS,
  CAL_PRESET_LABELS, presetOfCurve, CAL_MAX_POINTS, CAL_MIN_POINTS, CAL_STEPS, CAL_TARGETS, CAL_NOTES, fitCalibration,
  sameCurve, VEL_MAX, ADJUST_RANGE, ADJUST_KEYS, normalizeAdjust, adjustCurve, compileKeyboard, balanceVelocity,
  validFixed, FIXED_DEFAULT, normalizeLibrary, validCurveName, curveText, LIBRARY_MAX, compileBalance,
} from '../../shared/velocity-cal.js';
import { COMPUTER_KEYBOARD } from '../../shared/touch-curve.js';
import { keyBalance, keyName } from './key-balance.js';
import {
  KEYBOARD_MODELS, MODEL_BRANDS, keyboardModel, matchKeyboard, starterWrite, modelSourceText, modelAssumesText, aModel,
} from '../../shared/keyboard-models.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const W = 260;
const H = 200;
const PL = 26;
const PR = 8;
const PT = 8;
const PB = 20;
const X = (v) => PL + (v / VEL_MAX) * (W - PL - PR);
const Y = (v) => H - PB - (v / VEL_MAX) * (H - PB - PT);
const BINS = 16;
const r2 = (v) => Math.round(v * 100) / 100;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const copyOf = (c) => ({ in: c.in.slice(), out: c.out.slice() });
const sameAdjust = (a, b) => JSON.stringify(normalizeAdjust(a)) === JSON.stringify(normalizeAdjust(b));

/** TOUCH2: the Shape sliders' labels and their value words. */
const ADJUST_UI = Object.freeze({
  heavier: { label: 'Lighter ↔ Heavier', ends: ['lighter', 'heavier'], step: 1,
    word: (v) => (v ? `${v < 0 ? 'Lighter' : 'Heavier'} ${Math.abs(v)} %` : 'As the curve') },
  spread: { label: 'Squeeze ↔ Spread', ends: ['squeeze', 'spread'], step: 5,
    word: (v) => (v ? `${v < 0 ? 'Squeeze' : 'Spread'} ${Math.abs(v)} %` : 'As the curve') },
  silentBelow: { label: 'Silent below', ends: ['off', '64'], step: 1,
    word: (v) => (v ? `keys under ${v} are silent` : 'Off') },
  loudest: { label: 'Loudest', ends: ['1', '127'], step: 1,
    word: (v) => (v < VEL_MAX ? `at most ${v}` : 'Full (127)') },
});
/** What each assistant step asks for (the step's median plays CAL_TARGETS[step]). */
export const STEP_TEXT = Object.freeze({
  silence: 'Silence: press keys as gently as you can, so softly that a real piano would make no sound.',
  p: 'p (soft): play as softly as you really play.',
  mp: 'mp (medium soft): a little stronger.',
  f: 'f (loud): play loud.',
  fff: 'fff: as hard as you ever play.',
});

function svgEl(parent, name, attrs = {}) {
  const e = document.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  parent.append(e);
  return e;
}

/**
 * One keyboard's curve editor.
 * @param {{name:string, label:string, store:object, controller:object, toast?:(m:string, k?:string)=>void,
 *   manufacturer?:()=>string}} o  manufacturer: the port's (Web MIDI), for the model menu's guess (TOUCH3)
 * @returns {{el:HTMLElement, update():void, open():void, close():void, destroy():void,
 *   readonly draft:{in:number[], out:number[]}}}
 */
export function velocityEditor({ name, label, store, controller, toast = () => {}, manufacturer = () => '' }) {
  const entry = () => (store.get().settings.keyboards || {})[name] || {};
  /** The curve on show: the saved points, else the older curve as points, else Linear. */
  const shown = () => {
    const e = entry();
    if (e.velocity) return copyOf(e.velocity);
    if (e.touch) return curveFromTouch(e.touch);
    return copyOf(CAL_PRESETS.linear);
  };
  let draft = shown();
  let adj = normalizeAdjust(entry().adjust); // TOUCH2: the shape sliders on show (a moving slider: not saved yet)
  let drag = null; // {i, pointerId}
  let last = null; // last note {raw, out}
  let stopCapture = null;
  let fit = null; // {step, sets, result?}

  // ---- graph
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('class', 'st-cal-graph');
  svg.setAttribute('role', 'group');
  svg.setAttribute('aria-label', `Velocity curve for ${label}: left = soft key press, right = hard; up = louder`);
  svgEl(svg, 'rect', { x: PL, y: PT, width: W - PL - PR, height: H - PT - PB, class: 'st-cal-bg' });
  for (const v of [32, 64, 96]) {
    svgEl(svg, 'line', { x1: X(v), y1: PT, x2: X(v), y2: H - PB, class: 'st-cal-grid' });
    svgEl(svg, 'line', { x1: PL, y1: Y(v), x2: W - PR, y2: Y(v), class: 'st-cal-grid' });
  }
  for (const v of [0, 32, 64, 96, 127]) {
    svgEl(svg, 'text', { x: X(v), y: H - 6, class: 'st-cal-tick', 'text-anchor': 'middle' }).textContent = String(v);
    svgEl(svg, 'text', { x: PL - 4, y: Y(v) + 3, class: 'st-cal-tick', 'text-anchor': 'end' }).textContent = String(v);
  }
  const hist = svgEl(svg, 'g', { class: 'st-cal-hist', 'aria-hidden': 'true' });
  const bars = Array.from({ length: BINS }, (_, i) => svgEl(hist, 'rect', {
    x: X((i * (VEL_MAX + 1)) / BINS) + 0.5, width: Math.max(1, X((VEL_MAX + 1) / BINS) - PL - 1), y: H - PB, height: 0,
  }));
  svgEl(svg, 'line', { x1: X(0), y1: Y(0), x2: X(VEL_MAX), y2: Y(VEL_MAX), class: 'st-kb-ref' });
  // TOUCH2: the saved points' line, dashed, under the shaped curve (shown while a slider or Fixed is set)
  const baseLine = svgEl(svg, 'polyline', { class: 'st-cal-baseline', fill: 'none', 'data-testid': 'cal-baseline' });
  const line = svgEl(svg, 'polyline', { class: 'st-kb-line', fill: 'none' });
  const liveV = svgEl(svg, 'line', { class: 'st-cal-live', y1: PT, y2: H - PB });
  const liveDot = svgEl(svg, 'circle', { class: 'st-cal-livedot', r: 3.5 });
  const marks = svgEl(svg, 'g', { class: 'st-cal-marks', 'aria-hidden': 'true' });
  const ptsG = svgEl(svg, 'g', { class: 'st-cal-pts' });

  // ---- side: readout, numbers, presets, text, assistant
  const readout = h('div.st-cal-readout', { 'aria-live': 'polite', dataset: { testid: 'cal-readout' } });
  const histNote = h('small.st-hint.st-cal-histnote');
  const status = h('div.st-cal-status', { 'aria-live': 'polite', dataset: { testid: 'cal-status' } });
  const origin = h('small.st-hint.st-cal-origin');
  const table = h('div.st-cal-table', { role: 'table', 'aria-label': `Points of the curve for ${label}` });
  const addBtn = h('button.ed-btn.st-cal-add', { type: 'button', on: { click: () => addPoint() } }, 'Add point');
  // TOUCH2 (D48): the Fixed preset's button gave way to the Fixed control with its own value (a saved flat curve
  // still reads as the Fixed preset)
  const presetKeys = Object.keys(CAL_PRESETS).filter((k) => k !== 'fixed');
  const presetBtns = presetKeys.map((k) => h('button.ed-btn.st-cal-preset', {
    type: 'button', dataset: { preset: k }, 'aria-pressed': 'false',
    on: { click: () => commit(copyOf(CAL_PRESETS[k])) },
  }, CAL_PRESET_LABELS[k]));
  const text = h('input.st-cal-text', { type: 'text', spellcheck: 'false', autocomplete: 'off',
    'aria-label': `Curve for ${label} in Pianoteq's format`, dataset: { testid: 'cal-text' } });
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      usePasted();
    }
  });
  const copyBtn = h('button.ed-btn.st-cal-copy', { type: 'button', on: { click: () => copyText() } }, 'Copy');
  const useBtn = h('button.ed-btn.st-cal-use', { type: 'button', on: { click: () => usePasted() } }, 'Use pasted');
  const calBtn = h('button.ed-btn.st-cal-start', { type: 'button', on: { click: () => startFit() } }, 'Calibrate…');
  // TOUCH3 (D51, mine): Calibrate keeps the Shape sliders, so say when they bend what it makes
  const shapeOn = h('small.st-cal-shapeon', { hidden: true, dataset: { testid: 'cal-shape-on' } },
    'Shape is on: the Shape sliders below bend this curve.');
  const fitBox = h('div.st-cal-fit', { 'aria-live': 'polite' });

  // ---- TOUCH2: Shape sliders, Fixed, the library, key balance
  const adjIn = {};
  const adjOut = {};
  const adjRows = ADJUST_KEYS.map((k) => {
    const r = ADJUST_RANGE[k];
    const u = ADJUST_UI[k];
    const input = h('input.st-cal-adj', { type: 'range', min: r.min, max: r.max, step: u.step,
      'aria-label': `${u.label} for ${label}`, dataset: { adjust: k } });
    input.addEventListener('input', () => previewAdjust());
    input.addEventListener('change', () => saveAdjust());
    adjIn[k] = input;
    adjOut[k] = h('output.st-cal-adjval', { dataset: { adjustVal: k } });
    return h('label.st-cal-adjrow', {}, h('span.st-cal-adjname', { text: u.label }), input, adjOut[k]);
  });
  const adjReset = h('button.ed-btn.st-cal-adjreset', { type: 'button', on: { click: () => {
    adj = null;
    saveAdjust(true);
  } } }, 'Reset shape');
  const shapeBox = h('div.st-cal-shape', { role: 'group', 'aria-label': `Shape of the curve for ${label}`,
    dataset: { testid: 'cal-shape' } },
  h('strong.st-cal-h', { text: 'Shape' }),
  h('small.st-hint', { text: 'Bends the curve above without moving its points; Reset shape takes it back.' }),
  adjRows, h('div.st-cal-row', {}, adjReset));

  const fixedBtn = h('button.ed-btn.st-cal-fixed', { type: 'button', 'aria-pressed': 'false',
    on: { click: () => setFixed(validFixed(entry().fixed) === null) } }, 'Fixed');
  const fixedNum = h('input.st-cal-num.st-cal-fixednum', { type: 'number', min: 1, max: VEL_MAX, step: 1,
    'aria-label': `Fixed velocity for ${label}`, dataset: { testid: 'cal-fixed' },
    on: { change: () => setFixed(true) } });
  const fixedNote = h('small.st-hint.st-cal-fixednote');
  const fixedBox = h('div.st-cal-fixedrow', { role: 'group', 'aria-label': 'Fixed velocity' },
    fixedBtn, h('span', { text: 'every note plays at' }), fixedNum, fixedNote);

  const libSel = h('select.select-input.st-cal-libsel', { 'aria-label': 'Saved curves on this device',
    dataset: { testid: 'cal-lib' } });
  const libUse = h('button.ed-btn.st-cal-libuse', { type: 'button', on: { click: () => useLibrary() } }, 'Use');
  const libCopy = h('button.ed-btn.st-cal-libcopy', { type: 'button', on: { click: () => copyLibrary() } },
    'Copy as text');
  const libDel = h('button.ed-btn.st-cal-libdel', { type: 'button', on: { click: () => deleteLibrary() } }, 'Delete');
  const libName = h('input.st-cal-libname', { type: 'text', maxlength: 40, placeholder: 'Name',
    'aria-label': 'Name for a saved curve', dataset: { testid: 'cal-lib-name' } });
  const libSave = h('button.ed-btn.st-cal-libsave', { type: 'button', on: { click: () => saveLibrary(false) } },
    'Save this curve');
  const libAdd = h('button.ed-btn.st-cal-libadd', { type: 'button', on: { click: () => saveLibrary(true) } },
    'Save the pasted text');
  const libNote = h('small.st-hint.st-cal-libnote', { 'aria-live': 'polite' });
  const libBox = h('div.st-cal-lib', { role: 'group', 'aria-label': 'Saved curves',
    dataset: { testid: 'cal-library' } },
    h('strong.st-cal-h', { text: 'Saved curves' }),
    h('small.st-hint', { text: 'Kept on this device for any keyboard. Copy as text gives Pianoteq’s format.' }),
    h('div.st-cal-row', {}, libSel, libUse, libCopy, libDel),
    h('div.st-cal-row', {}, libName, libSave, libAdd),
    libNote);

  const isPc = name === COMPUTER_KEYBOARD;

  // ---- TOUCH3 (D51): Start from a keyboard model (MIDI keyboards; the on-screen keys are no model)
  const modelSel = h('select.select-input.st-cal-modelsel', { 'aria-label': `Keyboard model to start ${label} from`,
    dataset: { testid: 'cal-model' } },
  h('option', { value: '' }, 'Choose a model…'),
  MODEL_BRANDS.map((b) => h('optgroup', { label: b },
    KEYBOARD_MODELS.filter((m) => m.brand === b).map((m) => h('option', { value: m.id }, m.name)))));
  const modelUse = h('button.ed-btn.st-cal-modeluse', { type: 'button', on: { click: () => useModel() } },
    'Start from it');
  const modelUndo = h('button.ed-btn.st-cal-modelundo', { type: 'button', hidden: true,
    on: { click: () => undoModel() } }, 'Undo');
  const modelGuess = h('small.st-hint.st-cal-modelguess', { dataset: { testid: 'cal-model-guess' } });
  const modelNote = h('small.st-hint.st-cal-modelnote', { 'aria-live': 'polite',
    dataset: { testid: 'cal-model-note' } });
  const modelBox = isPc ? null : h('div.st-cal-models', { role: 'group', 'aria-label': 'Start from a keyboard model',
    dataset: { testid: 'cal-models' } },
  h('strong.st-cal-h', { text: 'Start from a keyboard model' }),
  h('small.st-hint', { text: 'Curves other players posted for their own keyboard. Only the points change: Shape, '
    + 'Key balance and Fixed stay as they are.' }),
  modelGuess,
  h('div.st-cal-row', {}, modelSel, modelUse, modelUndo),
  modelNote);
  let modelPick = null; // the id on show in the menu (null: not chosen yet, take the guess)
  let modelUndoFields = null; // {fields, applied}: what Undo writes back, while the applied curve still plays
  modelSel.addEventListener('change', () => {
    modelPick = modelSel.value;
    renderModels();
  });

  // the computer / on-screen keys have no physical keys to balance (velocity-cal.js: the controller ignores it)
  const balance = isPc ? null : keyBalance({ name, label, store, toast, say: (m, k) => say(m, k) });

  const el = h('div.st-cal', { dataset: { testid: 'cal-editor' } },
    h('div.st-cal-left', {}, svg, readout, histNote),
    h('div.st-cal-right', {},
      origin,
      h('div.st-cal-presets', { role: 'group', 'aria-label': 'Presets' }, presetBtns, calBtn, shapeOn),
      modelBox,
      table,
      h('div.st-cal-row', {}, addBtn),
      h('label.st-cal-textrow', {}, h('span', { text: 'Pianoteq text' }), text),
      h('div.st-cal-row', {}, copyBtn, useBtn),
      fixedBox,
      status),
    fitBox,
    h('div.st-cal-more', {}, shapeBox, libBox),
    balance ? balance.el : null);

  function say(msg, kind = '') {
    setText(status, msg || '');
    status.dataset.kind = kind;
  }

  // ---- drawing
  function drawHist() {
    const vels = typeof controller.recentVelocities === 'function' ? controller.recentVelocities(name) : [];
    const counts = new Array(BINS).fill(0);
    for (const v of vels) counts[Math.min(BINS - 1, Math.floor((v * BINS) / (VEL_MAX + 1)))] += 1;
    const max = Math.max(1, ...counts);
    const full = (H - PT - PB) * 0.35;
    counts.forEach((c, i) => {
      const hh = (c / max) * full;
      bars[i].setAttribute('y', (H - PB - hh).toFixed(1));
      bars[i].setAttribute('height', hh.toFixed(1));
    });
    setText(histNote, vels.length ? `Bars: the last ${vels.length} notes from this keyboard, by how hard they came in.`
      : 'Bars show how hard your recent notes came in.');
    hist.dataset.count = String(vels.length);
  }

  /** TOUCH2: the curve that plays (Fixed as a flat line, the shaped points), or null when it is the points. */
  function shapedOf() {
    const f = validFixed(entry().fixed);
    if (f !== null) return { in: [0, VEL_MAX], out: [f, f] };
    return adj ? adjustCurve(draft, adj) : null;
  }
  /** TOUCH2: a note through this keyboard's whole chain (Fixed, key balance, the shaped curve), as the controller. */
  function playOf(raw, note) {
    const k = compileKeyboard({ velocity: draft, adjust: adj, balance: isPc ? null : entry().balance,
      fixed: entry().fixed });
    if (k.fixed !== null) return { bal: raw, out: k.fixed, cal: compileCurve(shapedOf()) };
    const bal = Number.isInteger(note) ? balanceVelocity(k.bal, note, raw) : raw;
    return { bal, out: calVelocity(k.cal, bal), cal: k.cal };
  }

  function drawLive() {
    if (!last || !compileCurve(draft)) {
      liveV.style.display = 'none';
      liveDot.style.display = 'none';
      setText(readout, 'Play a key: its velocity shows here.');
      return;
    }
    const p = playOf(last.raw, last.note);
    const out = p.out;
    const x = validFixed(entry().fixed) !== null ? last.raw : p.bal;
    liveV.style.display = '';
    liveDot.style.display = '';
    liveV.setAttribute('x1', X(x).toFixed(1));
    liveV.setAttribute('x2', X(x).toFixed(1));
    liveDot.setAttribute('cx', X(x).toFixed(1));
    liveDot.setAttribute('cy', Y(calAt(p.cal, x)).toFixed(1));
    const d = p.bal - last.raw;
    const key = d ? ` (${keyName(last.note)} ${d > 0 ? '+' : '−'}${Math.abs(d)} → ${p.bal})` : '';
    setText(readout, `Last note: ${last.raw}${key} → ${out ? `plays ${out}` : 'silent'}`);
    readout.dataset.raw = String(last.raw);
    readout.dataset.out = String(out);
  }

  function drawMarks(points) {
    marks.replaceChildren();
    for (const [x, y] of points || []) {
      svgEl(marks, 'rect', { x: X(x) - 3.5, y: Y(y) - 3.5, width: 7, height: 7, class: 'st-kb-mark',
        transform: `rotate(45 ${X(x).toFixed(1)} ${Y(y).toFixed(1)})` });
    }
  }

  const polyOf = (curve) => [[0, curve.out[0]], ...curve.in.map((x, i) => [x, curve.out[i]]),
    [VEL_MAX, curve.out.at(-1)]].map(([x, y]) => `${X(x).toFixed(1)},${Y(y).toFixed(1)}`).join(' ');
  /** The points (draggable, on the dashed line when shaped) and the curve that plays (`shaped`, else the points). */
  function drawCurve(curve, shaped = null) {
    line.setAttribute('points', polyOf(shaped || curve));
    baseLine.style.display = shaped ? '' : 'none';
    if (shaped) baseLine.setAttribute('points', polyOf(curve));
    line.dataset.shaped = shaped ? 'true' : 'false';
    const n = curve.in.length;
    while (ptsG.children.length > n) ptsG.lastChild.remove();
    while (ptsG.children.length < n) {
      const c = svgEl(ptsG, 'circle', { r: 5.5, class: 'st-cal-pt', tabindex: 0, role: 'slider' });
      c.addEventListener('keydown', onPointKey);
    }
    curve.in.forEach((x, i) => {
      const c = ptsG.children[i];
      c.dataset.i = String(i);
      c.setAttribute('cx', X(x).toFixed(1));
      c.setAttribute('cy', Y(curve.out[i]).toFixed(1));
      c.setAttribute('aria-label', `Point ${i + 1}: key ${x} plays ${curve.out[i]}`);
      c.setAttribute('aria-valuenow', String(curve.out[i]));
      c.setAttribute('aria-valuemin', '0');
      c.setAttribute('aria-valuemax', String(VEL_MAX));
      c.setAttribute('aria-valuetext', `key ${x} plays ${curve.out[i]}`);
    });
  }

  function drawTable() {
    const n = draft.in.length;
    if (table.children.length !== n + 1) {
      table.replaceChildren(h('div.st-cal-tr.st-cal-th', { role: 'row' },
        h('span', { role: 'columnheader', text: 'Key' }), h('span', { role: 'columnheader', text: 'Plays' }),
        h('span', { role: 'columnheader', text: '' })));
      for (let i = 0; i < n; i++) {
        const num = (k) => h('input.st-cal-num', { type: 'number', min: 0, max: VEL_MAX, step: 1, inputmode: 'decimal',
          dataset: { cal: k, i: String(i) }, 'aria-label': `Point ${i + 1} ${k === 'in' ? 'key velocity' : 'plays'}`,
          on: { change: onNumber } });
        const rm = h('button.ed-btn.st-cal-rm', { type: 'button', 'aria-label': `Remove point ${i + 1}`,
          dataset: { i: String(i) }, on: { click: () => removePoint(i) } }, '×');
        table.append(h('div.st-cal-tr', { role: 'row' }, num('in'), num('out'), rm));
      }
    }
    for (const inp of table.querySelectorAll('input.st-cal-num')) {
      const i = Number(inp.dataset.i);
      const v = String(inp.dataset.cal === 'in' ? draft.in[i] : draft.out[i]);
      if (document.activeElement !== inp && inp.value !== v) inp.value = v;
      inp.removeAttribute('aria-invalid');
    }
    for (const b of table.querySelectorAll('.st-cal-rm')) b.disabled = n <= CAL_MIN_POINTS;
    addBtn.disabled = n >= CAL_MAX_POINTS;
  }

  function draw() {
    const preview = fit && fit.result && fit.result.ok ? fit.result.curve : null;
    drawCurve(preview || draft, preview ? null : shapedOf());
    if (!preview) drawMarks(null);
    drawTable();
    drawLive();
    drawHist();
    const p = presetOfCurve(draft);
    for (const b of presetBtns) {
      const on = !preview && entry().velocity && p === b.dataset.preset;
      b.setAttribute('aria-pressed', String(!!on));
      b.classList.toggle('on', !!on);
    }
    if (document.activeElement !== text) text.value = formatVelocity(draft);
    const e = entry();
    setText(origin, e.velocity ? 'This keyboard plays this curve. Changes are saved as you make them.'
      : e.touch ? 'This keyboard has an older touch curve, shown here as points. Change anything to save it as points.'
        : 'Standard touch (the Touch setting) until you save a curve: change anything, or calibrate.');
    renderAdjust();
    renderFixed();
    renderLibrary();
    renderModels();
    if (balance) balance.update();
  }

  // ---- TOUCH3 (D51): keyboard models
  function renderModels() {
    if (!modelBox) return;
    const m = matchKeyboard(name, manufacturer());
    if (modelPick === null) modelPick = m && m.kind === 'model' ? m.model.id : '';
    if (modelSel.value !== modelPick) modelSel.value = modelPick;
    setText(modelGuess, m && m.kind === 'model' ? `This looks like ${aModel(m.model)}.`
      : m && m.kind === 'family' ? `Several ${m.brand} models send the name “${name}”: pick yours.` : '');
    const pick = keyboardModel(modelPick);
    modelUse.disabled = !pick;
    setText(modelNote, pick ? `${modelAssumesText(pick)}${pick.note ? ` ${pick.note}` : ''} ${modelSourceText(pick)} `
      + `(${pick.source.url})` : '');
    if (modelUndoFields && !sameCurve(entry().velocity, modelUndoFields.applied)) modelUndoFields = null;
    modelUndo.hidden = !modelUndoFields;
  }
  function useModel() {
    const pick = keyboardModel(modelSel.value);
    if (!pick) return;
    const w = starterWrite(entry(), pick);
    if (!store.setKeyboard(name, w.apply)) {
      say('That curve could not be saved.', 'error');
      return;
    }
    modelUndoFields = { fields: w.undo, applied: w.apply.velocity };
    draft = copyOf(w.apply.velocity);
    adj = normalizeAdjust(entry().adjust);
    say(validFixed(entry().fixed) !== null ? `Starts from the ${pick.name} curve. Fixed is on: turn it off to hear it.`
      : `Starts from the ${pick.name} curve.`);
    toast(`${label} starts from the ${pick.name} curve`);
    draw();
  }
  function undoModel() {
    if (!modelUndoFields) return;
    const { fields } = modelUndoFields;
    modelUndoFields = null;
    store.setKeyboard(name, fields);
    draft = shown();
    say('Back to the curve it had before.');
    draw();
  }

  // ---- TOUCH2: Shape sliders (saved next to the points; the curve that plays is drawn while one moves)
  function readAdjust() {
    const a = {};
    for (const k of ADJUST_KEYS) a[k] = Number(adjIn[k].value);
    return normalizeAdjust(a);
  }
  function renderAdjust() {
    for (const k of ADJUST_KEYS) {
      const v = adj && adj[k] !== undefined ? adj[k] : ADJUST_RANGE[k].default;
      if (document.activeElement !== adjIn[k]) adjIn[k].value = String(v);
      const live = Number(adjIn[k].value);
      setText(adjOut[k], ADJUST_UI[k].word(live));
      adjIn[k].setAttribute('aria-valuetext', ADJUST_UI[k].word(live));
    }
    adjReset.disabled = !adj;
    shapeBox.dataset.set = adj ? 'true' : 'false';
    shapeOn.hidden = !adj;
  }
  function previewAdjust() {
    adj = readAdjust();
    for (const k of ADJUST_KEYS) setText(adjOut[k], ADJUST_UI[k].word(Number(adjIn[k].value)));
    shapeOn.hidden = !adj;
    drawCurve(draft, shapedOf());
    drawLive();
  }
  /** Save the sliders (with the points on show, so a keyboard on the standard touch gets this curve). */
  function saveAdjust(reset = false) {
    if (!reset) adj = readAdjust();
    if (sameAdjust(adj, entry().adjust) && entry().velocity) {
      draw();
      return;
    }
    const r = checkCurve(draft);
    if (!r.ok || !store.setKeyboard(name, { velocity: r.curve, touch: null, adjust: adj })) {
      say('That shape could not be saved.', 'error');
      return;
    }
    say(reset ? 'Shape reset: the curve plays its points again.' : '');
    draw();
  }

  // ---- TOUCH2: Fixed (this keyboard plays one velocity; the curve stays saved underneath)
  function renderFixed() {
    const f = validFixed(entry().fixed);
    fixedBtn.setAttribute('aria-pressed', String(f !== null));
    fixedBtn.classList.toggle('on', f !== null);
    if (document.activeElement !== fixedNum) fixedNum.value = String(f ?? FIXED_DEFAULT);
    fixedNum.removeAttribute('aria-invalid');
    setText(fixedNote, f !== null ? 'On: the curve, its shape and the key balance are kept for when you turn it off.'
      : '');
  }
  function setFixed(on) {
    if (!on) {
      store.setKeyboard(name, { fixed: null });
      draw();
      return;
    }
    const v = Number(fixedNum.value);
    if (validFixed(v) === null) {
      fixedNum.setAttribute('aria-invalid', 'true');
      say(`Fixed is a whole velocity from 1 to ${VEL_MAX}.`, 'error');
      return;
    }
    store.setKeyboard(name, { fixed: v });
    say('');
    draw();
  }

  // ---- TOUCH2: the curve library (settings.touchCurves, this device)
  const library = () => normalizeLibrary(store.get().settings.touchCurves);
  /** The saved curve this keyboard plays (the same points and shape), or null. */
  function playingItem(lib = library()) {
    const e = entry();
    if (!e.velocity) return null;
    return lib.find((it) => sameCurve(it.velocity, e.velocity) && sameAdjust(it.adjust, e.adjust)) || null;
  }
  let libPick = '';
  let libText = null; // touch2-skeptic F2: the last shaped text "Copy as text" put in the Pianoteq box
  function renderLibrary() {
    const lib = library();
    const playing = playingItem(lib);
    if (!lib.some((it) => it.name === libPick)) libPick = playing ? playing.name : lib[0]?.name || '';
    const opts = lib.length ? lib.map((it) => [it.name, it.name === playing?.name ? `${it.name} (playing)` : it.name])
      : [['', 'No saved curves yet']];
    const key = JSON.stringify(opts);
    if (libSel.dataset.key !== key) {
      libSel.dataset.key = key;
      libSel.replaceChildren(...opts.map(([v, t]) => h('option', { value: v }, t)));
    }
    if (libSel.value !== libPick) libSel.value = libPick;
    libSel.disabled = !lib.length;
    libUse.disabled = !lib.length || playing?.name === libPick;
    libCopy.disabled = !lib.length;
    libDel.disabled = !lib.length;
  }
  libSel.addEventListener('change', () => {
    libPick = libSel.value;
    renderLibrary();
  });
  const picked = () => library().find((it) => it.name === libSel.value) || null;
  function useLibrary() {
    const it = picked();
    if (!it) return;
    if (store.setKeyboard(name, { velocity: it.velocity, adjust: it.adjust || null, touch: null, fixed: null })) {
      draft = copyOf(it.velocity);
      adj = normalizeAdjust(it.adjust);
      toast(`${label} plays “${it.name}”`);
      say('');
      draw();
    }
  }
  async function copyLibrary() {
    const it = picked();
    const t = it && curveText(it);
    if (!t) return;
    text.value = t.text;
    libText = t.text;
    const approx = t.error > 0 ? ` (in ${CAL_MAX_POINTS} points: within ${t.error} of the shaped curve)` : '';
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') throw new Error('no clipboard');
      await navigator.clipboard.writeText(t.text);
      setText(libNote, `Copied “${it.name}” as Pianoteq text${approx}.`);
    } catch {
      text.focus();
      text.select();
      setText(libNote, `“${it.name}” is in the Pianoteq text box${approx}: ${os('press ⌘C (Ctrl+C) to copy it.')}`);
    }
  }
  function deleteLibrary() {
    const it = picked();
    if (!it) return;
    store.set('settings.touchCurves', library().filter((x) => x.name !== it.name));
    setText(libNote, `Deleted “${it.name}”.`);
    libPick = '';
    renderLibrary();
  }
  /** Save this keyboard's curve (points + shape), or the pasted Pianoteq text, under the name typed. */
  function saveLibrary(pasted) {
    const nm = validCurveName(libName.value);
    if (!nm) {
      libName.setAttribute('aria-invalid', 'true');
      setText(libNote, 'Type a name first (up to 40 characters).');
      return;
    }
    libName.removeAttribute('aria-invalid');
    let item;
    if (pasted) {
      const r = parseVelocity(text.value);
      if (!r.ok) {
        text.setAttribute('aria-invalid', 'true');
        setText(libNote, r.error);
        return;
      }
      item = { name: nm, velocity: r.curve };
    } else {
      const r = checkCurve(draft);
      if (!r.ok) return;
      item = { name: nm, velocity: r.curve, ...(adj ? { adjust: adj } : {}) };
    }
    const lib = library();
    const at = lib.findIndex((x) => x.name.toLowerCase() === nm.toLowerCase());
    if (at < 0 && lib.length >= LIBRARY_MAX) {
      setText(libNote, `At most ${LIBRARY_MAX} saved curves: delete one first.`);
      return;
    }
    const next = at < 0 ? [...lib, item] : lib.map((x, i) => (i === at ? item : x));
    store.set('settings.touchCurves', next);
    libPick = nm;
    libName.value = '';
    setText(libNote, at < 0 ? `Saved “${nm}” on this device.` : `Replaced “${nm}”.`);
    renderLibrary();
  }

  // ---- edits
  /**
   * Save points (the shape sliders stay on top of them, unless `shaped`: the curve already has its shape in it).
   * @param {{in:number[], out:number[]}} curve
   * @param {{shaped?:boolean}} [o]
   */
  function commit(curve, { shaped = false } = {}) {
    const r = checkCurve(curve);
    if (!r.ok) {
      say(r.error, 'error');
      return false;
    }
    if (!store.setKeyboard(name, { velocity: r.curve, touch: null, adjust: shaped ? null : adj })) {
      say('That curve could not be saved.', 'error');
      return false;
    }
    draft = copyOf(r.curve);
    adj = normalizeAdjust(entry().adjust);
    say('');
    draw();
    return true;
  }

  function movePoint(c, i, x, y) {
    const n = c.in.length;
    const lo = i > 0 ? c.in[i - 1] + 1 : 0;
    const hi = i < n - 1 ? c.in[i + 1] - 1 : VEL_MAX;
    if (lo <= hi) c.in[i] = r2(clamp(Math.round(x), lo, hi));
    c.out[i] = r2(clamp(Math.round(y), i > 0 ? c.out[i - 1] : 0, i < n - 1 ? c.out[i + 1] : VEL_MAX));
  }

  function toVel(e) {
    const m = svg.getScreenCTM();
    if (!m) return null;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return { x: ((p.x - PL) / (W - PL - PR)) * VEL_MAX, y: ((H - PB - p.y) / (H - PB - PT)) * VEL_MAX };
  }

  svg.addEventListener('pointerdown', (e) => {
    const t = e.target.closest && e.target.closest('.st-cal-pt');
    if (!t || fit) return;
    drag = { i: Number(t.dataset.i), pointerId: e.pointerId, moved: false };
    try {
      svg.setPointerCapture(e.pointerId);
    } catch {
      // a synthetic pointer (tests) has no capture: the moves still arrive on the svg
    }
    t.focus({ preventScroll: true });
    e.preventDefault();
  });
  svg.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const p = toVel(e);
    if (!p) return;
    movePoint(draft, drag.i, p.x, p.y);
    drag.moved = true;
    drawCurve(draft, shapedOf());
    drawTable();
    drawLive();
    if (document.activeElement !== text) text.value = formatVelocity(draft);
  });
  const endDrag = () => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    if (moved) commit(draft);
  };
  svg.addEventListener('pointerup', endDrag);
  svg.addEventListener('pointercancel', endDrag);
  svg.addEventListener('dblclick', (e) => {
    if (fit || (e.target.closest && e.target.closest('.st-cal-pt'))) return;
    const p = toVel(e);
    if (p) addPoint(p.x);
  });

  function onPointKey(e) {
    if (fit) return;
    const i = Number(e.currentTarget.dataset.i);
    const step = e.shiftKey ? 5 : 1;
    const c = copyOf(draft);
    if (e.key === 'ArrowUp') movePoint(c, i, c.in[i], c.out[i] + step);
    else if (e.key === 'ArrowDown') movePoint(c, i, c.in[i], c.out[i] - step);
    else if (e.key === 'ArrowRight') movePoint(c, i, c.in[i] + step, c.out[i]);
    else if (e.key === 'ArrowLeft') movePoint(c, i, c.in[i] - step, c.out[i]);
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      removePoint(i);
      return;
    } else return;
    e.preventDefault();
    if (!sameCurve(c, draft)) commit(c);
    ptsG.children[i]?.focus({ preventScroll: true });
  }

  function onNumber(e) {
    const inp = e.currentTarget;
    const i = Number(inp.dataset.i);
    const v = inp.value.trim() === '' ? NaN : Number(inp.value);
    const c = copyOf(draft);
    c[inp.dataset.cal][i] = v;
    if (!commit(c)) inp.setAttribute('aria-invalid', 'true');
  }

  function addPoint(atX) {
    const c = copyOf(draft);
    if (c.in.length >= CAL_MAX_POINTS) {
      say(`A curve has at most ${CAL_MAX_POINTS} points.`, 'error');
      return;
    }
    let x = Number.isFinite(atX) ? Math.round(clamp(atX, 0, VEL_MAX)) : null;
    if (x === null) { // the middle of the widest gap (or past the ends)
      const edges = [0, ...c.in, VEL_MAX];
      let best = 0;
      for (let k = 1; k < edges.length; k++) {
        if (edges[k] - edges[k - 1] > best) {
          best = edges[k] - edges[k - 1];
          x = Math.round((edges[k] + edges[k - 1]) / 2);
        }
      }
    }
    if (x === null || c.in.includes(x)) {
      say('There is already a point there.', 'error');
      return;
    }
    const y = r2(calAt(compileCurve(c), x));
    const at = c.in.findIndex((v) => v > x);
    const k = at < 0 ? c.in.length : at;
    c.in.splice(k, 0, x);
    c.out.splice(k, 0, y);
    commit(c);
  }

  function removePoint(i) {
    if (draft.in.length <= CAL_MIN_POINTS) {
      say(`A curve needs at least ${CAL_MIN_POINTS} points.`, 'error');
      return;
    }
    const c = copyOf(draft);
    c.in.splice(i, 1);
    c.out.splice(i, 1);
    commit(c);
  }

  function usePasted() {
    const r = parseVelocity(text.value);
    if (!r.ok) {
      say(r.error, 'error');
      text.setAttribute('aria-invalid', 'true');
      return;
    }
    text.removeAttribute('aria-invalid');
    // touch2-skeptic F2: a saved curve's "Copy as text" (still in the box) is the shaped curve: its shape is in the
    // points, so the sliders go back to the middle instead of bending it a second time
    const shaped = libText !== null && text.value.trim() === libText;
    if (commit(r.curve, { shaped })) toast(`${label}: pasted curve in use`);
  }

  async function copyText() {
    const t = formatVelocity(draft);
    text.value = t;
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') throw new Error('no clipboard');
      await navigator.clipboard.writeText(t);
      say('Copied. It pastes into Pianoteq (or here on another computer) as it is.');
    } catch {
      text.focus();
      text.select();
      say(os('Selected: press ⌘C (Ctrl+C) to copy it.'));
    }
  }

  // ---- the five-step assistant
  function stopFit() {
    fit = null;
    fitBox.replaceChildren();
    drawMarks(null);
  }
  function startFit() {
    fit = { step: 0, sets: Object.fromEntries(CAL_STEPS.map((k) => [k, []])), result: null };
    say('');
    renderFit();
    draw();
  }
  function onFitNote(v) {
    if (!fit || fit.result) return;
    const k = CAL_STEPS[fit.step];
    fit.sets[k].push(v);
    if (fit.sets[k].length >= CAL_NOTES) {
      fit.step += 1;
      if (fit.step >= CAL_STEPS.length) fit.result = fitCalibration(fit.sets);
    }
    renderFit();
    if (fit.result) draw();
  }
  function renderFit() {
    if (!fit) return;
    const cancel = h('button.ed-btn.st-cal-cancel', { type: 'button', on: { click: () => {
      stopFit();
      draw();
    } } }, 'Cancel');
    const again = h('button.ed-btn.st-cal-again', { type: 'button', on: { click: () => startFit() } }, 'Try again');
    if (!fit.result) {
      const k = CAL_STEPS[fit.step];
      const n = fit.sets[k].length;
      const who = name.startsWith('@') ? ' on the on-screen keys (higher on a key = softer)' : '';
      fitBox.replaceChildren(
        h('strong.st-kb-prompt', { dataset: { step: k },
          text: `Step ${fit.step + 1} of ${CAL_STEPS.length} · ${STEP_TEXT[k]} Play ${CAL_NOTES} notes${who}. `
            + `${n} of ${CAL_NOTES}` }),
        cancel);
      return;
    }
    const r = fit.result;
    if (!r.ok) {
      const msg = r.reason === 'same'
        ? 'Every step came in at about the same strength, so there is nothing to fit. The computer keys always play '
          + 'at one strength.'
        : r.reason === 'order'
          ? `The ${r.step} notes did not come in harder than the step before (${Math.round(r.medians[r.step])}). `
            + 'Try again, with more difference between the steps.'
          : 'Not enough notes came in. Try again.';
      fitBox.replaceChildren(h('span.st-kb-result', { dataset: { result: r.reason }, text: msg }), again, cancel);
      return;
    }
    drawMarks(CAL_STEPS.map((k) => [r.medians[k], CAL_TARGETS[k]]));
    const m = CAL_STEPS.map((k) => `${k} ${Math.round(r.medians[k])}`).join(', ');
    const full = r.curve.in.at(-1);
    fitBox.replaceChildren(
      h('span.st-kb-result', { dataset: { result: 'ok' }, text: `Your notes came in at ${m}. They will play at `
        + `${CAL_STEPS.map((k) => CAL_TARGETS[k]).join(' / ')}, with full level from ${Math.round(full)}`
        + `${full < VEL_MAX ? '' : ' (your keyboard tops out)'}: notes harder than your fff still get louder.` }),
      h('button.ed-btn.st-cal-fituse', { type: 'button', on: { click: () => {
        const c = r.curve;
        stopFit();
        if (commit(c)) toast(`${label} is calibrated`);
      } } }, 'Use this'),
      again, cancel);
  }

  return {
    el,
    get draft() {
      return copyOf(draft);
    },
    /** Store changed: show the saved curve (unless a drag is under way). */
    update() {
      if (!drag) {
        draft = shown();
        // a slider being moved keeps its preview until it is let go
        if (!ADJUST_KEYS.some((k) => document.activeElement === adjIn[k])) adj = normalizeAdjust(entry().adjust);
      }
      draw();
    },
    /** The editor is on show: listen to this keyboard's notes. */
    open() {
      draft = shown();
      adj = normalizeAdjust(entry().adjust);
      if (!stopCapture && typeof controller.captureTouch === 'function') {
        stopCapture = controller.captureTouch((n) => {
          if (n.device !== name) return;
          last = { raw: n.velocity, note: Number.isInteger(n.note) ? n.note : null };
          // one assistant at a time hears the notes; touch2-skeptic F3: Calibrate fits what reaches the curve, so
          // the key balance (which plays before it) is applied first, as the controller does
          if (fit) onFitNote(isPc ? n.velocity : balanceVelocity(compileBalance(entry().balance), n.note, n.velocity));
          else if (balance) balance.onNote(n);
          drawLive();
          drawHist();
        });
      }
      draw();
    },
    /** Hidden: stop listening, drop a running assistant. */
    close() {
      if (stopCapture) stopCapture();
      stopCapture = null;
      stopFit();
      if (balance) balance.close();
      drag = null;
    },
    destroy() {
      this.close();
      if (balance) balance.destroy();
      el.remove();
    },
  };
}
