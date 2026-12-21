// UI v6 left panel (D16–D22; native/docs/lanes/UI6-build-plan.md U4; mockup perform-v6.html "Mac · 5 instruments",
// "Left · Quick open", mock_v6.py wheel()): one narrow column (84 px, 64 px below 1100 px) beside the strips.
//   Quick   opens today's Quick sheet (components/quickSheet.js, the same instance as the top bar's Quick button) as a
//           panel beside this button, over the strips, so nothing reflows while playing (perform.js openQuick).
//   Wheel   today's wheel column (components/readouts.js wheelStrip, as views/perform.js mounts it): the mod-wheel
//           position (relative drag), what it drives, Expr / Vol while those have been seen, ◢ Swell, the pedal lamp
//           ("Pedal held" after 20 s) and the pitch-bend → drone lamp while the song bends the drone.
// Same reads / writes as today's Perform: the wheel → controller.perform.wheel(v), Swell → controller.swell(); the
// values come from engine.wheelValues() and the controller's 'wheel' / 'action' / 'song' events, the bend from MIDI
// 'bend', the pedal from the shell's 150 ms runtime tick (perform.js readRuntime; no second timer). Lock: all of it
// stays live (perform.js LOCK: 'wheel', 'Swell', 'top bar: … Quick').
import { h, disposer, rafCoalesce, blurAfterPointer, setText } from '../components/util.js';
import { wheelStrip } from '../components/readouts.js';
import { TARGET_LABELS } from '../edit/lib.js';
import { WHEEL_TARGETS } from '../../presets.js';
import { wheelTargetLabel } from './perform-lib.js';
import { popover } from './lib.js';

/** UI-8: Swell time's range (Edit › Master › Wheels & pedal: 1..60 s on a log scale). */
const SWELL_MIN = 1;
const SWELL_MAX = 60;
const swellToX = (sec) => Math.round(1000 * Math.log(Math.min(SWELL_MAX, Math.max(SWELL_MIN, Number(sec) || 8))
  / SWELL_MIN) / Math.log(SWELL_MAX / SWELL_MIN));
const xToSwell = (x) => Math.round(SWELL_MIN * (SWELL_MAX / SWELL_MIN) ** (Number(x) / 1000) * 2) / 2;

/** perform.js PEDAL_STUCK_MS: after this long down, the lamp says "Pedal held" (a pedal that never came up). */
export const PEDAL_STUCK_MS = 20000;

/** The top bar's Quick icon (index.html #btn-quick), so both buttons read as the same thing. */
function quickIcon() {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: 20, height: 20, fill: 'none',
    stroke: 'currentColor', 'stroke-width': '1.9', 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    'aria-hidden': 'true', class: 'ic' })) s.setAttribute(k, String(v));
  s.innerHTML = '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/>'
    + '<circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>';
  return s;
}

/**
 * What the wheel drives, in D15's words: an instrument level is named by the instrument ("Warm Pad level"), never
 * Keys / Pad / Extra / Bass; the other targets keep today's labels (perform.js wheelTargetLabel).
 * @param {object|null} song
 * @param {{name(ref:object|null):string}} names
 * @returns {string}
 */
export function v6WheelTarget(song, names) {
  if (!song) return '';
  const t = song.patch.modWheel?.target;
  const m = /^slots\.(\d+)\.gain$/.exec(t || '');
  if (!m) return wheelTargetLabel(t);
  const slot = song.patch.slots[Number(m[1])];
  return slot ? `${names.name(slot.instrument)} level` : `Instrument ${Number(m[1]) + 1} level`;
}

/**
 * UI-8: what a wheel / pedal target is called in the picker: the song's instrument levels by instrument (D15),
 * the rest as Edit › Master names them (edit/lib.js TARGET_LABELS).
 * @param {string} t
 * @param {object|null} song
 * @param {{name(ref:object|null):string}} names
 * @returns {string}
 */
function targetText(t, song, names) {
  const m = /^slots\.(\d+)\.gain$/.exec(t || '');
  if (!m) return TARGET_LABELS[t] || wheelTargetLabel(t) || t;
  const slot = song?.patch.slots[Number(m[1])];
  return slot ? `${names.name(slot.instrument)} level` : `Instrument ${Number(m[1]) + 1} level`;
}

/**
 * @param {object} v  the v6 shell's view context (store, controller, engine, ctx.midi)
 * @param {{onQuick:(btn:HTMLElement) => void, host?:HTMLElement}} o  host: where the wheel picker opens (UI-8)
 * @returns {{el:HTMLElement, quickBtn:HTMLElement, wheel:object, render(x:{song:object|null, names:object}):void,
 *            renderWheel(w:object):void, setPedal(down:boolean):void, setQuickOpen(open:boolean):void,
 *            destroy():void}}
 */
export function leftPanel(v, o = {}) {
  const { controller, engine } = v;
  const midi = v.ctx?.midi || null;
  const d = disposer();

  const quickBtn = h('button.btn.v6-quick', {
    type: 'button', 'data-testid': 'v6-quick', 'aria-haspopup': 'true', 'aria-expanded': 'false',
    title: 'Quick settings: tempo, swell time, touch, pedal, restart audio',
  }, quickIcon(), h('span', { text: 'Quick' }));
  blurAfterPointer(quickBtn, d);
  d.listen(quickBtn, 'click', () => o.onQuick?.(quickBtn));

  const wheel = wheelStrip({
    label: 'Wheel',
    relative: true,
    onSwell: () => controller.swell(),
    onWheel: (x) => controller.perform.wheel(x),
  });
  d.add(() => wheel.destroy());
  wheel.el.dataset.testid = 'v6-wheel';
  // UI-8: the "→ Warm Pad level" caption is a button: it opens a small picker over Perform (mod wheel target,
  // expression pedal target, swell time). Changing them took a trip to Edit › Master › Wheels & pedal.
  const targetEl = wheel.el.querySelector('.wheel-target');
  const targetBtn = h('button.v6-wtarget', {
    type: 'button', 'data-testid': 'v6-wheel-target', 'aria-haspopup': 'dialog', 'aria-expanded': 'false',
    title: 'What the wheel and pedal do in this song',
  });
  blurAfterPointer(targetBtn, d);
  if (targetEl) {
    targetEl.replaceWith(targetBtn);
    targetBtn.append(targetEl);
  }
  let wheelPop = null;
  let popSong = null; // the song the open picker writes to
  d.listen(targetBtn, 'click', () => (wheelPop ? wheelPop.close() : openWheelPop()));
  d.add(() => wheelPop?.close());
  function openWheelPop() {
    const { store } = v;
    const song0 = store.currentSong();
    if (!song0 || !o.host || v.isLocked?.()) return;
    const id = song0.id;
    popSong = id;
    const write = (rel, val) => store.set(`songs.${id}.patch.${rel}`, val);
    wheelPop = popover({
      host: o.host, anchor: targetBtn, label: 'Wheel and pedal', className: 'v6-wheelpop', testid: 'v6-wheel-pop',
      build: (body, pd) => {
        const select = (label, key) => {
          const sel = h('select.v6-wsel', { 'data-testid': `v6-wheel-${key}`, 'aria-label': label });
          pd.listen(sel, 'change', () => write(`${key}.target`, sel.value));
          return { key, sel, el: h('label.v6-wrow', {}, h('span.v6-cap', { text: label }), sel) };
        };
        const rows = [select('Mod wheel controls', 'modWheel'), select('Expression pedal controls', 'expression')];
        const swellOut = h('output.v6-wout');
        const swell = h('input.v6-wswell', { type: 'range', min: 0, max: 1000, step: 1,
          'aria-label': 'Swell time', 'data-testid': 'v6-wheel-swell' });
        pd.listen(swell, 'input', () => {
          setText(swellOut, `${xToSwell(swell.value)} s`);
          write('swell.seconds', xToSwell(swell.value));
        });
        body.append(h('div.v6-pop-h', { text: 'Wheel & pedal' }), ...rows.map((r) => r.el),
          h('label.v6-wrow', {}, h('span.v6-cap', {}, 'Swell time ', swellOut), swell),
          h('small.v6-whint', { text: 'Saved with this song. More in Edit › Master › Wheels & pedal.' }));
        let optsKey = '';
        return () => {
          const s = store.getSong(id);
          if (!s) return;
          const n = s.patch.slots.length;
          const targets = [...Array.from({ length: n }, (_, i) => `slots.${i}.gain`),
            ...WHEEL_TARGETS.filter((t) => !t.startsWith('slots.'))];
          const labels = targets.map((t) => targetText(t, s, v.names));
          const key = labels.join('\u0001');
          for (const r of rows) {
            if (key !== optsKey) {
              r.sel.replaceChildren(...targets.map((t, k) => h('option', { value: t, text: labels[k] })));
            }
            r.sel.value = s.patch[r.key]?.target || 'none';
          }
          optsKey = key;
          if (document.activeElement !== swell) swell.value = String(swellToX(s.patch.swell?.seconds));
          setText(swellOut, `${Number(s.patch.swell?.seconds) || 8} s`);
        };
      },
      onClose: () => {
        wheelPop = null;
      },
    });
    // the caption sits mid-column: keep the picker inside the Perform view (it opens under its anchor)
    const hr = o.host.getBoundingClientRect();
    const top = parseFloat(wheelPop.el.style.top) || 0;
    const max = hr.height - wheelPop.el.offsetHeight - 8;
    if (top > max) wheelPop.el.style.top = `${Math.max(8, Math.round(max))}px`;
    wheelPop.render();
  }
  const el = h('aside.v6-left', { 'data-testid': 'v6-left', 'aria-label': 'Quick and wheel' },
    quickBtn, h('section.panel.v6-wheel', {}, wheel.el));

  // ---- the wheel's values (perform.js renderWheel): engine.wheelValues(), Expr / Vol once each has been seen
  const seen = { expr: false, vol: false };
  const wheelNow = () => {
    try {
      return engine?.wheelValues?.() || { mod: 1, expr: 1, vol: 1 };
    } catch {
      return { mod: 1, expr: 1, vol: 1 };
    }
  };
  const renderWheel = (w = wheelNow()) => {
    wheel.set({ value: w.mod, swelling: !!w.swelling, expr: seen.expr ? w.expr : null,
      vol: seen.vol ? w.vol : null });
  };
  const raf = rafCoalesce(() => renderWheel());
  d.add(() => raf.cancel());

  // performance #3a (perform.js): this runs per MIDI CC; the pickup ghost is touched only while it shows or changes
  let pickupShown = false;
  d.listen(controller, 'wheel', (e) => {
    const det = e.detail || {};
    if (det.source === 'mod' || det.source === 'virtual') {
      if (det.pickup) {
        pickupShown = true;
        wheel.set({ pickup: true, hardware: det.hardware });
      } else if (pickupShown) {
        pickupShown = false;
        wheel.set({ pickup: false });
      }
    }
    if (det.source === 'expr') seen.expr = true;
    if (det.source === 'vol') seen.vol = true;
    raf.push();
  });
  let bendValue = 0;
  d.listen(controller, 'action', (e) => {
    const t = e.detail?.type;
    if (t === 'swell') raf.push();
    if (t === 'panic') {
      bendValue = 0;
      wheel.set({ bend: 0 });
      raf.push();
    }
  });
  d.listen(controller, 'song', () => raf.push());
  if (midi) {
    d.listen(midi, 'bend', (e) => {
      const x = Number(e.detail?.value) || 0;
      if (Math.abs(x - bendValue) < 0.02 && x !== 0) return;
      bendValue = x;
      wheel.set({ bend: x });
    });
  }

  // ---- the pedal lamp: set by the shell's runtime tick (and at once on CC64)
  let pedalDown = null;
  let pedalSince = 0;
  let shownTarget = null;
  renderWheel();

  return {
    el,
    quickBtn,
    wheel,
    /** UI-8: the wheel picker (tests). */
    get wheelPop() {
      return wheelPop;
    },
    /** The song's wheel target and bend mode (the shell's render). */
    render({ song, names }) {
      const locked = !!v.isLocked?.();
      targetBtn.disabled = !song || locked; // a song edit: frozen under Perform lock, as Edit is
      targetBtn.title = locked ? 'Perform lock is on: unlock to change what the wheel does'
        : 'What the wheel and pedal do in this song';
      if (locked || song?.id !== popSong) wheelPop?.close(); // Lock, or another song: it wrote to that one
      wheelPop?.render();
      const target = v6WheelTarget(song, names);
      if (target !== shownTarget) {
        shownTarget = target;
        wheel.set({ target });
      }
      wheel.set({ bendMode: song?.patch.bend?.mode });
      renderWheel();
    },
    renderWheel,
    setPedal(down) {
      const t = performance.now();
      if (down !== pedalDown) {
        pedalDown = !!down;
        pedalSince = t;
      }
      wheel.set({ pedal: pedalDown, pedalStuck: pedalDown && t - pedalSince > PEDAL_STUCK_MS });
    },
    setQuickOpen(open) {
      quickBtn.classList.toggle('on', !!open);
      quickBtn.setAttribute('aria-expanded', String(!!open));
    },
    destroy() {
      d.dispose();
      el.remove();
    },
  };
}
