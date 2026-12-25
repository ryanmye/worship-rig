// SNAPTIME (D98): how a snapshot comes in: at once (the 0.5 s glide every snapshot has had, and what an absent entry
// means), over 1, 2, 4 or 8 bars, or over so many seconds. Pure: no DOM, no engine.
//
// Stored beside the snapshots, not in them: the song's optional `snapIn`, one entry per snapshot in the order of
// `scenes` ({bars} | {sec} | null = at once), absent while every one is at once. A Rig before 2.9 keeps a song field it
// doesn't know, but drops a field it doesn't know inside a snapshot (its normalizeScene), so there it would be lost.
import { SCENE_MAX, SCENE_SENDS } from './scenes.js';
import { meterOf } from './click-math.js';

/** The bars a snapshot can take. */
export const COME_IN_BARS = Object.freeze([1, 2, 4, 8]);
/** The seconds the dialog offers for a song without a tempo. */
export const COME_IN_SECS = Object.freeze([2, 4, 8, 15]);
/** Seconds are kept between these. */
export const COME_IN_SEC_MIN = 1;
export const COME_IN_SEC_MAX = 60;
/** A bar of a song that has lost its tempo: 4/4 at 120. */
const BAR_SEC_NO_TEMPO = 2;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const fin = (v) => typeof v === 'number' && Number.isFinite(v);

/** @param {*} v @returns {{bars:number}|{sec:number}|null} one entry as stored; null = at once, or nothing usable */
export function comeInFrom(v) {
  if (!isObj(v)) return null;
  if (COME_IN_BARS.includes(v.bars)) return { bars: v.bars };
  if (fin(v.sec) && v.sec > 0) {
    return { sec: Math.min(COME_IN_SEC_MAX, Math.max(COME_IN_SEC_MIN, Math.round(v.sec * 10) / 10)) };
  }
  return null;
}

/** The stored `snapIn` for `count` snapshots; undefined (the field stays absent) when every one is at once. */
export function comeInsFrom(raw, count) {
  if (!Array.isArray(raw)) return undefined;
  const out = raw.slice(0, Math.min(SCENE_MAX, Math.max(0, count))).map(comeInFrom);
  while (out.length && !out[out.length - 1]) out.pop();
  return out.length ? out : undefined;
}

/** How snapshot `n` of a song comes in (null = at once). */
export const comeInOf = (song, n) => comeInFrom(Array.isArray(song?.snapIn) ? song.snapIn[n] : null);

/** `snapIn` with snapshot `n` coming in as `v`. */
export function withComeIn(list, n, v) {
  const out = Array.isArray(list) ? list.slice() : [];
  while (out.length < n) out.push(null);
  out[n] = comeInFrom(v);
  return out;
}

/** `snapIn` without snapshot `n` (later ones move up, as withoutScene). */
export function withoutComeIn(list, n) {
  const out = Array.isArray(list) ? list.slice() : [];
  if (n < out.length) out.splice(n, 1);
  return out;
}

/** Seconds of one bar at `tempo` in `sig`. */
export const barSeconds = (tempo, sig) => (tempo > 0 ? (meterOf(sig).beats * 60) / tempo : BAR_SEC_NO_TEMPO);

/**
 * How long a change takes when it starts now. With the click running it ends on the bar line nearest to its length
 * (pressed a little early or late it still arrives with the bar), else it takes exactly its bars.
 * @param {{bars:number}|{sec:number}|null} v
 * @param {{tempo?:number|null, timeSig?:string, grid?:{now:number, bar:number, bpm?:number, sig?:string}|null}} o
 *   grid: the running click on the engine's clock: now, and the time of any one bar line
 * @returns {number} seconds; 0 = at once
 */
export function comeInSeconds(v, { tempo = null, timeSig, grid = null } = {}) {
  const c = comeInFrom(v);
  if (!c) return 0;
  if (c.sec) return c.sec;
  if (!grid || !fin(grid.now) || !fin(grid.bar)) return c.bars * barSeconds(tempo, timeSig);
  const bar = barSeconds(grid.bpm > 0 ? grid.bpm : tempo, grid.sig || timeSig);
  const line = Math.round((grid.now + c.bars * bar - grid.bar) / bar);
  return grid.bar + line * bar - grid.now;
}

/**
 * How a row moves in a change over time: 'lin', 'log' (a cut's Hz, in octaves), or null = it can't be stepped without
 * a jump (the room itself, the echo's time) and goes the way a manual change of it does.
 * @param {string} path
 */
export function glideKind(path) {
  if (/^slots\.\d+\.(gain|knob|sends\.(reverb|delay))$/.test(path) || path === 'drone.gain') return 'lin';
  if (/^fx\.(reverb|delay)\.(returnGain|shimmer|feedback|tone)$/.test(path)) return 'lin';
  return /^fx\.reverb\.(lowCut|highCut)$/.test(path) ? 'log' : null;
}

/** A row's value `f` (0..1) of the way. */
export function glideAt({ from, to, kind }, f) {
  if (f >= 1) return to;
  if (f <= 0) return from;
  return kind === 'log' && from > 0 && to > 0 ? from * (to / from) ** f : from + (to - from) * f;
}

/**
 * The song with the rows of a running change where they are now.
 * @param {object} song  as it will play once the change is done
 * @param {(path:string) => number|undefined} at  a row's value now (undefined: not moving)
 * @param {{asSeen?:boolean}} [o]  asSeen: for the faders: a sound that is going out shows as off, at its own level
 * @returns {object}
 */
export function songAt(song, at, { asSeen = false } = {}) {
  if (!song || !song.patch) return song;
  const slots = song.patch.slots.map((s, i) => {
    if (!s) return s;
    let out = s;
    const g = at(`slots.${i}.gain`);
    if (g !== undefined && !(asSeen && (s.muted || !(s.gain > 0)))) out = { ...out, gain: g };
    const turn = at(`slots.${i}.knob`); // KNOB (D109)
    if (turn !== undefined) out = { ...out, knob: turn };
    for (const k of SCENE_SENDS) {
      const v = at(`slots.${i}.sends.${k}`);
      if (v !== undefined) out = { ...out, sends: { ...out.sends, [k]: v } };
    }
    return out;
  });
  let fx = song.patch.fx;
  for (const u of ['reverb', 'delay']) {
    if (!isObj(fx?.[u])) continue;
    for (const k of ['returnGain', 'shimmer', 'lowCut', 'highCut', 'feedback', 'tone']) {
      const v = at(`fx.${u}.${k}`);
      if (v !== undefined) fx = { ...fx, [u]: { ...fx[u], [k]: v } };
    }
  }
  const d = at('drone.gain');
  const drone = d !== undefined && song.drone && !(asSeen && song.drone.mode === 'off')
    ? { ...song.drone, gain: d } : song.drone;
  return { ...song, patch: { ...song.patch, slots, fx }, drone };
}
