// The classic Perform's (views/perform.js) pure helpers that the v6 screens still use. D64 (2.0.2) removed the
// classic Perform; these moved here unchanged (mute state, wheel factor and labels, Revert's change count, Sing it
// in…, FX preset values, the drone's slider words, the step panel's room, the press-and-hold gate).
import { mod12 } from '../../shared/music.js';
import { SPACE_PRESETS } from '../../shared/fx-presets.js';
import { slotName, describe } from '../../shared/params.js';
import { HOLD_MS } from './lib.js';

const lerp = (a, b, x) => a + (b - a) * x;
/** UIA: the one-line note before the strips the web engine does not play (slots 5..16; they play on the 2.0 engine). */
export const SILENT_NOTE = 'Silent here · these play on the 2.0 engine';

/**
 * ARP (D76): the strip's small sign that a note effect plays there ('' = none).
 * @param {object|null} slot @returns {string}
 */
export function noteFxWord(slot) {
  const on = (k) => !!slot && !!slot[k] && slot[k] !== 'off';
  return [on('chord') && 'Chord', on('arp') && (slot.arp === 'steps' ? 'Steps' : 'Arp')].filter(Boolean).join(' + ');
}

/** SOUNDFX (D105): the sound has effects of its own on. @param {object|null} slot @returns {boolean} */
export const hasSoundFx = (slot) => [slot?.fx1, slot?.fx2].some((k) => !!k && k !== 'off');

/**
 * Room a strip's step panel needs above its chip (polish-2A): five 44 px steps, their gaps, the title row with the
 * 44 px ×, padding and border (299 px), plus the ON tile it opens below (≈ 52 px incl. the strip padding), so the
 * tile stays a one-tap mute while the panel is open. The hint and footnote drop out of a short panel
 * (styles.css @container sp).
 * @returns {number}
 */
export function stepPanelNeed() {
  return 5 * 44 + 4 * 5 + 38 + 17 + 4 + 52;
}

/** Wheel target → short label. */
export function wheelTargetLabel(target) {
  const m = /^slots\.(\d+)\.gain$/.exec(target || ''); // UIA: slots.0..15 ('Sound 5 level')
  if (m) return `${slotName(Number(m[1]))} level`;
  return (
    {
      'drone.gain': 'Drone',
      // UI-4 (was 'Space level'); round4-perform P12: polish-2B's one name (Edit, Settings learn table)
      'fx.reverb.returnGain': 'Room level',
      'master.volume': 'Master',
      'macro.intensity': 'Intensity',
      'macro.wash': 'Wash',
      none: 'Nothing',
    }[target] || ''
  );
}

/**
 * Effective multiplier the wheels apply to slot i (mirrors engine._factorFor + macro.intensity on slot 1).
 * @returns {number|null} null when no wheel routes to this slot
 */
export function slotWheelFactor(patch, i, w) {
  if (!patch) return null;
  const t = `slots.${i}.gain`;
  let f = 1;
  let routed = false;
  const mw = patch.modWheel || {};
  const ex = patch.expression || {};
  if (mw.target === t) {
    f *= lerp(mw.min ?? 0, mw.max ?? 1, w.mod);
    routed = true;
  }
  if (ex.target === t) {
    f *= lerp(ex.min ?? 0, ex.max ?? 1, w.expr);
    routed = true;
  }
  if (patch.volume?.target === t) {
    f *= w.vol;
    routed = true;
  }
  if (i === 1) {
    let I = null;
    if (mw.target === 'macro.intensity') I = lerp(mw.min ?? 0, mw.max ?? 1, w.mod);
    if (ex.target === 'macro.intensity') I = (I ?? 1) * lerp(ex.min ?? 0, ex.max ?? 1, w.expr);
    if (I !== null) {
      f *= lerp(0.35, 1, I);
      routed = true;
    }
  }
  return routed ? f : null;
}

/** Slot mute state: first-class `muted` (store), falling back to the old gain 0 + mutedGain convention. */
export function slotMuteState(slot) {
  if (!slot) return { muted: false, level: null };
  const before = Number.isFinite(slot.gainBeforeMute) ? slot.gainBeforeMute : Number.isFinite(slot.mutedGain) ? slot.mutedGain : null;
  const muted = slot.muted === true || (slot.muted === undefined && slot.gain === 0 && before !== null);
  return { muted, level: muted ? (before ?? 0) : slot.gain };
}

/** The song key is one change for Revert's count, though a key tap writes hearIn + playIn (or + transposeOctave). */
const KEY_PATHS = new Set(['hearIn', 'playIn', 'transposeOctave']);
/** "↺ Revert · ● n changed": changed paths (shared/song-diff.js), the key counted once. */
export const changeCount = (paths) => new Set([...paths].map((p) => (KEY_PATHS.has(p) ? 'key' : p))).size;

/** UI-6: every path a Space preset (fx-presets.js) sets: what "Song's own" puts back and compares. */
export const SPACE_PATHS = Object.freeze([...new Set(SPACE_PRESETS.flatMap((p) => Object.keys(p.params)))]);

/** UI-6: a reverb size (0..1) in words, as Edit › Effects says it (effects.js sizeWord). */
export const roomSizeWord = (x) => (!Number.isFinite(x) ? '' : x < 0.25 ? 'Small' : x < 0.5 ? 'Medium'
  : x < 0.75 ? 'Large' : 'Huge');

/** Current value of an FX preset path ('fx.<unit>.<key>' / 'master.<key>') in a song. */
export function songFxValue(song, path) {
  if (!song) return undefined;
  const [a, b, c] = String(path).split('.');
  if (a === 'fx') {
    const e = describe(path);
    return song.patch?.fx?.[b]?.[c] ?? (e?.offAbsent ? e.default : undefined); // ATTACK (D72): an absent cut is off
  }
  if (a === 'master') return song.patch?.fx?.master?.[b];
  return undefined;
}

/**
 * The transpose step that makes the band hear `pc` while the hands stay in the song's Play-In key ("Sing it in…"):
 * the nearest shift in −6…+5 semitones (H implementation §2: D → G = +5, D → B = −3).
 * @param {number} playIn  0..11
 * @param {number} pc      0..11, the key the band should hear
 * @returns {number} semitones, −6..+5
 */
export function singItInShift(playIn, pc) {
  return mod12(pc - playIn + 6) - 6;
}

/** Words for the drone's two character sliders (display only; the value is the PARAMS number). */
export const brightnessWord = (v) => (v < 0.25 ? 'Dark' : v < 0.55 ? 'Soft' : v < 0.8 ? 'Clear' : 'Bright');
export const movementWord = (v) => (v < 0.1 ? 'Still' : v < 0.45 ? 'Gentle' : v < 0.75 ? 'Moving' : 'Restless');

/**
 * Press-and-hold gate for a group of plain buttons (the drone key grid, Major/Minor) while locked: a tap does nothing
 * and shows the hint; a 600 ms hold runs `run(button)`. Unlocked, the buttons work as usual (the gate is off).
 * The progress is the `--hold` custom property on the held button (0..1), like holdButton().
 */
export function holdGate(root, { selector, ms = HOLD_MS, enabled, run, onHint, d }) {
  let timer = null;
  let raf = 0;
  let btn = null;
  let t0 = 0;
  let key = null;
  let doneUntil = 0;
  const stop = () => {
    clearTimeout(timer);
    timer = null;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    if (btn) {
      btn.classList.remove('holding');
      btn.style.removeProperty('--hold');
    }
    btn = null;
  };
  const tick = () => {
    raf = 0;
    if (!timer || !btn) return;
    btn.style.setProperty('--hold', Math.min(1, (performance.now() - t0) / ms).toFixed(3));
    raf = requestAnimationFrame(tick);
  };
  const start = (b) => {
    stop();
    btn = b;
    t0 = performance.now();
    b.classList.add('holding');
    timer = setTimeout(() => {
      const target = btn;
      stop();
      doneUntil = performance.now() + 700; // the click that follows the release is not a second (short) press
      run(target);
    }, ms);
    raf = requestAnimationFrame(tick);
  };
  const cancel = (early) => {
    if (!timer) return;
    stop();
    if (early) onHint?.();
  };
  const target = (e) => (e.target instanceof Element ? e.target.closest(selector) : null);
  d.listen(root, 'pointerdown', (e) => {
    const b = target(e);
    if (!b || !enabled() || b.disabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault(); // no focus (Space stays the sustain pedal)
    try {
      root.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic */
    }
    start(b);
  }, true);
  d.listen(root, 'pointerup', () => cancel(true), true);
  d.listen(root, 'pointercancel', () => cancel(false), true);
  d.listen(root, 'lostpointercapture', () => cancel(false), true);
  d.listen(root, 'keydown', (e) => {
    if ((e.key !== 'Enter' && e.key !== ' ') || !enabled()) return;
    const b = target(e);
    if (!b) return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat && key === null) {
      key = e.key;
      start(b);
    }
  }, true);
  d.listen(root, 'keyup', (e) => {
    if (e.key !== key) return;
    e.preventDefault();
    key = null;
    cancel(true);
  }, true);
  d.listen(root, 'focusout', () => {
    key = null;
    cancel(false);
  });
  // L-24: a pointer hold keeps focus off the grid (no focusout): a window blur / hidden document abandons it
  d.listen(window, 'blur', () => {
    key = null;
    cancel(false);
  });
  d.listen(document, 'visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return;
    key = null;
    cancel(false);
  });
  d.add(stop);
  return {
    /** A short tap (or an arrow key) reached the control while locked: true when a hold just completed instead. */
    justHeld: () => performance.now() < doneUntil,
  };
}
