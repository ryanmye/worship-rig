// The full remote's store (D49; native/docs/lanes/REMOTE-FULL.md §4.3, §9 step 5): the real createStore (store.js)
// over memory storage with {mirror:true, seed:false}, so every read the views make is the Mac's own code, fed by the
// Mac's snapshot (written to the memory storage and reload()ed) and patches (applyMirror). Writes are wrapped:
//   1. set(path): canonicalised first (store.canonicalPath: `slots.1.gain` → `songs.<id>.…` against the song this
//      screen shows, never resolved again on the Mac), refused locally what shared/remote-ops.js refuses (tier,
//      settings allowlist, nav), applied optimistically on the mirror through the real validated set(), then sent
//      as {op:'set'}: sliders ≤ 20 sends/s plus the final value, text 300 ms after the last keystroke.
//   2. store helpers (HELPERS) run on the mirror with ids minted here and go to the Mac with them (`ids`), so both
//      sides give the new song / setlist the same id; Mac-only helpers are refused.
//   3. device-local settings (DEVICE_LOCAL_SETTINGS, `view`; R13) are this device's own: kept here (localStorage),
//      never sent, and put back over every snapshot.
// Rebase: a path with a send in flight keeps the local value over other devices' patches until its ack; a refused
// set puts the Mac's value back (ack.ret.value), a refused helper asks for a fresh snapshot. A seq gap asks for one.
// Lock overlay (§4.3): for a trusted device the views see performLock:false (trusted works under Lock, D49); the
// header shows the Mac's real Lock (rawLocked()). A control device's views see performLock:true (their read-only
// look), its mirror is read-only (setReadOnly) and every write is refused with 'not-trusted'. Pure (no DOM): node
// tests drive it with a fake link.
import { createStore, memoryStorage, STORAGE_KEY, DEVICE_LOCAL_SETTINGS, isTrialId, chartError } from
  '../../js/store.js';
import { setPathError, HELPERS, MAC_ONLY_HELPERS, NAV_SETTINGS, HEAVY_OPS, checkArgs, CHARTS_HELPERS } from
  '../../js/shared/remote-ops.js';

/** §4.3 coalescing: a slider path sends at most every SLIDER_MS (≤ 20/s) plus its last value; text after TEXT_MS. */
export const SLIDER_MS = 50;
export const TEXT_MS = 300;
/** A `get snapshot` refused 'rate-limited' (1 per 5 s per device) is tried again after this. */
export const RESYNC_RETRY_MS = 5200;
/**
 * Views review S7: an op the Mac answered 'rate-limited' (the heavy helpers' 2/s, the trusted budget) is sent again
 * after RETRY_MS × the try (≤ RETRY_MAX_MS), up to RETRY_TRIES times, instead of being refused and rolled back.
 */
export const RETRY_MS = 600;
export const RETRY_MAX_MS = 3000;
export const RETRY_TRIES = 40;
/** A batch of this many heavy helpers (a CSV song list) reports its progress (onProgress). */
export const PROGRESS_MIN = 3;
/** D52: what the Charts & notes level may set (remote-ops chartsOp): a song's chart or notes, whole. */
export const CHARTS_PATH_RE = /^songs\.[^.]+\.(?:chart|notes)$/;
const CHART_PATH_RE = /^songs\.[^.]+\.chart$/;
/** This device's own settings (R13), kept in localStorage under this key. */
export const LOCAL_KEY = 'worship-rig.remote.full.local';
/**
 * Settings that are this device's own (R13): never sent. DEVICE_LOCAL_SETTINGS and `view` never come from the Mac
 * either; `theme` is a library setting there, so this device shows the Mac's until it picks its own.
 */
export const LOCAL_SETTINGS = Object.freeze([...DEVICE_LOCAL_SETTINGS, 'view', 'theme']);
const NEVER_MIRRORED = new Set([...DEVICE_LOCAL_SETTINGS, 'view']);

/**
 * Store methods the views may call that only read (or are local bookkeeping): passed straight to the mirror. Every
 * method of a real store must be in exactly one of READ_METHODS, HELPERS (forwarded), REFUSED_METHODS or `set`:
 * test/unit/remote/full-store.test.mjs fails on a new one, so a store addition from another lane shows up (risk 3).
 */
export const READ_METHODS = Object.freeze(['get', 'onInfo', 'onNotice', 'keptLibraries', 'unreadableRaw',
  'canonicalPath', 'subscribe', 'onSlotMap', 'flush', 'persistNow', 'getSong', 'currentSong', 'songsInOrder',
  'transposeSemisOf', 'currentSetlist', 'navIds', 'currentIndex', 'neighbors', 'step', 'packSongPreview', 'trialReturn',
  'trialIds', 'persisted', 'packSongs', 'packIdOf', 'exportJSON', 'exportSong', 'deviceSettingsTouched',
  'machineMarkers', 'dispose']);
/** Mutating methods a remote never runs (Mac-only rows, nav without the controller, the mirror's own plumbing). */
export const REFUSED_METHODS = Object.freeze([...new Set([...MAC_ONLY_HELPERS,
  'setSurround', // SURROUND (D75): the Mac's own outputs
  'replaceSetlistSongs', // SETLIST (2.2): a plugin's setlist.set, on the Mac only (plugin-setlist.js)
  'putPluginSong', // SONGMAKE (2.5): a plugin's songs.make, on the Mac only (plugin-songs.js)
  'withIds', 'applyMirror', 'next',
  'prev', 'selectSongId', 'addPackSong', 'startTrial', 'endTrial', 'rememberMachineMarker',
  'withAuthor'])]); // D55: the Mac names a remote's versions itself (remote-host)

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
function getIn(obj, segs) {
  let o = obj;
  for (const s of segs) {
    if (o === null || typeof o !== 'object') return undefined;
    o = o[s];
  }
  return o;
}
/** Two paths overlap when one is the other or lies under it. */
const overlaps = (a, b) => a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`);

/** A new id the store accepts from a remote (store.js WITH_IDS_RE: `<prefix>_[a-z0-9]{6,24}`). */
export function mintId(prefix, random = null) {
  const bytes = new Uint8Array(14);
  const c = globalThis.crypto;
  if (!random && c && typeof c.getRandomValues === 'function') c.getRandomValues(bytes); // no secure context needed
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor((random || Math.random)() * 256);
  let s = '';
  for (const b of bytes) s += (b % 36).toString(36);
  return `${prefix}_${s}`;
}

/** What a refused helper returns to the view (by its row's ret kind). */
// D52 page: setChart answers {ok, error} on the Mac and the chart dialog reads r.ok, so a refusal here answers the
// same shape (a charts phone under the screen Lock, or offline, used to get null and the dialog threw)
/**
 * D52 page: why a chart was not saved, by the refusal's code: refused here, or the Mac's ack (REVIEW-7 N7-3: invalid
 * / too-large / failed). The shell's toasts and the chart dialog (r.wait) say the same.
 */
export const CHART_REFUSED = Object.freeze({
  locked: 'Not saved: the Mac is locked (PANIC only).',
  offline: 'Not saved: not connected to the Mac.',
  timeout: 'Not saved: the Mac did not answer.',
  'not-saved': 'Not saved: the Mac did not get that change. Try again.',
  'not-trusted': 'Not saved: ask for Charts & notes or Full access to change charts.',
  invalid: 'Not saved: the Mac could not take that chart (is the song still in the library?).',
  'too-large': 'Not saved: that chart is too big for the Mac.',
  failed: 'Not saved: the Mac could not take that chart.',
  // re-review R2-S3: the history budget is full of other devices' versions, and the Mac's own stay
  'history-full': 'Not saved from here: the room for earlier versions is full, and the Mac’s own versions stay. Save '
    + 'it at the Mac.',
  // D56: the Mac still wants the "Update it live?" answer (only if the question could not be asked again)
  'need-confirm': 'Not saved: that song is on the Mac’s screen now. Save again to update it live.',
  // D55 review S2: a history step from a version another device changed meanwhile
  stale: 'Not done: the chart’s history changed meanwhile. Look again, then try again.',
  'rate-limited': 'Not saved: the Mac is busy. Try again in a moment.',
});
const failValue = (name, err) => {
  if (name === 'setChart') return { ok: false, error: CHART_REFUSED[err] || CHART_REFUSED.invalid };
  const ret = HELPERS[name] ? HELPERS[name].ret : 'scalar';
  return ret === 'bool' ? false : ret === 'int' ? -1 : null;
};

/**
 * @param {object} o
 * @param {(msg:object) => Promise<object>} o.request send a message and get its ack (transport.request)
 * @param {() => ('control'|'charts'|'trusted'|null)} o.tier this device's tier now (null = not connected)
 * @param {(songId:string) => boolean} [o.showing] D56: is this the song on the Mac's screen now (ctl)? A chart write
 *   to it asks first
 * @param {(songId:string) => (boolean|Promise<boolean>)} [o.confirmLive] D56: "This song is on the Mac’s screen now.
 *   Update it live?" (the shell); true = Update. Absent: never sent live (the question can't be asked)
 * @param {() => (boolean|null)} [o.macLocked] D52: either of the Mac's Locks from ctl (null = no ctl yet)
 * @param {(error:string, what:string, detail?:string) => void} [o.onRefuse] a write refused here or by the Mac (the
 *   shell toasts); detail is the Mac store's own sentence when it gave one (a refused setChart)
 * @param {Storage|null} [o.localStorage] where this device keeps its own settings (R13)
 * @param {(prefix:string) => string} [o.mintId]
 * @param {{setTimeout:Function, clearTimeout:Function}} [o.timers]
 * @param {() => number} [o.now]
 * @param {(msg:string) => void} [o.warn]
 * @param {(p:{done:number, total:number, refused:number, finished:boolean}) => void} [o.onProgress] views review
 *   S7: a batch of heavy helpers (≥ PROGRESS_MIN, e.g. a CSV song list's addSong per row) as the Mac takes them
 * @param {(path:string, value:*) => boolean} [o.controlWrite] a control device's write that is one of D34's commands
 *   in a view's words (the v6 Drone tile writes the song's drone.mode; for Control that is droneOn / droneOff, steps
 *   6–7): true = sent as that command, nothing written here
 * @returns {object} a store with the real store's surface plus applySnap / applyPatch / seq / setTier / rawLocked
 *   / macLocked
 */
export function createRemoteStore(o) {
  /**
   * D52: either of the Mac's Locks (Perform Lock or the screen Lock, ctl `locked` / `screenLocked` through
   * o.macLocked), for the header's badge and the shell; before any ctl it is the mirror's performLock. D55 (Ryan
   * 2026-11-29): it no longer stops the Charts & notes level's chart and notes writes (the Mac's gate decides).
   */
  const macLocked = () => {
    const v = o.macLocked ? o.macLocked() : null;
    return typeof v === 'boolean' ? v : !!mirror.get().settings.performLock;
  };
  const timers = o.timers || {
    setTimeout: (...a) => globalThis.setTimeout(...a),
    clearTimeout: (t) => globalThis.clearTimeout(t),
  };
  const now = o.now || (() => Date.now());
  const warn = o.warn || (() => {});
  const onRefuse = o.onRefuse || (() => {});
  const mint = o.mintId || ((p) => mintId(p));
  const tierNow = () => (o.tier ? o.tier() : null);
  const mem = memoryStorage();
  let minted = null; // while a helper runs on the mirror: the ids it took
  const mirror = createStore({
    storage: mem, seed: false, mirror: true, autoFlush: false, requestIdle: null, debounceMs: 0, warn,
    idGen: (prefix) => {
      const id = mint(prefix);
      if (minted) minted.push(id);
      return id;
    },
  });
  let seq = null; // the seq of the base and patches applied (null = no base yet)
  let tier = null;
  // views review B1: the last tier the Mac gave. While reconnecting the tier is unknown (null), not "control": the
  // views keep the overlay they had, so a Mac locked meanwhile never shows them Lock (which closes dialogs, chart-view
  // V4) and nothing navigates
  let known = null;
  // round 5 S5-2: an edit (or a resync) failed 'offline' / 'timeout': the Mac may or may not have it, and a catch-up
  // from `have` would not say. The next hello asks for a whole base (main.js: have → null); a live socket resyncs.
  let needsBase = false;
  // D52 page 2 follow-up: a resync's base is the Mac's cached snapshot, older than this mirror, followed by the
  // patches since; applied as they come, its nav replayed every song change since (song1 → song2 → … → now), and a
  // song-tied dialog closed. A resync keeps this mirror's nav (the Mac's as of `seq`: nav is only ever written by
  // patches) through the base and the patches up to that seq, so the song changes at most once, to a newer one.
  let resyncFrom = null; // {seq, nav, epoch} while a resync's base is awaited
  // switch-on A S2: the feed this mirror follows (remote-host's random id per page; null = unknown or an older Mac).
  // A base from another feed (the Mac page reloaded: its seq starts again) is taken as new, nav included
  let feedEpoch = null;
  let navHoldUntil = null; // the seq up to which incoming nav is already this mirror's
  const lost = (err) => err === 'offline' || err === 'timeout';

  // ---- this device's own settings (R13)
  const local = {};
  const ls = o.localStorage === undefined ? globalThis.localStorage : o.localStorage;
  try {
    const raw = ls ? JSON.parse(ls.getItem(LOCAL_KEY) || 'null') : null;
    if (isObj(raw)) for (const k of LOCAL_SETTINGS) if (k in raw) local[k] = raw[k];
  } catch {
    /* unreadable: defaults */
  }
  function saveLocal() {
    try {
      if (ls) ls.setItem(LOCAL_KEY, JSON.stringify(local));
    } catch {
      /* private mode */
    }
  }
  /** Put this device's own settings back (raw: each was validated by set() when it was made). */
  function applyLocal() {
    const st = mirror.get().settings;
    const set = Object.keys(local).filter((k) => !same(st[k], local[k])).map((k) => [`settings.${k}`, local[k]]);
    if (set.length) mirror.applyMirror(set);
  }
  applyLocal();

  /** A setting this device keeps for itself: never mirrored ones, and the ones it chose here (theme). */
  const ownSetting = (k) => NEVER_MIRRORED.has(k) || Object.prototype.hasOwnProperty.call(local, k);

  // ---- listeners (the Lock overlay is applied to what they get)
  const listeners = new Set();
  const overlay = new WeakMap();
  /**
   * §4.3: a trusted device's views see performLock:false (trusted works under Lock, D49); a control device's see
   * performLock:true (steps 6–7: the views' own Lock look is their read-only look: faders, Add, Arrange, Edit's
   * entries and library changes frozen; Perform's song, snapshot and drone controls stay live, D34's set). Before a
   * tier (offline) the views see the Mac's. The header reads rawLocked().
   */
  function view(st) {
    if (!st || !st.settings) return st;
    const t = tier || known;
    // D52, D55 (Ryan 2026-11-29): the Charts & notes level writes charts and notes under Lock too, so its views see
    // no Lock (the chart editor, Save, Undo, Redo stay on); layout.js keeps everything else view-only, the header says
    // the Mac is locked. Before a tier, the Mac's.
    const want = t === 'trusted' || t === 'charts' ? false : t === 'control' ? true : !!st.settings.performLock;
    if (!!st.settings.performLock === want) return st;
    let v = overlay.get(st);
    if (!v) {
      v = Object.freeze({ ...st, settings: Object.freeze({ ...st.settings, performLock: want }) });
      overlay.set(st, v);
    }
    return v;
  }
  mirror.subscribe((st, paths) => {
    const v = view(st);
    for (const fn of [...listeners]) {
      try {
        fn(v, paths);
      } catch (err) {
        warn(`subscriber failed: ${err && err.message}`);
      }
    }
  });
  const notifyAll = (paths) => {
    const v = view(mirror.get());
    for (const fn of [...listeners]) {
      try {
        fn(v, paths);
      } catch {
        /* as above */
      }
    }
  };

  // ---- outgoing sets (coalesced per path) and what is still in flight
  const out = new Map(); // path → {value, timer, lastAt, unsent}
  const inflight = new Map(); // path → {n, value}
  function refuse(error, what, detail) {
    try {
      onRefuse(error, what, detail);
    } catch {
      /* a toast must not break a write */
    }
    return false;
  }
  /**
   * Views review S2: a set refused here (control, offline, a Mac-only path) changed nothing in the mirror, so no view
   * was told; one that moved itself (a fader dragged, a toggle flipped, a select changed) kept the moved value. Every
   * view is told now and draws the store's value again.
   */
  function refuseSet(error, path) {
    refuse(error, path);
    notifyAll([path]);
    return false;
  }
  // ---- views review S7: helpers go out one at a time, in order, and a set waits behind a helper still on its way (a
  // CSV list's `songs.<new id>.notes` must not reach the Mac before the addSong that makes the song). 'rate-limited'
  // is waited out and sent again, so a 20-row song list lands whole at the Mac's 2 heavy ops a second; the batch's
  // progress is reported as the Mac acks it (an import's own "Added 20" toast is otherwise only the mirror's word).
  const queue = []; // {msg, resolve, heavy, tries}
  let pumping = false;
  let batch = null; // {total, done, refused}
  const wait = (ms) => new Promise((r) => timers.setTimeout(r, ms));
  function report(finished) {
    if (!batch || batch.total < PROGRESS_MIN || !o.onProgress) return;
    try {
      o.onProgress({ done: batch.done, total: batch.total, refused: batch.refused, finished });
    } catch {
      /* a toast must not stop the queue */
    }
  }
  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (queue.length) {
        const q = queue[0];
        const ack = await o.request(q.msg);
        if (ack && ack.error === 'rate-limited' && q.tries < RETRY_TRIES) {
          q.tries += 1;
          await wait(Math.min(RETRY_MAX_MS, RETRY_MS * q.tries));
          continue;
        }
        queue.shift();
        if (q.heavy && batch) {
          if (ack && ack.ok) batch.done += 1;
          else batch.refused += 1;
          report(false);
        }
        q.resolve(ack);
      }
    } finally {
      pumping = false;
      report(true);
      batch = null;
    }
  }
  /** An op in order: through the queue (helpers always; a set only while something waits there). */
  function sendOp(msg) {
    if (msg.op === 'set' && !queue.length) return o.request(msg);
    return new Promise((resolve) => {
      const heavy = msg.op !== 'set' && HEAVY_OPS.includes(msg.op);
      if (heavy) {
        batch ||= { total: 0, done: 0, refused: 0 };
        batch.total += 1;
      }
      queue.push({ msg, resolve, heavy, tries: 0 });
      pump();
    });
  }
  /** Ops still waiting in order (tests, the shell). */
  const queued = () => queue.length;

  // ---- D56 (Ryan 2026-11-30): a chart write to the song on the Mac's screen asks "Update it live?" first (a
  // misclick guard, nothing more), and goes with `live: true` on Update; on Cancel nothing is sent. If the song came
  // on screen after the page checked, the Mac refuses `need-confirm` and the page asks then, and sends it again.
  const showing = (songId) => {
    try {
      return !!(o.showing && o.showing(songId));
    } catch {
      return false;
    }
  };
  const confirmLive = (songId) => (o.confirmLive
    ? Promise.resolve().then(() => o.confirmLive(songId)).then((v) => v === true, () => false)
    : Promise.resolve(false));
  const needsConfirm = (ack) => !!(ack && ack.ok === false && ack.error === 'need-confirm');
  const CANCELLED = Object.freeze({ ok: false, cancelled: true, code: 'cancelled', error: '' });
  let liveNow = false; // while a confirmed write runs (helper / set): it goes with `live: true`, no second question
  const asLive = (fn) => {
    const was = liveNow;
    liveNow = true;
    try {
      return fn();
    } finally {
      liveNow = was;
    }
  };
  // chart path → {before, n, refused}: the Mac's chart before this device's first optimistic write still out, and
  // the writes still out. Two Dones in a row keep the first one's "before" (the second's mirror already shows the
  // first's optimistic chart). A write the Mac refused (or the user cancelled) puts that chart back, no resync.
  const chartsOut = new Map();
  /** A chart write (set or setChart) is made here: keep the Mac's chart from before the first one still out. */
  function chartWritten(path, before) {
    if (!chartsOut.has(path)) chartsOut.set(path, { before, n: 0, refused: false });
  }
  /** ... and leaves for the Mac. */
  function chartOut(path) {
    const e = chartsOut.get(path);
    if (e) e.n += 1;
  }
  /** Its answer came (or it was cancelled). Once none is out, a refused last one puts the Mac's chart back. */
  function chartBack(path, refused = false) {
    const e = chartsOut.get(path);
    if (!e) return;
    e.n -= 1;
    e.refused = refused;
    if (e.n > 0) return;
    chartsOut.delete(path);
    if (e.refused) putBack(path, e.before);
  }
  /** The Mac's chart for that song again (it never took this device's), without a resync. */
  function putBack(path, before) {
    if (!mirror.getSong(path.split('.')[1])) return;
    if (before === undefined || before === null) mirror.applyMirror([], [path]);
    else mirror.applyMirror([[path, before]]);
  }

  function sendSet(path) {
    const e = out.get(path);
    if (!e) return;
    e.timer = null;
    e.lastAt = now();
    if (!e.unsent) return;
    e.unsent = false;
    const value = e.value;
    const live = !!e.live; // D56: this write was confirmed ("Update it live?")
    e.live = false;
    const f = inflight.get(path) || { n: 0, value };
    f.n += 1;
    f.value = value;
    inflight.set(path, f);
    if (CHART_PATH_RE.test(path)) chartOut(path);
    const msg = { t: 'op', op: 'set', path, value };
    if (live) msg.live = true;
    sendOp(msg).then((ack) => {
      const g = inflight.get(path);
      if (g) {
        g.n -= 1;
        if (g.n <= 0) inflight.delete(path);
      }
      // D56: the song came on the Mac's screen meanwhile: ask now; Update sends it again (live), Cancel takes the
      // Mac's chart back
      if (CHART_PATH_RE.test(path) && needsConfirm(ack)) {
        confirmLive(path.split('.')[1]).then((yes) => {
          if (yes && !(out.get(path) || {}).unsent) queueSet(path, value, true);
          chartBack(path, !yes);
        });
        return;
      }
      if (CHART_PATH_RE.test(path)) chartBack(path, !(ack && ack.ok));
      if (ack && ack.ok) return;
      const err = (ack && ack.error) || 'failed';
      if (err === 'rate-limited' && !(out.get(path) || {}).unsent) { // views review S7: sent again, the newest value
        timers.setTimeout(() => {
          if ((out.get(path) || {}).unsent) return;
          const now2 = getIn(mirror.get(), path.split('.'));
          queueSet(path, now2 === undefined ? value : clone(now2));
        }, RETRY_MS);
        return;
      }
      if (lost(err)) { // round 5 S5-2: not saved (or not known to be): the Mac's library again, now or at the welcome
        needsBase = true;
        resync();
        return refuse('not-saved', path);
      }
      // the Mac's value back (a refused set sends no patch): busv2 "a refused set carries ret:{value}"
      if (!inflight.has(path) && !(out.get(path) || {}).unsent) {
        if (ack && isObj(ack.ret) && 'value' in ack.ret) {
          mirror.applyMirror(ack.ret.value === undefined ? [] : [[path, ack.ret.value]],
            ack.ret.value === undefined ? [path] : []);
        } else resync();
      }
      refuse(err, path);
    });
  }
  function queueSet(path, value, live = false) {
    let e = out.get(path);
    if (!e) {
      e = { value, timer: null, lastAt: -Infinity, unsent: false, live: false };
      out.set(path, e);
    }
    e.value = value;
    e.unsent = true;
    if (live) e.live = true; // D56
    if (typeof value === 'string') { // text: whole-string last-writer-wins, 300 ms after the last change
      if (e.timer !== null) timers.clearTimeout(e.timer);
      e.timer = timers.setTimeout(() => sendSet(path), TEXT_MS);
      return;
    }
    if (e.timer !== null) return; // the trailing send takes the newest value
    const wait = SLIDER_MS - (now() - e.lastAt);
    if (wait <= 0) sendSet(path);
    else e.timer = timers.setTimeout(() => sendSet(path), wait);
  }
  /** Send what is waiting now (a page about to hide, tests). */
  function flushOut() {
    for (const [path, e] of out) {
      if (e.timer !== null) timers.clearTimeout(e.timer);
      e.timer = null;
      if (e.unsent) sendSet(path);
    }
  }

  // ---- resync
  let resyncTimer = null;
  let resyncing = false;
  function resync() {
    if (resyncing) return;
    resyncing = true;
    if (seq !== null && !needsBase) {
      const cur = mirror.get().settings;
      const nav = Object.fromEntries(NAV_SETTINGS.map((k) => [k, clone(cur[k] ?? null)]));
      resyncFrom = { seq, epoch: feedEpoch, nav };
    }
    o.request({ t: 'get', what: 'snapshot' }).then((ack) => {
      resyncing = false;
      if (ack && lost(ack.error)) needsBase = true; // round 5 S5-2: the next welcome asks for a whole base
      if (ack && ack.error === 'rate-limited' && resyncTimer === null) {
        resyncTimer = timers.setTimeout(() => {
          resyncTimer = null;
          resync();
        }, RESYNC_RETRY_MS);
      }
    });
  }

  // ---- the wrapped writes
  function set(path, value) {
    const canonical = mirror.canonicalPath(path);
    if (!canonical) {
      warn(`set: cannot resolve "${path}"`);
      return false;
    }
    const segs = canonical.split('.');
    if (segs[0] === 'settings' && segs.length === 2 && LOCAL_SETTINGS.includes(segs[1])) { // R13: ours
      const changed = mirror.set(canonical, value);
      if (changed) {
        local[segs[1]] = clone(mirror.get().settings[segs[1]]);
        saveLocal();
      }
      return changed;
    }
    if (segs[0] === 'settings' && NAV_SETTINGS.includes(segs[1])) return refuseSet('mac-only', canonical);
    const err = setPathError(canonical);
    if (err) return refuseSet(err, canonical);
    const t = tierNow();
    if (!t) return refuseSet('offline', canonical);
    if (t !== 'trusted' && o.controlWrite && o.controlWrite(canonical, value)) return true;
    if (t === 'charts' && !CHARTS_PATH_RE.test(canonical)) return refuseSet('not-trusted', canonical);
    if (t !== 'trusted' && t !== 'charts') return refuseSet('not-trusted', canonical);
    // D56: the chart of the song on the Mac's screen: ask first; on Update the write is made (and sent live)
    if (CHART_PATH_RE.test(canonical) && !liveNow && showing(segs[1])) {
      confirmLive(segs[1]).then((yes) => yes && asLive(() => set(canonical, value)));
      notifyAll([canonical]);
      return false;
    }
    const chartBefore = CHART_PATH_RE.test(canonical) ? clone(getIn(mirror.get(), segs)) : undefined;
    if (!mirror.set(canonical, value)) return false; // refused by the real validation (or no change)
    if (CHART_PATH_RE.test(canonical)) chartWritten(canonical, chartBefore);
    // what the store kept (clamped); a value the store keeps as absent (an optional field set to its default, e.g.
    // a slot's `muted: false`) goes as given, and the Mac's store drops it the same way (steps 6–7: it used to go as
    // undefined, which JSON leaves out, and the Mac kept the old value)
    const kept = getIn(mirror.get(), segs);
    queueSet(canonical, kept === undefined ? clone(value) : clone(kept), liveNow && CHART_PATH_RE.test(canonical));
    return true;
  }
  /**
   * D55: an undo / redo / restore goes to the Mac as it is (no run on the mirror first): the Mac's patch brings the
   * version back and the history moved. D56: a chart step of the song on the Mac's screen asks first (helper), and
   * one the Mac answers `need-confirm` (the song came on screen meanwhile) asks then; notes steps never ask.
   * @returns {{ok:true, changed:false, sent:true, wait:Promise<object>}} wait: {ok} | {ok:false, code, cancelled?}
   */
  function historyStep(name, args, live) {
    const msg = { t: 'op', op: name, args };
    if (live) msg.live = true;
    const wait = new Promise((resolve) => {
      const handle = (ack) => {
        if (name === 'chartHistory' && needsConfirm(ack) && !msg.live) {
          confirmLive(args[0]).then((yes) => {
            if (!yes) return resolve(CANCELLED);
            msg.live = true;
            return sendOp({ ...msg }).then(handle);
          });
          return;
        }
        if (ack && ack.ok) return resolve({ ok: true });
        const err = (ack && ack.error) || 'failed';
        const code = lost(err) ? 'not-saved' : err;
        refuse(code, name);
        return resolve({ ok: false, code });
      };
      sendOp({ ...msg }).then(handle);
    });
    return { ok: true, changed: false, sent: true, wait };
  }
  function helper(name, args) {
    const t = tierNow();
    if (!t) return refuse('offline', name) || failValue(name, 'offline');
    // D52, D55: the Charts & notes level runs the chart helpers (setChart, the history steps), under Lock too (Ryan)
    if (t !== 'trusted' && !(t === 'charts' && CHARTS_HELPERS.includes(name))) {
      return refuse('not-trusted', name) || failValue(name, 'not-trusted');
    }
    let plain;
    try {
      plain = clone(args);
    } catch {
      return refuse('invalid', name) || failValue(name, 'invalid');
    }
    const chk = checkArgs(HELPERS[name], plain);
    if (!chk.ok) return refuse('invalid', name) || failValue(name, 'invalid');
    // D56: a chart write (setChart, a chart step) to the song on the Mac's screen asks first: Update runs it now and
    // sends it live; Cancel sends nothing (the editor keeps its text: wait says {cancelled})
    if ((name === 'setChart' || name === 'chartHistory') && !liveNow && showing(chk.args[0])
      && mirror.getSong(chk.args[0])) {
      const c = chk.args[1];
      if (name === 'setChart' && c !== null && c !== undefined && chartError(c)) { // said now, no question first
        return { ok: false, code: 'invalid', error: chartError(c) };
      }
      const wait = confirmLive(chk.args[0]).then((yes) => {
        if (!yes) return CANCELLED;
        const r = asLive(() => helper(name, args));
        return isObj(r) && r.wait ? r.wait : r;
      });
      return { ok: true, changed: false, ...(name === 'chartHistory' ? { sent: false } : {}), wait };
    }
    if (name === 'chartHistory' || name === 'notesHistory') return historyStep(name, chk.args, liveNow);
    minted = [];
    let ret;
    let ids;
    // D52 / D56: the chart as it was, put back if the Mac refuses the write or it is cancelled
    const before = name === 'setChart' && typeof args[0] === 'string'
      ? clone((mirror.getSong(args[0]) || {}).chart) : undefined;
    try {
      ret = mirror[name](...args);
    } finally {
      ids = minted;
      minted = null;
    }
    // D52 page: a chart the store here refuses (empty, a song gone, the library full) is not sent: the Mac would say
    // the same, and the dialog shows ret.error
    if (name === 'setChart' && isObj(ret) && ret.ok === false) return ret;
    const msg = { t: 'op', op: name, args: chk.args };
    if (ids.length) msg.ids = ids;
    if (liveNow && name === 'setChart') msg.live = true; // D56: confirmed ("Update it live?")
    const chartPath = name === 'setChart' && typeof args[0] === 'string' ? `songs.${args[0]}.chart` : null;
    if (chartPath) {
      chartWritten(chartPath, before);
      chartOut(chartPath);
    }
    // D52 page (round 7): the chart dialog waits for the Mac's answer through r.wait (views/chart/import.js), so a
    // refusal keeps it open with the reason; it resolves {ok:true} or {ok:false, error, code} (D56: or cancelled)
    let answered = null;
    const wait = chartPath ? new Promise((r) => { answered = r; }) : null;
    const handle = (ack) => {
      // D56: the song came on the Mac's screen after this page checked: ask now; Update sends it again, live
      if (chartPath && needsConfirm(ack) && !msg.live) {
        confirmLive(args[0]).then((yes) => {
          if (!yes) {
            chartBack(chartPath, true); // the Mac's chart back here; the editor keeps its text
            if (answered) answered(CANCELLED);
            return;
          }
          msg.live = true;
          sendOp({ ...msg }).then(handle);
        });
        return;
      }
      // REVIEW-7 N7-3 (d4f66dc): a refusal is an error ack (invalid / too-large / failed) and a success ret
      // {ok:true}; an older core's {ok:false, error} ret is a refusal too
      const chartNo = !!(chartPath && ack && ack.ok && isObj(ack.ret) && ack.ret.ok === false);
      const err = ack && ack.ok && !chartNo ? null : chartNo ? 'failed' : (ack && ack.error) || 'failed';
      // a chart the Mac answered no to changed only that chart here: put the Mac's back, no resync (a resync replays
      // the Mac's song changes, and the chart dialog closes on a song change: it must stay open, saying why)
      const exact = !!(chartPath && err && !lost(err));
      if (chartPath) chartBack(chartPath, exact);
      if (!err) {
        if (answered) answered({ ok: true });
        return;
      }
      if (lost(err)) needsBase = true; // round 5 S5-2
      if (!exact) resync(); // the mirror ran it; the Mac did not: take the Mac's library again
      const code = lost(err) ? 'not-saved' : err;
      const detail = chartNo && typeof ack.ret.error === 'string' && ack.ret.error ? ack.ret.error : undefined;
      if (answered) {
        answered({ ok: false, code, error: detail ? `Not saved: ${detail}` : CHART_REFUSED[code]
          || CHART_REFUSED.failed });
      }
      refuse(code, name, detail);
    };
    sendOp({ ...msg }).then(handle);
    if (wait && isObj(ret)) return { ...ret, wait };
    return ret;
  }

  // ---- incoming
  /**
   * A base from the Mac ({t:'snap', seq, lib, inst, ctl}): the library through the real store's reload(), then the
   * trial songs and nav the reload's migrate() leaves out, then this device's own settings. In-flight edits are
   * dropped: the snapshot is the truth.
   * @param {{seq:number, lib:object}} snap
   * @returns {boolean} taken
   */
  function applySnap(snap) {
    if (!isObj(snap) || !isObj(snap.lib) || !Number.isInteger(snap.seq)) return false;
    for (const [, e] of out) if (e.timer !== null) timers.clearTimeout(e.timer);
    out.clear();
    inflight.clear();
    // a resync's base older than this mirror: keep the nav it already has (see resyncFrom)
    const r = resyncFrom;
    resyncFrom = null;
    const snapEpoch = typeof snap.epoch === 'string' ? snap.epoch : null;
    const keepNav = !!(r && seq !== null && snap.seq <= r.seq && !needsBase && snapEpoch === r.epoch);
    navHoldUntil = keepNav ? r.seq : null;
    const libSettings = isObj(snap.lib.settings) ? snap.lib.settings : {};
    const lib = keepNav ? { ...snap.lib, settings: { ...libSettings, ...r.nav } } : snap.lib;
    mem.setItem(STORAGE_KEY, JSON.stringify(lib));
    mirror.reload();
    const st = mirror.get();
    const fix = [];
    if (isObj(lib.songs)) {
      for (const id of Object.keys(lib.songs)) if (isTrialId(id)) fix.push([`songs.${id}`, lib.songs[id]]);
    }
    const ls2 = isObj(lib.settings) ? lib.settings : {};
    for (const k of NAV_SETTINGS) if (!same(st.settings[k], ls2[k])) fix.push([`settings.${k}`, ls2[k] ?? null]);
    if (fix.length) mirror.applyMirror(fix);
    applyLocal();
    seq = snap.seq;
    feedEpoch = snapEpoch;
    needsBase = false; // round 5 S5-2: the Mac's library as it is
    return true;
  }
  /**
   * A patch ({t:'patch', seq, by, cause, set, del}). In order or not at all: a gap answers 'gap' (the caller asks for
   * a snapshot); an old one 'stale'.
   * @returns {'ok'|'gap'|'stale'|'no-base'}
   */
  function applyPatch(p) {
    if (seq === null) return 'no-base';
    if (!isObj(p) || !Number.isInteger(p.seq)) return 'stale';
    // switch-on A S2 (belt and braces): a seq below ours is another feed (the Mac page reloaded): the next base is a
    // whole one, nav included
    if (p.seq < seq) needsBase = true;
    if (p.seq <= seq) return 'stale';
    if (p.seq !== seq + 1) return 'gap';
    seq = p.seq;
    // a resync's catch-up up to the seq this mirror had: its nav is already here (no song change replayed)
    const holdNav = navHoldUntil !== null && p.seq <= navHoldUntil;
    if (navHoldUntil !== null && p.seq >= navHoldUntil) navHoldUntil = null;
    const navPath = (path) => holdNav && path.startsWith('settings.') && NAV_SETTINGS.includes(path.split('.')[1]);
    const sets = [];
    for (const e of Array.isArray(p.set) ? p.set : []) {
      if (!Array.isArray(e) || typeof e[0] !== 'string') continue;
      const [path, v] = e;
      if (path === 'settings' && isObj(v)) { // a whole settings write: ours stay ours (R13)
        const cur = mirror.get().settings;
        const merged = { ...v };
        const keepHere = (k) => ownSetting(k) || (holdNav && NAV_SETTINGS.includes(k));
        for (const k of Object.keys(cur)) if (keepHere(k)) merged[k] = cur[k];
        sets.push([path, merged]);
      } else if (navPath(path)) {
        continue;
      } else if (!(path.startsWith('settings.') && ownSetting(path.split('.')[1]))) sets.push([path, v]);
    }
    const dels = (Array.isArray(p.del) ? p.del : []).filter((x) => typeof x === 'string');
    mirror.applyMirror(sets, dels);
    // rebase: our sends still in flight (and not yet sent) stay on top of other writers' patches until their ack
    const touched = [...sets.map((e) => e[0]), ...dels];
    const keep = [];
    for (const [path, f] of inflight) {
      const e = out.get(path);
      const v = e && e.unsent ? e.value : f.value;
      const hit = touched.some((t) => overlaps(t, path));
      if (hit && !same(getIn(mirror.get(), path.split('.')), v)) keep.push([path, v]);
    }
    for (const [path, e] of out) {
      if (!inflight.has(path) && e.unsent && touched.some((t) => overlaps(t, path))) keep.push([path, e.value]);
    }
    if (keep.length) mirror.applyMirror(keep);
    return 'ok';
  }
  /**
   * switch-on A S2: a ctl from another feed (epoch) than this mirror's base: the base must be taken again, whole.
   * @param {*} e
   * @returns {'ok'|'gap'}
   */
  function checkEpoch(e) {
    if (typeof e !== 'string' || feedEpoch === null || e === feedEpoch) return 'ok';
    needsBase = true;
    return 'gap';
  }
  /** A ctl or the welcome says where the Mac is: a seq past ours means patches were missed. */
  function checkSeq(s) {
    if (seq === null || !Number.isInteger(s) || s <= seq) return 'ok';
    return 'gap';
  }
  function setTier(t) {
    const was = tier || known;
    tier = t === 'trusted' || t === 'charts' || t === 'control' ? t : null;
    if (tier) known = tier;
    if (tier === 'control') mirror.setReadOnly(true, 'remote-control');
    else if (tier === 'trusted' || tier === 'charts') mirror.setReadOnly(false); // charts: set() keeps it to charts
    // (null: reconnecting, the mirror stays as it was; every write is refused 'offline' anyway)
    if (was !== (tier || known)) notifyAll(['settings.performLock']); // the overlay changed for every view
  }

  // ---- the surface: the mirror's own, wrapped
  const api = {};
  const d = Object.getOwnPropertyDescriptors(mirror);
  for (const k of Object.keys(d)) {
    if (d[k].get) Object.defineProperty(api, k, { get: () => mirror[k], enumerable: true });
    else if (typeof d[k].value === 'function') api[k] = d[k].value;
  }
  for (const k of REFUSED_METHODS) {
    if (typeof mirror[k] === 'function') api[k] = () => refuse('mac-only', k) || null;
  }
  for (const k of Object.keys(HELPERS)) api[k] = (...args) => helper(k, args);
  Object.assign(api, {
    get: () => view(mirror.get()),
    set,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    // remote-only
    applySnap, applyPatch, checkSeq, checkEpoch, setTier, resync, flushOut,
    /** The Mac's real Perform Lock (the overlay hides it from a trusted device's views). */
    rawLocked: () => !!mirror.get().settings.performLock,
    macLocked,
    /** Edits sent and not answered yet, by path (tests, the shell's "saving…"). */
    inflight: () => [...inflight.keys()],
    queued,
    /** Is an edit to `path` waiting here to be sent (coalescing: text 300 ms, sliders 50 ms)? */
    pending: (path) => !!(out.get(path) || {}).unsent,
    mirror,
  });
  Object.defineProperty(api, 'seq', { get: () => seq, enumerable: true });
  Object.defineProperty(api, 'tier', { get: () => tier, enumerable: true });
  /** Views review B1: the last tier the Mac gave (kept while reconnecting; null before the first). */
  Object.defineProperty(api, 'knownTier', { get: () => tier || known, enumerable: true });
  /** Round 5 S5-2: an edit may be lost; the next hello must ask for a whole base. */
  Object.defineProperty(api, 'needsBase', { get: () => needsBase, enumerable: true });
  return api;
}
