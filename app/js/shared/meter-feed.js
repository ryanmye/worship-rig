// Full remote (D49 level 1, R7; native/docs/lanes/REMOTE-FULL.md §4.5): the meter + spectrum feed's wire format.
// Pure. The Mac's remote-host reads levels and the master spectrum and encodes one `m` message; the remote's engine
// facade decodes it back into what meter.js and eq-keyboard read (a peak at index 0, 1024 frequency bins in dB).
//
//   {"t":"m","o":[L,R],"s":[[pk,rms],…],"f":"<base64 of 96 bytes>"}     every field but t optional
//
// Levels are Uint8 in 0.5 dB steps down from 0 dBFS (0 = 0 dBFS, 240 = −120 dB = silence; louder than 0 dBFS reads 0),
// the native tick's RTA scale. The spectrum is cut to 96 log bands from 20 Hz to 20 kHz (max of L and R), 1 byte each.

export const LEVEL_FLOOR_DB = -120;
export const LEVEL_STEP_DB = 0.5;
export const BANDS = 96;
export const BAND_LO_HZ = 20;
export const BAND_HI_HZ = 20000;
export const BINS = 1024;
/** Most slots a feed carries (UIA: 16 per song). */
export const SLOTS_MAX = 16;

const FLOOR_BYTE = Math.round(-LEVEL_FLOOR_DB / LEVEL_STEP_DB); // 240

/**
 * dB → byte (0.5 dB steps; NaN / −∞ / below the floor → the floor).
 * @param {number} db
 * @returns {number} 0..240
 */
export function dbToByte(db) {
  if (!(db > LEVEL_FLOOR_DB)) return FLOOR_BYTE;
  if (db >= 0) return 0;
  return Math.min(FLOOR_BYTE, Math.round(-db / LEVEL_STEP_DB));
}

/** byte → dB. @param {number} b @returns {number} */
export function byteToDb(b) {
  const n = Number.isInteger(b) ? Math.min(FLOOR_BYTE, Math.max(0, b)) : FLOOR_BYTE;
  return -n * LEVEL_STEP_DB;
}

/** Linear amplitude → byte. @param {number} lin @returns {number} */
export function linToByte(lin) {
  return dbToByte(lin > 0 ? 20 * Math.log10(lin) : -Infinity);
}

/** byte → linear amplitude (the floor reads 0). @param {number} b @returns {number} */
export function byteToLin(b) {
  const db = byteToDb(b);
  return db <= LEVEL_FLOOR_DB ? 0 : 10 ** (db / 20);
}

/** Band edges in Hz: BANDS + 1 values, log-spaced from BAND_LO_HZ to BAND_HI_HZ. */
export const BAND_EDGES = Object.freeze(Array.from({ length: BANDS + 1 },
  (_, i) => BAND_LO_HZ * (BAND_HI_HZ / BAND_LO_HZ) ** (i / BANDS)));

/** The band a frequency falls in, or -1 outside 20 Hz–20 kHz. */
function bandOf(hz) {
  if (!(hz >= BAND_LO_HZ) || hz > BAND_HI_HZ) return -1;
  const b = Math.floor((Math.log(hz / BAND_LO_HZ) / Math.log(BAND_HI_HZ / BAND_LO_HZ)) * BANDS);
  return Math.min(BANDS - 1, Math.max(0, b));
}

/**
 * Which band each of `bins` FFT bins belongs to (by its centre frequency), -1 outside the range. Cached per rate.
 * @param {number} sampleRate
 * @param {number} [bins]
 * @returns {Int16Array}
 */
const mapCache = new Map();
export function binBands(sampleRate, bins = BINS) {
  const k = `${sampleRate}/${bins}`;
  let m = mapCache.get(k);
  if (!m) {
    m = new Int16Array(bins);
    const hzPerBin = sampleRate / 2 / bins;
    for (let i = 0; i < bins; i++) m[i] = bandOf(i * hzPerBin);
    if (mapCache.size > 8) mapCache.clear();
    mapCache.set(k, m);
  }
  return m;
}

/**
 * 1024 bins in dB (one or two channels) → 96 band bytes: each band takes the loudest bin in it, of either channel.
 * A band narrower than a bin (the lowest ones) takes the bin its centre falls in.
 * @param {ArrayLike<number>} left dB per bin
 * @param {ArrayLike<number>|null} right
 * @param {number} sampleRate
 * @returns {Uint8Array} BANDS bytes
 */
export function binsToBands(left, right, sampleRate) {
  const n = left.length;
  const map = binBands(sampleRate, n);
  const best = new Float64Array(BANDS).fill(-Infinity);
  for (let i = 0; i < n; i++) {
    const b = map[i];
    if (b < 0) continue;
    const v = right ? Math.max(left[i], right[i]) : left[i];
    if (v > best[b]) best[b] = v;
  }
  const hzPerBin = sampleRate / 2 / n;
  const out = new Uint8Array(BANDS);
  for (let b = 0; b < BANDS; b++) {
    if (best[b] === -Infinity) {
      const centre = Math.sqrt(BAND_EDGES[b] * BAND_EDGES[b + 1]);
      const i = Math.min(n - 1, Math.round(centre / hzPerBin));
      best[b] = right ? Math.max(left[i], right[i]) : left[i];
    }
    out[b] = dbToByte(best[b]);
  }
  return out;
}

/**
 * 96 band bytes → `out` bins in dB (each bin takes its band; bins outside 20 Hz–20 kHz read the floor).
 * @param {ArrayLike<number>} bands
 * @param {Float32Array|number[]} out
 * @param {number} sampleRate
 * @returns {typeof out}
 */
export function bandsToBins(bands, out, sampleRate) {
  const map = binBands(sampleRate, out.length);
  for (let i = 0; i < out.length; i++) out[i] = map[i] < 0 ? LEVEL_FLOOR_DB : byteToDb(bands[map[i]]);
  return out;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

// §9 step 9: not toBase64 / fromBase64, so the full page's Safari 17.5 lint (full-page.test.mjs) never mistakes them
// for Safari 18.2's Uint8Array.fromBase64 / .toBase64()
/** Bytes → base64 (no btoa: shared/ stays pure). @param {ArrayLike<number>} bytes @returns {string} */
export function bytesToB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (b === undefined ? '=' : B64[(n >> 6) & 63])
      + (c === undefined ? '=' : B64[n & 63]);
  }
  return s;
}

/** base64 → bytes, or null when it is not base64. @param {string} s @returns {Uint8Array|null} */
export function b64ToBytes(s) {
  if (typeof s !== 'string' || s.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(s)) return null;
  const pad = s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((s.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < s.length; i += 4) {
    const at = (j) => (s[i + j] === '=' ? 0 : B64.indexOf(s[i + j]));
    const n = (at(0) << 18) | (at(1) << 12) | (at(2) << 6) | at(3);
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

/**
 * One `m` message from linear levels and (optionally) the spectrum.
 * @param {{out?:[number, number]|null, slots?:Array<{peak:number, rms:number}|null>|null,
 *   spectrum?:{left:ArrayLike<number>, right?:ArrayLike<number>|null, sampleRate:number}|null}} r
 * @returns {{t:'m', o?:number[], s?:number[][], f?:string}}
 */
export function encodeMeters(r) {
  const m = { t: 'm' };
  if (r.out) m.o = [linToByte(r.out[0]), linToByte(r.out[1])];
  if (Array.isArray(r.slots)) {
    const floor = [FLOOR_BYTE, FLOOR_BYTE];
    m.s = r.slots.slice(0, SLOTS_MAX).map((l) => (l ? [linToByte(l.peak), linToByte(l.rms)] : floor.slice()));
  }
  if (r.spectrum) m.f = bytesToB64(binsToBands(r.spectrum.left, r.spectrum.right || null, r.spectrum.sampleRate));
  return m;
}

/**
 * Parse an `m` message (a remote's view): linear levels and band bytes, or null when malformed.
 * @param {*} m
 * @returns {{out:[number, number]|null, slots:Array<{peak:number, rms:number}>|null, bands:Uint8Array|null}|null}
 */
export function decodeMeters(m) {
  if (!m || typeof m !== 'object' || m.t !== 'm') return null;
  const isByte = (b) => Number.isInteger(b) && b >= 0 && b <= 255;
  let out = null, slots = null, bands = null;
  if (m.o !== undefined) {
    if (!Array.isArray(m.o) || m.o.length !== 2 || !m.o.every(isByte)) return null;
    out = [byteToLin(m.o[0]), byteToLin(m.o[1])];
  }
  if (m.s !== undefined) {
    if (!Array.isArray(m.s) || m.s.length > SLOTS_MAX) return null;
    if (!m.s.every((e) => Array.isArray(e) && e.length === 2 && e.every(isByte))) return null;
    slots = m.s.map(([pk, rms]) => ({ peak: byteToLin(pk), rms: byteToLin(rms) }));
  }
  if (m.f !== undefined) {
    bands = b64ToBytes(m.f);
    if (!bands || bands.length !== BANDS) return null;
  }
  return { out, slots, bands };
}

/**
 * A `sub` request's meters, cleaned: slots 0..15 (unique, sorted), out / rta booleans. null when malformed.
 * @param {*} meters
 * @returns {{slots:number[], out:boolean, rta:boolean}|null}
 */
export function cleanSub(meters) {
  if (meters === null || meters === undefined) return { slots: [], out: false, rta: false };
  if (typeof meters !== 'object' || Array.isArray(meters)) return null;
  const slots = meters.slots === undefined ? [] : meters.slots;
  if (!Array.isArray(slots) || slots.length > SLOTS_MAX
    || !slots.every((i) => Number.isInteger(i) && i >= 0 && i < SLOTS_MAX)) return null;
  return { slots: [...new Set(slots)].sort((a, b) => a - b), out: meters.out === true, rta: meters.rta === true };
}
