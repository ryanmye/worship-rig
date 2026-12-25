// The three lamps in the top bar, as one rule for the bar (main.js) and for "Ready for Sunday?" (check-set.js, D111), so
// that the check never says all is well under a lamp that isn't green. Pure: status in, colour and reason out.
import { midiListen } from './midi.js';

/** From here the delay between key and sound is felt (ms). */
export const LATENCY_HIGH = 40;

/** @param {object} m status.midi @returns {{led:'ok'|'warn'|'bad'|null, why:string}} */
export function midiLamp(m = {}) {
  if (midiListen(m).state === 'listening') return { led: 'warn', why: 'listening' };
  if (m.connected) return { led: 'ok', why: 'connected' };
  if (m.available) return { led: 'warn', why: 'none' };
  // Web MIDI has not answered yet (a permission prompt, a slow CoreMIDI): it attaches by itself when it does
  if (m.pending || m.reason === 'pending') return { led: 'warn', why: 'starting' };
  return m.reason ? { led: 'bad', why: m.reason } : { led: null, why: 'starting' };
}

/**
 * onboarding O14: the context's own state wins over the controller's 1 s tick. lowres2: asleep is a normal state.
 * @param {object} s controller.status @param {string} [ctxState] engine.ctx.state
 * @returns {{led:'ok'|'warn'|'bad', why:string}} why: the state, 'muted' (a second window) or 'slow'
 */
export function audioLamp(s, ctxState) {
  if (s.instance === 'secondary') return { led: 'warn', why: 'muted' };
  const why = s.audio === 'running' && ctxState !== 'running' ? (ctxState ? 'suspended' : 'starting') : s.audio;
  if (why === 'running') return (Number(s.latencyMs) || 0) >= LATENCY_HIGH ? { led: 'warn', why: 'slow' } : { led: 'ok', why };
  return { led: why === 'asleep' ? 'ok' : why === 'stalled' ? 'bad' : 'warn', why };
}

/** @param {object} s controller.status @returns {{led:'ok'|'warn'|null, why:string}} */
export function readyLamp(s) {
  if (s.ready) return { led: 'ok', why: 'ready' };
  return s.instance === 'secondary' ? { led: null, why: 'muted' } : { led: 'warn', why: 'loading' };
}
