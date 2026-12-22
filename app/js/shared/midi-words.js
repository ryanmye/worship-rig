// MIDIMON (2.6, D79): a MIDI message in plain words, for Settings › Keyboards & MIDI › MIDI monitor. Pure: takes
// midi.js's own event details ('noteon', 'noteoff', 'cc', 'bend', 'program').
import { noteName } from './music.js';

/** Controllers with a name of their own; the rest are "Knob <n>". */
const CC_NAMES = Object.freeze({ 0: 'Bank', 32: 'Bank (fine)', 1: 'Mod wheel', 7: 'Volume', 10: 'Pan',
  11: 'Expression pedal', 120: 'All sound off', 121: 'Reset controllers', 123: 'All notes off' });
const PEDALS = Object.freeze({ 64: 'Pedal', 66: 'Sostenuto pedal', 67: 'Soft pedal' });

/**
 * @param {string} type midi.js's event type
 * @param {object} d its detail
 * @param {{pedalInvert?:boolean}} [o] pedalInvert: Settings' Reversed, so "down" is what Rig takes for down
 * @returns {{text:string, key:string|null}|null} key: messages that move one control (a knob, the wheel) share it, so a
 *   list can keep them on one line; null = always a line of its own
 */
export function midiWords(type, d, { pedalInvert = false } = {}) {
  const at = `${d.inputId}|${d.channel}`;
  if (type === 'noteon') return { text: `Key ${noteName(d.note)}, how hard ${d.velocity}`, key: null };
  if (type === 'noteoff') return { text: `Key ${noteName(d.note)} up`, key: null };
  if (type === 'program') return { text: `Program ${d.program + 1}`, key: null };
  if (type === 'bend') {
    const p = Math.round(d.value * 100);
    return { text: p === 0 ? 'Pitch wheel in the middle' : `Pitch wheel ${p > 0 ? 'up' : 'down'} ${Math.abs(p)}%`,
      key: `bend|${at}` };
  }
  if (type !== 'cc') return null;
  if (PEDALS[d.cc]) {
    const v = d.cc === 64 && pedalInvert ? 127 - d.value : d.value;
    const part = d.value > 0 && d.value < 127 ? ` (${d.value})` : ''; // a pedal that knows halfway
    return { text: `${PEDALS[d.cc]} ${v >= 64 ? 'down' : 'up'}${part}`, key: part ? `cc${d.cc}|${at}` : null };
  }
  const name = CC_NAMES[d.cc];
  if (d.cc >= 120) return { text: name || `Message ${d.cc}`, key: null };
  return { text: `${name || `Knob ${d.cc}`} at ${d.value}`, key: `cc${d.cc}|${at}` };
}
