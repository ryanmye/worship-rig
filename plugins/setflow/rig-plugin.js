// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ryan Ye
//
// rig-plugin.js: the Worship Rig plugin SDK, API 1.1 (1.0 plugins work unchanged). One ES module, zero dependencies.
//
// It wraps the message channel described in spec/api.md: request/response calls with ids and timeouts, events,
// typed errors (RigError), settings access, ping/pong, and the stop/bye handshake. It runs inside Rig's hidden
// WKWebView (window.webkit.messageHandlers.rigPlugin) or, for tests, over any channel with send() and onMessage().
//
//   import { createPlugin, RigError } from './rig-plugin.js';
//   const rig = createPlugin({ id: 'com.example.hello', version: '1.0.0' });
//   rig.handle('importer.scan', async (args, { signal }) => ({ items: [] }));
//   await rig.start();                       // hello → welcome
//   const info = await rig.call('rig.info');
//
// API 1.1 (Rig 2.2) adds `play` (spec/api.md §9.5): with "api": "1.1" in the manifest and `api: '1.1'` here,
//   await rig.play.start();  await rig.play.notes([{at: rig.play.now() + 1, note: 60, vel: 50, dur: 4}]);
// API 1.1 (Rig 2.2) adds `setlist` (spec/api.md §9.7): with "api": "1.1" in the manifest and `api: '1.1'` here,
//   await rig.setlist.set({name: 'Sunday', items: [{song: id, key: 'G'}]});   await rig.setlist.undo();
//
// Copy this file into your plugin folder: the host serves only your own files.
//
// API 1.1 (Rig 2.2) adds `panel` (spec/api.md §9.6), a tab in Perform's sidebar: with "api": "1.1", a "panel" block
// and the `panel` permission in the manifest, and `api: '1.1'` here,
//   await rig.panel.set([{ type: 'toggle', id: 'on', label: 'On', value: false }]);
//   rig.panel.onInput('on', ({ value }) => rig.panel.update('on', { value }));
//   await rig.setSettings({ mood: 'calm' });  // the panel permission also writes the plugin's own settings

/** The API version this SDK speaks (the newest minor it knows). */
export const API_VERSION = '1.1';
/**
 * The `api` a plugin says in hello when it doesn't pass one: 1.0, so a 1.0 manifest keeps working with this SDK.
 * A plugin whose manifest says "1.1" (to use `play`, `panel` or `setlist`) passes `api: '1.1'`.
 */
export const DEFAULT_API = '1.0';

/** Message types (`t`). */
export const MESSAGE_TYPES = Object.freeze(['hello', 'welcome', 'call', 'result', 'event', 'status', 'progress',
  'log', 'ping', 'pong', 'stop', 'bye']);

/** Methods, and which side calls them: 'plugin' (plugin → host) or 'host' (host → plugin). */
export const METHODS = Object.freeze({
  'rig.info': 'plugin',
  'settings.get': 'plugin',
  'settings.migrate': 'host',
  'storage.get': 'plugin',
  'storage.set': 'plugin',
  'status.set': 'plugin',
  'ui.notify': 'plugin',
  'panel.set': 'plugin',
  'panel.update': 'plugin',
  'settings.set': 'plugin',
  'fs.list': 'plugin',
  'fs.stat': 'plugin',
  'fs.open': 'plugin',
  'out.begin': 'plugin',
  'out.write': 'plugin',
  'out.mkdir': 'plugin',
  'out.commit': 'plugin',
  'out.abort': 'plugin',
  'convert': 'plugin',
  'convert.cancel': 'plugin',
  'importer.scan': 'host',
  'importer.import': 'host',
  'importer.cancel': 'host',
  'rig.get': 'plugin',
  'rig.subscribe': 'plugin',
  'rig.act': 'plugin',
  'net.ws.open': 'plugin',
  'net.ws.send': 'plugin',
  'net.ws.close': 'plugin',
  'net.http': 'plugin',
  'setlist.set': 'plugin',
  'setlist.undo': 'plugin',
  'action.invoke': 'host',
  'play.start': 'plugin',
  'play.notes': 'plugin',
  'play.stop': 'plugin',
});

/** Event names. state.<topic> events come from rig.subscribe. */
export const EVENTS = Object.freeze(['settings.changed', 'system.sleep', 'system.wake', 'stop.warning',
  'panel.input', 'panel.shown',
  'net.ws.message', 'net.ws.closed', 'state.song', 'state.setlist', 'state.snapshot', 'state.transport',
  'state.lock', 'state.library.index', 'state.library.charts', 'play.stopped', 'play.released', 'play.player']);

/** API 1.1 `play`: Rig's caps on a plugin's notes (spec/api.md §9.5). Rig enforces them; the SDK checks the
 * per-call ones before sending, so a mistake fails fast without a round trip. */
export const PLAY_CAPS = Object.freeze({
  eventsPerCall: 64, notesPerSecond: 12, maxSounding: 16, velMax: 96, aheadSec: 10, lateSec: 1, durMin: 0.05,
  durMax: 60, noteMin: 21, noteMax: 108, pendingMax: 256, placeMax: 15,
});

const PLAY_EVENT_KEYS = ['at', 'note', 'vel', 'dur', 'place'];

/**
 * The per-call checks of `play.notes` (spec/api.md §9.5): null when `events` may be sent, else why.
 * @param {*} events
 * @returns {{code: string, message: string}|null}
 */
export function checkPlayEvents(events) {
  const c = PLAY_CAPS;
  if (!Array.isArray(events) || !events.length) return { code: 'invalid', message: 'events: a list of 1 or more' };
  if (events.length > c.eventsPerCall) return { code: 'too-large', message: `at most ${c.eventsPerCall} events a call` };
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    const bad = (why) => ({ code: 'invalid', message: `events[${i}]: ${why}` });
    if (!e || typeof e !== 'object' || Array.isArray(e)) return bad('an event is {at, note, vel, dur, place?}');
    for (const k of Object.keys(e)) if (!PLAY_EVENT_KEYS.includes(k)) return bad(`unknown field ${k}`);
    if (!num(e.at) || e.at < 0) return bad('at is session seconds, 0 or more');
    if (!Number.isInteger(e.note) || e.note < c.noteMin || e.note > c.noteMax) {
      return bad(`note is a whole number from ${c.noteMin} to ${c.noteMax}`);
    }
    if (!Number.isInteger(e.vel) || e.vel < 1 || e.vel > c.velMax) return bad(`vel is 1 to ${c.velMax}`);
    if (!num(e.dur) || e.dur < c.durMin || e.dur > c.durMax) return bad(`dur is ${c.durMin} to ${c.durMax} seconds`);
    if (e.place !== undefined && (!Number.isInteger(e.place) || e.place < 0 || e.place > c.placeMax)) {
      return bad(`place is a whole number from 0 to ${c.placeMax}`);
    }
  }
  return null;
}

/** API 1.1 `setlist`: Rig's limits (spec/api.md §9.7). */
export const SETLIST_LIMITS = Object.freeze({ items: 100, nameMax: 60, perPlugin: 20 });
const SETLIST_KEY_RE = /^[A-G][#b]?m?$/;

/**
 * The per-call checks of `setlist.set` (spec/api.md §9.7): null when `args` may be sent, else why. Rig checks the
 * library itself (song ids, the setlist's owner); this catches a malformed call without a round trip.
 * @param {*} args
 * @returns {{code: string, message: string}|null}
 */
export function checkSetlist(args) {
  const L = SETLIST_LIMITS;
  const bad = (message) => ({ code: 'invalid', message });
  if (!args || typeof args !== 'object' || Array.isArray(args)) return bad('setlist.set needs {name, items}');
  for (const k of Object.keys(args)) if (!['name', 'items', 'hands'].includes(k)) return bad(`unknown field ${k}`);
  if (typeof args.name !== 'string' || !args.name.trim()) return bad(`name: 1-${L.nameMax} characters`);
  if (args.hands !== undefined && args.hands !== 'follow' && args.hands !== 'keep') {
    return bad('hands: "follow" or "keep"');
  }
  if (!Array.isArray(args.items)) return bad('items: a list');
  if (args.items.length > L.items) return { code: 'too-large', message: `items: at most ${L.items}` };
  const keys = new Map();
  for (let i = 0; i < args.items.length; i++) {
    const it = args.items[i];
    if (!it || typeof it !== 'object' || Array.isArray(it) || Object.keys(it).some((k) => k !== 'song' && k !== 'key')
      || typeof it.song !== 'string' || !it.song) return bad(`items[${i}]: {song, key?}`);
    if (it.key !== undefined) {
      if (typeof it.key !== 'string' || !SETLIST_KEY_RE.test(it.key)) {
        return bad(`items[${i}].key: a key name like G, Bb or F#m`);
      }
      if (keys.has(it.song) && keys.get(it.song) !== it.key) return bad(`items[${i}]: the same song in two keys`);
      keys.set(it.song, it.key);
    }
  }
  return null;
}

/** Error codes a result can carry. */
export const ERROR_CODES = Object.freeze(['invalid', 'locked', 'mac-only', 'rate-limited', 'too-large', 'failed',
  'no-permission', 'unknown-method', 'scope', 'busy', 'cancelled', 'timeout', 'api-version', 'stopped']);

/** Limits the SDK applies before sending (spec/api.md §12). */
export const LIMITS = Object.freeze({
  messageBytes: 65536,   // one message's JSON text, UTF-8
  chunkBytes: 1048576,   // out.write: decoded bytes per chunk (welcome.limits.chunk may lower it)
  statusText: 80,        // characters
  notifyText: 80,        // characters
  logText: 2048,         // characters
  // The host's buckets (§12): all messages 100/s, burst 200; log 20/s, burst 20; ui.notify 1 per 10 s.
  messagesPerSecond: 100,
  messageBurst: 200,
  // The SDK paces all its messages to 90 %, so clock skew and delivery jitter never tip it over the host's bucket
  // (review S2). It queues instead of dropping; result, pong and bye go to the front of the queue.
  sdkMessagesPerSecond: 90,
  sdkMessageBurst: 180,
  logPerSecond: 20,
  logBurst: 20,
  notifyPerSecond: 0.1,
  notifyBurst: 1,
  // Rig's storage.* bucket is 10 a second, burst 20, and going over it counts toward suspension; past 9 a second,
  // burst 18, the SDK holds storage calls back and sends them in order as its own bucket refills.
  storagePerSecond: 10,
  storageBurst: 20,
  sdkStoragePerSecond: 9,
  sdkStorageBurst: 18,
  progressPerSecond: 10,
  // The send queue (review R2-S2): past either bound a call is refused with busy, and a status or log line dropped.
  // result, pong and bye are never refused.
  queueMessages: 1000,
  queueBytes: 33554432,  // 32 MiB of JSON text, UTF-8
  // One importer.scan, all its pages together (review R2-S1); Rig refuses more with too-large.
  scanItems: 2000,
  scanPages: 40,
  // Display text (review R2-N2): at most this many combining marks in a row.
  combiningRun: 4,
  helloTimeoutMs: 10000, // the host drops a plugin whose hello isn't answered in 10 s
  stopGraceMs: 1500,     // onStop handlers get this long; the host allows 2 s before it tears the view down
});

/**
 * The token bucket every rate limit uses, on both sides (spec/api.md §12): it starts full; tokens refill
 * continuously at `perSecond` up to `capacity`; a message takes one token, and with less than one it is over the limit.
 */
export class TokenBucket {
  /**
   * @param {number} capacity the burst
   * @param {number} perSecond the refill rate
   * @param {() => number} [now] milliseconds (for tests)
   */
  constructor(capacity, perSecond, now = () => Date.now()) {
    this.capacity = capacity;
    this.perSecond = perSecond;
    this.now = now;
    this.tokens = capacity;
    this.at = now();
  }

  _refill() {
    const t = this.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((t - this.at) * this.perSecond) / 1000);
    this.at = t;
  }

  /** Take a token if there is one. */
  take() {
    this._refill();
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }

  /** Milliseconds until a token is there (0 if one is now). */
  waitMs() {
    this._refill();
    return this.tokens >= 1 ? 0 : Math.ceil(((1 - this.tokens) * 1000) / this.perSecond);
  }
}

// Methods that may legitimately run for minutes; the SDK sets no timeout on them unless the caller does.
const LONG_METHODS = new Set(['convert', 'out.commit']);
const DEFAULT_CALL_TIMEOUT_MS = 30000;
const IMPORTER_RUNS = new Set(['importer.scan', 'importer.import']);
// Calls Rig still answers after it sends stop, so onStop handlers can save state (spec §6); others answer stopped.
const WHILE_STOPPING = new Set(['storage.get', 'storage.set']);
const STORAGE = new Set(['storage.get', 'storage.set']);
// A progress item's fields. Rig refuses an item with any other (invalid, which counts toward a stop), so the SDK
// sends only these (messages.schema.json progressItem is closed).
const PROGRESS_ITEM_FIELDS = ['key', 'name', 'state', 'done', 'total'];
const progressItem = (it) => {
  const o = {};
  if (it && typeof it === 'object') for (const k of PROGRESS_ITEM_FIELDS) if (it[k] !== undefined) o[k] = it[k];
  return o;
};

/** An error with a code from ERROR_CODES. Results with ok:false reject with one of these. */
export class RigError extends Error {
  /**
   * @param {string} code one of ERROR_CODES ('failed' is used for anything else)
   * @param {string} [message]
   */
  constructor(code, message) {
    const c = ERROR_CODES.includes(code) ? code : 'failed';
    super(message || c);
    this.name = 'RigError';
    this.code = c;
  }
}

function utf8Bytes(text) {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
  return unescape(encodeURIComponent(text)).length; // very old WebKit only
}

function clip(text, max) {
  const chars = [...String(text == null ? '' : text)];
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join('');
}

// Never allowed in display text (reviews N8, R2-N2): control characters, line/paragraph separators, bidi controls,
// invisible characters (U+200B, U+2060–2064, U+FEFF), interlinear annotation (U+FFF9–FFFB), tag characters and lone
// surrogates. The same set as the schemas' plainText. U+200C and U+200D stay, for emoji and scripts that need them.
const NOT_DISPLAYABLE = new RegExp(`[${[
  '\\u0000-\\u001f\\u007f-\\u009f', // C0, DEL, C1
  '\\u061c\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069', // bidi
  '\\u2028\\u2029', // line and paragraph separators
  '\\u200b\\u2060-\\u2064\\ufeff\\ufff9-\\ufffb', // invisible, interlinear annotation
  '\\u{e0000}-\\u{e007f}\\p{Cs}', // tag characters, lone surrogates
].join('')}]`, 'gu');
const LONG_COMBINING_RUN = /(\p{M}{4})\p{M}+/gu;

/**
 * Make text safe to display in Rig: control, separator and bidi characters become spaces, and it is clipped to max
 * characters. Use it for anything shown to the user that comes from a file (an item's name, a status line).
 * @param {*} text
 * @param {number} max characters
 * @returns {string}
 */
export function cleanText(text, max) {
  const t = String(text == null ? '' : text).replace(NOT_DISPLAYABLE, ' ').replace(LONG_COMBINING_RUN, '$1');
  return clip(t, max);
}

/** API 1.1 `panel` (spec/api.md §9.6): Rig's limits on a panel. Rig enforces them; the SDK checks before sending. */
export const PANEL_LIMITS = Object.freeze({
  items: 48,        // a panel.set, the buttons and toggles inside rows counted too (too-large past it)
  rowItems: 4,      // buttons and toggles in one row
  idChars: 32,      // an id: 1–32 of a-z 0-9 _ -
  optionsMin: 2,    // a choice's options
  optionsMax: 24,
  optionValueChars: 64,
  // Rig cuts longer strings with "…" (not refused): characters
  label: 40,
  text: 200,
  optionLabel: 24,
  valueText: 40,
  title: 12,        // the manifest's panel.title (refused when longer)
  // Rig's buckets (§12), and the SDK's own at 90 %, under which panel calls wait their turn in call order
  setPerSecond: 2,
  setBurst: 4,
  updatePerSecond: 20,
  updateBurst: 40,
  sdkSetPerSecond: 1.8,
  sdkSetBurst: 3,
  sdkUpdatePerSecond: 18,
  sdkUpdateBurst: 36,
  // settings.set (with the panel permission): 1–32 keys a call; Rig's bucket and the SDK's
  settingsKeys: 32,
  settingsSetPerSecond: 4,
  settingsSetBurst: 8,
  sdkSettingsSetPerSecond: 3.6,
  sdkSettingsSetBurst: 7,
});

/** A panel item's type → its fields: kind, with '?' when optional (spec/api.md §9.6). `type` itself is implied. */
const PANEL_FIELDS = Object.freeze({
  heading: { id: 'id?', text: 'text' },
  text: { id: 'id?', text: 'text', tone: 'tone?' },
  button: { id: 'id', label: 'label', style: 'style?', pressed: 'bool?', disabled: 'bool?' },
  toggle: { id: 'id', label: 'label', value: 'bool', disabled: 'bool?' },
  choice: { id: 'id', label: 'string?', options: 'options', value: 'choiceValue', disabled: 'bool?' },
  slider: { id: 'id', label: 'label', min: 'num', max: 'num', step: 'step?', value: 'num', valueText: 'string?',
    disabled: 'bool?' },
  row: { id: 'id?', items: 'row' },
  status: { id: 'id?', text: 'text' },
});
/** The item types, in the spec's order. */
export const PANEL_TYPES = Object.freeze(Object.keys(PANEL_FIELDS));
const PANEL_ID = /^[a-z0-9_-]{1,32}$/;
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
// A required string: empty after cleaning (§4.3) is invalid. Whitespace alone counts as empty.
const filled = (v, max) => typeof v === 'string' && cleanText(v, max).trim() !== '';
const optionValueOk = (v) => isNum(v) ||
  (typeof v === 'string' && v.length > 0 && [...v].length <= PANEL_LIMITS.optionValueChars);
/** Own fields whose value isn't undefined (JSON leaves those out). */
const definedKeys = (o) => Object.keys(o).filter((k) => o[k] !== undefined);

/** Why one field's value is wrong, or null. */
function panelFieldProblem(kind, v) {
  const L = PANEL_LIMITS;
  switch (kind) {
    case 'id': return typeof v === 'string' && PANEL_ID.test(v) ? null : `is 1–${L.idChars} of a-z 0-9 _ -`;
    case 'text': return filled(v, L.text) ? null : 'is required text (not empty)';
    case 'label': return filled(v, L.label) ? null : 'is a required label (not empty)';
    case 'string': return typeof v === 'string' ? null : 'is a string';
    case 'tone': return ['plain', 'muted', 'warn'].includes(v) ? null : 'is "plain", "muted" or "warn"';
    case 'style': return ['primary', 'plain'].includes(v) ? null : 'is "primary" or "plain"';
    case 'bool': return typeof v === 'boolean' ? null : 'is true or false';
    case 'num': return isNum(v) ? null : 'is a finite number';
    case 'step': return isNum(v) && v > 0 ? null : 'is a number above 0';
    case 'choiceValue': return v === null || optionValueOk(v) ? null : 'is one of the options\' values, or null';
    case 'options': {
      if (!Array.isArray(v) || v.length < L.optionsMin || v.length > L.optionsMax) {
        return `is a list of ${L.optionsMin}–${L.optionsMax} {value, label}`;
      }
      for (let i = 0; i < v.length; i++) {
        const o = v[i];
        if (!isPlainObject(o)) return `[${i}] is {value, label}`;
        const extra = definedKeys(o).find((k) => k !== 'value' && k !== 'label');
        if (extra) return `[${i}] has no field ${extra}`;
        if (!optionValueOk(o.value)) {
          return `[${i}].value is a string of 1–${L.optionValueChars} characters or a finite number`;
        }
        if (!filled(o.label, L.optionLabel)) return `[${i}].label is required text (not empty)`;
      }
      const values = v.map((o) => o.value);
      if (new Set(values).size !== values.length) return 'has a value twice';
      return null;
    }
    default: return `has an unknown kind ${kind}`;
  }
}

/** Why one item is wrong ('field: why'), or null. A row's items are checked here too; inRow: only buttons, toggles. */
function panelItemProblem(it, inRow) {
  if (!isPlainObject(it)) return 'an item is an object {type, …}';
  if (typeof it.type !== 'string' || !Object.hasOwn(PANEL_FIELDS, it.type)) {
    return `type: unknown type ${JSON.stringify(it.type === undefined ? null : it.type)}`;
  }
  if (inRow && it.type !== 'button' && it.type !== 'toggle') return 'type: a row holds only buttons and toggles';
  const fields = PANEL_FIELDS[it.type];
  const extra = definedKeys(it).find((k) => k !== 'type' && !Object.hasOwn(fields, k));
  if (extra) return `${extra}: a ${it.type} has no field ${extra}`;
  for (const [k, spec] of Object.entries(fields)) {
    const kind = spec.replace('?', '');
    if (it[k] === undefined) {
      if (spec.endsWith('?')) continue;
      return `${k}: a ${it.type} needs ${k}`;
    }
    if (kind === 'row') {
      if (!Array.isArray(it.items) || !it.items.length || it.items.length > PANEL_LIMITS.rowItems) {
        return `items: a row holds 1–${PANEL_LIMITS.rowItems} buttons or toggles`;
      }
      for (let j = 0; j < it.items.length; j++) {
        const why = panelItemProblem(it.items[j], true);
        if (why) return `items[${j}].${why}`;
      }
      continue;
    }
    const why = panelFieldProblem(kind, it[k]);
    if (why) return `${k}: ${why}`;
  }
  if (it.type === 'slider' && !(it.min < it.max)) return 'min: must be below max';
  if (it.type === 'choice' && it.value !== null && !it.options.some((o) => o.value === it.value)) {
    return 'value: is one of the options\' values, or null';
  }
  return null;
}

/** Every item of a panel with its place: [{item, path, inRow}], rows' items after their row. */
function panelEntries(items) {
  const out = [];
  items.forEach((item, i) => {
    out.push({ item, path: `items[${i}]`, inRow: false });
    if (isPlainObject(item) && item.type === 'row' && Array.isArray(item.items)) {
      item.items.forEach((child, j) => out.push({ item: child, path: `items[${i}].items[${j}]`, inRow: true }));
    }
  });
  return out;
}

/**
 * The checks of `panel.set` (spec/api.md §9.6), all of them: null when `items` may be sent, else why
 * (`too-large` over 48 items with the ones inside rows, else `invalid`).
 * @param {*} items
 * @returns {{code: string, message: string}|null}
 */
export function validatePanelItems(items) {
  if (!Array.isArray(items)) return { code: 'invalid', message: 'items: a list of items' };
  const entries = panelEntries(items);
  if (entries.length > PANEL_LIMITS.items) {
    return { code: 'too-large', message: `at most ${PANEL_LIMITS.items} items, the ones in rows counted too ` +
      `(this has ${entries.length})` };
  }
  for (let i = 0; i < items.length; i++) {
    const why = panelItemProblem(items[i], false);
    if (why) return { code: 'invalid', message: `items[${i}].${why}` };
  }
  const ids = new Set();
  for (const { item, path } of entries) {
    if (item.id === undefined) continue;
    if (ids.has(item.id)) return { code: 'invalid', message: `${path}.id: "${item.id}" is used twice` };
    ids.add(item.id);
  }
  return null;
}

/**
 * The checks of `panel.update` (spec/api.md §9.6): null when it may be sent, else why (`invalid`).
 * @param {object[]|null} items the panel as last set (and updated); null checks only id and props' shape
 * @param {*} id
 * @param {*} props
 * @returns {{code: string, message: string}|null}
 */
export function validatePanelUpdate(items, id, props) {
  const bad = (message) => ({ code: 'invalid', message });
  if (typeof id !== 'string' || !PANEL_ID.test(id)) {
    return bad(`id: 1–${PANEL_LIMITS.idChars} characters of a-z 0-9 _ -`);
  }
  if (!isPlainObject(props)) return bad('props: an object of the props to change');
  for (const k of ['type', 'id', 'items']) if (props[k] !== undefined) return bad(`props.${k}: can't be changed`);
  if (items == null) return null;
  const entries = Array.isArray(items) ? panelEntries(items) : [];
  const found = entries.find((e) => isPlainObject(e.item) && e.item.id === id);
  if (!found) return bad(`id: no item "${id}" in the panel`);
  const merged = { ...found.item };
  for (const k of definedKeys(props)) merged[k] = props[k];
  const why = panelItemProblem(merged, found.inRow);
  return why ? bad(`props.${why}`) : null;
}

const SETTING_KEY = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/**
 * The shape checks of `settings.set` (API 1.1, spec/api.md §9.6): null when `values` may be sent, else why
 * (`invalid`). Rig also checks each key against the manifest and each value against its field; the SDK can't (it
 * doesn't see the manifest).
 * @param {*} values
 * @returns {{code: string, message: string}|null}
 */
export function validateSettingsValues(values) {
  const bad = (message) => ({ code: 'invalid', message });
  if (!isPlainObject(values)) return bad('values: an object {key: value, …}');
  const keys = definedKeys(values);
  if (!keys.length || keys.length > PANEL_LIMITS.settingsKeys) {
    return bad(`values: 1–${PANEL_LIMITS.settingsKeys} keys (this has ${keys.length})`);
  }
  for (const k of keys) {
    if (!SETTING_KEY.test(k)) return bad(`values.${k}: not a setting key`);
    const v = values[k];
    const ok = v === null || typeof v === 'string' || typeof v === 'boolean' || isNum(v) || isPlainObject(v);
    if (!ok) return bad(`values.${k}: a setting value is text, a number, true or false, a map, or null`);
  }
  return null;
}

const copyJson = (v) => JSON.parse(JSON.stringify(v));

/**
 * The channel inside Rig's plugin view: plugin → host through window.webkit.messageHandlers.rigPlugin.postMessage
 * (one JSON text per message); host → plugin through window.__rigPlugin.receive(text), which this installs.
 * @param {object} [g] the global object (for tests)
 * @returns {{send: (text: string) => void, onMessage: (fn: (text: string) => void) => void}}
 */
export function webkitChannel(g = globalThis) {
  const handler = g.webkit && g.webkit.messageHandlers && g.webkit.messageHandlers.rigPlugin;
  if (!handler) throw new RigError('failed', 'not running in a Worship Rig plugin view (no rigPlugin handler)');
  if (Object.hasOwn(g, '__rigPlugin')) throw new RigError('busy', 'a plugin channel is already open in this page');
  let listener = null;
  const early = [];
  // Not writable or configurable: nothing later in the page can take the channel over (review N11).
  Object.defineProperty(g, '__rigPlugin', {
    value: Object.freeze({
      receive(text) {
        if (listener) listener(text);
        else early.push(text);
      },
    }),
    writable: false,
    configurable: false,
    enumerable: false,
  });
  return {
    send: (text) => handler.postMessage(text),
    onMessage(fn) {
      listener = fn;
      for (const t of early.splice(0)) fn(t);
    },
  };
}

/**
 * Create a plugin. Register handlers and listeners, then call start().
 * @param {object} opts
 * @param {string} opts.id the manifest id
 * @param {string} opts.version the manifest version
 * @param {string} [opts.api] the manifest api (default DEFAULT_API, "1.0"; "1.1" for `play`, `panel`, `setlist`)
 * @param {{send: Function, onMessage: Function}} [opts.channel] default: webkitChannel()
 * @param {(from: number, to: number, values: object) => object|Promise<object>} [opts.migrate] settings migration
 * @param {number} [opts.callTimeoutMs] default timeout for calls (30 s; none for convert and out.commit)
 * @returns {RigPlugin}
 */
export function createPlugin(opts) {
  return new RigPlugin(opts);
}

export class RigPlugin {
  constructor({ id, version, api = DEFAULT_API, channel, migrate, callTimeoutMs = DEFAULT_CALL_TIMEOUT_MS } = {}) {
    if (typeof id !== 'string' || typeof version !== 'string') throw new TypeError('createPlugin needs id and version');
    this.id = id;
    this.version = version;
    this.api = api;
    this._channel = channel || webkitChannel();
    this._migrate = migrate || null;
    this._callTimeoutMs = callTimeoutMs;
    this._state = 'new'; // new → starting → running → stopping → stopped
    this._nextId = 1;
    this._pending = new Map();   // our calls: id → {resolve, reject, timer, method}
    this._incoming = new Map();  // host calls in progress: id → {method, ctrl}
    this._handlers = new Map();
    this._listeners = new Map(); // event name or '*' → Set<fn>
    this._stopHandlers = new Set();
    this._welcome = null;
    this._settings = {};
    this._progressPending = null;
    this._progressTimer = null;
    this._progressLast = -Infinity;
    this._queue = [];            // JSON texts waiting for a token: {text, bytes, priority}
    this._queueBytes = 0;
    this._queueTimer = null;
    this._scan = null;           // the importer.scan in progress: {pages, items, keys}
    // API 1.1 panel: the panel as last sent (for panel.update's local checks), the last panel.shown, and the buckets
    // panel.set and panel.update wait their turn under
    this._panel = { items: null, shown: null };
    this._panelPace = {
      'panel.set': { bucket: new TokenBucket(PANEL_LIMITS.sdkSetBurst, PANEL_LIMITS.sdkSetPerSecond),
        chain: Promise.resolve(), waiting: 0 },
      'panel.update': { bucket: new TokenBucket(PANEL_LIMITS.sdkUpdateBurst, PANEL_LIMITS.sdkUpdatePerSecond),
        chain: Promise.resolve(), waiting: 0 },
      'settings.set': {
        bucket: new TokenBucket(PANEL_LIMITS.sdkSettingsSetBurst, PANEL_LIMITS.sdkSettingsSetPerSecond),
        chain: Promise.resolve(), waiting: 0 },
    };
    this._bucket = new TokenBucket(LIMITS.sdkMessageBurst, LIMITS.sdkMessagesPerSecond);
    this._logBucket = new TokenBucket(LIMITS.logBurst, LIMITS.logPerSecond);
    this._notifyBucket = new TokenBucket(LIMITS.notifyBurst, LIMITS.notifyPerSecond);
    this._storageBucket = new TokenBucket(LIMITS.sdkStorageBurst, LIMITS.sdkStoragePerSecond);
    this._storageChain = Promise.resolve(); // storage calls waiting for a token, in order
    this._storageWaiting = 0;
    this.droppedLogs = 0;
    this._play = null;           // API 1.1: {now, at} of the last play answer (session seconds, performance ms)
    this._channel.onMessage((text) => this._receive(text));
  }

  /**
   * API 1.1 `play` (spec/api.md §9.5; needs the `play` permission and `api: '1.1'`). The plugin says which notes
   * when; Rig plays them on the user's instruments, within its caps.
   *   start()        → {now, caps}   opens a session; times are session seconds from here
   *   notes(events)  → {now, queued} [{at, note, vel, dur, place?}], 1–64 a call (checked here first: invalid / too-large)
   *   stop()         → null          releases every note the session started
   *   now()          → the session's time now (from the last answer and this page's clock), or null before start
   *   on(fn)         → unsubscribe; fn(name, data) for play.stopped / play.released / play.player
   */
  get play() {
    const clock = () => (globalThis.performance?.now ? globalThis.performance.now() : Date.now());
    const mark = (v) => {
      if (v && typeof v.now === 'number') this._play = { now: v.now, at: clock() };
      return v;
    };
    return {
      start: () => this.call('play.start').then(mark),
      notes: (events) => {
        const bad = checkPlayEvents(events);
        if (bad) return Promise.reject(new RigError(bad.code, `play.notes: ${bad.message}`));
        return this.call('play.notes', { events }).then(mark);
      },
      stop: () => this.call('play.stop').then((v) => {
        this._play = null;
        return v;
      }),
      now: () => (this._play ? this._play.now + (clock() - this._play.at) / 1000 : null),
      on: (fn) => {
        const offs = ['play.stopped', 'play.released', 'play.player'].map((n) => this.on(n, (data) => {
          if (n === 'play.stopped') this._play = null;
          fn(n, data);
        }));
        return () => offs.forEach((off) => off());
      },
    };
  }

  /**
   * API 1.1 `setlist` (spec/api.md §9.7; needs the `setlist` permission and `api: '1.1'`). Builds a setlist from
   * library songs and sets those songs' keys; Rig never touches a setlist the user made.
   *   set({name, items, hands?}) → {id, created, songs, keys}   checked here first (invalid / too-large)
   *   undo()                     → {undone}                     the last set, taken back
   */
  get setlist() {
    return {
      set: (args) => {
        const bad = checkSetlist(args);
        if (bad) return Promise.reject(new RigError(bad.code, `setlist.set: ${bad.message}`));
        return this.call('setlist.set', args);
      },
      undo: () => this.call('setlist.undo', {}),
    };
  }

  /** The welcome message: {api, rig, grants, settings, limits}; null before start() resolves. */
  get welcome() {
    return this._welcome;
  }

  /** The current settings values (kept up to date from settings.changed). */
  get settings() {
    return this._settings;
  }

  /** What the user granted (welcome.grants). */
  get grants() {
    return this._welcome ? this._welcome.grants : {};
  }

  /** Run limits (welcome.limits). */
  get limits() {
    return this._welcome ? this._welcome.limits : {};
  }

  /** 'new', 'starting', 'running', 'stopping' or 'stopped'. */
  get state() {
    return this._state;
  }

  /**
   * Send hello and wait for welcome.
   * @param {{timeoutMs?: number}} [o]
   * @returns {Promise<object>} the welcome message
   */
  start({ timeoutMs = LIMITS.helloTimeoutMs } = {}) {
    if (this._state !== 'new') return Promise.reject(new RigError('busy', 'start() was already called'));
    this._state = 'starting';
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._startWaiter = null;
        reject(new RigError('timeout', 'no welcome from the host'));
      }, timeoutMs);
      this._startWaiter = {
        resolve: (w) => { clearTimeout(timer); resolve(w); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      };
      this._send({ t: 'hello', api: this.api, id: this.id, version: this.version });
    });
  }

  /**
   * Call a host method.
   * @param {string} method a plugin → host method from METHODS
   * @param {object} [args]
   * @param {{timeoutMs?: number, signal?: AbortSignal}} [o] timeoutMs 0 = none
   * @returns {Promise<any>} the result's value; rejects with RigError
   */
  call(method, args = {}, { timeoutMs, signal } = {}) {
    if (this._state === 'stopped' || (this._state === 'stopping' && !WHILE_STOPPING.has(method))) {
      return Promise.reject(new RigError('stopped', 'the plugin is stopping'));
    }
    if (!Object.hasOwn(METHODS, method) || METHODS[method] !== 'plugin') {
      return Promise.reject(new RigError('unknown-method', `${method} is not a plugin → host method`));
    }
    if (this._state !== 'running' && this._state !== 'stopping') {
      return Promise.reject(new RigError('invalid', `call ${method} after start() has finished`));
    }
    if (method === 'ui.notify' && !this._notifyBucket.take()) {
      return Promise.reject(new RigError('rate-limited', 'ui.notify: at most one toast per 10 s'));
    }
    // storage waits its turn, in call order, under Rig's bucket (so an onStop handler can save many keys)
    if (STORAGE.has(method) && (this._storageWaiting > 0 || !this._storageBucket.take())) {
      return this._storageTurn().then(() => this._dispatch(method, args, { timeoutMs, signal }));
    }
    // panel.set, panel.update and settings.set (API 1.1) wait their turn the same way, under their own buckets
    const pace = Object.hasOwn(this._panelPace, method) ? this._panelPace[method] : null;
    if (pace && (pace.waiting > 0 || !pace.bucket.take())) {
      return this._pacedTurn(pace, method).then(() => this._dispatch(method, args, { timeoutMs, signal }));
    }
    return this._dispatch(method, args, { timeoutMs, signal });
  }

  /** Resolves when the next call under `pace` may go, in call order; rejects (stopped) once the plugin is stopping. */
  _pacedTurn(pace, method) {
    pace.waiting++;
    const turn = pace.chain.then(() => new Promise((resolve, reject) => {
      const go = () => {
        if (this._state !== 'running') {
          pace.waiting--;
          reject(new RigError('stopped', `${method}: the plugin is stopping`));
        } else if (pace.bucket.take()) {
          pace.waiting--;
          resolve();
        } else {
          setTimeout(go, Math.max(1, pace.bucket.waitMs()));
        }
      };
      go();
    }));
    pace.chain = turn.catch(() => {});
    return turn;
  }

  /** Resolves when the next storage call may go: in call order, one token each (a stopped plugin goes at once). */
  _storageTurn() {
    this._storageWaiting++;
    const turn = this._storageChain.then(() => new Promise((resolve) => {
      const go = () => {
        if (this._state === 'stopped' || this._storageBucket.take()) {
          this._storageWaiting--;
          resolve();
        } else {
          setTimeout(go, Math.max(1, this._storageBucket.waitMs()));
        }
      };
      go();
    }));
    this._storageChain = turn;
    return turn;
  }

  /** call() past its checks: send it and wait for the answer. */
  _dispatch(method, args, { timeoutMs, signal }) {
    if (this._state === 'stopped') return Promise.reject(new RigError('stopped', 'the plugin has stopped'));
    if (signal && signal.aborted) return Promise.reject(new RigError('cancelled', `${method} was cancelled`));
    const id = this._nextId++;
    const limit = timeoutMs !== undefined ? timeoutMs : LONG_METHODS.has(method) ? 0 : this._callTimeoutMs;
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(entry.timer);
        this._pending.delete(id);
        if (signal) signal.removeEventListener('abort', onAbort);
        // A call that timed out or was cancelled while still queued is never sent (review R2-S2).
        if (entry.queued) this._unqueue(entry.queued);
      };
      const onAbort = () => {
        done();
        reject(new RigError('cancelled', `${method} was cancelled`));
      };
      const entry = {
        method,
        resolve: (v) => { done(); resolve(v); },
        reject: (e) => { done(); reject(e); },
        timer: limit > 0 ? setTimeout(() => {
          done();
          reject(new RigError('timeout', `${method} took longer than ${limit} ms`));
        }, limit) : null,
      };
      this._pending.set(id, entry);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      try {
        entry.queued = this._send({ t: 'call', id, method, args }, method === 'out.write');
      } catch (e) {
        entry.reject(e);
      }
    });
  }

  /**
   * Answer a host → plugin method. fn(args, {signal, id}) returns the value or throws (RigError for a code).
   * importer.cancel is answered by the SDK, which aborts the signal of a running importer.scan / importer.import;
   * a handler for it, if any, runs too.
   * @param {string} method
   * @param {Function} fn
   * @returns {this}
   */
  handle(method, fn) {
    if (!Object.hasOwn(METHODS, method) || METHODS[method] !== 'host' || method === 'settings.migrate') {
      throw new TypeError(`${method} is not a host → plugin method you can handle (use createPlugin({migrate}))`);
    }
    this._handlers.set(method, fn);
    return this;
  }

  /**
   * Listen for an event by name ('*' for all). fn(data, name).
   * @returns {() => void} unsubscribe
   */
  on(name, fn) {
    if (!this._listeners.has(name)) this._listeners.set(name, new Set());
    this._listeners.get(name).add(fn);
    return () => this._listeners.get(name).delete(fn);
  }

  /** Run fn (may be async, gets {reason}) when the host stops the plugin; bye is sent after it, or after 1.5 s. */
  onStop(fn) {
    this._stopHandlers.add(fn);
    return () => this._stopHandlers.delete(fn);
  }

  /** Re-read settings from the host (settings.get). */
  async refreshSettings() {
    const values = await this.call('settings.get');
    this._settings = values || {};
    return this._settings;
  }

  /**
   * API 1.1: write some of the plugin's own settings (settings.set, spec/api.md §9.6; needs the `panel` permission).
   * `values` is {key: value} with 1–32 of the manifest's setting keys; null clears a field that isn't required. The
   * shape is checked here (invalid, without a message); Rig checks each value against its field, all or nothing, and
   * then sends settings.changed, which updates `settings`. Never a lan-host or secret field, or one a net entry names.
   * @param {object} values
   * @returns {Promise<null>}
   */
  setSettings(values) {
    const bad = validateSettingsValues(values);
    if (bad) return Promise.reject(new RigError(bad.code, `settings.set: ${bad.message}`));
    return this.call('settings.set', { values });
  }

  /** The plugin's key-value store (256 KB in all). */
  get storage() {
    return {
      get: (key) => this.call('storage.get', { key }),
      set: (key, value) => this.call('storage.set', { key, value: value === undefined ? null : value }),
    };
  }

  /**
   * API 1.1 `panel` (spec/api.md §9.6; needs the `panel` permission, a `panel` block and `api: '1.1'`): the plugin's
   * tab in Perform's sidebar. Rig draws the items with its own controls and sends the user's input back.
   *   set(items)         → null  replaces the whole panel (checked here first: invalid / too-large)
   *   update(id, props)  → null  changes props of one item (checked here against the last set(): invalid)
   *   onInput(fn)        → unsubscribe; fn({id, value}) for each panel.input
   *   onInput(id, fn)    → the same, for one item's input only
   *   onShown(fn)        → unsubscribe; fn(shown) for each panel.shown
   *   shown              → the last panel.shown (true or false), or null before the first
   *   items              → a copy of the panel as sent with set() and update(), or null before set()
   * Calls through rig.call('panel.set' | 'panel.update') skip these checks and aren't in `items`.
   */
  get panel() {
    const st = this._panel;
    const refused = (method, bad) => Promise.reject(new RigError(bad.code, `${method}: ${bad.message}`));
    // Keep `next` as the panel while the call is out; if Rig refuses it and nothing replaced it since, go back.
    const send = (method, args, next) => {
      const prev = st.items;
      st.items = next;
      return this.call(method, args).catch((e) => {
        if (st.items === next) st.items = prev;
        throw e;
      });
    };
    return {
      set: (items) => {
        const bad = validatePanelItems(items);
        return bad ? refused('panel.set', bad) : send('panel.set', { items }, copyJson(items));
      },
      update: (id, props) => {
        const bad = validatePanelUpdate(st.items, id, props);
        if (bad) return refused('panel.update', bad);
        if (!st.items) return this.call('panel.update', { id, props });
        const next = copyJson(st.items);
        const item = panelEntries(next).find((e) => e.item.id === id).item;
        for (const k of definedKeys(props)) item[k] = copyJson(props[k]);
        return send('panel.update', { id, props }, next);
      },
      onInput: (id, fn) => {
        if (typeof id === 'function') return this.on('panel.input', (data) => id(isPlainObject(data) ? data : {}));
        return this.on('panel.input', (data) => {
          if (isPlainObject(data) && data.id === id) fn(data);
        });
      },
      onShown: (fn) => this.on('panel.shown', (data) => fn(isPlainObject(data) && data.shown === true)),
      get shown() {
        return st.shown;
      },
      get items() {
        return st.items ? copyJson(st.items) : null;
      },
    };
  }

  /** Set the status light: state in ok|connecting|retrying|bad-config|warning|error; text is cleaned, ≤ 80. */
  status(state, text) {
    const m = { t: 'status', state };
    if (text !== undefined) m.text = cleanText(text, LIMITS.statusText);
    this._sendQuiet(m);
  }

  /**
   * Report importer progress; sent at most 10 times a second. Send only the items that changed: reports that wait
   * are merged, the latest fields winning and items merged by key, so no item's change is lost.
   */
  progress(p) {
    const prev = this._progressPending;
    const next = { ...p, t: 'progress' };
    if (prev && (prev.items || p.items)) {
      const byKey = new Map();
      for (const it of [...(prev.items || []), ...(p.items || [])]) byKey.set(it && it.key, progressItem(it));
      next.items = [...byKey.values()];
    } else if (p.items) {
      next.items = p.items.map(progressItem);
    }
    this._progressPending = next;
    if (this._progressTimer) return;
    const gap = 1000 / LIMITS.progressPerSecond;
    const wait = Math.max(0, this._progressLast + gap - Date.now());
    const flush = () => {
      this._progressTimer = null;
      const m = this._progressPending;
      this._progressPending = null;
      if (!m) return;
      this._progressLast = Date.now();
      this._sendQuiet(m);
    };
    if (wait === 0) flush();
    else this._progressTimer = setTimeout(flush, wait);
  }

  /** Write to Rig's log under the plugin's id. A 20/s bucket, burst 20; extra lines are dropped and counted. */
  log(level, ...parts) {
    if (!this._logBucket.take()) {
      this.droppedLogs++;
      return;
    }
    const text = parts.map((p) => (typeof p === 'string' ? p : safeJson(p))).join(' ');
    this._sendQuiet({ t: 'log', level, text: clip(text, LIMITS.logText) });
  }

  // ---- internals ----

  /**
   * The checks Rig makes on a whole importer.scan (review R2-S1), made here first so a plugin finds out in testing:
   * at most LIMITS.scanItems items in LIMITS.scanPages pages, keys unique across pages, and no empty page with a next.
   * A call without a cursor starts a new scan.
   */
  _checkScanPage(args, value) {
    if (!args.cursor || !this._scan) this._scan = { pages: 0, items: 0, keys: new Set() };
    const s = this._scan;
    const items = value && Array.isArray(value.items) ? value.items : [];
    s.pages += 1;
    s.items += items.length;
    if (s.pages > LIMITS.scanPages || s.items > LIMITS.scanItems) {
      return new RigError('too-large',
        `a scan may return at most ${LIMITS.scanItems} items in ${LIMITS.scanPages} pages`);
    }
    if (value && value.next !== undefined && items.length === 0) {
      return new RigError('invalid', 'a scan page that has a next cursor must have items');
    }
    for (const it of items) {
      const key = it && it.key;
      if (s.keys.has(key)) return new RigError('invalid', `scan key ${JSON.stringify(key)} repeats in this scan`);
      s.keys.add(key);
    }
    return null;
  }

  _maxBytes(isChunk) {
    if (!isChunk) return LIMITS.messageBytes;
    const chunk = (this._welcome && this._welcome.limits && this._welcome.limits.chunk) || LIMITS.chunkBytes;
    return LIMITS.messageBytes + 4 * Math.ceil(chunk / 3);
  }

  /**
   * Check the size now (throws too-large) and the queue's room (throws busy), then send when the bucket allows.
   * @returns {object|null} the queue entry while it waits (for _unqueue), or null once sent
   */
  _send(msg, isChunk = false) {
    const text = JSON.stringify({ v: 1, ...msg });
    const bytes = utf8Bytes(text);
    if (bytes > this._maxBytes(isChunk)) {
      throw new RigError('too-large', `message is ${bytes} bytes; the limit is ${this._maxBytes(isChunk)}`);
    }
    const priority = msg.t === 'result' || msg.t === 'pong' || msg.t === 'bye';
    if (!priority && (this._queue.length >= LIMITS.queueMessages || this._queueBytes + bytes > LIMITS.queueBytes)) {
      throw new RigError('busy', `the send queue is full (${this._queue.length} messages, ${this._queueBytes} bytes)`);
    }
    const q = { text, bytes, priority, keep: msg.t === 'call' && WHILE_STOPPING.has(msg.method) };
    if (priority) {
      const at = this._queue.findIndex((e) => !e.priority);
      this._queue.splice(at < 0 ? this._queue.length : at, 0, q);
    } else {
      this._queue.push(q);
    }
    this._queueBytes += bytes;
    this._flush();
    return this._queue.includes(q) ? q : null;
  }

  /** Take a message out of the queue before it is sent. */
  _unqueue(q) {
    const at = this._queue.indexOf(q);
    if (at < 0) return;
    this._queue.splice(at, 1);
    this._queueBytes -= q.bytes;
  }

  _flush() {
    if (this._queueTimer) return;
    while (this._queue.length && this._bucket.take()) {
      const q = this._queue.shift();
      this._queueBytes -= q.bytes;
      this._channel.send(q.text);
    }
    if (this._queue.length) {
      this._queueTimer = setTimeout(() => {
        this._queueTimer = null;
        this._flush();
      }, Math.max(1, this._bucket.waitMs()));
    }
  }

  /** Messages still waiting for a token. */
  get queued() {
    return this._queue.length;
  }

  _sendQuiet(msg) {
    if (this._state === 'stopped') return;
    try {
      this._send(msg);
    } catch {
      // a status, progress or log line that can't be sent is not worth failing the plugin over
    }
  }

  _emit(name, data) {
    for (const key of [name, '*']) {
      const set = this._listeners.get(key);
      if (!set) continue;
      for (const fn of [...set]) {
        try {
          fn(data, name);
        } catch (e) {
          this.log('error', `listener for ${name} threw: ${e && e.message}`);
        }
      }
    }
  }

  _receive(text) {
    let m;
    try {
      m = typeof text === 'string' ? JSON.parse(text) : text;
    } catch {
      return; // not JSON: ignore
    }
    if (!m || typeof m !== 'object' || m.v !== 1) return;
    switch (m.t) {
      case 'welcome': return this._onWelcome(m);
      case 'call': return this._onCall(m);
      case 'result': return this._onResult(m);
      case 'event': return this._onEvent(m);
      case 'ping': return this._sendQuiet({ t: 'pong', n: m.n });
      case 'stop': return this._onStop(m);
      default: return; // unknown or plugin → host types: ignore
    }
  }

  _onWelcome(m) {
    if (this._state !== 'starting' || !this._startWaiter) return;
    const waiter = this._startWaiter;
    this._startWaiter = null;
    const major = (v) => String(v).split('.')[0];
    if (major(m.api) !== major(this.api)) {
      waiter.reject(new RigError('api-version', `host speaks API ${m.api}; this plugin needs ${this.api}`));
      return;
    }
    const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
    this._welcome = Object.freeze({ api: m.api, rig: m.rig, grants: obj(m.grants), settings: obj(m.settings),
      limits: obj(m.limits) });
    this._settings = obj(m.settings);
    this._state = 'running';
    waiter.resolve(this._welcome);
  }

  _onResult(m) {
    const entry = this._pending.get(m.id);
    if (!entry) return; // late (timed out or cancelled) or not ours
    if (m.ok === true) entry.resolve(m.value === undefined ? null : m.value);
    else {
      const err = m.error || {};
      entry.reject(new RigError(err.code, err.message || `${entry.method} failed`));
    }
  }

  _onEvent(m) {
    if (typeof m.name !== 'string') return;
    if (m.name === 'settings.changed' && m.data && typeof m.data === 'object') this._settings = m.data;
    if (m.name === 'panel.shown' && m.data && typeof m.data.shown === 'boolean') this._panel.shown = m.data.shown;
    this._emit(m.name, m.data === undefined ? null : m.data);
  }

  async _onCall(m) {
    // A call needs an id we can answer, and an id that is still being answered may not be reused (review S3).
    const idOk = (typeof m.id === 'string' && m.id.length > 0) || (Number.isSafeInteger(m.id) && m.id >= 0);
    if (!idOk || this._incoming.has(m.id)) {
      this.log('warn', `ignored a host call with ${idOk ? 'a repeated' : 'a bad'} id`);
      return;
    }
    this._incoming.set(m.id, { method: m.method, ctrl: new AbortController() });
    const reply = (ok, valueOrError) => {
      this._incoming.delete(m.id);
      if (this._state === 'stopped') return;
      const r = { t: 'result', id: m.id, ok };
      if (ok) r.value = valueOrError === undefined ? null : valueOrError;
      else r.error = { code: valueOrError.code, message: valueOrError.message };
      try {
        this._send(r);
      } catch (e) {
        this._sendQuiet({ t: 'result', id: m.id, ok: false, error: { code: e.code || 'failed', message: e.message } });
      }
    };
    const toError = (e) => (e instanceof RigError ? e : new RigError('failed', (e && e.message) || String(e)));
    const args = m.args && typeof m.args === 'object' ? m.args : {};

    if (m.method === 'settings.migrate') {
      try {
        const values = this._migrate ? await this._migrate(args.from, args.to, args.values || {}) : args.values;
        reply(true, { values: values || {} });
      } catch (e) {
        reply(false, toError(e));
      }
      return;
    }
    if (m.method === 'importer.cancel') {
      for (const run of this._incoming.values()) if (IMPORTER_RUNS.has(run.method)) run.ctrl.abort();
      const fn = this._handlers.get('importer.cancel');
      try {
        if (fn) await fn(args, {});
        reply(true, null);
      } catch (e) {
        reply(false, toError(e));
      }
      return;
    }
    const fn = typeof m.method === 'string' && this._handlers.get(m.method);
    if (!fn) {
      reply(false, new RigError('unknown-method', `this plugin does not handle ${m.method}`));
      return;
    }
    const { ctrl } = this._incoming.get(m.id);
    try {
      const value = await fn(args, { signal: ctrl.signal, id: m.id });
      const problem = m.method === 'importer.scan' ? this._checkScanPage(args, value) : null;
      if (ctrl.signal.aborted) reply(false, new RigError('cancelled', `${m.method} was cancelled`));
      else if (problem) reply(false, problem);
      else reply(true, value);
    } catch (e) {
      reply(false, ctrl.signal.aborted && !(e instanceof RigError) ? new RigError('cancelled', String(e)) : toError(e));
    }
  }

  async _onStop(m) {
    if (this._state === 'stopping' || this._state === 'stopped') return;
    const reason = typeof m.reason === 'string' ? m.reason : 'stop';
    this._state = 'stopping';
    if (this._startWaiter) {
      this._startWaiter.reject(new RigError('stopped', `stopped before welcome (${reason})`));
      this._startWaiter = null;
    }
    for (const run of this._incoming.values()) run.ctrl.abort();
    const stopped = () => new RigError('stopped', `stopped (${reason})`);
    for (const entry of [...this._pending.values()]) if (!WHILE_STOPPING.has(entry.method)) entry.reject(stopped());
    clearTimeout(this._progressTimer);
    this._progressTimer = null;
    // Queued calls, statuses and logs no longer matter; answers (result, pong) still go out first.
    this._queue = this._queue.filter((q) => q.priority || q.keep);
    this._queueBytes = this._queue.reduce((n, q) => n + q.bytes, 0);
    const handlers = [...this._stopHandlers].map((fn) => Promise.resolve().then(() => fn({ reason })).catch(() => {}));
    let timer;
    await Promise.race([
      Promise.all(handlers),
      new Promise((r) => { timer = setTimeout(r, LIMITS.stopGraceMs); }),
    ]);
    clearTimeout(timer);
    for (const entry of [...this._pending.values()]) entry.reject(stopped()); // storage calls still unanswered
    try {
      this._send({ t: 'bye' });
    } catch {
      // nothing more to do
    }
    this._state = 'stopped';
  }
}

function safeJson(v) {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}
