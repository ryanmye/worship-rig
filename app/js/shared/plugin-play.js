// PLAYNOTES (Rig 2.2, plugin API 1.1, the `play` permission): Rig's own rules for a plugin's notes, and the queue
// that holds them until they are due. Pure: no DOM, no store, no engine, no timers (the caller passes the time), so
// test/unit/plugins/play.test.mjs runs every rule here on its own.
//
// A plugin only says WHICH notes WHEN; Rig plays them on the user's own instruments. A plugin's `play.notes` events
// are checked twice: in Swift (RigPluginPlayPolicy.check: shape, ranges, events per call; the same numbers) and here
// (the same static checks, then the ones that need the session's clock and queue: how far ahead, the note-on
// density, how many notes sound at once, how many wait). Every check is Rig's; a call that breaks one is refused
// whole and nothing of it is queued.
//
// Times are session seconds: 0 is the moment `play.start` was answered, on Rig's clock (the main page's wall clock;
// plugin-actions.js maps them to engine time when it hands a note to the controller, PLAY_CAPS.lookaheadSec before it
// is due). Notes are physical notes, as a keyboard plays them: the song's Easy Transpose and Perform's transpose
// still apply, and they sound on every place of the current song whose key range covers them, or (an event's
// `place`, decided 12-21) on that one place only. A pitch is counted per target: place 0's C4 and place 2's C4 (and
// the untargeted C4) are three notes, each struck again and released on its own.

/** Rig's caps for a plugin's notes (api.md §9.5). Swift's RigPluginPlayPolicy has the same numbers. */
export const PLAY_CAPS = Object.freeze({
  /** events in one play.notes call (more: too-large) */
  eventsPerCall: 64,
  /** note-ons in any one second of session time (more: rate-limited) */
  notesPerSecond: 12,
  /** plugin notes sounding at once (more: rate-limited) */
  maxSounding: 16,
  /** the loudest velocity a plugin may ask for, of 127 (more: invalid) */
  velMax: 96,
  /** "Keep playing quietly while I play": a note that starts while the player plays is played at most this loud */
  underVelMax: 40,
  /** ... and "while the player plays" means within this long of the player's last note-on */
  underHoldSec: 4,
  /** play.start is refused (busy) this soon after the player's last note-on, unless "keep playing" is on */
  quietSec: 2,
  /** how far ahead of now an event may be (more: invalid) */
  aheadSec: 10,
  /** how late an event may arrive (it plays at once); later: invalid */
  lateSec: 1,
  /** note length in seconds */
  durMin: 0.05,
  durMax: 60,
  /** the notes a plugin may play (an 88-key piano's) */
  noteMin: 21,
  noteMax: 108,
  /** notes queued and not started yet (more: rate-limited) */
  pendingMax: 256,
  /** how long before its time a note goes to the engine (with its exact `when`) */
  lookaheadSec: 0.12,
  /** the highest `place` (a song has places 0..15) */
  placeMax: 15,
  /** ATTACK (Rig 2.4, API 1.3): the longest `fade` (seconds; a note's own fade-in) */
  fadeMax: 8,
  /** play.level (Rig 2.4, API 1.3): the level of the plugin's own notes, 1 = as played; its cut, 20 kHz = open */
  levelMax: 1.5,
  levelSecMin: 0.05,
  levelSecMax: 60,
  cutMin: 1000,
  cutMax: 20000,
});

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const EVENT_KEYS = new Set(['at', 'note', 'vel', 'dur', 'place', 'fade']);
/** A held note's key: its place (-1 = none) and pitch. */
const keyOf = (place, note) => `${place ?? -1}:${note}`;
const fromKey = (k) => {
  const [p, n] = k.split(':').map(Number);
  return p >= 0 ? { place: p, note: n } : { note: n };
};
const byNoteKey = (a, b) => (a.place ?? -1) - (b.place ?? -1) || a.note - b.note;

/**
 * The static checks of one play.notes call (what Swift also checks): a list of 1..eventsPerCall events, each
 * {at ≥ 0, note noteMin..noteMax (whole), vel 1..velMax (whole), dur durMin..durMax,
 * place? 0..placeMax (whole), fade? 0..fadeMax},
 * nothing else in them.
 * @param {*} events
 * @param {object} [caps]
 * @returns {{ok:true, events:Array<{at:number, note:number, vel:number, dur:number, place?:number,
 *   fade?:number}>} |
 *   {ok:false, code:string, message:string}}
 */
export function checkEvents(events, caps = PLAY_CAPS) {
  if (!Array.isArray(events) || events.length === 0) {
    return { ok: false, code: 'invalid', message: 'play.notes {events}: a list of 1 or more events' };
  }
  if (events.length > caps.eventsPerCall) {
    return { ok: false, code: 'too-large', message: `play.notes: at most ${caps.eventsPerCall} events a call` };
  }
  const out = [];
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    const bad = (why) => ({ ok: false, code: 'invalid', message: `play.notes events[${i}]: ${why}` });
    if (!isObj(e)) return bad('an event is {at, note, vel, dur, place?, fade?}');
    for (const k of Object.keys(e)) if (!EVENT_KEYS.has(k)) return bad(`unknown field ${k.slice(0, 32)}`);
    if (!isNum(e.at) || e.at < 0) return bad('at is session seconds, 0 or more');
    if (!Number.isInteger(e.note) || e.note < caps.noteMin || e.note > caps.noteMax) {
      return bad(`note is a whole number from ${caps.noteMin} to ${caps.noteMax}`);
    }
    if (!Number.isInteger(e.vel) || e.vel < 1 || e.vel > caps.velMax) {
      return bad(`vel is a whole number from 1 to ${caps.velMax}`);
    }
    if (!isNum(e.dur) || e.dur < caps.durMin || e.dur > caps.durMax) {
      return bad(`dur is ${caps.durMin} to ${caps.durMax} seconds`);
    }
    if (e.place !== undefined && (!Number.isInteger(e.place) || e.place < 0 || e.place > caps.placeMax)) {
      return bad(`place is a whole number from 0 to ${caps.placeMax}`);
    }
    if (e.fade !== undefined && (!isNum(e.fade) || e.fade < 0 || e.fade > caps.fadeMax)) {
      return bad(`fade is 0 to ${caps.fadeMax} seconds`);
    }
    out.push({ at: e.at, note: e.note, vel: e.vel, dur: e.dur, ...(e.place === undefined ? {} : { place: e.place }),
      ...(e.fade === undefined ? {} : { fade: e.fade }) });
  }
  return { ok: true, events: out };
}

/**
 * ATTACK (Rig 2.4, API 1.3): the checks of one play.level call (what Swift also checks): {level 0..levelMax, secs
 * levelSecMin..levelSecMax, place? 0..placeMax (whole), cut? cutMin..cutMax Hz}.
 * @param {*} a
 * @param {object} [caps]
 * @returns {{ok:true, value:{level:number, secs:number, place?:number, cut?:number}} |
 *   {ok:false, code:string, message:string}}
 */
export function checkLevel(a, caps = PLAY_CAPS) {
  const bad = (why) => ({ ok: false, code: 'invalid', message: `play.level: ${why}` });
  const within = (v, lo, hi) => isNum(v) && v >= lo && v <= hi;
  if (!isObj(a)) return bad('{place?, level, secs, cut?}');
  if (!within(a.level, 0, caps.levelMax)) return bad(`level is 0 to ${caps.levelMax}`);
  if (!within(a.secs, caps.levelSecMin, caps.levelSecMax)) {
    return bad(`secs is ${caps.levelSecMin} to ${caps.levelSecMax}`);
  }
  if (a.place !== undefined && !(Number.isInteger(a.place) && within(a.place, 0, caps.placeMax))) {
    return bad(`place is a whole number from 0 to ${caps.placeMax}`);
  }
  if (a.cut !== undefined && !within(a.cut, caps.cutMin, caps.cutMax)) {
    return bad(`cut is ${caps.cutMin} to ${caps.cutMax} Hz`);
  }
  return { ok: true, value: { level: a.level, secs: a.secs, ...(a.place === undefined ? {} : { place: a.place }),
    ...(a.cut === undefined ? {} : { cut: a.cut }) } };
}

/**
 * A plugin's note queue for one play session. Notes wait in `pending` until due; `due()` hands out note-ons and
 * note-offs (each pitch counted: a note already sounding is struck again, and released only when its last note
 * ends); `releaseAll()` ends everything at once. State is bounded: at most pendingMax waiting, maxSounding
 * sounding, and the density window keeps only the last second of note-ons.
 * @param {object} [caps]
 */
export function createPlayScheduler(caps = PLAY_CAPS) {
  /** notes not handed out yet, by `at` */
  let pending = [];
  /** note-offs of notes handed out, by `at` */
  let offs = [];
  /** every note that may still sound or count toward density: {on, off} (pruned past a second ago) */
  let spans = [];
  /** place:pitch (keyOf) → how many of the plugin's notes hold it now (handed out and not released) */
  const held = new Map();
  /** place:pitch → the time of its latest note-on handed out (a release never goes before it) */
  const lastOn = new Map();

  const byAt = (a, b) => a.at - b.at;
  const prune = (now) => {
    spans = spans.filter((s) => s.off > now - 1 || s.on > now - 1);
  };
  /** note-ons of `list` in [t, t + 1) */
  const onsIn = (list, t) => {
    let n = 0;
    for (const s of list) if (s.on >= t && s.on < t + 1) n += 1;
    return n;
  };
  /** the most notes of `list` sounding at once within [a, b) */
  const peak = (list, a, b) => {
    const inside = list.filter((s) => s.on < b && s.off > a);
    let most = 0;
    for (const p of [a, ...inside.map((s) => s.on).filter((t) => t > a && t < b)]) {
      let n = 0;
      for (const s of inside) if (s.on <= p && s.off > p) n += 1;
      if (n > most) most = n;
    }
    return most;
  };

  /**
   * Queue a checked call's events (checkEvents first). All or nothing.
   * @param {Array<{at:number, note:number, vel:number, dur:number, place?:number}>} events
   * @param {number} now session seconds
   * @returns {{ok:true, queued:number} | {ok:false, code:string, message:string}}
   */
  function add(events, now) {
    prune(now);
    const fresh = [];
    const all = spans.slice();
    for (const e0 of events.slice().sort(byAt)) {
      if (e0.at > now + caps.aheadSec) {
        return { ok: false, code: 'invalid', message: `play.notes: at most ${caps.aheadSec} s ahead (now is ${now})` };
      }
      if (e0.at < now - caps.lateSec) {
        return { ok: false, code: 'invalid', message: `play.notes: an event more than ${caps.lateSec} s late` };
      }
      const e = { ...e0, at: Math.max(e0.at, now) };
      const s = { on: e.at, off: e.at + e.dur };
      // the densest second around this note-on: every window [w, w + 1) that holds it starts at a note-on in
      // [at - 1, at] (or at itself)
      let dense = onsIn(all, e.at) + 1;
      for (const o of all) {
        if (o.on > e.at - 1 && o.on < e.at) dense = Math.max(dense, onsIn(all, o.on) + 1);
      }
      if (dense > caps.notesPerSecond) {
        return { ok: false, code: 'rate-limited', message: `play.notes: over ${caps.notesPerSecond} notes a second` };
      }
      if (peak(all, s.on, s.off) + 1 > caps.maxSounding) {
        return { ok: false, code: 'rate-limited', message: `play.notes: over ${caps.maxSounding} notes at once` };
      }
      all.push(s);
      fresh.push({ e, s });
    }
    if (pending.length + fresh.length > caps.pendingMax) {
      return { ok: false, code: 'rate-limited', message: `play.notes: over ${caps.pendingMax} notes waiting` };
    }
    for (const { e, s } of fresh) {
      pending.push({ ...e, span: s });
      spans.push(s);
    }
    pending.sort(byAt);
    return { ok: true, queued: fresh.length };
  }

  /**
   * The note-ons and note-offs due by `horizon` (session seconds), in time order; they are handed out (counted as
   * sounding) by this call.
   * @param {number} horizon
   * @returns {Array<{op:'on'|'off', note:number, place?:number, vel?:number, at:number, fade?:number}>}
   */
  function due(horizon) {
    const ops = [];
    // merge the two queues in time order (a release at the same time as a note-on goes first)
    while (true) {
      const on = pending.length && pending[0].at <= horizon ? pending[0] : null;
      const off = offs.length && offs[0].at <= horizon ? offs[0] : null;
      if (!on && !off) break;
      if (off && (!on || off.at <= on.at)) {
        offs.shift();
        const k = keyOf(off.place, off.note);
        const c = (held.get(k) || 0) - 1;
        if (c > 0) held.set(k, c);
        else {
          held.delete(k);
          ops.push({ op: 'off', ...fromKey(k), at: Math.max(off.at, lastOn.get(k) ?? off.at) });
          lastOn.delete(k);
        }
        continue;
      }
      pending.shift();
      const k = keyOf(on.place, on.note);
      const c = held.get(k) || 0;
      if (c > 0) ops.push({ op: 'off', ...fromKey(k), at: on.at }); // strike again: release, then the new note-on
      held.set(k, c + 1);
      lastOn.set(k, on.at);
      ops.push({ op: 'on', ...fromKey(k), vel: on.vel, at: on.at,
        ...(on.fade === undefined ? {} : { fade: on.fade }) });
      offs.push({ at: on.at + on.dur, note: on.note, place: on.place });
      offs.sort(byAt);
    }
    return ops;
  }

  /**
   * End everything: the waiting notes are dropped and each sounding pitch is released at `now` (never before its
   * own note-on, which may still be a moment ahead in the engine).
   * @param {number} now
   * @returns {Array<{op:'off', note:number, place?:number, at:number}>}
   */
  function releaseAll(now) {
    const ops = [];
    for (const k of held.keys()) ops.push({ op: 'off', ...fromKey(k), at: Math.max(now, lastOn.get(k) ?? now) });
    ops.sort(byNoteKey);
    pending = [];
    offs = [];
    spans = [];
    held.clear();
    lastOn.clear();
    return ops;
  }

  /**
   * Forget everything without releasing (a PANIC or an audio restart already silenced the engine). The pitches whose
   * note-on is still ahead of `now` are returned: their note-on is already queued in the engine, so the caller
   * sends each a forced note-off at that time.
   * @param {number} now
   * @returns {Array<{op:'off', note:number, place?:number, at:number}>}
   */
  function forget(now) {
    const ahead = [];
    for (const [k, at] of lastOn) if (at > now) ahead.push({ op: 'off', ...fromKey(k), at });
    pending = [];
    offs = [];
    spans = [];
    held.clear();
    lastOn.clear();
    return ahead.sort((a, b) => a.at - b.at || byNoteKey(a, b));
  }

  /** Drop every note not handed out yet (a Fade out began); the sounding ones keep their own ends. */
  function dropPending(now) {
    pending = [];
    spans = spans.filter((x) => x.on <= now);
  }

  return {
    add,
    due,
    dropPending,
    releaseAll,
    forget,
    /** notes queued and not handed out yet */
    get pending() {
      return pending.length;
    },
    /** notes (place and pitch) the plugin holds now */
    get sounding() {
      return held.size;
    },
    /** everything this queue keeps (for the bounded-state tests) */
    get size() {
      return pending.length + offs.length + spans.length + held.size + lastOn.size;
    },
    /** the next time something is due, or null */
    get nextAt() {
      const a = pending.length ? pending[0].at : Infinity;
      const b = offs.length ? offs[0].at : Infinity;
      const t = Math.min(a, b);
      return Number.isFinite(t) ? t : null;
    },
  };
}
