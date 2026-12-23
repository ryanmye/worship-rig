// SNAPTIME (D98): a snapshot that comes in over time: controller.js's running change. One at a time; the next one goes
// on from where it is. A change at once with none running never comes here (controller.js sceneMove, as in 2.8).
//
// Who moves what: the engine glides the slot and drone levels and the wheel itself, sample by sample (setParam and
// setWheel {glide}), and fades the old room over into the new one (fx.reverb.size / damp {glide}: the native core; the
// web engine swaps it in 0.8 s). The sends, the Room and Echo levels, the Room's cuts and shimmer and the Echo's
// feedback and tone go in SCENE_STEP_SEC steps, smoothed by the engine, as they do in a change at once. What can't be
// between two states:
//   - a drone coming on starts from silence, one going off stays on until it has faded out;
//   - an instrument coming in from silence has its arpeggio / chord and sends from its first note, one that goes on
//     playing changes its arpeggio / chord when the change arrives (the bar line);
//   - the echo's time and the drone's key change at the start, by the engine's own crossfades.
// Any other write of a row (a fader, a learned knob, an edit) ends that row's part: the hand wins.
import { SCENE_STEP_SEC, levelsOf, levelDiff, mixOf, fxSettingsOf, noteFxOf, paramDiff } from './shared/scenes.js';
import { glideAt, glideKind, songAt } from './shared/come-in.js';

const isOn = (d) => !!d && d.mode !== 'off';
const ROOM = Object.freeze(['fx.reverb.size', 'fx.reverb.damp']);
/** How often the faders follow (every n-th step). */
const SHOW_EVERY = 2;

/**
 * @param {object} o
 * @param {(path:string, v:*, opts?:{glide:number}) => void} o.set  engine.setParam
 * @param {(song:object, prev:object) => void} o.level  applySongLevel (the drone's ON / sound / key)
 * @param {(v:number, glide:number) => void} o.wheel  engine.setWheel('virtual')
 * @param {() => object|null} o.target  the song as it plays once the change is done (controller live(applied))
 * @param {() => number} o.now  ms
 * @param {{setTimeout:Function, clearTimeout:Function}} o.timers
 * @param {() => void} o.onMove  the levels moved (the faders follow)
 * @param {() => void} o.onEnd  the change is over
 */
export function createSceneChange(o) {
  // t0, dur, k: this stretch of it (retime() begins another); begun, before: the whole; rows: path → what moves;
  // tail: what changes on arrival; room: the new room; held: the drone that goes off on arrival
  let c = null;
  let own = 0; // > 0 while this module writes

  const mine = (fn) => {
    own += 1;
    try {
      return fn();
    } finally {
      own -= 1;
    }
  };
  /** Seconds since the change (or its last retime) began: by the clock, and never less than the steps made. */
  const elapsed = () => {
    const t = (o.now() - c.t0) / 1000;
    return Math.max(c.k * SCENE_STEP_SEC, Number.isFinite(t) ? t : 0);
  };
  const share = () => (c.dur > 0 ? Math.min(1, elapsed() / c.dur) : 1);
  const at = (path) => {
    const r = c?.rows.get(path);
    return r ? glideAt(r, share()) : undefined;
  };
  const clear = () => {
    if (c && c.timer !== null) o.timers.clearTimeout(c.timer);
    c = null;
  };
  const arm = () => {
    const left = c.dur - elapsed();
    c.timer = o.timers.setTimeout(step, Math.max(1, Math.min(SCENE_STEP_SEC, left) * 1000));
  };

  function step() {
    if (!c) return;
    c.timer = null;
    c.k += 1;
    const f = share();
    mine(() => {
      for (const [path, r] of c.rows) if (!r.engine) o.set(path, glideAt(r, f));
    });
    if (f < 1) {
      if (c.k % SHOW_EVERY === 0) o.onMove();
      arm();
      return;
    }
    const { tail, held } = c;
    mine(() => {
      for (const [path, v] of tail) o.set(path, v);
      if (held) droneOff(held);
    });
    clear();
    o.onEnd();
  }

  /** The drone that has faded out goes off, its level still 0: raised now, it would be heard in the drone's own fade. */
  function droneOff(held) {
    const song = o.target();
    if (!song?.drone || isOn(song.drone)) return;
    const b = { ...song, drone: { ...song.drone, gain: 0 } };
    o.level(b, { ...b, ...held.key, drone: { ...b.drone, mode: held.mode } });
  }

  /**
   * Go from `a` (the song as it sounds now: soundsLike()) to `b` in `dur` seconds.
   * @param {object} a
   * @param {object} b
   * @param {number} dur
   * @param {{timed?:boolean, bars?:boolean, wheel?:number}} [p]  timed: a snapshot's own time (shown on Perform); bars:
   *   it is counted in bars (a new tempo changes it); wheel: where the wheel goes
   */
  function start(a, b, dur, { timed = true, bars = false, wheel } = {}) {
    clear();
    const rows = new Map();
    const tail = [];
    const room = new Map();
    const da = a.drone;
    const db = b.drone;
    const key = { hearIn: a.hearIn, playIn: a.playIn, minor: a.minor };
    const held = isOn(da) && db && !isOn(db) ? { mode: da.mode, key } : null;
    const silent = a.patch.slots.map((s) => !!s && !(s.gain > 0));
    const fresh = (path) => {
      const m = /^slots\.(\d+)\./.exec(path);
      return !!m && silent[Number(m[1])];
    };
    mine(() => {
      // the drone's level is a row below, so the manual path (applySongLevel) sees it where it is, or silent
      if (da && db) {
        if (held) o.level({ ...b, ...key, drone: { ...db, mode: da.mode, gain: da.gain } }, a);
        else o.level({ ...b, drone: { ...db, gain: isOn(db) && !isOn(da) ? 0 : da.gain } }, a);
      } else o.level(b, a);
      for (const [path, v] of paramDiff(fxSettingsOf(a), fxSettingsOf(b))) {
        const kind = glideKind(path);
        if (kind) rows.set(path, { from: fxSettingsOf(a)[path], to: v, kind });
        else if (ROOM.includes(path)) {
          room.set(path, v);
          o.set(path, v, { glide: dur });
        } else o.set(path, v);
      }
      for (const [path, v] of paramDiff(noteFxOf(a), noteFxOf(b))) {
        if (fresh(path)) o.set(path, v);
        else tail.push([path, v]);
      }
      const mix = mixOf(a);
      for (const [path, v] of paramDiff(mix, mixOf(b))) {
        if (fresh(path)) o.set(path, v);
        else rows.set(path, { from: mix[path], to: v, kind: 'lin' });
      }
      const was = levelsOf(a);
      const goes = levelsOf(b);
      if (held) goes['drone.gain'] = 0;
      else if (isOn(db) && !isOn(da)) was['drone.gain'] = 0;
      for (const [path, v] of levelDiff(was, goes)) {
        if (path === 'drone.gain' && !isOn(da) && !isOn(db)) o.set(path, v);
        else {
          o.set(path, v, { glide: dur });
          rows.set(path, { from: was[path], to: v, kind: 'lin', engine: true });
        }
      }
      if (wheel !== undefined) o.wheel(wheel, dur);
    });
    if (!rows.size && !tail.length && !room.size && !held && wheel === undefined) return;
    c = { t0: o.now(), dur, k: 0, timed, bars, begun: o.now(), before: 0, rows, tail, room, held, wheel, timer: null };
    arm();
  }

  /** What is left of the change takes `sec` seconds from here. */
  function retime(sec, { timed = c?.timed } = {}) {
    if (!c) return;
    const f = share();
    c.before += elapsed();
    for (const r of c.rows.values()) r.from = glideAt(r, f);
    c.t0 = o.now();
    c.k = 0;
    c.dur = sec;
    c.timed = timed;
    mine(() => {
      for (const [path, v] of c.room) o.set(path, v, { glide: sec });
      for (const [path, r] of c.rows) if (r.engine) o.set(path, r.to, { glide: sec });
      if (c.wheel !== undefined) o.wheel(c.wheel, sec);
    });
    if (c.timer !== null) o.timers.clearTimeout(c.timer);
    arm();
  }

  return {
    start,
    retime,
    get running() {
      return !!c;
    },
    /** A snapshot's own time is running (Perform shows it). */
    get timed() {
      return !!c && c.timed;
    },
    /** … counted in bars. */
    get inBars() {
      return !!c && c.timed && c.bars;
    },
    /** Seconds since it was asked for. */
    get age() {
      return c ? (o.now() - c.begun) / 1000 : Infinity;
    },
    get left() {
      return c ? Math.max(0, c.dur - elapsed()) : 0;
    },
    /** @returns {{sec:number, left:number}|null} its whole length and what is left, while a snapshot's own time runs */
    info() {
      return c && c.timed ? { sec: c.before + c.dur, left: Math.max(0, c.dur - elapsed()) } : null;
    },
    /** The song as it sounds now: `song` (the target) with the moving rows where they are, a fading drone still on. */
    soundsLike(song) {
      if (!c || !song) return song;
      const s = songAt(song, at);
      return c.held && s.drone ? { ...s, ...c.held.key, drone: { ...s.drone, mode: c.held.mode } } : s;
    },
    /** … and as the faders show it. */
    looksLike: (song) => (c && song ? songAt(song, at, { asSeen: true }) : song),
    has: (path) => !!c && c.rows.has(path),
    /** Somebody else wrote `path`: that part of the change is over. */
    wrote(path) {
      if (own || !c) return;
      c.rows.delete(path);
      c.room.delete(path);
      c.tail = c.tail.filter(([p]) => p !== path);
    },
    /** Somebody else set the drone (ON tile, PANIC twice, an edit): it is theirs. */
    droneTaken() {
      if (own || !c) return;
      c.held = null;
      c.rows.delete('drone.gain');
    },
    /** Where it takes the wheel (undefined: nowhere). */
    get wheelTo() {
      return c ? c.wheel : undefined;
    },
    /** A hand on the wheel, or a swell. */
    wheelTaken() {
      if (c) c.wheel = undefined;
    },
    /** The song's instruments were loaded again (an edit): the engine set everything but the drone to where it goes. */
    committed() {
      if (!c) return;
      for (const p of [...c.rows.keys()]) if (p !== 'drone.gain') c.rows.delete(p);
      c.tail = [];
      c.room.clear();
      if (c.rows.size || c.held) return;
      clear();
      o.onEnd();
    },
    /** Over without a word to the engine (another song, a restart). */
    drop: clear,
  };
}
