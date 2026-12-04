// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Ryan Ye
//
// Keys and titles: the two things the follower compares between SetFlow and Worship Rig. Pure: no DOM, no host.

const LETTER_PC = Object.freeze({ c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 });
// letter, optional accidental, then the quality ("m", "minor", "maj"…); a lower-case "b" after the letter is a flat
const KEY_RE = /^\s*([A-Ga-g])\s*(#|♯|b|♭)?\s*(.*)$/u;

/**
 * A key name as SetFlow or Rig writes it ("Bb", "C#m", "F# minor", "G/B") → {pc, minor}, or null.
 * The part after a slash is a bass note and is ignored; anything after the quality is ignored too, so a new
 * spelling degrades to the root rather than failing (tolerant reader).
 * @param {*} text
 * @returns {{pc:number, minor:boolean}|null}
 */
export function parseKey(text) {
  if (typeof text !== 'string' || text.length > 64) return null;
  const m = KEY_RE.exec(text.split('/')[0]);
  if (!m) return null;
  let pc = LETTER_PC[m[1].toLowerCase()];
  if (m[2] === '#' || m[2] === '♯') pc += 1;
  if (m[2] === 'b' || m[2] === '♭') pc -= 1;
  const rest = m[3].trim().toLowerCase();
  // "m", "min", "minor", "-" are minor; "maj" / "major" / "M" (upper case) are not
  const minor = /^(m(?!aj)|min|-)/.test(rest) && !m[3].trim().startsWith('M');
  return { pc: ((pc % 12) + 12) % 12, minor };
}

/**
 * The semitones to move from one pitch class to another by the shorter way (-5..+6). Rig's transpose stays near the
 * song's written key this way, never an octave off.
 * @param {number} from
 * @param {number} to
 * @returns {number}
 */
export function keyDelta(from, to) {
  const d = (((to - from) % 12) + 12) % 12;
  return d > 6 ? d - 12 : d;
}

/**
 * The semitones to move a song in key `from` to key `to` (parseKey results), comparing like with like: a minor key
 * is read as its relative major (Em as G), on both sides. So Rig's "G" against SetFlow's "Em" is no transpose (a
 * chart for a minor song is often stored in its relative major), "Em" to "F#m" is +2, and "G" to "Am" is +5 (G to
 * C). It never moves a major song by a minor key's tonic, which would land in another key signature (review S10).
 * @param {{pc: number, minor: boolean}} from
 * @param {{pc: number, minor: boolean}} to
 * @returns {number}
 */
export function keyStep(from, to) {
  const major = (k) => (k.minor ? k.pc + 3 : k.pc);
  return keyDelta(major(from), major(to));
}

/**
 * A title reduced for comparison: accents dropped, case folded, "&" read as "and", punctuation and spacing ignored.
 * @param {*} s
 * @returns {string}
 */
export function normTitle(s) {
  if (typeof s !== 'string') return '';
  return s.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/**
 * A looser form for a second try: also without bracketed parts ("Way Maker (Live)") and a leading "the".
 * @param {*} s
 * @returns {string}
 */
export function looseTitle(s) {
  if (typeof s !== 'string') return '';
  return normTitle(s.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')).replace(/^the /, '');
}

/**
 * A section-map key or a section's name, compared the same way: letters and digits only, lower case ("Pre-Chorus",
 * "pre chorus" and "prechorus" are one key).
 * @param {*} s
 * @returns {string}
 */
export function sectionKey(s) {
  return typeof s === 'string' ? s.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '') : '';
}
