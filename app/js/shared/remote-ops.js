// Full remote (D49; native/docs/lanes/REMOTE-FULL.md §3, §4.3, §4.4, §4.7): the one table of what a remote device may
// do, per trust level, shared by the Mac's executor (remote-host.js, the authority) and the remote page (which only
// uses it to fail fast). Pure: no DOM, no store instance. The native server stamps each message's tier; nothing here
// reads a tier from a message.
//
// Tiers: 'control' = code pairing (D34's set: page commands only; under Lock only PANIC); 'charts' (D52, "Charts &
// notes") = Control plus chord charts (setChart, `set songs.<id>.chart`) and song notes (`set songs.<id>.notes`), those
// also under Lock (Ryan 2026-11-29), its commands PANIC-only there as Control's; 'trusted' = Allow at the Mac or by a
// full-access phone (edits, helpers and controller actions, also under Lock). Mac-only (R9): every
// DEVICE_LOCAL_SETTINGS key, nav settings (only through actions), settings.view (each device's own), MIDI Learn,
// keyboards, imports, backups, folders.
// Settings are an allowlist (SETTINGS_WRITABLE), so no DEVICE_LOCAL_SETTINGS key can pass at any tier (tested against
// store.js's list).

/** @type {ReadonlyArray<'control'|'charts'|'trusted'>} in rank order (each can do what the ones before it can) */
export const TIERS = Object.freeze(['control', 'charts', 'trusted']);
/**
 * A tier's rank (TIERS order); -1 for anything else.
 * @param {string} tier
 * @returns {number}
 */
export const tierRank = (tier) => TIERS.indexOf(tier);

/**
 * Ack errors (REMOTE-FULL §4.7). D52: 'wrong-pick' (a phone's Allow named another number: the request ended as Not
 * now) and 'not-allowed' (phone approval off at the Mac, a phone-approved approver, self or above its level, New code
 * while two Removes keep pairing closed).
 */
export const ERRORS = Object.freeze(['not-trusted', 'locked', 'invalid', 'mac-only', 'rate-limited', 'too-large',
  'failed', 'wrong-pick', 'not-allowed',
  'stale', 'history-full', 'need-confirm']); // D55 review S2, re-review R2-S3, D56

/**
 * The page commands (D34, as the basic page sends them) → bus v1 commands. droneOn / droneOff set, never flip
 * (skeptic S4).
 */
export const PAGE_COMMANDS = Object.freeze({
  prevSong: Object.freeze({ type: 'prevSong' }),
  nextSong: Object.freeze({ type: 'nextSong' }),
  prevSnapshot: Object.freeze({ type: 'prevScene' }),
  nextSnapshot: Object.freeze({ type: 'nextScene' }),
  panic: Object.freeze({ type: 'panic' }),
  droneOn: Object.freeze({ type: 'droneToggle', on: true }),
  droneOff: Object.freeze({ type: 'droneToggle', on: false }),
});

/**
 * The bus v1 command for a page command name, with `via:'remote'` (controller.handleCommand's gate).
 * @param {string} name
 * @returns {object|null}
 */
export function busCommandOf(name) {
  if (typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(PAGE_COMMANDS, name)) return null;
  return { v: 1, ...PAGE_COMMANDS[name], via: 'remote' };
}

/** Settings the selection lives in: changed only through controller actions / helpers, never by `set`. */
export const NAV_SETTINGS = Object.freeze(['currentSongId', 'setlistIndex', 'currentSetlistId', 'setlistGap']);

/**
 * The only settings a trusted remote may `set` (REMOTE-FULL §3.9): Mono output (FOH may ask) and Perform Lock
 * (§3.1). Everything else under `settings` is Mac-only, device-local or the device's own (R9, R13).
 */
export const SETTINGS_WRITABLE = Object.freeze(['monoOutput', 'performLock']);

/** Longest `set` path and id the table accepts (canonical paths are short; song ids are ≤ ~40). */
export const PATH_MAX = 240;
export const ID_MAX = 96;
/**
 * busv2-review S4: how deep a remote write may reach, counted from the state's root: a `set`'s path segments plus
 * its value's nesting. A real song is ≤ ~10 deep; unbounded, one op could store a value nested past the native
 * server's parser and no device would get a base again (the store keeps unknown nested fields). Helper and action
 * arguments land at least `songs.<id>.<field>` deep, so they get DEPTH_MAX - ARG_DEPTH_SLACK.
 */
export const DEPTH_MAX = 32;
export const ARG_DEPTH_SLACK = 4;
/** busv2-review N5: fadeOutAll's seconds from a remote, clamped to this range. */
export const FADE_SECONDS = Object.freeze({ min: 0.1, max: 60 });
const SEG_RE = /^[A-Za-z0-9_:-]+$/;
const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * Why a remote may not `set` this path (or null when it may). Canonical paths only: `songs.<id>.<field>…`,
 * `setlists.<id>.<field>…`, `settings.<SETTINGS_WRITABLE key>`. Aliases (`slots.1.gain`, `master.volume`, `song.*`,
 * PARAMS paths) are 'invalid': they resolve against whatever song the Mac has current (§4.3).
 * @param {string} path
 * @returns {null|'invalid'|'mac-only'}
 */
export function setPathError(path) {
  if (typeof path !== 'string' || !path || path.length > PATH_MAX) return 'invalid';
  const segs = path.split('.');
  if (segs.some((s) => !SEG_RE.test(s) || RESERVED.has(s))) return 'invalid';
  const [root] = segs;
  if (root === 'songs' || root === 'setlists') return segs.length >= 3 ? null : 'invalid';
  if (root === 'settings') {
    return segs.length === 2 && SETTINGS_WRITABLE.includes(segs[1]) ? null : 'mac-only';
  }
  return 'invalid';
}

/**
 * busv2-review S4 / N4: a remote's JSON value made safe to hand the store: own `__proto__` / `constructor` /
 * `prototype` keys are dropped at every level (JSON.parse makes them plain data keys, and an Object.assign copy of
 * such an object takes a swapped prototype), and nesting deeper than `maxDepth` is refused. A scalar is depth 0; an
 * object or array is 1 + its deepest member. Iterative, so a hostile depth can't overflow the stack.
 * @param {*} v
 * @param {number} maxDepth
 * @returns {{ok:true, value:*, depth:number}|{ok:false}}
 */
export function cleanValue(v, maxDepth) {
  if (v === null || typeof v !== 'object') {
    return typeof v === 'function' || typeof v === 'symbol' || typeof v === 'bigint' ? { ok: false }
      : { ok: true, value: v, depth: 0 };
  }
  if (!(maxDepth >= 1)) return { ok: false };
  const root = Array.isArray(v) ? [] : {};
  const stack = [[v, root, 1]];
  let deepest = 1;
  while (stack.length) {
    const [src, dst, d] = stack.pop();
    if (d > deepest) deepest = d;
    const keys = Array.isArray(src) ? src.keys() : Object.keys(src);
    for (const k of keys) {
      if (!Array.isArray(src) && RESERVED.has(k)) continue;
      const x = src[k];
      if (typeof x === 'function' || typeof x === 'symbol' || typeof x === 'bigint') return { ok: false };
      if (x === null || typeof x !== 'object') {
        dst[k] = x;
        continue;
      }
      if (d + 1 > maxDepth) return { ok: false };
      const c = Array.isArray(x) ? [] : {};
      dst[k] = c;
      stack.push([x, c, d + 1]);
    }
  }
  return { ok: true, value: root, depth: deepest };
}

/**
 * busv2-review S4 / N4: a `set`'s value as the Mac may write it at `path` (already passed setPathError): path
 * segments + the value's depth ≤ DEPTH_MAX, reserved keys dropped (cleanValue).
 * @param {string} path
 * @param {*} value
 * @returns {{ok:true, value:*}|{ok:false}}
 */
export function setValueOf(path, value) {
  const segs = typeof path === 'string' ? path.split('.').length : Infinity;
  if (segs > DEPTH_MAX) return { ok: false };
  const c = cleanValue(value, DEPTH_MAX - segs);
  return c.ok ? { ok: true, value: c.value } : { ok: false };
}

// ---- argument shapes (JSON values only; checked before the helper / action runs)

/**
 * One argument check. Kinds: 'id' (string id), 'id?' (id or null), 'int', 'int?', 'num?', 'bool?', 'str' (≤ 200
 * chars), 'any' (any JSON value), 'slot?' (object or null), 'song?' (object or null), 'ids' (array of ids, ≤ 2000),
 * 'secs?' (seconds, clamped to FADE_SECONDS: busv2-review N5), {opts: {key: kind}} (an options object: absent / null
 * = {}; unknown keys refused). 'any', 'slot' and 'song' values go through cleanValue (S4 / N4).
 * @returns {{ok:true, value:*}|{ok:false}}
 */
function checkArg(kind, v) {
  const ok = (value) => ({ ok: true, value });
  const bad = { ok: false };
  if (isObj(kind)) {
    if (v === undefined || v === null) return ok({});
    if (!isObj(v)) return bad;
    const out = {};
    for (const k of Object.keys(v)) {
      if (!hasOwn(kind.opts, k)) return bad;
      const r = checkArg(kind.opts[k], v[k]);
      if (!r.ok) return bad;
      if (r.value !== undefined) out[k] = r.value;
    }
    return ok(out);
  }
  const optional = kind.endsWith('?');
  if (optional && (v === undefined || v === null)) return ok(v === null && kind === 'id?' ? null : undefined);
  switch (optional ? kind.slice(0, -1) : kind) {
    case 'id':
      return typeof v === 'string' && v.length > 0 && v.length <= ID_MAX && SEG_RE.test(v) && !RESERVED.has(v)
        ? ok(v) : bad;
    case 'int':
      return Number.isInteger(v) && Math.abs(v) <= 100000 ? ok(v) : bad;
    case 'num':
      return typeof v === 'number' && Number.isFinite(v) ? ok(v) : bad;
    case 'secs':
      return typeof v === 'number' && Number.isFinite(v)
        ? ok(Math.min(FADE_SECONDS.max, Math.max(FADE_SECONDS.min, v))) : bad;
    case 'bool':
      return typeof v === 'boolean' ? ok(v) : bad;
    case 'str':
      return typeof v === 'string' && v.length <= 200 ? ok(v) : bad;
    case 'any': {
      if (v === undefined) return ok(null);
      const c = cleanValue(v, DEPTH_MAX - ARG_DEPTH_SLACK);
      return c.ok ? ok(c.value) : bad;
    }
    case 'slot':
    case 'song': {
      if (!isObj(v)) return bad;
      const c = cleanValue(v, DEPTH_MAX - ARG_DEPTH_SLACK);
      return c.ok ? ok(c.value) : bad;
    }
    case 'ids':
      return Array.isArray(v) && v.length <= 2000 && v.every((x) => checkArg('id', x).ok) ? ok(v) : bad;
    default:
      return bad;
  }
}

/**
 * Store helpers a trusted remote may run (REMOTE-FULL §4.3), with their argument shapes and how many new ids each
 * mints (the remote mints them; the Mac runs the helper inside store.withIds). Song-scoped helpers take the song id
 * explicitly (no "current song" default: it could be another song by the time the op lands).
 * Refused on purpose: setMidiLearn, setKeyboard, importJSON, applyDeviceSettings, topUpPacks, seedFactory (Mac-only
 * rows) and setClick (it writes settings.click, a DEVICE_LOCAL_SETTINGS key).
 */
export const HELPERS = Object.freeze({
  addSong: {
    args: ['song?', { opts: { name: 'str', setlistId: 'id?', index: 'int', select: 'bool' } }], ids: 1, ret: 'id',
  },
  duplicateSong: { args: ['id'], ids: 1, ret: 'id' },
  deleteSong: { args: ['id'], ret: 'bool' },
  resetToFactory: { args: ['id'], ret: 'bool' },
  addSetlist: { args: ['str', 'ids', { opts: { select: 'bool' } }], ids: 1, ret: 'id' },
  deleteSetlist: { args: ['id'], ret: 'bool' },
  addSlot: { args: ['id', 'slot?'], ret: 'scalar' },
  insertSlot: { args: ['id', 'int', 'slot?', { opts: { scenesFrom: 'int?' } }], ret: 'int' },
  removeSlot: { args: ['id', 'int'], ret: 'bool' },
  moveSlot: { args: ['id', 'int', 'int'], ret: 'bool' },
  addToSetlist: { args: ['id', 'id', 'int?'], ret: 'bool' },
  removeFromSetlist: { args: ['id', 'int'], ret: 'bool' },
  moveSong: { args: ['id', 'int', 'int'], ret: 'bool' },
  setSkip: { args: ['id', 'int', 'bool'], ret: 'bool' }, // NEXTSONG (D91)
  moveSetlist: { args: ['int', 'int'], ret: 'scalar' },
  setCurrentSetlist: { args: ['id?'], ret: 'scalar' },
  // REVIEW-7 N7-3: 'result': a refusal is an error ack ('invalid' / 'too-large'), never ok with a null ret
  setChart: { args: ['id', 'any'], ret: 'result' },
  // D55: a song's chart / notes history: 'undo' | 'redo' | 'restore', and a version id (review S2): for undo / redo
  // the version shown when it was asked (a stale step is refused 'stale'), for restore the version to restore. A
  // refusal is an error ack
  chartHistory: { args: ['id', 'str', 'str'], ret: 'result' },
  notesHistory: { args: ['id', 'str', 'str'], ret: 'result' },
});

/**
 * busv2-review round 2 N2-7: helpers and actions whose cost on the Mac grows with the library (a whole song copied,
 * written or dropped; a pack song read). The native server gives them their own bucket (2/s, burst 4): the same list
 * as remote_v2.cpp heavyOp (test/unit/remote/remote-ops.test.mjs compares them).
 */
export const HEAVY_OPS = Object.freeze(['addSong', 'duplicateSong', 'deleteSong', 'resetToFactory', 'addSetlist',
  'deleteSetlist', 'setChart', 'addFromBank', 'tryBankSong', 'keepTrial', 'backFromTrial',
  // round 3 S3-3: song changes and audio restarts (their async part escapes remote-host's per-call timer)
  'selectSong', 'cueSong', 'go', 'nextSong', 'prevSong', 'cueNext', 'cuePrev', 'restartAudio', 'record']);

/** Helpers a remote must never run (Mac-only); the page's RemoteStore answers 'mac-only' for these. */
export const MAC_ONLY_HELPERS = Object.freeze(['setMidiLearn', 'setKeyboard', 'importJSON', 'applyDeviceSettings',
  'topUpPacks', 'seedFactory', 'setClick', 'keepCurrent', 'restoreKept', 'allowOverwrite', 'setReadOnly', 'reload',
  'update',
  // lane OUT (D42, out-skeptic): names of the Mac's audio-interface pairs (settings.outputNames, device-local)
  'setOutputName', 'setOutputComp']);

/**
 * DELSOUNDS (R9): the Mac app's window.rig members that list or delete the user's sound files (Settings › Sounds &
 * Samples › Delete sounds). A remote never reaches window.rig (remote-host runs store helpers and controller actions
 * only); as an `op` or an `act` these names are answered 'mac-only' at every tier anyway, so the refusal says why.
 */
export const MAC_ONLY_SHELL = Object.freeze(['deletableSamples', 'trashUserSamples']);

/**
 * Controller actions a trusted remote may run (REMOTE-FULL §4.4), by name (`scenes.*` are the scenes object's).
 * Engine-timing options (`when`) and restart options are never forwarded: the shapes leave them out.
 * `revert` is the Mac's Perform Revert (§4.8), run through remote-host's baseline. `ret` (here and in HELPERS) is the
 * shape of what the ack carries back (shapeReturn; 'scalar' when absent): busv2-review round 2 N2-2.
 */
export const ACTIONS = Object.freeze({
  selectSong: { args: ['id', { opts: { index: 'int' } }] },
  nextSong: { args: [] },
  prevSong: { args: [] },
  cueSong: { args: ['id', { opts: { index: 'int' } }] },
  clearCue: { args: [] },
  go: { args: [] },
  cueNext: { args: [] },
  cuePrev: { args: [] },
  panic: { args: [], ret: 'none' },
  fadeOutAll: { args: ['secs?'], ret: 'none' }, // busv2-review N5: 0.1..60 s, not any finite number
  transposeUp: { args: [] },
  transposeDown: { args: [] },
  transposeBy: { args: ['int'] },
  swell: { args: ['bool?'] },
  toggleClick: { args: [] },
  startClick: { args: [] },
  stopClick: { args: [] },
  record: { args: [], ret: 'record' },
  restartAudio: { args: [] },
  checkSet: { args: [], ret: 'check' }, // CHECK (D111): what isn't right with the set, as codes
  addFromBank: { args: ['str', { opts: { select: 'bool' } }], ret: 'result' },
  tryBankSong: { args: ['str'], ret: 'result' },
  backFromTrial: { args: [], ret: 'result' },
  keepTrial: { args: [{ opts: { setlistId: 'id?' } }], ret: 'result' },
  'scenes.go': { args: ['int?'] },
  'scenes.next': { args: [] },
  'scenes.prev': { args: [] },
  'scenes.save': { args: ['int', { opts: { name: 'str', keyShift: 'any', comeIn: 'any' } }] },
  'scenes.remove': { args: ['int'] },
  'scenes.adjust': { args: ['str', 'any'] },
  'scenes.take': { args: ['str', 'any'] },
  revert: { args: [] },
  // D56: D52's `applyPendingChart` (the chooser's "Show new chart") is gone with the hold: nothing waits to be shown
});

const RET_ID_RE = /^[A-Za-z0-9_:#.-]{1,96}$/;
const CODE_RE = /^[a-z][a-z0-9-]{0,40}$/;
const retScalar = (v) => {
  if (typeof v === 'boolean' || v === null) return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  return typeof v === 'string' && RET_ID_RE.test(v) ? v : null;
};
const retCode = (e) => (typeof e === 'string' && CODE_RE.test(e) ? e : 'failed');
/**
 * busv2-review round 2 N2-2: a helper's or action's return value as a remote may get it, by the row's `ret` kind.
 * Fixed shapes, no free text (a recording's path, a pack problem quoting a folder): 'none' → null; 'bool'; 'int';
 * 'id' (an id-like string); 'scalar' (boolean, number, null or an id-like string; anything else null); 'result'
 * ({ok, id?, existing?, selected?, empty?, notified?, error?}); 'record' ({ok, recording?, cancelled?, error?}).
 * 'check' ({ok, songs, heard, list} of codes, song ids and numbers: CHECK).
 * An error that is not a code ('perform-locked', 'no-trial') becomes 'failed'.
 * @param {string} kind
 * @param {*} v
 * @returns {*}
 */
export function shapeReturn(kind, v) {
  switch (kind) {
    case 'none':
      return null;
    case 'bool':
      return typeof v === 'boolean' ? v : v === undefined || v === null ? null : !!v;
    case 'int':
      return Number.isInteger(v) ? v : null;
    case 'id':
      return typeof v === 'string' && RET_ID_RE.test(v) ? v : null;
    case 'result':
    case 'record': {
      if (!isObj(v)) return retScalar(v === undefined ? null : v);
      const out = { ok: kind === 'record' ? v.ok !== false && !v.error : !!v.ok };
      const flags = kind === 'record' ? ['recording', 'cancelled'] : ['existing', 'selected', 'empty', 'notified'];
      if (kind === 'result' && typeof v.id === 'string' && RET_ID_RE.test(v.id)) out.id = v.id;
      for (const k of flags) if (typeof v[k] === 'boolean') out[k] = v[k];
      if (v.error !== undefined && v.error !== null) out.error = retCode(v.error);
      return out;
    }
    case 'check': { // CHECK (D111): {ok, songs, heard, list:[{id, level, songs?, n?, fix?}]}
      if (!isObj(v) || !Array.isArray(v.list)) return null;
      const code = (x) => (typeof x === 'string' && CODE_RE.test(x) ? x : null);
      return { ok: v.ok === true, songs: Number.isInteger(v.songs) ? v.songs : 0,
        heard: { key: v.heard?.key === true, pedal: v.heard?.pedal === true },
        list: v.list.slice(0, 40).filter((x) => isObj(x) && code(x.id)).map((x) => ({ id: x.id, level: x.level === 'bad' ? 'bad' : 'look',
          ...(Array.isArray(x.songs) ? { songs: x.songs.filter((s) => typeof s === 'string' && RET_ID_RE.test(s)).slice(0, 60) } : {}),
          ...(Number.isFinite(x.n) ? { n: x.n } : {}), ...(code(x.fix) ? { fix: x.fix } : {}) })) };
    }
    default:
      return retScalar(v === undefined ? null : v);
  }
}

/**
 * Check an argument list against a HELPERS / ACTIONS row. Missing trailing arguments are fine (each kind says what
 * an absent one becomes); extra ones are refused.
 * @param {{args:Array}} row
 * @param {*} args
 * @returns {{ok:true, args:Array}|{ok:false}}
 */
export function checkArgs(row, args) {
  if (args === undefined || args === null) args = [];
  if (!row || !Array.isArray(args) || args.length > row.args.length) return { ok: false };
  const out = [];
  for (let i = 0; i < row.args.length; i++) {
    const kind = row.args[i];
    const present = i < args.length;
    if (!present && !(isObj(kind) || kind.endsWith('?'))) return { ok: false };
    const r = checkArg(kind, present ? args[i] : undefined);
    if (!r.ok) return { ok: false };
    out.push(r.value);
  }
  while (out.length && out[out.length - 1] === undefined) out.pop();
  return { ok: true, args: out };
}

/**
 * What a `get` may ask for, per tier. A control device reads the library through its snapshot (O2); the Song bank
 * list and its previews are trusted-only (REMOTE-FULL §3.4; busv2-review B1 / Q2), as in the native gate.
 */
export const GETS_BY_TIER = Object.freeze({
  control: Object.freeze(['snapshot']),
  // D56: D52's `pendingChart` (the held chart's peek) is gone with the hold (remote_v2.cpp gate: the same)
  charts: Object.freeze(['snapshot']),
  trusted: Object.freeze(['snapshot', 'packs', 'bankSong', 'baseline']), // S2-3: the Revert song
});
/** Every `get` there is (the trusted list). */
export const GETS = GETS_BY_TIER.trusted;

/**
 * Message types per tier (the native server checks the same first, REMOTE-FULL §4.7). D52: `allow` / `deny` /
 * `newCode` (a full-access phone answering requests) are the native server's own and never reach remote-host.
 */
export const TIER_TYPES = Object.freeze({
  control: Object.freeze(['hello', 'cmd', 'get', 'trust', 'sub']),
  charts: Object.freeze(['hello', 'cmd', 'get', 'trust', 'sub', 'op']),
  trusted: Object.freeze(['hello', 'cmd', 'get', 'trust', 'sub', 'op', 'act']),
});

/** D52: the helpers the charts level may run (as remote_v2.cpp chartsOp). */
// D55: and the history steps (an undo, redo or restore is a chart / notes write, which this level makes already)
export const CHARTS_HELPERS = Object.freeze(['setChart', 'chartHistory', 'notesHistory']);
/** D52: the song fields the charts level may `set` (written whole: `songs.<id>.<field>`, nothing deeper). */
export const CHARTS_FIELDS = Object.freeze(['chart', 'notes']);
const CHARTS_PATH_RE = /^songs\.([A-Za-z0-9_:-]+)\.(chart|notes)$/;

/**
 * D52: may the charts level run this op? `set` of `songs.<id>.chart` / `songs.<id>.notes` exactly, or setChart
 * (remote_v2.cpp chartsOp; a node test runs both on the same cases).
 * @param {{op?:string, path?:string}} msg
 * @returns {boolean}
 */
export function chartsOp(msg) {
  if (!isObj(msg)) return false;
  if (CHARTS_HELPERS.includes(msg.op)) return true;
  if (msg.op !== 'set' || typeof msg.path !== 'string' || msg.path.length > PATH_MAX) return false;
  const m = CHARTS_PATH_RE.exec(msg.path);
  return !!m && !RESERVED.has(m[1]);
}

/**
 * The first reason a message from a device of `tier` is refused, before its content is looked at (null = go on).
 * Under Lock (Perform Lock or the Mac's screen lock) a control device's `cmd` is refused but PANIC (R12).
 * @param {string} tier
 * @param {{t:string, cmd?:string}} msg
 * @param {{locked?:boolean}} [mac]
 * A control device's `get` of a trusted-only item is 'not-trusted' (busv2-review B1). PANIC (`cmd panic`, or `act
 * panic` with no args) passes at every tier, under every Lock (round 3 S3-1).
 * @returns {null|'not-trusted'|'locked'|'invalid'}
 */
export function tierError(tier, msg, mac = {}) {
  if (!TIERS.includes(tier) || !isObj(msg) || typeof msg.t !== 'string') return 'invalid';
  // round 3 S3-1: PANIC, cmd or act (no args), passes at every tier and under every Lock
  if (msg.t === 'act' && msg.fn === 'panic' && (msg.args === undefined || msg.args === null
    || (Array.isArray(msg.args) && !msg.args.length))) return null;
  if (!TIER_TYPES[tier].includes(msg.t)) {
    return TIER_TYPES.trusted.includes(msg.t) ? 'not-trusted' : 'invalid';
  }
  if (tier !== 'trusted' && msg.t === 'cmd' && mac.locked && msg.cmd !== 'panic') return 'locked';
  // D52: the charts level writes charts and notes only; Ryan 2026-11-29 (switch-on S5): under Lock too (its cmd stays
  // PANIC-only there, as Control's)
  if (tier === 'charts' && msg.t === 'op' && !chartsOp(msg)) return 'not-trusted';
  if (msg.t === 'get' && !GETS_BY_TIER[tier].includes(msg.what)) {
    return GETS.includes(msg.what) ? 'not-trusted' : 'invalid';
  }
  return null;
}
