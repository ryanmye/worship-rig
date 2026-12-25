// LEVELS (2.13, D112): songs of a set equally loud. Pure: the few bars every song is played (by the core, without a sound:
// controller.songLoudness), and what to do with what was measured. A song's level is its own master level (fx.master.volume),
// the one the MASTER slider moves; nothing else of a song is touched.
import { clamp, dbToGain, gainToDb } from './params.js';

const Q = 60 / 72;
const BARS = [
  [[38, 45, 57, 62, 66], [69, 71, 74, 69]], // D: a low note, a chord, a line on top, the pedal; from the lowest octave of
  [[37, 45, 57, 61, 64], [69, 66, 69, 73]], // a bass to the middle of a melody, so that every part of a split song plays
  [[35, 47, 54, 62, 66], [74, 73, 69, 66]],
  [[31, 43, 55, 59, 62], [67, 69, 71, 74]],
];
/** [at, note, length, velocity] and [at, pedal down], seconds. A medium touch: 78 and a little more on top. */
export const PHRASE = Object.freeze({
  notes: BARS.flatMap(([chord, line], b) => [
    ...chord.map((n, k) => [b * 4 * Q + k * 0.01, n, 3.8 * Q, k < 2 ? 74 : 78]),
    ...line.map((n, k) => [(b * 4 + k) * Q + 0.005, n, 0.95 * Q, 82]),
  ]),
  pedal: [...BARS.flatMap((_x, b) => [[Math.max(0, b * 4 * Q - 0.04), 0], [b * 4 * Q + 0.1, 1]]), [16 * Q, 0]],
  seconds: 16 * Q + 0.5,
});

const KEYS = PHRASE.notes.map((n) => n[1]);
const REACH = [Math.min(...KEYS), Math.max(...KEYS)];
/**
 * The patch as the measuring engine gets it: the samples of the phrase's keys and no others, at 16 bits (LEAN, D94): a big
 * piano is most of what this takes. The same notes sound the same.
 * @param {object} patch @returns {object}
 */
export const leanPatch = (patch) => ({ ...patch, halfMemory: true,
  slots: patch.slots.map((s) => s && { ...s, reach: REACH.slice() }) });

/** The most a song is moved, dB. */
export const MOST = 6;
/** Peaks of the phrase stay under this, dBFS: somebody will play harder than the phrase does. */
export const CEILING = -2;
/** A song this close to the others is left alone, dB. */
export const FINE = 1;

const tidy = (x) => Math.round(x * 10) / 10;

/**
 * What would make them equally loud: the loudness in the middle of the set, so that as little as possible changes.
 * @param {Array<{id:string, volume:number, lufs?:number, peak?:number}>} songs volume: fx.master.volume; without lufs = not
 *   measured or silent
 * @returns {{target:number|null, spread:number, rows:Array<{id:string, by:number, to:number, off:number|null,
 *   short:boolean}>}} by: dB (0 = leave it), to: the new volume, off: dB from the target now, short: it would need more
 */
export function propose(songs) {
  const heard = songs.map((s) => s.lufs).filter(Number.isFinite).sort((a, b) => a - b);
  const mid = heard.length ? (heard[(heard.length - 1) >> 1] + heard[heard.length >> 1]) / 2 : null;
  return {
    target: mid,
    spread: heard.length ? tidy(heard[heard.length - 1] - heard[0]) : 0,
    rows: songs.map((s) => {
      if (mid === null || !Number.isFinite(s.lufs)) return { id: s.id, by: 0, to: s.volume, off: null, short: false };
      const off = s.lufs - mid;
      if (Math.abs(off) < FINE) return { id: s.id, by: 0, to: s.volume, off, short: false };
      let by = Math.min(MOST, Math.max(-MOST, -off));
      if (by > 0 && Number.isFinite(s.peak)) by = Math.min(by, Math.max(0, CEILING - s.peak));
      const to = clamp('master.volume', s.volume * dbToGain(tidy(by)));
      by = s.volume > 0 ? tidy(gainToDb(to) - gainToDb(s.volume)) : 0;
      if (Math.abs(by) < 0.5) return { id: s.id, by: 0, to: s.volume, off, short: true };
      return { id: s.id, by, to, off, short: Math.abs(off + by) >= FINE };
    }),
  };
}

/** @param {{by:number, off:number|null, short:boolean}} r @returns {string} "3.5 dB louder", "fine as it is" */
export function sayRow(r) {
  if (r.off === null) return 'not measured';
  if (!r.by) return r.short ? `${r.off < 0 ? 'quiet' : 'loud'}, but it can’t go further` : 'fine as it is';
  return `${Math.abs(r.by).toFixed(1)} dB ${r.by > 0 ? 'louder' : 'quieter'}`;
}
