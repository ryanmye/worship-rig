// Full remote (D49; native/docs/lanes/REMOTE-FULL.md §4.6): the Mac-side executor of bus v2. It runs in the Mac's
// main page, takes messages the native server already gated (tier, Lock, size, rate; the tier is stamped by the
// server, never read from the message) and checks them again against shared/remote-ops.js, then runs them on the real
// store and controller and answers. It also turns store changes into patches, publishes the `ctl` feed, builds
// snapshots on request, tracks "Edited from <device>" and reads the meters remotes subscribed to.
//
// Loaded by app/js/remote-mac.js (step 8) only while Settings › Mac › Remote's "Full remote (beta)" is on and the
// server runs, over rig.remote.onRemote / remotePublish / remoteReply (native-shell/40-bus.js → RigBus.swift); also
// exercised by test/unit/remote/remote-host.test.mjs against a real store.
//
// Timers only, no rAF (rAF stops in a hidden window). Patches: coalesced, at most every 50 ms for the Mac's own
// changes; a remote op's own changes go out at once, before its ack, so the remote never drops its optimistic value
// before the Mac's arrives (§4.3 rebase).
import {
  setPathError, setValueOf, HELPERS, MAC_ONLY_HELPERS, MAC_ONLY_SHELL, ACTIONS, checkArgs, busCommandOf, tierError,
  GETS,
  shapeReturn, TIERS, tierRank,
} from './shared/remote-ops.js';
import { encodeMeters, cleanSub } from './shared/meter-feed.js';
import { DEVICE_LOCAL_SETTINGS } from './store.js';
import { withoutAuState, slotWithoutAuState, keepAuState } from './shared/audio-units.js'; // AUHOST (D90)

export const PATCH_MIN_MS = 50;
export const CTL_MIN_MS = 100;
export const METER_MS = 66;
/**
 * METER: a send may come this much early, so a 30 Hz pulse (33.3 ms) sends on every 2nd tick, not every 3rd.
 * meter-skeptic N1 / meter-skeptic-2 N1: 16, not 10, centres the gate (50 ms) between one tick (33.3) and two (66.7),
 * so a tick may come up to 16.7 ms late either way (was +23 / -10.7: a send on a late tick then skipped to the 3rd
 * tick, a 100 ms hole). Visible (timer plus pulse) the cap is 1000 / 50 = 20/s. Pinned by the N1 jitter test.
 */
export const METER_SLACK_MS = 16;
export const DEDUPE_MS = 30000;
export const DEDUPE_PER_DEVICE = 128;
export const EDITED_TOAST_MS = 30000;
/** A return value bigger than this (JSON) is acked as null: acks stay small. */
export const RET_MAX_CHARS = 65536;
/**
 * MENU900: the snapshot's instrument list (`inst`) has its own cap. It went through RET_MAX_CHARS, so a Mac with more
 * than ~85 My Samples instruments sent the phones none. 2 M is ~4800 native `user:` entries (~430 bytes each); the
 * list also gets only what the rest of the snapshot leaves of SNAPSHOT_MAX_BYTES (menu900-skeptic N1). Past either,
 * the entries that fit, in the engine's order.
 */
export const INST_MAX_CHARS = 2 * 1024 * 1024;
/**
 * menu900-skeptic N1: the native server's `snapshotMax` (remote_v2.h, UTF-8 bytes of the published frame); a bigger
 * snapshot is refused and the phones never load. The library alone may be LIBRARY_RESTORE_MAX_CHARS (2.5 M) with its
 * histories, so `inst` is sized from what the frame without it leaves, less SNAPSHOT_SLACK_BYTES.
 */
export const SNAPSHOT_MAX_BYTES = 4 * 1024 * 1024;
const SNAPSHOT_SLACK_BYTES = 4096;
/** round 2 S2-3: `get baseline` may carry a whole song (a 64 K-character chart, notes, the patch). */
export const BASELINE_MAX_CHARS = 400000;
/**
 * busv2-review round 2 N2-7: main-thread time remote messages may take on the Mac, so the Mac's own input (MIDI,
 * PANIC from the keys or pedal) keeps ≥ 75 % of it: per device 100 ms per second (burst 200); round 3 S3-3: per
 * tier, trusted devices together 200 ms/s (burst 400) and control devices together 50 ms/s (burst 100), so band
 * phones pressing Next can't use up the share of a trusted editor. A message over budget is answered 'rate-limited'
 * before it runs; PANIC never is.
 */
export const BUDGET = Object.freeze({
  deviceMsPerSec: 100, deviceBurstMs: 200,
  trustedMsPerSec: 200, trustedBurstMs: 400,
  controlMsPerSec: 50, controlBurstMs: 50, // round 4 S4-1: a burst of one song switch (SERIAL_MIN_MS) at a time
  // REVIEW-7 N7-6: the charts level has its own pool, so chart helpers can't squeeze a full-access editor (a setChart
  // stringifies the library for its size check)
  chartsMsPerSec: 50, chartsBurstMs: 100,
});
/**
 * Round 3 S3-3 / round 4 S4-2: the lag governor. While remote messages come in, every LAG_TICK_MS (and on a message
 * when the last reading is older) it posts a message to itself through a MessageChannel and measures how long that
 * task waits to run: the main thread's queue, i.e. busy time. Not timer lateness: a hidden or screen-locked page's
 * timers are throttled while its main thread is idle (round 4 S4-2), and a trusted device must keep working then
 * (D49). Over LAG_CONTROL_MS a control device's non-PANIC work is refused, over LAG_MAX_MS a trusted one's too, so the
 * load band phones cause falls on band phones first (round 4 S4-1). A reading older than LAG_FRESH_MS counts as none.
 * Lane PL8, midway review M3: fail closed. Remote and plugin acts arrive by IPC (evaluateJavaScript /
 * callAsyncJavaScript) and run ahead of a probe the page already queued, so a burst can starve the probe; a probe
 * still out longer than the tier's threshold is a lag of that age (it read as no reading once LAG_FRESH_MS passed).
 * A burst that has already arrived runs on the reading before it: the ms budgets (BUDGET) bound that, not this.
 */
export const LAG_TICK_MS = 100;
export const LAG_MAX_MS = 50;
export const LAG_CONTROL_MS = 25;
export const LAG_FRESH_MS = 250;
/** Lane PL8, skeptic S2: a probe still out after this is given up (a lost probe must not refuse every act for good). */
export const LAG_GIVEUP_MS = 4 * LAG_FRESH_MS;
/**
 * Round 3 S3-3: actions whose work goes on after they return (a song load and switch, an audio restart, a recording):
 * one at a time per device, until its promise settles.
 */
export const SERIAL_ACTIONS = Object.freeze(['selectSong', 'cueSong', 'go', 'nextSong', 'prevSong', 'cueNext',
  'cuePrev', 'restartAudio', 'record', 'tryBankSong', 'keepTrial', 'backFromTrial']);
/**
 * Round 4 S4-1: the D34 page commands that change the song: serial per device too (held until
 * controller.switchPromise() settles) and charged SERIAL_MIN_MS, as their act forms.
 */
export const SERIAL_CMDS = Object.freeze(['nextSong', 'prevSong']);
/**
 * Round 3 S3-3: what a SERIAL_ACTIONS call costs the budget at least: the work between its awaits (applying a song,
 * the views re-rendering) runs while remote-host waits and can't be timed (wall time would count sample loading), so
 * it is charged as this much (about 2 a second per device at 100 ms/s, as the native heavy bucket).
 */
export const SERIAL_MIN_MS = 40;
/**
 * D56 (Ryan 2026-11-30: "when updating a song while the song is showing, show a are you sure prompt then edit in
 * place"; "this is just to prevent misclicks"): a remote's chart write (setChart, `set songs.<id>.chart`, a chart
 * history step) to the song the Mac shows now carries `live: true` once its page asked "Update it live?". Without it
 * the Mac refuses with `need-confirm` (ret {needConfirm:true, songId}) and writes nothing: the song changed under the
 * page after it checked. With it the write is made at once, as any other. It replaces D52's hold (the page asks now,
 * so nothing waits for Show or a song change). Notes are never asked about (Ryan's earlier answer).
 */
export const LIVE_FLAG = 'live';
const ID_RE = /^[A-Za-z0-9_-]{1,32}$/;
/** REVIEW-7 N7-3: a store refusal's code (store.setChart) → the ack error. */
// D55 review S2: 'stale', a history step that started from a version no longer shown
// re-review R2-S3: 'history-full', a remote's chart save the history budget can't take without the Mac's own versions
const HELPER_CODES = Object.freeze({ 'no-song': 'invalid', invalid: 'invalid', 'too-large': 'too-large',
  stale: 'stale', 'history-full': 'history-full' });
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
/** busv2-review Q1: actions that refuse under Lock on their own; remote-host passes them the device's tier. */
const TIERED_ACTIONS = Object.freeze(['tryBankSong', 'keepTrial']);

/**
 * Settings a remote never sees (R13: they are each device's own) and never writes: the mirror leaves them out, so a
 * paired phone does not learn the Mac's folders, MIDI devices or keyboards. The remote supplies its own values.
 */
export const HIDDEN_SETTINGS = Object.freeze([...DEVICE_LOCAL_SETTINGS, 'view']);
const HIDDEN = new Set(HIDDEN_SETTINGS.map((k) => `settings.${k}`));
const hiddenPath = (p) => HIDDEN.has(p) || [...HIDDEN].some((h) => p.startsWith(`${h}.`)) || FEED_HIDDEN_RE.test(p);

function getIn(obj, segs) {
  let o = obj;
  for (const s of segs) {
    if (o === null || typeof o !== 'object') return undefined;
    o = o[s];
  }
  return o;
}
const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
/** switch-on A S2: a random feed id (12 hex digits; crypto when there is one). */
function newEpoch() {
  const b = new Uint8Array(6);
  const c = globalThis.crypto;
  if (c && typeof c.getRandomValues === 'function') c.getRandomValues(b);
  else for (let i = 0; i < b.length; i++) b[i] = Math.floor(Math.random() * 256);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** A JSON-safe copy of a return value (functions, cycles and big values become null). */
function jsonRet(v, max = RET_MAX_CHARS) {
  if (v === undefined) return null;
  try {
    const s = JSON.stringify(v);
    if (s === undefined || s.length > max) return null;
    return JSON.parse(s);
  } catch {
    return null;
  }
}

// ---- busv2-review B1: what a remote may learn besides the library. ctl and ev are broadcast to every device, the
// control tier included, so each field is picked by name (never `jsonRet(status)` or an event's whole detail): no MIDI
// port names, MIDI clock output, file paths, folder names, memory figures or Mac messages.
const str = (v, max = 96) => (typeof v === 'string' && v.length <= max ? v : null);
const int = (v) => (Number.isInteger(v) ? v : null);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const word = (v) => (typeof v === 'string' && /^[a-z][a-z-]{0,23}$/.test(v) ? v : null);
const entry = (e) => (isObj(e) && str(e.id) ? { id: e.id, index: int(e.index) } : null);

/**
 * busv2-review B1: the controller status as remotes see it. An allowlist: audio, loading, ready, recording, songId,
 * cue, go, click {on, counting, available}, lowResource, library {readOnly}. Everything else (midi, otherLibrary,
 * memory, instanceMessage, the click's MIDI clock, library.persistError…) is the Mac's own.
 * @param {*} s controller status
 * @returns {object|null}
 */
export function remoteStatus(s) {
  if (!isObj(s)) return null;
  const c = isObj(s.click) ? s.click : {};
  const go = entry(s.go);
  if (go) go.waiting = !!(s.go && s.go.waiting);
  return {
    audio: word(s.audio),
    loading: !!s.loading,
    ready: !!s.ready,
    recording: !!s.recording,
    songId: str(s.songId),
    cue: entry(s.cue),
    go,
    back: entry(s.back), // NEXTSONG (D91): Prev is Back
    click: { on: !!c.on, counting: !!c.counting, available: !!c.available },
    lowResource: !!s.lowResource,
    library: { readOnly: !!(isObj(s.library) && s.library.readOnly) },
  };
}

/** busv2-review B1: controller.songState → {state, load, cued, going}. */
const songStateView = (v) => (isObj(v) ? { state: word(v.state), load: word(v.load), cued: !!v.cued,
  going: !!v.going, ...(v.partial ? { partial: true } : {}) } : null); // NEXTSONG (D91): partial
/** busv2-review B1: controller.trial() → the banner's fields. */
function trialView(t) {
  if (!isObj(t) || !str(t.id)) return null;
  // round 3 N3-7: no pack / packId (My Samples folder names) in the ctl every device gets
  return {
    id: t.id, title: str(t.title, 200), artist: str(t.artist, 200),
    key: str(t.key, 16), bpm: num(t.bpm), playing: !!t.playing,
    prev: isObj(t.prev) && str(t.prev.id) ? { id: t.prev.id, name: str(t.prev.name, 200) } : null,
  };
}

/**
 * busv2-review B1: the controller events remotes get, each with the detail fields it may carry. warn (free text
 * that quotes paths and MIDI device names) and the Mac's own actions (importBackup, restoreLibrary,
 * deviceSettings, toggleView…) are not sent.
 */
const ACTION_DETAIL = Object.freeze({
  panic: () => ({}),
  fadeOutAll: (d) => ({ seconds: num(d.seconds) }),
  swell: (d) => ({ active: !!d.active }),
  click: (d) => ({ on: !!d.on }),
  revertSong: (d) => ({ id: str(d.id) }),
  packSongsUpdated: (d) => ({ ids: Array.isArray(d.ids) ? d.ids.filter((x) => str(x)).slice(0, 2000) : [] }),
});
/** ev for a controller event, or null when remotes don't get it (busv2-review B1). */
export function remoteEvent(type, detail) {
  const d = isObj(detail) ? detail : {};
  if (type === 'songSelected') return { t: 'ev', type, detail: { id: str(d.id) } };
  if (type === 'action' && typeof d.type === 'string' && hasOwn(ACTION_DETAIL, d.type)) {
    return { t: 'ev', type, detail: { type: d.type, ...ACTION_DETAIL[d.type](d) } };
  }
  return null;
}

/** busv2-review B1 / Q2: a Song bank item (controller.patchPacks().bank[i]) by field. */
function bankItemView(b) {
  if (!isObj(b) || !str(b.packId, 200)) return null;
  const o = { packId: b.packId, pack: str(b.pack, 200), title: str(b.title, 200) };
  for (const k of ['artist', 'ccli', 'originalKey', 'timeSig']) if (str(b[k], 200)) o[k] = b[k];
  if (num(b.bpm) !== null) o.bpm = b.bpm;
  if (Array.isArray(b.tags)) o.tags = b.tags.filter((x) => str(x, 64)).slice(0, 32);
  o.inLibrary = str(b.inLibrary);
  return o;
}
/**
 * busv2-review B1 / Q2: `get packs` (trusted only). Counts and the bank items; the scan's problems only as a count
 * (their text quotes absolute paths), no pack folders.
 * @param {*} p controller.patchPacks()
 * @returns {object|null}
 */
export function packsView(p) {
  if (!isObj(p)) return null;
  return {
    enabled: !!p.enabled, songs: int(p.songs) ?? 0, packs: int(p.packs) ?? 0, bankSongs: int(p.bankSongs) ?? 0,
    problems: Array.isArray(p.errors) ? p.errors.length : 0,
    bank: Array.isArray(p.bank) ? p.bank.map(bankItemView).filter(Boolean) : [],
  };
}

/**
 * An absolute file path (macOS, Linux, Windows, UNC, file: URLs, %-encoded; any case: APFS is case-insensitive), up
 * to where the sentence goes on.
 */
const PATH_START = String.raw`(?:file:/+)?(?:~/|/(?:users|volumes|home|private|var|tmp|library|applications|system|`
  + String.raw`network|opt|mnt|media|srv)/|[a-z]:\\|\\\\[^\\\s]+\\|%2f(?:users|volumes|home)%2f)`;
const PATH_RE = new RegExp(String.raw`(^|[\s("'=:\[])${PATH_START}[^"')\]\n;]*?(?=[)"'\]\n;]| \(|[.,:] |\.$|$)`, 'gi');
/**
 * MENU900: the instrument list for a snapshot, as plain JSON, path-scrubbed: the entries that fit `budget` UTF-8
 * bytes (all of them, usually), in the engine's order (built-ins first). An unserializable entry is left out.
 * @param {*} list engine.listInstruments()
 * @param {number} budget bytes the list's JSON may take
 * @returns {object[]}
 */
function instList(list, budget) {
  if (!Array.isArray(list)) return [];
  const out = [];
  let n = 2; // []
  for (const e of list) {
    let v;
    let s;
    try {
      v = scrubPaths(JSON.parse(JSON.stringify(e)));
      s = JSON.stringify(v);
    } catch {
      continue;
    }
    if (s === undefined) continue;
    const b = utf8Bytes(s) + (out.length ? 1 : 0);
    if (n + b > budget) break;
    n += b;
    out.push(v);
  }
  return out;
}

/**
 * busv2-review B1: library-like data from the Mac (the snapshot's instrument list, a `get bankSong` preview) with
 * path-like text cut out, as a last line. A helper's or action's return goes through shapeReturn instead (round 2
 * N2-2: fixed shapes, no free text). Applied after jsonRet, so it only meets JSON.
 */
function scrubPaths(v) {
  if (typeof v === 'string') return v.replace(PATH_RE, '$1…');
  if (Array.isArray(v)) return v.map(scrubPaths);
  if (isObj(v)) {
    const o = {};
    for (const k of Object.keys(v)) o[k] = scrubPaths(v[k]);
    return o;
  }
  return v;
}

/**
 * busv2-review round 2 N2-6: a snap / patch as the native server reads it: `{"t":…,"seq":n,` first, written here
 * (not left to JSON.stringify's key order), then the rest of the message.
 * @param {{t:string, seq:number}} msg
 * @returns {string}
 */
export function feedFrame(msg) {
  const { t, seq, ...rest } = msg;
  const body = JSON.stringify(rest);
  return `{"t":${JSON.stringify(t)},"seq":${Number(seq)}${body === '{}' ? '}' : `,${body.slice(1)}`}`;
}

/**
 * The state a remote mirrors: everything but HIDDEN_SETTINGS.
 * @param {object} state
 * @returns {object}
 */
export function mirrorState(state) {
  const settings = { ...state.settings };
  for (const k of HIDDEN_SETTINGS) delete settings[k];
  return isObj(state.songs) ? { ...state, settings, songs: feedSongs(state.songs) } : { ...state, settings };
}
/**
 * Re-review N4 (D55): a song's notes history stays on the Mac. No remote screen shows it, and it holds notes text
 * Ryan deleted, which would otherwise reach every paired device (Control too) and be republished with each 300 ms
 * notes write. The chart history goes out (History on the remote). The notesHistory op stays in the protocol: it
 * names its version by id, which a remote can't learn now, so it is refused there ('invalid') until a screen needs
 * the feed.
 */
export const FEED_HIDDEN_SONG_FIELDS = Object.freeze(['notesHistory']);
/** AUHOST (D90): an Audio Unit's settings: never sent to a remote, never taken from one. */
const AU_STATE_PATH = /^songs\.[^.]+\.patch\.slots\.\d+\.instrument\.state$/;
const feedPatchValue = (p, v) => {
  const rel = p.split('.').slice(3); // below songs.<id>.patch
  if (!rel.length) return withoutAuState({ patch: v }).patch;
  if (rel[0] !== 'slots') return v;
  if (rel.length === 1) return Array.isArray(v) ? v.map(slotWithoutAuState) : v;
  if (rel.length === 2) return slotWithoutAuState(v);
  return rel.length === 3 && rel[2] === 'instrument' ? slotWithoutAuState({ instrument: v }).instrument : v;
};
const feedSong = (song) => {
  if (!isObj(song)) return song;
  const slim = withoutAuState(song); // AUHOST (D90)
  if (!FEED_HIDDEN_SONG_FIELDS.some((k) => hasOwn(slim, k))) return slim;
  const out = { ...slim };
  for (const k of FEED_HIDDEN_SONG_FIELDS) delete out[k];
  return out;
};
const feedSongs = (songs) => {
  if (!Object.values(songs).some((s) => feedSong(s) !== s)) return songs;
  return Object.fromEntries(Object.entries(songs).map(([id, s]) => [id, feedSong(s)]));
};
const FEED_HIDDEN_RE = new RegExp(`^songs\\.[^.]+\\.(?:${FEED_HIDDEN_SONG_FIELDS.join('|')})(?:\\.|$)`);

/**
 * NITS R2-N3: the largest patch the native server relays (remote_v2.h `V2Limits::publishMax`, UTF-8 bytes; a test
 * reads the header). A bigger one is refused, and every client then sees a seq gap and asks for a whole snapshot.
 */
export const PATCH_MAX_BYTES = 512 * 1024;
/** Room for a split patch's entries: the frame's head (`{"t":"patch","seq":…,"by":…,"cause":…}`) stays under 1 KB. */
const PATCH_ROOM = PATCH_MAX_BYTES - 1024;
/**
 * The UTF-8 length of a string (what the server counts), without encoding it.
 * @param {string} s
 * @returns {number}
 */
export function utf8Bytes(s) {
  let n = s.length;
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c < 0x80) continue;
    if (c < 0x800) n += 1;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) { // a surrogate pair: 4 bytes for its 2 units
      n += 2;
      i += 1;
    } else n += 2;
  }
  return n;
}
const HISTORY_PATH_RE = /^songs\.[^.]+\.chartHistory$/;
const SONG_PATH_RE = /^songs\.[^.]+$/;
/**
 * NITS R2-N3: one feed write as the units it can go out in. A unit over `room` is broken up where the page can apply
 * the pieces as ordinary writes: a whole song without its chart history, then that history; a chart history as its
 * first versions that fit (`pos` kept in range), then each further version by index (`…chartHistory.list.<i>`), then
 * its `pos`. Every step in between leaves the page a valid history (a prefix of the list).
 * @param {string} path
 * @param {*} value
 * @param {number} room
 * @returns {Array<{path:string, value:*, size:number}>}
 */
function feedUnits(path, value, room) {
  const sizeOf = (p, v) => utf8Bytes(JSON.stringify([p, v])) + 1;
  const size = sizeOf(path, value);
  if (size <= room) return [{ path, value, size }];
  if (SONG_PATH_RE.test(path) && isObj(value) && isObj(value.chartHistory)) {
    const { chartHistory, ...song } = value;
    return [...feedUnits(path, song, room), ...feedUnits(`${path}.chartHistory`, chartHistory, room)];
  }
  if (HISTORY_PATH_RE.test(path) && isObj(value) && Array.isArray(value.list) && value.list.length > 1) {
    const { list } = value;
    let k = list.length - 1;
    const headOf = (n) => ({ ...value, pos: Math.min(Number.isInteger(value.pos) ? value.pos : 0, n - 1),
      list: list.slice(0, n) });
    while (k > 1 && sizeOf(path, headOf(k)) > room) k -= 1;
    const head = headOf(k);
    const out = [{ path, value: head, size: sizeOf(path, head) }];
    for (let i = k; i < list.length; i += 1) out.push({ path: `${path}.list.${i}`, value: list[i], size: 0 });
    if (head.pos !== value.pos && value.pos !== undefined) out.push({ path: `${path}.pos`, value: value.pos, size: 0 });
    for (const u of out) if (!u.size) u.size = sizeOf(u.path, u.value);
    return out;
  }
  return [{ path, value, size }];
}
/**
 * NITS R2-N3: a patch's writes as several patches, each under `room` UTF-8 bytes of entries, in order (dels first;
 * the paths of one patch never nest, so the order between them doesn't matter). A chart save of a 64 K-character CJK
 * chart published 590 KB (the chart and its whole history), over the server's 512 KB, so every client fell back to a
 * whole snapshot. The pieces are plain `set` / `del` entries, so pages from before this change apply them as they
 * are. null = some piece is still too big on its own (the patch goes out whole, and the snapshot fallback stays).
 * @param {Array<[string, *]>} set
 * @param {string[]} del
 * @param {number} [room]
 * @returns {Array<{set:Array<[string, *]>, del:string[]}>|null}
 */
export function splitPatch(set, del, room = PATCH_ROOM) {
  const units = [
    ...del.map((p) => ({ del: true, path: p, size: utf8Bytes(JSON.stringify(p)) + 1 })),
    ...set.flatMap(([p, v]) => feedUnits(p, v, room)),
  ];
  if (units.some((u) => u.size > room)) return null;
  const parts = [];
  let cur = null;
  let used = 0;
  for (const u of units) {
    if (!cur || used + u.size > room) {
      cur = { set: [], del: [] };
      parts.push(cur);
      used = 0;
    }
    if (u.del) cur.del.push(u.path);
    else cur.set.push([u.path, u.value]);
    used += u.size;
  }
  return parts;
}

/**
 * @param {object} o
 * @param {object} o.store the Mac's real store
 * @param {object} o.controller the Mac's real controller
 * @param {object} [o.engine] for listInstruments and the analysers (meter feed)
 * @param {(json:string) => void} o.publish to every v2 client (rig.remotePublish)
 * @param {(device:string, json:string) => void} o.reply to one device (rig.remoteReply)
 * @param {{get:() => (object|null), onChange:(cb:Function) => Function, revert:() => *}} [o.baseline] Perform's Revert
 *   snapshot (§4.8, R5); absent until main.js wires ctx.baseline
 * @param {() => boolean} [o.screenLocked] the Mac's screen lock (R12), from the shell
 * @param {(device:string) => ('control'|'trusted'|null)} o.tierOf the device's tier now (rig_remote_v2_tier), read
 *   when its message runs: a Make control / Remove at the Mac after the message was queued still counts (busv2-review
 *   S6). null = the device is gone (the message is dropped). Never raises a message above its stamped tier.
 *   Required (round 2 N2-5): createRemoteHost throws without it, so the wiring can't forget it.
 * @param {(e:{device:string, name:string, songId:string, chart:boolean}) => void} [o.onEdited] "Edited from" toast
 *   (R6); D56: `chart` when the edit wrote the song's chart (the Mac says "Chart updated by …")
 * @param {string} [o.macVersion]
 * @param {(cb:Function) => void} [o.probe] run `cb` as a new main-thread task soon (default: a MessageChannel
 *   message; tests use their clock): the lag governor's busy-time measurement (round 4 S4-2)
 * @param {(cb:Function) => (Function|void)} [o.pulse] METER: subscribe `cb` to a clock that runs while the window is
 *   hidden (the native core's ticks); returns the unsubscribe. Asked only while a remote subscribes to meters. Absent
 *   (Chrome, Electron, tests), the 66 ms timer alone paces the feed, as before. meter-skeptic-2 N2: subscribed at
 *   most once at a time; a source that returns no unsubscribe stays subscribed (ignored while nobody subscribes)
 *   until dispose, and one that throws is tried again on the next `subs` notice
 * @param {string} [o.epoch] switch-on A S2: the feed's id (default: random per host; tests fix it)
 * @param {() => number} [o.now]
 * @param {() => number} [o.monoNow] meter-skeptic-2 N5: the meter gate's clock, monotonic (default
 *   `performance.now()`; tests pass their fake clock)
 * @param {{setTimeout:Function, clearTimeout:Function}} [o.timers]
 * @param {{setTimeout:Function, clearTimeout:Function}} [o.quick] FULLER (D82): for what the phones and plugins are told; default o.timers
 * @returns {object} the host
 */
export function createRemoteHost(o) {
  const { store, controller, engine = null, publish, reply } = o;
  if (typeof o.tierOf !== 'function') throw new TypeError('createRemoteHost: tierOf is required (busv2-review N2-5)');
  const now = o.now || (() => Date.now());
  // meter-skeptic-2 N5: the meter gate reads a monotonic clock, so a wall-clock step never touches the feed
  const monoNow = o.monoNow || (() => globalThis.performance.now());
  const timers = o.timers || {
    setTimeout: (...a) => {
      const t = globalThis.setTimeout(...a);
      t?.unref?.(); // node (tests): a host's timers never keep the process alive
      return t;
    },
    clearTimeout: (t) => globalThis.clearTimeout(t),
  };
  const quick = o.quick || timers;
  const screenLocked = o.screenLocked || (() => false);
  const cleanups = [];
  let disposed = false;

  // ---- patches
  let seq = 0;
  // switch-on A S2: this feed's id. A new host (the Mac page reloaded) starts its seq at 1 again; the epoch in every
  // snap and ctl tells a phone the feed is a new one, so it takes the base as new (nav included)
  const epoch = o.epoch || newEpoch();
  let queued = new Set();
  let patchTimer = null;
  let lastPatchAt = -Infinity;
  let attributing = null; // {by, cause} while a remote op runs

  function flushPatches(tag = { by: 'mac', cause: null }) {
    if (patchTimer !== null) quick.clearTimeout(patchTimer);
    patchTimer = null;
    if (!queued.size) return null;
    const paths = [...queued].filter((p) => !hiddenPath(p));
    queued = new Set();
    // a path under another queued one is covered by it
    paths.sort();
    const kept = [];
    for (const p of paths) if (!kept.length || !p.startsWith(`${kept[kept.length - 1]}.`)) kept.push(p);
    if (!kept.length) return null;
    const st = store.get();
    const set = [];
    const del = [];
    for (const p of kept) {
      const v = getIn(st, p.split('.'));
      if (v === undefined) del.push(p);
      else if (p === 'settings') set.push([p, mirrorState({ settings: v }).settings]); // a whole settings write
      else if (p === 'songs') set.push([p, feedSongs(v)]); // re-review N4: no notes history
      else if (/^songs\.[^.]+$/.test(p)) set.push([p, feedSong(v)]);
      else if (AU_STATE_PATH.test(p)) continue; // AUHOST (D90): a plugin's settings stay on the Mac
      else if (/^songs\.[^.]+\.patch/.test(p)) set.push([p, feedPatchValue(p, v)]);
      else set.push([p, v]);
    }
    lastPatchAt = now();
    const msg = { t: 'patch', seq: seq + 1, by: tag.by, cause: tag.cause, set, del };
    const frame = feedFrame(msg);
    // R2-N3: a patch over the server's limit goes out as several in a row (each its own seq), not refused whole
    const parts = frame.length * 3 > PATCH_MAX_BYTES && utf8Bytes(frame) > PATCH_MAX_BYTES ? splitPatch(set, del)
      : null;
    if (!parts || parts.length < 2) {
      seq += 1;
      publish(frame);
      return msg;
    }
    let last = null;
    for (const part of parts) {
      seq += 1;
      last = { t: 'patch', seq, by: tag.by, cause: tag.cause, ...part };
      publish(feedFrame(last));
    }
    return last;
  }
  function schedulePatches() {
    if (patchTimer !== null || disposed) return;
    const wait = Math.max(0, PATCH_MIN_MS - (now() - lastPatchAt));
    patchTimer = quick.setTimeout(() => {
      patchTimer = null;
      flushPatches();
    }, wait);
  }
  cleanups.push(store.subscribe((_st, paths) => {
    for (const p of paths) queued.add(p);
    noteEdits(paths);
    if (!attributing) schedulePatches();
    scheduleCtl();
  }));

  // ---- "Edited from" (R6)
  const lastEditor = new Map(); // songId → {device, name, at}
  const toasted = new Map(); // `${device}\u0000${songId}` → time
  function noteEdits(paths) {
    if (!attributing || !attributing.device) return;
    const ids = new Set();
    const charts = new Set(); // D56: the songs whose chart this edit wrote (said every time: a live update)
    for (const p of paths) {
      if (!p.startsWith('songs.')) continue;
      const segs = p.split('.');
      ids.add(segs[1]);
      if (segs[2] === 'chart') charts.add(segs[1]);
    }
    for (const songId of ids) {
      lastEditor.set(songId, { device: attributing.device, name: attributing.name, at: now() });
      const k = `${attributing.device}\u0000${songId}`;
      const t = toasted.get(k);
      const chart = charts.has(songId);
      if (chart || t === undefined || now() - t >= EDITED_TOAST_MS) {
        toasted.set(k, now());
        if (toasted.size > 256) toasted.delete(toasted.keys().next().value);
        if (o.onEdited) {
          try {
            o.onEdited({ device: attributing.device, name: attributing.name, songId, chart });
          } catch {
            /* a view's toast must not break the op */
          }
        }
      }
    }
  }
  /** Revert or a song change ends the "last change from" line. */
  const clearEditor = (songId) => {
    if (lastEditor.delete(songId)) scheduleCtl();
  };

  // ---- D56: a chart write to the song the Mac shows needs the page's "Update it live?" (`live: true`)
  /** The song the Mac shows now (Perform's: the one playing, whose chart is on screen). D52's rule, kept. */
  // re-review R2-N2: or the song the Mac's chart view shows (settings.currentSongId): during a load it is already the
  // new song while songState still says the old one plays, so a page whose ctl hadn't said "loading" wrote it unasked
  const showing = (songId) => safe(() => controller.songState(songId), null)?.state === 'playing'
    || songId === store.get().settings.currentSongId;
  /**
   * D56: the song a chart write from a remote is for (setChart, `set songs.<id>.chart`, chartHistory), or null for
   * every other op (notes included: never asked about).
   */
  function chartWriteSong(msg) {
    if (msg.op === 'set' && typeof msg.path === 'string') {
      const m = /^songs\.([^.]+)\.chart$/.exec(msg.path);
      return m ? m[1] : null;
    }
    if (msg.op === 'setChart' || msg.op === 'chartHistory') {
      const a = checkArgs(HELPERS[msg.op], msg.args);
      return a.ok ? a.args[0] : null;
    }
    return null;
  }
  /**
   * D56: refuse a chart write to the shown song that the page did not confirm (no `live: true`): it checked before
   * the song changed under it. Nothing is written; the page asks, then sends it again with the flag. null = go on.
   */
  function needConfirm(msg) {
    const songId = chartWriteSong(msg);
    if (!songId || !hasOwn(store.get().songs, songId) || !showing(songId) || msg[LIVE_FLAG] === true) return null;
    return { ok: false, error: 'need-confirm', ret: { needConfirm: true, songId } };
  }

  // ---- ctl
  let ctlTimer = null;
  let lastCtlAt = -Infinity;
  let lastCtl = null;
  const safe = (fn, d = null) => {
    try {
      const v = fn();
      return v === undefined ? d : v;
    } catch {
      return d;
    }
  };
  let status = null;
  if (typeof controller.onStatus === 'function') {
    const off = controller.onStatus((s) => {
      status = s;
      scheduleCtl();
    });
    if (typeof off === 'function') cleanups.push(off);
  }
  function ctlState() {
    const st = store.get();
    const cur = st.settings.currentSongId;
    const ids = safe(() => store.navIds(), []);
    const at = Math.max(0, ids.indexOf(cur));
    const songs = {};
    for (let j = Math.max(0, at - 4); j < Math.min(ids.length, at + 5); j++) {
      songs[`${ids[j]}@${j}`] = songStateView(safe(() => controller.songState(ids[j], j)));
    }
    const sc = safe(() => controller.scenes.state());
    const gt = safe(() => controller.goTarget());
    const b = o.baseline ? safe(() => o.baseline.get()) : null;
    const ed = cur ? lastEditor.get(cur) : null;
    // busv2-review B1: every field by name (this goes to control devices too)
    return {
      status: remoteStatus(status),
      songs,
      // SNAPTIME (D98): change = its whole length in seconds while a snapshot comes in over time
      scenes: isObj(sc) ? { id: str(sc.id), n: int(sc.n), count: int(sc.count) ?? 0,
        ...(isObj(sc.change) && sc.change.sec > 0 ? { change: { sec: Math.round(sc.change.sec * 100) / 100,
          left: Math.round(sc.change.sec * 100) / 100 } } : {}) } : null,
      goTarget: isObj(gt) && str(gt.id) ? { id: gt.id, index: int(gt.index), cued: !!gt.cued } : null,
      trial: trialView(safe(() => controller.trial())),
      engineSlots: int(safe(() => controller.engineSlots())),
      locked: !!st.settings.performLock,
      screenLocked: !!safe(screenLocked, false),
      baseline: baselineView(b),
      edited: ed ? { songId: cur, device: ed.device, name: ed.name } : null,
      // PANIC2 S2: the song whose drone a double PANIC stopped (transient, not in the library mirror): the full
      // remote's scenes.view() shows that drone off, as the Mac does
      droneStopped: str(safe(() => controller.droneStopped?.()), 200),
      mac: str(o.macVersion, 40),
    };
  }
  // round 2 S2-3: the Revert baseline goes out as {id, rev}; its song (up to ~200 KB) only to a trusted `get
  // baseline`, never in the ctl every device gets up to 10 times a second. Round 3 N3-8: rev moves when the baseline
  // says it changed (onChange) or its id changes, so the song is serialized only when `get baseline` asks.
  let baseId = null;
  let baseRev = 0;
  const bumpBaseline = () => {
    baseRev += 1;
  };
  function baselineView(b) {
    if (!b || !str(b.id)) return null;
    if (b.id !== baseId) {
      baseId = b.id;
      baseRev += 1;
    }
    return { id: b.id, rev: baseRev };
  }
  function flushCtl(force = false) {
    if (ctlTimer !== null) quick.clearTimeout(ctlTimer);
    ctlTimer = null;
    const c = ctlState();
    if (!force && same(c, lastCtl)) return null;
    lastCtl = c;
    lastCtlAt = now();
    const msg = { t: 'ctl', seq, epoch, ...c };
    publish(JSON.stringify(msg));
    return msg;
  }
  function scheduleCtl() {
    if (ctlTimer !== null || disposed) return;
    ctlTimer = quick.setTimeout(() => {
      ctlTimer = null;
      flushCtl();
    }, Math.max(0, CTL_MIN_MS - (now() - lastCtlAt)));
  }
  for (const type of ['scene', 'trial', 'song', 'songSelected', 'song-loading', 'action', 'statechange']) {
    const fn = () => scheduleCtl();
    controller.addEventListener?.(type, fn);
    cleanups.push(() => controller.removeEventListener?.(type, fn));
  }
  if (o.baseline && typeof o.baseline.onChange === 'function') {
    const off = o.baseline.onChange(() => {
      bumpBaseline();
      scheduleCtl();
    });
    if (typeof off === 'function') cleanups.push(off);
  }

  // ---- events (R6 toasts on remotes). busv2-review B1: allowlisted types and fields only (remoteEvent); no warn text
  for (const type of ['songSelected', 'action']) {
    const fn = (e) => {
      if (type === 'songSelected' && lastEditor.size) { // R6: the line lasts until a song change
        lastEditor.clear();
        scheduleCtl();
      }
      // R6 / step 8: the controller's Revert (Settings, the menu) ends the line too, as `act revert` does
      if (type === 'action' && e && e.detail && e.detail.type === 'revertSong') {
        clearEditor(str(e.detail.id) || store.get().settings.currentSongId);
      }
      const ev = remoteEvent(type, e && e.detail);
      if (ev) publish(JSON.stringify(ev));
    };
    controller.addEventListener?.(type, fn);
    cleanups.push(() => controller.removeEventListener?.(type, fn));
  }

  // ---- snapshot
  function snapshot() {
    store.flush?.();
    flushPatches();
    const list = engine && typeof engine.listInstruments === 'function' ? safe(() => engine.listInstruments(), []) : [];
    const c = ctlState();
    lastCtl = c;
    const snap = { t: 'snap', seq, epoch, lib: mirrorState(store.get()), inst: [] };
    const out = { ...snap, ctl: { t: 'ctl', seq, epoch, ...c } };
    // MENU900: `inst` has its own cap (jsonRet's 64 K one emptied it past ~85 My Samples), and gets only what the
    // rest of the frame leaves of SNAPSHOT_MAX_BYTES (menu900-skeptic N1: a refused snapshot never loads the phones)
    const left = SNAPSHOT_MAX_BYTES - SNAPSHOT_SLACK_BYTES - utf8Bytes(feedFrame(out));
    // busv2-review B1: an instrument list entry has no path field today; scrubbed anyway (My Samples are Mac files)
    // instruments are the Mac's list (library-like data), path-scrubbed as a last line; returns use shapeReturn
    out.inst = instList(list, Math.min(INST_MAX_CHARS, left));
    return out;
  }

  // ---- main-thread budget (round 2 N2-7): token buckets of milliseconds, per device and for all devices together
  const budgets = new Map(); // device → {ms, at}
  const pools = {
    trusted: { ms: BUDGET.trustedBurstMs, at: now(), perSec: BUDGET.trustedMsPerSec, burst: BUDGET.trustedBurstMs },
    control: { ms: BUDGET.controlBurstMs, at: now(), perSec: BUDGET.controlMsPerSec, burst: BUDGET.controlBurstMs },
    charts: { ms: BUDGET.chartsBurstMs, at: now(), perSec: BUDGET.chartsMsPerSec, burst: BUDGET.chartsBurstMs },
  };
  // REVIEW-7 N7-6: each level its own pool (the charts level no longer spends full access's)
  const poolOf = (tier) => refillPool(pools[tier] || pools.control);
  const refillPool = (p) => refill(p, p.perSec, p.burst);
  const serial = new Set(); // round 3 S3-3: devices with a SERIAL_ACTIONS promise not settled yet
  // round 3 S3-3 / round 4 S4-2: the lag governor (busy time through a MessageChannel), while remote messages arrive
  const probe = o.probe || ((cb) => {
    if (typeof globalThis.MessageChannel !== 'function') return timers.setTimeout(cb, 0);
    const ch = new globalThis.MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      cb();
    };
    ch.port2.postMessage(0);
    return undefined;
  });
  let lagTimer = null;
  let lagMs = 0; // the last reading: how long a posted task waited
  let lagAt = -Infinity; // when it was read
  let probing = false;
  let probeSent = 0; // PL8 M3: when the probe now out was posted
  let probeGen = 0; // PL8 S2: a given-up probe's late answer is ignored
  let probeWarned = false;
  let lastRemoteAt = -Infinity;
  function measure() {
    if (probing || disposed) return;
    probing = true;
    const sent = now();
    const gen = ++probeGen;
    probeSent = sent;
    probe(() => {
      if (gen !== probeGen) return; // given up (lost): too late to mean anything
      probing = false;
      lagMs = now() - sent;
      lagAt = now();
    });
  }
  // PL8 skeptic S2: a probe out past LAG_GIVEUP_MS is given up. It counts as one reading of its age (still fail
  // closed for the act at hand) and the next message posts a fresh probe, so a lost one can't refuse acts for good.
  function giveUpLost() {
    if (!probing || now() - probeSent <= LAG_GIVEUP_MS) return;
    probing = false;
    probeGen++;
    lagMs = now() - probeSent;
    lagAt = now();
    // PL8B (skeptic R2-2): warn here, where a probe is really given up (close to never), not on a refusal while a
    // probe is out: any act queued behind a heavy one does that, so the line said nothing. Once per host.
    if (!probeWarned) {
      probeWarned = true;
      // (skeptic R1-5: a probe blocked over LAG_GIVEUP_MS behind a long stall is given up too, so don't say "lost")
      console.warn(`[remote-host] gave up on the lag probe: no answer after ${Math.round(lagMs)} ms (lost, or the `
        + 'page was blocked that long); a fresh one goes out with the next act or tick; logged once');
    }
  }
  function lagTick() {
    lagTimer = null;
    if (disposed) return;
    giveUpLost();
    measure();
    if (now() - lastRemoteAt > 2000) return; // nothing remote for a while: stop measuring
    lagTimer = timers.setTimeout(lagTick, LAG_TICK_MS);
  }
  function noteRemote() {
    lastRemoteAt = now();
    giveUpLost();
    if (now() - lagAt > LAG_TICK_MS) measure(); // timers may be throttled: a message asks for a fresh reading
    if (lagTimer === null && !disposed) lagTimer = timers.setTimeout(lagTick, LAG_TICK_MS);
  }
  const lagging = (tier) => {
    const max = tier === 'trusted' ? LAG_MAX_MS : LAG_CONTROL_MS; // N7-6: the charts level as control
    if (probing && now() - probeSent > max) return true; // PL8 M3: a starved probe is lag, not "no reading"
    return now() - lagAt <= LAG_FRESH_MS && lagMs > max;
  };
  let refusedWarned = false;
  function refill(b, perSec, burst) {
    const t = now();
    b.ms = Math.min(burst, b.ms + ((t - b.at) / 1000) * perSec);
    b.at = t;
    return b;
  }
  function deviceBudget(device) {
    let b = budgets.get(device);
    if (!b) {
      b = { ms: BUDGET.deviceBurstMs, at: now() };
      budgets.set(device, b);
      if (budgets.size > 64) budgets.delete(budgets.keys().next().value);
    }
    return refill(b, BUDGET.deviceMsPerSec, BUDGET.deviceBurstMs);
  }
  // `need`: what the message will be charged at least (a song change: SERIAL_MIN_MS), so a pool never runs two
  // switches' worth over at once (round 4 S4-1)
  const budgetLeft = (device, tier, need = 0) => !lagging(tier) && deviceBudget(device).ms > need
    && poolOf(tier).ms > need;
  function spend(device, tier, ms) {
    const d = Math.max(0, Number.isFinite(ms) ? ms : 0);
    deviceBudget(device).ms -= d;
    poolOf(tier).ms -= d;
  }

  // ---- dedupe: a retried id is answered from its first result, not run again
  const seen = new Map(); // device → Map(id → {at, ack})
  function seenAck(device, id) {
    const m = seen.get(device);
    const e = m && m.get(id);
    return e && now() - e.at < DEDUPE_MS ? e.ack : null;
  }
  function remember(device, id, ack) {
    let m = seen.get(device);
    if (!m) {
      m = new Map();
      seen.set(device, m);
      if (seen.size > 64) seen.delete(seen.keys().next().value);
    }
    m.set(id, { at: now(), ack });
    if (m.size > DEDUPE_PER_DEVICE) m.delete(m.keys().next().value);
  }

  // ---- meters (§4.5)
  let subs = { slots: [], out: false, rta: false };
  // N8 (Ryan, 2026-11-29): the spectrum runs for trusted devices only. The union names them (`rtaBy`, from the
  // native `sub` gate); the reader checks their tier now (tierOf) before each read, so the analyser never runs for a
  // control device, even when the union is older than a Make control
  let rtaBy = [];
  const rtaWanted = () => subs.rta && rtaBy.some((d) => safe(() => o.tierOf(d)) === 'trusted');
  let meterTimer = null;
  const peakBuf = new Float32Array(2048);
  function readPeak(an) {
    if (!an || typeof an.getFloatTimeDomainData !== 'function') return 0;
    an.getFloatTimeDomainData(peakBuf);
    let m = 0;
    for (let i = 0; i < peakBuf.length; i++) {
      const v = Math.abs(peakBuf[i]);
      if (v > m) m = v;
    }
    return m;
  }
  // METER (CONTRACT_CHANGES "METER: hidden-window meters"): WebKit throttles a hidden page's timers (7 of 21 ticks of
  // a 100 ms timer on an M2 Pro, macOS 26.4; 6 of 20 on CI), so on the native Mac the feed is also paced by `o.pulse`,
  // the core's `tick` events, which arrive by evaluateJavaScript and are not throttled. Either source sends when the
  // last send is at least METER_MS - METER_SLACK_MS old, so together they stay at ≤ 15 Hz plus slack. The pulse is
  // subscribed only while a remote subscribes to meters: no phone, no work.
  let lastMeterAt = -Infinity;
  // meter-skeptic-2 N2: whether the pulse is held is tracked apart from its off function. A source that returns no
  // off keeps its one subscription until dispose (meterPulse ignores it while nobody subscribes); before, every
  // non-empty `subs` notice subscribed it again. A source that throws took nothing: the next notice tries again.
  let pulseTaken = false;
  let pulseOff = null;
  const anySub = () => !!(subs.slots.length || subs.out || subs.rta);
  // meter-skeptic S1: a negative age counts as due (else no frames until the clock catches up with lastMeterAt).
  // meter-skeptic-2 N5: the gate now reads monoNow, which can't step back; the guard stays for an injected clock
  const meterDue = () => {
    const age = monoNow() - lastMeterAt;
    return age < 0 || age >= METER_MS - METER_SLACK_MS;
  };
  function meterTick() {
    meterTimer = null;
    if (disposed || !anySub()) return;
    meterTimer = timers.setTimeout(meterTick, METER_MS);
    if (meterDue()) sendMeters();
  }
  function meterPulse() {
    if (!disposed && anySub() && meterDue()) sendMeters();
  }
  function sendMeters() {
    lastMeterAt = monoNow();
    if (store.get().settings.lowResource) return; // the engine answers 0 there; send nothing (§4.5)
    const r = {};
    if (subs.slots.length) {
      const n = Math.max(...subs.slots) + 1;
      const level = (i) => (subs.slots.includes(i) ? safe(() => controller.slotLevel(i)) : null);
      r.slots = Array.from({ length: n }, (_, i) => level(i));
    }
    if (subs.out && engine) r.out = [readPeak(engine.analyserL), readPeak(engine.analyserR)];
    if (subs.rta && rtaWanted() && engine && engine.analyserL
      && typeof engine.analyserL.getFloatFrequencyData === 'function') {
      const n = engine.analyserL.frequencyBinCount || 1024;
      const left = new Float32Array(n);
      const right = new Float32Array(n);
      engine.analyserL.getFloatFrequencyData(left);
      if (engine.analyserR && engine.analyserR.getFloatFrequencyData) engine.analyserR.getFloatFrequencyData(right);
      else right.set(left);
      const sampleRate = (engine.ctx && engine.ctx.sampleRate) || 48000;
      r.spectrum = { left, right, sampleRate };
    }
    if (Object.keys(r).length) publish(JSON.stringify(encodeMeters(r))); // N8: rta alone, nobody trusted: nothing
  }
  function setSubs(meters) {
    const c = cleanSub(meters);
    if (!c) return false;
    const by = meters && Array.isArray(meters.rtaBy) ? meters.rtaBy.filter((d) => typeof d === 'string') : [];
    rtaBy = by.slice(0, 16);
    subs = c;
    const any = anySub();
    if (any && meterTimer === null) meterTimer = timers.setTimeout(meterTick, 0);
    if (!any && meterTimer !== null) {
      timers.clearTimeout(meterTimer);
      meterTimer = null;
    }
    if (any && !pulseTaken && typeof o.pulse === 'function' && !disposed) {
      try {
        const off = o.pulse(meterPulse);
        pulseTaken = true;
        pulseOff = typeof off === 'function' ? off : null;
      } catch { /* no pulse: the timer alone paces the feed */ }
    }
    if (!any) stopPulse();
    return true;
  }
  function stopPulse() {
    if (!pulseOff) return; // N2: none taken, or one that can't be given back (stays taken: never subscribed twice)
    const off = pulseOff;
    pulseOff = null;
    pulseTaken = false;
    safe(off);
  }

  // ---- running messages
  const macLocked = () => !!store.get().settings.performLock || !!safe(screenLocked, false);
  const ack = (id, ok, extra = {}) => ({ t: 'ack', id, ok, ...extra });

  /** AUHOST (D90): what a remote writes about an Audio Unit keeps the Mac's settings for it (the remote has none). */
  function ownAuState(segs, value) {
    if (segs[0] !== 'songs' || !segs[2]) {
      const cur = segs[0] === 'songs' && isObj(value) ? store.getSong(segs[1]) : null;
      const now = cur?.patch?.slots || [];
      return Array.isArray(value?.patch?.slots) ? { ...value, patch: { ...value.patch,
        slots: value.patch.slots.map((s, i) => keepAuState(s, now[i], now)) } } : value;
    }
    if (segs[2] !== 'patch') return value;
    const slots = store.getSong(segs[1])?.patch?.slots || [];
    if (segs.length === 3) {
      return Array.isArray(value?.slots) ? { ...value, slots: value.slots.map((s, i) => keepAuState(s, slots[i], slots)) }
        : value;
    }
    if (segs[3] !== 'slots') return value;
    if (segs.length === 4) return Array.isArray(value) ? value.map((s, i) => keepAuState(s, slots[i], slots)) : value;
    const cur = slots[Number(segs[4])];
    if (segs.length === 5) return keepAuState(value, cur, slots);
    return segs.length === 6 && segs[5] === 'instrument' && isObj(value)
      ? keepAuState({ instrument: value }, cur).instrument : value;
  }

  /** A `set` op. ok when it wrote or the value is already there; else invalid with the Mac's value (the remote
   *  restores it: a refused write sends no patch). */
  function runSet(msg) {
    const err = setPathError(msg.path);
    if (err) return { ok: false, error: err };
    // the Mac's own resolution must agree: no alias reaches set() from a remote (§4.3)
    if (store.canonicalPath(msg.path) !== msg.path) return { ok: false, error: 'invalid' };
    if (!hasOwn(msg, 'value')) return { ok: false, error: 'invalid' };
    // busv2-review S4 / N4: bounded depth, no reserved keys at any level
    const v = setValueOf(msg.path, msg.value);
    if (!v.ok) return { ok: false, error: 'invalid' };
    const segs = msg.path.split('.');
    if (AU_STATE_PATH.test(msg.path)) return { ok: false, error: 'invalid' }; // AUHOST (D90)
    v.value = ownAuState(segs, v.value);
    const before = getIn(store.get(), segs);
    if (same(before, v.value)) return { ok: true };
    if (store.set(msg.path, v.value)) return { ok: true };
    return { ok: false, error: 'invalid', ret: { value: jsonRet(feedPatchValue(msg.path, getIn(store.get(), segs))) } };
  }
  function runHelper(msg) {
    const name = msg.op;
    if (MAC_ONLY_HELPERS.includes(name) || MAC_ONLY_SHELL.includes(name)) return { ok: false, error: 'mac-only' };
    if (!hasOwn(HELPERS, name)) return { ok: false, error: 'invalid' };
    const row = HELPERS[name];
    const a = checkArgs(row, msg.args);
    if (!a.ok) return { ok: false, error: 'invalid' };
    const ids = msg.ids === undefined ? [] : msg.ids;
    if (!Array.isArray(ids) || ids.length > (row.ids || 0)) return { ok: false, error: 'invalid' };
    if (row.ids && ids.length !== row.ids) return { ok: false, error: 'invalid' };
    // AUHOST (D90): a copied place keeps the Mac's settings for its plugin; a song from outside brings none
    if (name === 'addSlot' || name === 'insertSlot') {
      const k = name === 'addSlot' ? 1 : 2;
      a.args[k] = keepAuState(a.args[k], null, store.getSong(a.args[0])?.patch?.slots || []);
    } else if (name === 'addSong') a.args[0] = withoutAuState(a.args[0]);
    let ret;
    try {
      ret = row.ids ? store.withIds(ids, () => store[name](...a.args)) : store[name](...a.args);
    } catch (err) {
      return { ok: false, error: err instanceof RangeError ? 'invalid' : 'failed' };
    }
    // REVIEW-7 N7-3: a 'result' helper (setChart) that refused is an error ack, never ok with a null ret
    if (row.ret === 'result' && isObj(ret) && ret.ok === false) {
      return { ok: false, error: HELPER_CODES[ret.code] || 'failed' };
    }
    return { ok: true, ret: shapeReturn(row.ret, jsonRet(ret)) }; // round 2 N2-2: a fixed shape, no free text
  }
  /**
   * Check an `act` and return the call to make (its synchronous part runs while this device is attributed).
   * busv2-review Q1: TIERED_ACTIONS get the device's tier as an extra parameter after their args (the row's arg count
   * is fixed, so a message can never supply it).
   */
  function prepareAction(msg, tier, repeat = false) {
    const name = msg.fn;
    if (MAC_ONLY_SHELL.includes(name)) return { ok: false, error: 'mac-only' }; // DELSOUNDS (R9)
    if (typeof name !== 'string' || !hasOwn(ACTIONS, name)) return { ok: false, error: 'invalid' };
    const a = checkArgs(ACTIONS[name], msg.args);
    if (!a.ok) return { ok: false, error: 'invalid' };
    let fn;
    if (name === 'panic' && repeat) {
      if (typeof controller.panic !== 'function') return { ok: false, error: 'failed' };
      fn = () => controller.panic({ count: false }); // PANIC2 S1: an id-less PANIC is a re-sent copy
    } else if (name === 'revert') {
      if (!o.baseline || typeof o.baseline.revert !== 'function') return { ok: false, error: 'failed' };
      fn = () => o.baseline.revert();
    } else if (name.startsWith('scenes.')) {
      const s = controller.scenes && controller.scenes[name.slice(7)];
      if (typeof s !== 'function') return { ok: false, error: 'failed' };
      fn = () => s(...a.args);
    } else if (TIERED_ACTIONS.includes(name)) {
      if (typeof controller[name] !== 'function') return { ok: false, error: 'failed' };
      const args = a.args.slice();
      while (args.length < ACTIONS[name].args.length) args.push(undefined);
      fn = () => controller[name](...args, { tier });
    } else {
      if (typeof controller[name] !== 'function') return { ok: false, error: 'failed' };
      fn = () => controller[name](...a.args);
    }
    return {
      ret: ACTIONS[name].ret, // round 2 N2-2: the shape the ack carries back
      call: () => {
        const ret = fn();
        if (name === 'revert') {
          // round 5 follow-up: a Revert that did nothing (no snapshot for this song, a Perform without one) is
          // 'failed', never a silent ok
          if (ret !== true && !(ret && typeof ret.then === 'function')) throw new Error('nothing reverted');
          clearEditor(store.get().settings.currentSongId);
        }
        return ret;
      },
    };
  }
  function runCmd(msg, tier, repeat = false) {
    const cmd = busCommandOf(msg.cmd);
    if (!cmd) return { ok: false, error: 'invalid' };
    // busv2-review N6: the tiered entry point, never handleCommand (the bus's callback)
    if (typeof controller.handleRemoteCommand !== 'function') return { ok: false, error: 'failed' };
    const ran = repeat ? controller.handleRemoteCommand(cmd, tier, { repeat: true })
      : controller.handleRemoteCommand(cmd, tier);
    if (ran) return { ok: true };
    return { ok: false, error: macLocked() && cmd.type !== 'panic' ? 'locked' : 'failed' };
  }
  function runGet(msg) {
    if (!GETS.includes(msg.what)) return { ok: false, error: 'invalid' };
    // trusted only (tierError); busv2-review B1 / Q2: no scan errors, folders or files in the answer
    if (msg.what === 'packs') return { ok: true, ret: packsView(safe(() => controller.patchPacks())) };
    if (msg.what === 'bankSong') {
      if (typeof msg.arg !== 'string' || msg.arg.length > 200) return { ok: false, error: 'invalid' };
      return { ok: true, ret: scrubPaths(jsonRet(safe(() => controller.bankSong(msg.arg)))) };
    }
    if (msg.what === 'baseline') { // round 2 S2-3: trusted only (tierError); the song the ctl's {id, rev} names
      const b = o.baseline ? safe(() => o.baseline.get()) : null;
      const v = baselineView(b);
      return { ok: true, ret: v ? { ...v, song: jsonRet(withoutAuState(b.song), BASELINE_MAX_CHARS) } : null };
    }
    return null; // snapshot: published, not acked
  }

  /**
   * One message from the native server: `from` = {device, tier, name} (stamped there), `msg` the device's message
   * (an object, or its JSON). Server notices come with `from.device` null: `{t:'subs', meters}` (the union of every
   * remote's meter subscription) and `{t:'need', what:'snapshot'}` (a client needs a base).
   * @param {{device:string|null, tier?:string, name?:string}} from
   * @param {object|string} raw
   * @returns {Promise<object|null>} the ack sent (tests), or null
   */
  async function receive(from, raw) {
    if (disposed) return null;
    let msg = raw;
    if (typeof raw === 'string') {
      try {
        msg = JSON.parse(raw);
      } catch {
        return null;
      }
    }
    if (!isObj(msg) || !isObj(from)) return null;
    if (from.device === null || from.device === undefined) { // the server itself
      if (msg.t === 'subs') setSubs(msg.meters);
      // REVIEW-7 S7-1's `{t:'tier', device}` notice dropped a fallen author's held chart; D56 holds none (each
      // message is checked with tierOf when it runs), so the notice is taken and needs nothing here
      else if (msg.t === 'tier') { /* nothing held to drop (D56) */ }
      else if (msg.t === 'need' && msg.what === 'snapshot') publish(feedFrame(snapshot()));
      else if (msg.t === 'refused' && !refusedWarned) { // round 2 N2-6: the server refused a snap / patch
        refusedWarned = true;
        console.warn('[remote-host] the remote server refused a published snapshot or patch (its head)');
      }
      return null;
    }
    const device = String(from.device);
    const name = typeof from.name === 'string' ? from.name : device;
    // round 5 B5-2: dedupe is per socket session (the server's `from.session`) and id, so a reloaded page's ids
    // (a new socket) are never answered from the last page's acks
    // Round 6 N6-2: a `from` without a session (an older native build) is never deduped at all: per device alone,
    // a reloaded page's ids could be answered from the last page's acks (B5-2's case). Retries are only ever sent on
    // the same socket, so a message without a session simply runs.
    const dkey = Number.isInteger(from.session) ? `${device}\u0000${from.session}` : null;
    let tier = from.tier;
    { // busv2-review S6: the tier now, never above the stamp (D52: by rank, with charts between)
      const nowTier = safe(() => o.tierOf(device));
      if (!TIERS.includes(nowTier)) return null; // removed / forgotten meanwhile
      if (TIERS.includes(tier) && tierRank(nowTier) < tierRank(tier)) tier = nowTier;
    }
    // S2-2: act panic is PANIC, as cmd panic: no id needed, never over budget
    const panic = (msg.t === 'cmd' && msg.cmd === 'panic') || (msg.t === 'act' && msg.fn === 'panic'
      && (msg.args === undefined || msg.args === null || (Array.isArray(msg.args) && !msg.args.length)));
    const gate = tierError(tier, msg, { locked: macLocked() });
    const id = typeof msg.id === 'string' && ID_RE.test(msg.id) ? msg.id : null;
    const answer = (a) => {
      if (id) {
        // busv2-review S9: only what ran is remembered (REMOTE.md §2.3): a refusal retried later is a new try
        if (a.ok && !panic && dkey) remember(dkey, id, a); // round 5 B5-2: PANIC is never answered from dedupe
        reply(device, JSON.stringify(a));
      }
      return a;
    };
    if (gate) return answer(ack(id, false, { error: gate }));
    if (msg.t === 'sub' || msg.t === 'hello' || msg.t === 'trust') return null; // the server's own
    if (msg.t === 'get' && msg.what === 'snapshot') {
      publish(feedFrame(snapshot()));
      return null;
    }
    if (!id && !panic) return null; // op / act / cmd / get need an id to be answered (PANIC runs anyway)
    const again = id && !panic && dkey ? seenAck(dkey, id) : null; // round 5 B5-2: PANIC always runs
    if (again) {
      reply(device, JSON.stringify(again));
      return again;
    }
    // N2-7: over its main-thread budget a device's message is refused before it runs
    noteRemote();
    // S3-3: one song change (or other long action) at a time per device: its async work escapes the timer. Round 4
    // S4-1: the D34 cmd song changes too
    const serialAct = (msg.t === 'act' && SERIAL_ACTIONS.includes(msg.fn))
      || (msg.t === 'cmd' && SERIAL_CMDS.includes(msg.cmd));
    if (!panic && !budgetLeft(device, tier, serialAct ? SERIAL_MIN_MS - 1 : 0)) {
      return answer(ack(id, false, { error: 'rate-limited' }));
    }
    if (serialAct && serial.has(device)) return answer(ack(id, false, { error: 'rate-limited' }));
    const t0 = now();
    if (msg.t === 'get') {
      const g = answer(ack(id, ...okArgs(runGet(msg))));
      spend(device, tier, now() - t0);
      return g;
    }
    // op / act / cmd: the changes they make go out tagged with this device, before the ack
    flushPatches();
    attributing = { device, name, by: device, cause: id };
    let r;
    let later = null; // an action's promise: awaited after this device's attribution ends
    try {
      // D56: a chart edit for the song on the Mac's screen is written at once, once the page asked (live: true)
      const ask = msg.t === 'op' ? needConfirm(msg) : null;
      if (ask) r = ask;
      else if (msg.t === 'op') { // D55: the chart / notes versions it records are this device's
        const run = () => (msg.op === 'set' ? runSet(msg) : runHelper(msg));
        r = store.withAuthor ? store.withAuthor({ name, device }, run) : run(); // review S4: and its device id
      }
      // PANIC2 S1: the full remote page sends every PANIC with an id (transport.js request), so an id-less one is a
      // copy of a press it already sent: remote_server.cpp's S3-2 trailing `cmd panic`, the N4-2 owed PANIC. It runs
      // (PANIC always runs) but never counts toward a double PANIC, so one tap can't stop the drone.
      else if (msg.t === 'cmd') r = runCmd(msg, tier, panic && !id);
      else if (msg.t === 'act') {
        const x = prepareAction(msg, tier, panic && !id);
        if (x.call) {
          const v = x.call();
          if (v && typeof v.then === 'function') later = v;
          else r = { ok: true, ret: shapeReturn(x.ret, jsonRet(v)) };
        } else r = x;
      } else r = { ok: false, error: 'invalid' };
    } catch {
      r = { ok: false, error: 'failed' };
    }
    store.flush?.(); // deliver this op's notifications now, while attributing
    attributing = null;
    flushPatches({ by: device, cause: id });
    if (!panic) spend(device, tier, Math.max(now() - t0, serialAct ? SERIAL_MIN_MS : 0));
    if (later && serialAct) serial.add(device);
    if (!later && serialAct && msg.t === 'cmd' && r && r.ok) { // S4-1: held until the switch it started settles
      const p = safe(() => controller.switchPromise?.());
      if (p && typeof p.then === 'function') {
        serial.add(device);
        const done = () => serial.delete(device);
        p.then(done, done);
      }
    }
    if (later) {
      const retKind = msg.t === 'act' && hasOwn(ACTIONS, msg.fn) ? ACTIONS[msg.fn].ret : undefined;
      try {
        r = { ok: true, ret: shapeReturn(retKind, jsonRet(await later)) };
      } catch {
        r = { ok: false, error: 'failed' };
      } finally {
        if (serialAct) serial.delete(device);
      }
      if (disposed) return null;
      const t1 = now();
      store.flush?.();
      flushPatches(); // what the action did meanwhile: the Mac's (other edits may have mixed in)
      if (!panic) spend(device, tier, now() - t1);
    }
    return answer(ack(id, ...okArgs(r)));
  }
  const okArgs = (r) => {
    const extra = {};
    if (r.error) extra.error = r.error;
    if (r.ret !== undefined) extra.ret = r.ret;
    return [!!r.ok, extra];
  };

  return {
    receive,
    snapshot,
    /** Publish pending patches and the ctl feed now (tests; the page going hidden). */
    flush() {
      store.flush?.();
      flushPatches();
      return flushCtl();
    },
    /** The last remote writer of a song (R6 "last change from …"), or null. */
    lastEditor: (songId) => lastEditor.get(songId) || null,
    /**
     * End a song's "last change from …" line (step 8: the Mac's own Perform Revert, which runs in the view, not the
     * controller; remote-mac.js calls this once Perform shows nothing changed).
     * @param {string} songId
     */
    clearEditor: (songId) => clearEditor(songId),
    /** switch-on A S2: this feed's epoch (in every snap and ctl). */
    get epoch() {
      return epoch;
    },
    get seq() {
      return seq;
    },
    get subs() {
      return { ...subs, slots: subs.slots.slice() };
    },
    /**
     * Lane PL8 (midway review M4): the lag governor's state now, read-only, for the self-test's ordering (its act
     * goes in within LAG_FRESH_MS of a reading it has seen) and for diagnostics.
     * @returns {{ms:number, ageMs:number, outMs:(number|null)}} the last reading, how old it is, and how long the
     *   probe now out has been out (null: none)
     */
    lag() {
      const t = now();
      return { ms: lagMs, ageMs: t - lagAt, outMs: probing ? t - probeSent : null };
    },
    dispose() {
      disposed = true;
      for (const t of [patchTimer, ctlTimer]) if (t !== null) quick.clearTimeout(t);
      for (const t of [meterTimer, lagTimer]) if (t !== null) timers.clearTimeout(t);
      patchTimer = ctlTimer = meterTimer = lagTimer = null;
      stopPulse();
      for (const c of cleanups.splice(0)) {
        try {
          c();
        } catch {
          /* already gone */
        }
      }
    },
  };
}
