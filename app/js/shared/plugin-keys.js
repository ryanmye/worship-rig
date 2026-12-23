// AFTERGLOW (Rig 2.9, plugin API 1.7, the `keys` permission, D97): what a plugin may hear of the notes the player plays.
// Pure: no DOM, no store, no engine, no timers (the caller passes the time), so test/unit/plugins/keys.test.mjs runs
// every rule here on its own.
//
// Only pitch, loudness, start and length, about a second late, once a note is over. A note is over when its key and the
// sustain pedal have let it go, so its length says all a listener needs and no pedal, wheel or other controller is ever
// told. Which keyboard played it is not told either. A plugin's own or another plugin's notes never get here
// (controller.onPlayerKeys), and there is no audio.
//
// Everything is in memory, and small: the notes that sound (one a pitch) and those that wait for the next bundle.
// Nothing here is stored, logged or counted by pitch. `forget` leaves nothing.

/** Rig's numbers (api.md §9.13); Swift's RigPluginKeysPolicy has the same ones. */
export const KEYS_CAPS = Object.freeze({
  /** a bundle goes this long after the first thing it tells */
  lateSec: 1,
  /** notes in one bundle; the rest goes a second later */
  notesPerBundle: 64,
  /** notes waiting for a bundle (more: the oldest go unheard) */
  waitingMax: 256,
  /** the longest length that is told (a key or pedal held longer) */
  durMax: 600,
});

const round = (x) => Math.round(x * 1000) / 1000;

/**
 * The ear: feed it what the player does, take a bundle when one is due.
 * @param {object} [caps]
 */
export function createKeysEar(caps = KEYS_CAPS) {
  /** pitch → {at, vel, by: Set of the sources that hold its key} */
  const sounding = new Map();
  let pedal = false;
  let over = []; // {note, vel, at, dur}
  let since = null; // when the first thing that isn't told yet happened
  let told = false; // what the last bundle said of `playing`

  const stir = (t) => { since ??= t; };
  const end = (note, t) => {
    const s = sounding.get(note);
    if (!s) return;
    sounding.delete(note);
    over.push({ note, vel: s.vel, at: s.at, dur: Math.min(caps.durMax, Math.max(0, t - s.at)) });
    if (over.length > caps.waitingMax) over.shift();
    stir(t);
  };

  return {
    /** A key goes down (`by`: which source holds it). Struck again while it still sounds: the first one ends here. */
    on(note, vel, by, t) {
      const s = sounding.get(note);
      if (s && s.by.size) { // two keyboards on one pitch: one note
        s.by.add(by);
        return;
      }
      if (s) end(note, t);
      sounding.set(note, { at: t, vel: Math.min(127, Math.max(1, Math.round(vel))), by: new Set([by]) });
      stir(t);
    },
    off(note, by, t) {
      const s = sounding.get(note);
      if (!s || !s.by.delete(by) || s.by.size || pedal) return;
      end(note, t);
    },
    pedal(down, t) {
      pedal = !!down;
      if (pedal) return;
      for (const [note, s] of [...sounding]) if (!s.by.size) end(note, t);
    },
    /**
     * The bundle that is due at `t`, or null: {notes: [{note, vel, at, dur}] by their start, playing: whether a note is
     * held now}. Times are the caller's.
     */
    take(t) {
      if (since === null || t - since < caps.lateSec) return null;
      const playing = sounding.size > 0;
      const notes = over.splice(0, caps.notesPerBundle).sort((a, b) => a.at - b.at || a.note - b.note);
      since = over.length ? t : null;
      if (!notes.length && playing === told) return null;
      told = playing;
      return { notes, playing };
    },
    /** Nothing is left: no note that sounds, none that waits. (Whether the pedal is down now stays known.) */
    forget() {
      sounding.clear();
      over = [];
      since = null;
      told = false;
    },
    /** How much it holds now (the tests). */
    get size() {
      return sounding.size + over.length;
    },
  };
}

/**
 * A bundle as the plugin gets it: times in seconds since it began to listen (`t0`), to a millisecond.
 * @param {{notes:Array<object>, playing:boolean}} b @param {number} t now @param {number} t0
 */
export function bundleFor(b, t, t0) {
  return {
    now: round(t - t0),
    playing: b.playing,
    // a note that began before it listened is not its business
    notes: b.notes.filter((n) => n.at >= t0).map((n) => ({ note: n.note, vel: n.vel, at: round(n.at - t0),
      dur: round(n.dur) })),
  };
}
