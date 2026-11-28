// Full remote (D49; native/docs/lanes/REMOTE-FULL.md §3, §4.3, §4.4, §4.7): the one table of what a remote device may
// do, per trust level, shared by the Mac's executor (remote-host.js, the authority) and the remote page (which only
// uses it to fail fast). Pure: no DOM, no store instance. The native server stamps each message's tier; nothing here
// reads a tier from a message.
//
// Tiers: 'control' = code pairing (D34's set: page commands only; under Lock only PANIC); 'trusted' = Allow at the Mac
// (edits, helpers and controller actions, also under Lock). Mac-only (R9): every DEVICE_LOCAL_SETTINGS key, nav
// settings (only through actions), settings.view (each device's own), MIDI Learn, keyboards, imports, backups, folders.
// Settings are an allowlist (SETTINGS_WRITABLE), so no DEVICE_LOCAL_SETTINGS key can pass at any tier (tested against
// store.js's list).

/** @type {ReadonlyArray<'control'|'trusted'>} */
export const TIERS = Object.freeze(['control', 'trusted']);

/** Ack errors (REMOTE-FULL §4.7). */
export const ERRORS = Object.freeze(['not-trusted', 'locked', 'invalid', 'mac-only', 'rate-limited', 'too-large',
  'failed']);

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

// ---- argument shapes (JSON values only; checked before the helper / action runs)

/**
 * One argument check. Kinds: 'id' (string id), 'id?' (id or null), 'int', 'int?', 'num?', 'bool?', 'str' (≤ 200
 * chars), 'any' (any JSON value), 'slot?' (object or null), 'song?' (object or null), 'ids' (array of ids, ≤ 2000),
 * {opts: {key: kind}} (an options object: absent / null = {}; unknown keys refused).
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
    case 'bool':
      return typeof v === 'boolean' ? ok(v) : bad;
    case 'str':
      return typeof v === 'string' && v.length <= 200 ? ok(v) : bad;
    case 'any':
      return v === undefined ? ok(null) : ok(v);
    case 'slot':
    case 'song':
      return isObj(v) ? ok(v) : bad;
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
  addSong: { args: ['song?', { opts: { name: 'str', setlistId: 'id?', index: 'int', select: 'bool' } }], ids: 1 },
  duplicateSong: { args: ['id'], ids: 1 },
  deleteSong: { args: ['id'] },
  resetToFactory: { args: ['id'] },
  addSetlist: { args: ['str', 'ids', { opts: { select: 'bool' } }], ids: 1 },
  deleteSetlist: { args: ['id'] },
  addSlot: { args: ['id', 'slot?'] },
  insertSlot: { args: ['id', 'int', 'slot?', { opts: { scenesFrom: 'int?' } }] },
  removeSlot: { args: ['id', 'int'] },
  moveSlot: { args: ['id', 'int', 'int'] },
  addToSetlist: { args: ['id', 'id', 'int?'] },
  removeFromSetlist: { args: ['id', 'int'] },
  moveSong: { args: ['id', 'int', 'int'] },
  moveSetlist: { args: ['int', 'int'] },
  setCurrentSetlist: { args: ['id?'] },
  setChart: { args: ['id', 'any'] },
});

/** Helpers a remote must never run (Mac-only); the page's RemoteStore answers 'mac-only' for these. */
export const MAC_ONLY_HELPERS = Object.freeze(['setMidiLearn', 'setKeyboard', 'importJSON', 'applyDeviceSettings',
  'topUpPacks', 'seedFactory', 'setClick', 'keepCurrent', 'restoreKept', 'allowOverwrite', 'setReadOnly', 'reload',
  'update']);

/**
 * Controller actions a trusted remote may run (REMOTE-FULL §4.4), by name (`scenes.*` are the scenes object's).
 * Engine-timing options (`when`) and restart options are never forwarded: the shapes leave them out.
 * `revert` is the Mac's Perform Revert (§4.8), run through remote-host's baseline.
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
  panic: { args: [] },
  fadeOutAll: { args: ['num?'] },
  transposeUp: { args: [] },
  transposeDown: { args: [] },
  transposeBy: { args: ['int'] },
  swell: { args: ['bool?'] },
  toggleClick: { args: [] },
  startClick: { args: [] },
  stopClick: { args: [] },
  record: { args: [] },
  restartAudio: { args: [] },
  addFromBank: { args: ['str', { opts: { select: 'bool' } }] },
  tryBankSong: { args: ['str'] },
  backFromTrial: { args: [] },
  keepTrial: { args: [{ opts: { setlistId: 'id?' } }] },
  'scenes.go': { args: ['int?'] },
  'scenes.next': { args: [] },
  'scenes.prev': { args: [] },
  'scenes.save': { args: ['int', { opts: { name: 'str', keyShift: 'any' } }] },
  'scenes.remove': { args: ['int'] },
  'scenes.adjust': { args: ['str', 'any'] },
  'scenes.take': { args: ['str', 'any'] },
  revert: { args: [] },
});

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

/** What a `get` may ask for (both tiers: O2 read-only library). */
export const GETS = Object.freeze(['snapshot', 'packs', 'bankSong']);

/** Message types per tier (the native server checks the same first, REMOTE-FULL §4.7). */
export const TIER_TYPES = Object.freeze({
  control: Object.freeze(['hello', 'cmd', 'get', 'trust', 'sub']),
  trusted: Object.freeze(['hello', 'cmd', 'get', 'trust', 'sub', 'op', 'act']),
});

/**
 * The first reason a message from a device of `tier` is refused, before its content is looked at (null = go on).
 * Under Lock (Perform Lock or the Mac's screen lock) a control device's `cmd` is refused but PANIC (R12).
 * @param {string} tier
 * @param {{t:string, cmd?:string}} msg
 * @param {{locked?:boolean}} [mac]
 * @returns {null|'not-trusted'|'locked'|'invalid'}
 */
export function tierError(tier, msg, mac = {}) {
  if (!TIERS.includes(tier) || !isObj(msg) || typeof msg.t !== 'string') return 'invalid';
  if (!TIER_TYPES[tier].includes(msg.t)) {
    return TIER_TYPES.trusted.includes(msg.t) ? 'not-trusted' : 'invalid';
  }
  if (tier === 'control' && msg.t === 'cmd' && mac.locked && msg.cmd !== 'panic') return 'locked';
  return null;
}
