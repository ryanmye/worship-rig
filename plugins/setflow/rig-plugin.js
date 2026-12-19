// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ryan Ye
//
// rig-plugin.js: the Worship Rig plugin SDK, API 1.0. One ES module, zero dependencies.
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
// Copy this file into your plugin folder: the host serves only your own files.

/** The API version this SDK speaks. */
export const API_VERSION = '1.0';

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
  'action.invoke': 'host',
});

/** Event names. state.<topic> events come from rig.subscribe. */
export const EVENTS = Object.freeze(['settings.changed', 'system.sleep', 'system.wake', 'stop.warning',
  'net.ws.message', 'net.ws.closed', 'state.song', 'state.setlist', 'state.snapshot', 'state.transport',
  'state.lock', 'state.library.index', 'state.library.charts']);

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
 * @param {string} [opts.api] the manifest api (default API_VERSION)
 * @param {{send: Function, onMessage: Function}} [opts.channel] default: webkitChannel()
 * @param {(from: number, to: number, values: object) => object|Promise<object>} [opts.migrate] settings migration
 * @param {number} [opts.callTimeoutMs] default timeout for calls (30 s; none for convert and out.commit)
 * @returns {RigPlugin}
 */
export function createPlugin(opts) {
  return new RigPlugin(opts);
}

export class RigPlugin {
  constructor({ id, version, api = API_VERSION, channel, migrate, callTimeoutMs = DEFAULT_CALL_TIMEOUT_MS } = {}) {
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
    this._bucket = new TokenBucket(LIMITS.sdkMessageBurst, LIMITS.sdkMessagesPerSecond);
    this._logBucket = new TokenBucket(LIMITS.logBurst, LIMITS.logPerSecond);
    this._notifyBucket = new TokenBucket(LIMITS.notifyBurst, LIMITS.notifyPerSecond);
    this._storageBucket = new TokenBucket(LIMITS.sdkStorageBurst, LIMITS.sdkStoragePerSecond);
    this._storageChain = Promise.resolve(); // storage calls waiting for a token, in order
    this._storageWaiting = 0;
    this.droppedLogs = 0;
    this._channel.onMessage((text) => this._receive(text));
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
    return this._dispatch(method, args, { timeoutMs, signal });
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

  /** The plugin's key-value store (256 KB in all). */
  get storage() {
    return {
      get: (key) => this.call('storage.get', { key }),
      set: (key, value) => this.call('storage.set', { key, value: value === undefined ? null : value }),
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
