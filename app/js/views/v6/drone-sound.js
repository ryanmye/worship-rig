// The drone's sound: what Edit › Drone › My Pads and the Perform sidebar's Drone sound menu share (DRONEPICK
// 2.1.x).
// Moved here from views/v6/edit/drone.js (which re-exports them) so both places list the same pads, name the sound
// the same way and step the pad Speed the same way. Pure view code: no store writes, no engine calls.

/**
 * DRONEPAD (D62): the engine is the native core's bridge (engine-bridge/native-recorder.js isBridgeEngine, duck-typed
 * the same way; not imported: the remote's full page never serves js/engine-bridge/). Only it plays a pad drone.
 */
const nativeEngine = (engine) => {
  try {
    const link = engine && typeof engine._req === 'function' && engine._link;
    return !!(link && typeof link.request === 'function');
  } catch {
    return false;
  }
};
/**
 * DRONEPAD (skeptic S5): the browser's own engine, which plays the synth drone in place of a pad. Not the native
 * bridge, and not the full remote's stub (remote-engine.js, `remote: true`): the Mac it drives plays the pad.
 * @param {object|null|undefined} engine  ctx.engine
 * @returns {boolean} true: Edit says the pad plays in the app only
 */
export function browserEngine(engine) {
  return !!engine && engine.remote !== true && !nativeEngine(engine);
}
/** DRONEPAD (D62): words that make a sound a pad (its kind or its name: "Synth Pads", "<library> / Pads"). */
const PAD_WORDS = /\bpads?\b/i;
/**
 * DRONEPAD (D62): a sound the drone can play as its pad instrument: a sampled or synth pad of the engine's list (the
 * chooser's pads-only filter). The drone's own oscillator is not one.
 * @param {object} it  a listInstruments() entry
 * @returns {boolean}
 */
export function isDronePad(it) {
  const ref = it && it.ref;
  if (!ref || (ref.type !== 'sampler' && ref.type !== 'synth') || ref.id === 'drone-osc') return false;
  return PAD_WORDS.test(String(it.group || '')) || PAD_WORDS.test(String(it.name || ''));
}
/**
 * DRONEPAD (D62): the drone's sound as the Edit choice shows it: 'synth' (the built-in synth drone), 'files' (My
 * Pads), 'pad' (a pad instrument: drone.instrument while the mode is synth), null (off).
 * @param {string} mode  the drone's mode as it plays
 * @param {object|null|undefined} instrument  song.drone.instrument
 * @returns {'synth'|'files'|'pad'|null}
 */
export function droneSound(mode, instrument) {
  if (mode === 'off' || !mode) return null;
  if (mode === 'files') return 'files';
  return instrument ? 'pad' : 'synth';
}
/** DRONESPEED (D63): the pad's Speed, absent = 1x (the store keeps 0.5..2, rounded to 1/1000). */
export const padSpeedOf = (d) => (d && typeof d.padSpeed === 'number' ? d.padSpeed : 1);
export const speedWord = (v) => (v < 0.97 ? 'Slower' : v > 1.03 ? 'Faster' : 'As recorded');
export const speedText = (v) => `${Math.round(Number(v) * 100) / 100}×`;
// DRONESPEED skeptic N1: the Speed track is log over 1000 positions, so a native arrow press (one position) moved
// less than its 0.05 quantum and nothing changed for 10-36 presses. One press is one quantum here (Page Up / Down
// five, Home / End the ends); set() repaints aria-valuetext at once (the binder repaints it again from the store).
// Skeptic R2-N3: with Alt / Ctrl / Cmd / Shift held a key steps the same, not the native one-position step (the
// other v6 sliders have no handler: their native step is their only one, modifier or not).
const SPEED_KEYS = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 5, PageDown: -5 };
/**
 * Step a Speed slider one 0.05 quantum per key (see above).
 * @param {{input:HTMLInputElement, el:HTMLElement, get():number, set(v:number):void}} ws  a wordSlider or a fader
 * @param {(v:number) => void} onChange
 * @param {{capture?:boolean}} [o]  capture: listen on ws.el before the slider's own keydown (the Perform fader steps
 *   by position, 2 % a press, which sticks at 0.5× once quantized) and keep the key from it
 * @returns {object} ws
 */
export function speedKeys(ws, onChange, o = {}) {
  const on = o.capture ? ws.el : ws.input;
  on.addEventListener('keydown', (e) => {
    if (o.capture && e.target !== ws.input) return;
    const k = e.key === 'Home' ? -Infinity : e.key === 'End' ? Infinity : SPEED_KEYS[e.key];
    if (!k) return;
    e.preventDefault();
    if (o.capture) e.stopPropagation();
    if (ws.input.disabled) return;
    const cur = ws.get();
    const q = cur / 0.05;  // the next quantum that way (a value between two, written elsewhere, goes to the nearer)
    const base = k > 0 ? Math.floor(q + 1e-6) : Math.ceil(q - 1e-6);
    const to = Math.min(2, Math.max(0.5, Number.isFinite(k) ? (base + k) * 0.05 : k));
    const v = Math.round(to * 1000) / 1000;
    if (v === cur) return;
    ws.set(v);
    onChange(v);
  }, !!o.capture);
  return ws;
}
