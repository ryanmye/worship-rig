// BridgeEngine: the AudioEngine interface of native/contract/engine-api.json implemented over BRIDGE v1 messages
// (native/docs/ENGINE_CONTRACT.md section 6). Drop-in for `new AudioEngine(...)` behind controller.js: same members,
// same sync/async shape, same events (statechange, ready, loading, instruments, wheel, notes, chord, click, sleep,
// warn). Everything the contract lists as "answered in the JS shim" (6.6) is answered here without a round trip.
//
// Rules for this file: no Web Audio, no DOM (it runs in Node tests), every public member is in the contract
// (test/unit/engine-bridge/surface.test.mjs fails on a missing or an extra one), helpers are underscore-private.
import { BridgeLink, BridgeError, PROTOCOL } from './link.js';
import { EngineClock } from './clock.js';
import { webkitTransport, webkitAvailable } from './transports.js';
import { isValidPath, SLOT_COUNT, MAX_SLOTS, clamp as clampParam, describe } from '../shared/params.js';
import { patchParam } from './param-read.js';

/** Slots the native core takes (T00c, native DECISIONS D3: slots.0..15); the web PARAMS grammar has SLOT_COUNT. */
const NATIVE_SLOT_COUNT = 16;
import { readEq, eqResponseDb, bandFilter, cutFilters, rbjCoeffs, magDb } from '../shared/eq-math.js';
import { detectKeyFromName } from '../shared/keydetect.js';
import { validDynRange } from '../shared/touch-curve.js';
// full remote §9 step 9: the facade is shared with the remote's page (a pure file the static route serves)
import { AnalyserFacade } from '../shared/analyser-facade.js';

export { BridgeError, PROTOCOL };

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const mod12 = (n) => ((Math.round(n) % 12) + 12) % 12;
const finite = (x) => (Number.isFinite(x) ? x : undefined);
const clampMidi = (n) => clamp(Math.round(Number(n) || 0), 0, 127);
const SLEEP_BLOCKERS_NO_AUDIO = Object.freeze(['no-audio']);
const WHEEL_SOURCES = ['mod', 'expr', 'vol', 'virtual'];
const METER_IDLE_MS = 2000; // a meter nobody reads for this long is unsubscribed (contract 6.6)
const METER_RATE_ACTIVE = 30;
const METER_RATE_IDLE = 4;
const PEAK_FRESH_MS = 80; // a tick peak is re-served to a second read within this long (reads run at 60 Hz)
/**
 * UIC (UIB review O1, PARITY "UI parity"): a perform call changes the shim's mirror of the pedal / runtime at once, as
 * the web engine's own state changes at once. A tick that disagrees within this long was built before native saw the
 * call (30 Hz ticks, one in flight); after it, or once a tick agrees, the core's value rules again (a hardware pedal
 * on native's direct MIDI path, a swell ramp, a glide).
 */
const OPTIMISTIC_MS = 400;

const ZERO_STATS = Object.freeze({
  voices: 0, nodes: 0, retiring: 0, decodedMB: 0, pinnedMB: 0, referencedMB: 0, capMB: 0, sounding: 0, pedaled: 0,
  timers: 0, lowResource: false, slotLevelTaps: 0, reverbUnits: 0, reverbQuietWaiting: false, fxAsleep: [],
});

const DEFAULT_RUNTIME = Object.freeze({
  wheel: Object.freeze({ mod: 0, expr: 1, vol: 1 }), modOwner: 'hw', faded: false, swelling: false,
});

// Analyser stand-in (contract 6.6): fed by the `tick` peaks and the optional base64 spectrum. It is
// shared/analyser-facade.js's AnalyserFacade now (the full remote's page uses it too).

/** AudioContext stand-in: the pieces controller/main/eq-keyboard/midi-clock read (contract 1.1 `ctx`). */
class ContextFacade extends EventTarget {
  constructor(engine) {
    super();
    this._engine = engine;
    this.audioWorklet = undefined; // the recorder worklet is native (`rec`); recorder.js then reports "unavailable"
  }

  get state() {
    return this._engine._st.state;
  }

  get currentTime() {
    return this._engine._clock.currentTime();
  }

  get sampleRate() {
    return this._engine._st.sampleRate;
  }

  get baseLatency() {
    return 0;
  }

  get outputLatency() {
    return this._engine._outputLatencySec();
  }

  getOutputTimestamp() {
    return this._engine._clock.outputTimestamp(this._engine._outputLatencySec());
  }

  /** resume() -> `audio start|wake` (contract 6.6). */
  resume() {
    return this._engine._resumeAudio();
  }

  suspend() {
    return Promise.resolve();
  }
}

/** engine.drone: mirrors of what was sent (cfg/key/files, contract 6.6) plus the three calls. */
class DroneFacade {
  constructor(engine) {
    this._e = engine;
    this.cfg = { mode: 'off', chordFollow: false, continueAcrossSongs: true, minorUsesRelativeMajorFile: true };
    this.key = null; // {pc, minor}
    this.files = new Map(); // 'pc|minor' -> {name, url}
  }

  setKey(pc, { minor = false, fade, when } = {}) {
    const p = mod12(pc);
    const m = !!minor;
    if (this.key && this.key.pc === p && this.key.minor === m) return true;
    this.key = { pc: p, minor: m };
    const key = { pc: p, minor: m };
    if (Number.isFinite(fade)) key.fade = fade;
    this._e._send('drone', { key, ...this._e._whenArg(when) });
    return true;
  }

  configure(d = {}, { when } = {}) {
    for (const k of ['chordFollow', 'continueAcrossSongs', 'minorUsesRelativeMajorFile']) {
      if (k in d) this.cfg[k] = !!d[k];
    }
    if ('mode' in d && ['off', 'synth', 'files'].includes(d.mode)) this.cfg.mode = d.mode;
    this._e._send('drone', { config: { ...d }, ...this._e._whenArg(when) });
    this._e._paramsDrop('drone.'); // CORE2B: drone.js configure sets its params from the config (getParam re-asks)
  }

  attachFiles(list = []) {
    this.files.clear();
    let n = 0;
    const out = [];
    for (const f of list) {
      const k = detectKeyFromName(f.name || f.url || f.path || '');
      if (!k) continue;
      const id = `${k.pc}|${k.minor}`;
      if (this.files.has(id)) continue;
      this.files.set(id, { name: f.name, url: f.url });
      out.push({ name: f.name, path: f.path ?? f.url });
      n += 1;
    }
    this._e._send('drone', { files: out });
    return n;
  }
}

export class BridgeEngine extends EventTarget {
  /**
   * @param {object} [opts]
   * @param {{post:Function, onMessage:Function}} [opts.transport] default: the WKWebView transport
   * @param {'interactive'|number} [opts.latency]
   * @param {()=>number} [opts.now] page clock in ms (tests inject a fake)
   * @param {{setTimeout:Function, clearTimeout:Function}} [opts.timers]
   * @param {object} [opts.timeouts] per-op reply timeouts, ms (link.js DEFAULT_TIMEOUTS)
   * @param {string} [opts.app] reported in `hello`
   */
  constructor(opts = {}) {
    super();
    this._now = opts.now || (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    this._timers = opts.timers || { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (h) => clearTimeout(h) };
    this._latency = opts.latency ?? 'interactive';
    this._clock = new EngineClock(this._now);
    /** Engine/device state as native last reported it. ctx.state is 'running' at once (WEBKIT_AUDIT 6). */
    this._st = { state: 'running', sleep: 'awake', latencyMs: 0, sampleRate: 48000, deviceId: 'default', channels: 2 };
    /** Count of `state` events seen; an `audio` reply's snapshot never overwrites a newer event (_audioReq). */
    this._stSeq = 0;
    this._ctx = new ContextFacade(this);
    this.drone = new DroneFacade(this);
    this._started = false;
    this._startP = null;
    this._unavailable = null;
    this._epoch = 0;
    this._tokens = new Map(); // token -> {patch, epoch, committed, superseded}
    this._latestToken = 0;
    this._patch = null; // mirror of the committed patch (getEqResponse, getSlotPlayRange)
    this._transpose = 0;
    this._tempo = null;
    this._lowResource = false;
    /** 2.0 Sound (native DECISIONS D1, D2, D4): the buffer to ask for at the next start/restart (null = host's). */
    this._bufferFrames = null;
    /** What native last reported (replies, `state` events); null = not reported yet. Emitted as `audioconfig`. */
    // sampleRate rides along so Settings can turn the granted buffer into ms without reading engine.ctx (Settings
    // review item 4)
    this._audioCfg = { polyphony: null, bufferFrames: null, bufferRequested: null, voiceLimit: null,
      voiceLimitEffective: null, sampleRate: null };
    /** settings.dynamicRange (T12 O1) and settings.droneFreeze (D5) as last sent; native keeps them across restarts. */
    this._dynRange = 1;
    this._droneFreeze = true;
    this._instrumentsAll = [];
    this._instruments = [];
    this._samplers = new Map();
    this._loaded = new Map(); // pseudo sample url -> true
    this._failed = new Set();
    this._first = new Set(); // NEXTSONG (D91): sampler ids whose first notes are decoded
    /**
     * O-AW-4 / review S-cue-go S3: the shim asks `get sampleStatus` for the sampler ids a preload / prepare
     * touched (before lane F1 the core never emitted `load {phase:'samples'}`; now it does, and this stays as the
     * fallback). One request in flight; ids asked for meanwhile ride the next one (`_ssWant`), so concurrent
     * preloads / prepares cost at most one more trip.
     */
    this._ssWant = new Set();
    this._ssNext = null; // the queued round's promise (null = none queued)
    this._ssBusy = null; // the round in flight
    // O-AW-4: id -> rounds in flight that asked for it; a `samples` event for one re-asks it. Counted, not one
    // round's Set: a round can start while another is in flight (review F1: a transport that delivers a queued
    // event inside post() re-enters _refreshSampleStatus before `_ssBusy` is set), and the later round's Set used to
    // replace the earlier one's, so an event behind the earlier round's older reply was not re-asked
    this._ssAsking = new Map();
    this._warned = new Set();
    this._pendingSets = [];
    this._setScheduled = false;
    this._tick = null;
    this._blockers = SLEEP_BLOCKERS_NO_AUDIO;
    this._pedal = false;
    this._pedalBy = new Set(); // KBD (D42): inputs (ports) whose pedal is down, when the controller sends sources
    this._held = 0;
    this._runtime = DEFAULT_RUNTIME;
    this._local = new Map(); // UIC: optimistic pedal / runtime fields: key -> {value, until} (OPTIMISTIC_MS)
    /**
     * CORE2B: getParam mirror. path -> {value, confirmed}: confirmed = the core's `get param` answer; unconfirmed =
     * this shim's clamped setParam value, re-asked at the next read. `_paramGen` (per path, bumped by setParam) and
     * `_paramEpoch` (bumped by commit) drop an answer that a later write overtook; one `get param` in flight per path
     * and write.
     */
    this._params = new Map();
    this._paramAsk = new Map(); // path -> 'epoch:gen' of the `get param` in flight
    this._paramGen = new Map();
    this._paramEpoch = 0;
    this._stats = ZERO_STATS;
    this._click = null;
    this._clockSink = null;
    this._peaks = [this._newPeak(), this._newPeak()];
    this._rta = { b64: null, bytes: null, readAt: 0 };
    this._slots = [null, null, null, null]; // latest tick [peak, rms] per slot
    this._slotRead = [0, 0, 0, 0]; // page time of the last slotLevel(i) read, 0 = unsubscribed
    this._rtaOn = false;
    this._meterRate = null;
    this._sweepTimer = null;
    this._analysers = [new AnalyserFacade(this, 0, this._ctx), new AnalyserFacade(this, 1, this._ctx)];
    this._tap = { context: this._ctx, connect: (n) => n, disconnect: () => {} };
    this._cacheFacade = {
      entries: new Map(), failed: this._failed, has: (u) => this._loaded.has(u),
    };
    this._registryFacade = { samplers: this._samplers, list: () => this._instrumentsAll };
    this._link = new BridgeLink(opts.transport || webkitTransport(), {
      timers: this._timers,
      timeouts: opts.timeouts,
      onEvent: (m) => this._onEvent(m),
      onProtocolError: (i) => this._warn(`engine bridge protocol problem: ${i.reason}`),
    });
    this._hello = this._link.request('hello', { protocol: PROTOCOL, app: opts.app || 'worship-rig-ui', caps: [] })
      .then((r) => {
        this._info = r || null;
        if (!r || r.protocol !== PROTOCOL) {
          throw new BridgeError('protocol', `native speaks protocol ${r && r.protocol}`);
        }
        if (Number.isFinite(r.sampleRate)) this._st.sampleRate = r.sampleRate;
        return r;
      })
      .catch((err) => {
        this._unavailable = err;
        this._warn(`engine.hello failed: ${err && err.message}`);
        return null;
      });
  }

  // ----------------------------------------------------------------------------------------------- plumbing
  /** True when a WKWebView bridge exists on this page (main.js uses it to choose which engine to build). */
  static _available(win = globalThis) {
    return webkitAvailable(win);
  }

  _flushSets() {
    this._setScheduled = false;
    const list = this._pendingSets;
    if (!list.length) return;
    this._pendingSets = [];
    if (list.length === 1) {
      const [path, value, glide] = list[0];
      this._link.send('set', glide ? { path, value, glide } : { path, value });
    } else this._link.send('set', { batch: list });
  }

  _send(op, args = {}) {
    this._flushSets();
    return this._link.send(op, args);
  }

  _req(op, args = {}, o) {
    this._flushSets();
    return this._link.request(op, args, o);
  }

  _whenArg(when) {
    return Number.isFinite(when) ? { when } : {};
  }

  _warn(message, once = true) {
    if (once) {
      if (this._warned.has(message)) return;
      this._warned.add(message);
    }
    this._emit('warn', { message });
  }

  _emit(name, detail) {
    this.dispatchEvent(new CustomEvent(name, { detail }));
  }

  _outputLatencySec() {
    return Math.max(0, (this._st.latencyMs || 0) / 1000);
  }

  /**
   * An `audio` request whose reply carries a state snapshot. The snapshot is applied only when no `state` event
   * arrived after the request went out: the core emits a `state` event for every change, and an event delivered in
   * the same batch/read as the reply (`[re:2 {state:'suspended'}]` then `{ev:'state', state:'running'}`) is
   * dispatched before this continuation runs, so applying the older snapshot then would undo it (T09 review: ctx
   * stuck at 'suspended' with the device running, seen against rig-devhost under Node's WebSocket).
   */
  async _audioReq(args) {
    const seq = this._stSeq;
    const r = await this._req('audio', args);
    if (this._stSeq === seq) this._applyState(r);
    this._takeAudioCfg(r); // the granted buffer is the answer to this request, whatever events came first
    return r;
  }

  /**
   * 2.0 Sound (D1, D2, D4): polyphony / bufferFrames / voiceLimit / voiceLimitEffective from a reply or a `state`
   * event. Fields the message lacks keep their last value; a change is emitted as `audioconfig` (Settings shows the
   * granted buffer and the Auto voice limit through the controller).
   */
  _takeAudioCfg(s) {
    if (!s || typeof s !== 'object') return;
    const c = this._audioCfg;
    const next = { ...c };
    if (Number.isFinite(s.polyphony) && s.polyphony > 0) next.polyphony = s.polyphony;
    if (Number.isFinite(s.bufferFrames) && s.bufferFrames > 0) next.bufferFrames = s.bufferFrames;
    if (Number.isFinite(s.sampleRate) && s.sampleRate > 0) next.sampleRate = s.sampleRate;
    if (s.voiceLimit === 0 || s.voiceLimit === 'off') next.voiceLimit = 'off';
    else if (s.voiceLimit === 'auto' || (Number.isFinite(s.voiceLimit) && s.voiceLimit > 0)) {
      next.voiceLimit = s.voiceLimit;
    }
    if (Number.isFinite(s.voiceLimitEffective) && s.voiceLimitEffective >= 0) {
      next.voiceLimitEffective = s.voiceLimitEffective;
    } else if (next.voiceLimit !== c.voiceLimit) {
      // a new mode without the core's number: a fixed limit is its own number, Auto's is unknown until reported
      next.voiceLimitEffective = next.voiceLimit === 'off' ? 0 : next.voiceLimit === 'auto' ? null : next.voiceLimit;
    }
    next.bufferRequested = this._bufferFrames;
    if (Object.keys(next).every((k) => next[k] === c[k])) return;
    this._audioCfg = next;
    this._emit('audioconfig', { ...next });
  }

  /** A `config` request for one 2.0 Sound field; resolves with the audio settings after the reply (never rejects). */
  async _configReq(args, assumed) {
    try {
      await this._ready();
      const r = await this._req('config', args);
      // a core that answers with an empty reply took the value as sent (contract: the reply echoes what it knows)
      this._takeAudioCfg({ ...assumed, ...(r && typeof r === 'object' ? r : {}) });
    } catch (err) {
      this._warn(`engine.config ${Object.keys(args).join(',')} failed: ${err && err.message}`);
    }
    return { ...this._audioCfg };
  }

  _applyState(s) {
    if (!s || typeof s !== 'object') return false;
    let changed = false;
    for (const k of ['state', 'sleep', 'latencyMs', 'sampleRate', 'deviceId', 'channels']) {
      if (s[k] !== undefined && s[k] !== this._st[k]) {
        this._st[k] = s[k];
        if (k !== 'sleep') changed = true; // sleep has its own event
      }
    }
    return changed;
  }

  async _ready() {
    await this._hello;
    if (this._unavailable) throw this._unavailable;
  }

  _resumeAudio() {
    if (this._st.sleep !== 'awake') return this.wake().then(() => undefined);
    return this.start().then(() => undefined);
  }

  // ----------------------------------------------------------------------------------------------- native -> JS
  _onEvent(m) {
    switch (m.ev) {
      case 'state': return this._onState(m);
      case 'tick': return this._onTick(m);
      case 'notes': {
        this._emit('notes', { held: new Set(m.held || []) });
        if ('chord' in m) this._emit('chord', { chord: m.chord || null });
        return undefined;
      }
      case 'wheel': {
        const d = { source: m.source, value: m.value };
        if (m.hardware !== undefined) d.hardware = m.hardware;
        if (m.pickup !== undefined) d.pickup = m.pickup;
        return this._emit('wheel', d);
      }
      case 'load': return this._onLoad(m);
      case 'click': {
        const { v, ev, ...state } = m;
        this._click = state;
        return this._emit('click', state);
      }
      case 'warn':
        // NEXTSONG (D91): no room for a sample just now: D83 asks for it again, and Edit says so if it lasts. A toast with a
        // file's name in the middle of a song helps nobody
        if (m.code === 'memory') return void console.info(`[engine] ${m.message}`);
        return this._warn(String(m.message ?? ''));
      case 'midi': return this._emit('midi', m);
      case 'rec': return this._emit('rec', m);
      case 'sound': return this._emit('sound', m); // SOUNDS (D71)
      case 'ext': return this._emit('ext', m); // AUHOST (D90)
      default: return undefined; // unknown events are ignored (contract 6.2)
    }
  }

  _onState(m) {
    this._stSeq += 1;
    const prevSleep = this._st.sleep;
    const changed = this._applyState(m);
    this._takeAudioCfg(m); // D2: the granted buffer after a restart / device change
    if (m.restarted) {
      this._epoch += 1; // an in-flight prepare token is dead (contract 1.1 restart)
      this._tokens.clear();
    }
    if (changed || m.restarted) {
      const d = { state: this._st.state, latencyMs: this._st.latencyMs };
      if (m.restarted) d.restarted = true;
      this._emit('statechange', d);
      this._ctx.dispatchEvent(new Event('statechange'));
    }
    if (this._st.sleep !== prevSleep || m.wakeMs !== undefined) {
      const s = this._st.sleep;
      if (s === 'sleeping' || s === 'asleep' || s === 'awake') {
        const d = { state: s };
        if (m.wakeMs !== undefined) d.wakeMs = m.wakeMs;
        if (m.queued !== undefined) d.queued = m.queued;
        this._emit('sleep', d);
      }
    }
    return undefined;
  }

  _onTick(m) {
    this._clock.tick(m.t);
    this._tick = m;
    const now = this._now();
    if (Array.isArray(m.out)) {
      for (let ch = 0; ch < 2; ch++) {
        const v = Number(m.out[ch]) || 0;
        const p = this._peaks[ch];
        p.pending = Math.max(p.pending, v);
        p.last = v;
        p.perf = now;
        p.unread = true;
      }
    }
    if (Array.isArray(m.slots)) this._slots = m.slots;
    if (typeof m.rta === 'string') {
      this._rta.b64 = m.rta;
      this._rta.bytes = null;
    }
    if (Array.isArray(m.blockers)) this._blockers = m.blockers;
    if (m.pedal !== undefined) this._pedal = this._reconcile('pedal', !!m.pedal);
    if (m.held !== undefined) this._held = m.held;
    if (m.runtime) {
      const r = { ...DEFAULT_RUNTIME, ...m.runtime };
      const wheel = { ...DEFAULT_RUNTIME.wheel, ...(r.wheel || {}) };
      for (const k of ['mod', 'expr', 'vol']) wheel[k] = this._reconcile(`wheel.${k}`, Number(wheel[k]));
      r.wheel = wheel;
      for (const k of ['modOwner', 'swelling', 'faded']) r[k] = this._reconcile(k, k === 'modOwner' ? r[k] : !!r[k]);
      this._runtime = r;
    }
    if (m.stats) this._stats = m.stats;
    if (Number.isFinite(m.hostLatency)) this._st.latencyMs = m.hostLatency * 1000;
    // METER: after the tick is applied, so a listener reads this tick's meters. Ticks reach the page by
    // evaluateJavaScript, which a hidden window does not throttle (its page timers are throttled)
    if (this._tickCbs && this._tickCbs.size) {
      // each entry catches its own throw (_addTickListener); one removed meanwhile is skipped
      for (const cb of this._tickCbs) cb();
    }
  }

  /**
   * METER: call `cb()` after each core `tick` is applied (remote-host paces the full remote's meter feed by it while
   * the Mac window is hidden). Not an event: no allocation per tick, and nothing runs with no listener. A listener
   * that throws is logged once (meter-skeptic N3: not 30 times a second) and the others still run.
   * @param {() => void} cb
   * @returns {() => void} unsubscribe
   */
  _addTickListener(cb) {
    if (typeof cb !== 'function') throw new TypeError('_addTickListener: cb must be a function');
    if (!this._tickCbs) this._tickCbs = new Set();
    const set = this._tickCbs;
    let warned = false;
    const entry = () => {
      try {
        cb();
      } catch (err) {
        if (!warned) console.warn('[bridge] tick listener failed', err);
        warned = true;
      }
    };
    set.add(entry);
    return () => set.delete(entry);
  }

  /** UIC: a local perform change, mirrored at once until a tick confirms it or OPTIMISTIC_MS pass. */
  _optimistic(key, value) {
    this._local.set(key, { value, until: this._now() + OPTIMISTIC_MS });
  }

  /** UIC: the value to keep for `key` given a tick's: the local one while it is fresh and unconfirmed. */
  _reconcile(key, fromTick) {
    const l = this._local.get(key);
    if (!l) return fromTick;
    const same = typeof l.value === 'number' ? Math.abs(l.value - fromTick) < 1e-3 : l.value === fromTick;
    if (same || this._now() >= l.until) {
      this._local.delete(key);
      return fromTick;
    }
    return l.value;
  }

  /** UIC: set runtime fields locally (wheelValues / getRuntimeState answer them before the next tick). */
  _runtimeNow(fields, wheel) {
    const r = { ...this._runtime, wheel: { ...this._runtime.wheel, ...(wheel || {}) }, ...(fields || {}) };
    for (const [k, v] of Object.entries(fields || {})) this._optimistic(k, v);
    for (const [k, v] of Object.entries(wheel || {})) this._optimistic(`wheel.${k}`, v);
    this._runtime = r;
  }

  _onLoad(m) {
    switch (m.phase) {
      case 'slot': return this._emit('loading', { slot: m.slot, progress: m.progress, token: m.token });
      case 'start': return this._emit('ready', { phase: 'start' });
      case 'preload':
        return this._emit('ready', {
          phase: 'preload', decodedMB: m.decodedMB, pinnedMB: m.pinnedMB, deferred: m.deferred,
        });
      case 'instruments':
        return this._refreshInstruments(false, true).then(null,
          (err) => this._warn(`engine.listInstruments failed: ${err && err.message}`));
      case 'samples': {
        // O-AW-4: the core sends this itself now (after a preload's / prepare's decodes, after a pin re-warm). A
        // `get sampleStatus` round in flight for one of these ids may hold an OLDER snapshot that is applied after
        // this event (its reply is handled in a microtask, after the rest of its batch), so those ids ride one more
        // round: the last word is always the newest answer.
        const again = [];
        for (const [id, ok] of Object.entries(m.loaded || {})) {
          this._markSamples(id, !!ok, false);
          this._markFirst(id, !!ok || !!(m.first && m.first[id]));
          if (this._ssAsking.has(id)) again.push(id);
        }
        if (again.length) this._refreshSampleStatus(again);
        return undefined;
      }
      default: return undefined;
    }
  }

  _sampleUrl(id) {
    return `native-sample:${id}`;
  }

  /** One sampler's decoded state in the cache facade (a `samples` event or a `get sampleStatus` answer). */
  _markSamples(id, ok, failed) {
    const url = this._sampleUrl(id);
    if (ok) {
      this._loaded.set(url, true);
      this._cacheFacade.entries.set(url, true);
    } else {
      this._loaded.delete(url);
      this._cacheFacade.entries.delete(url);
    }
    if (failed) this._failed.add(url);
    else if (ok) this._failed.delete(url);
  }

  _markFirst(id, ok) {
    if (ok) this._first.add(id);
    else this._first.delete(id);
  }

  /** The distinct sampler instrument ids of `patches`. */
  _samplerIdsOf(patches) {
    const ids = new Set();
    for (const p of patches || []) {
      for (const s of (p && p.slots) || []) {
        const inst = s && s.instrument;
        if (inst && inst.type === 'sampler' && typeof inst.id === 'string') ids.add(inst.id);
      }
    }
    return [...ids];
  }

  /**
   * O-AW-4 (review S-cue-go S3): fill the cache facade from `get sampleStatus` for these sampler ids, so
   * `cache.has` (controller songReady, main.js "Loading n of N") is right on a core that sends no `samples` event.
   * Coalesced: one request in flight, later ids join the next one. Never rejects (a failure is a warn).
   * @param {string[]} ids
   * @returns {Promise<void>} settles once a round that asked for every id in `ids` has been answered
   */
  _refreshSampleStatus(ids) {
    if (!ids.length) return Promise.resolve();
    for (const id of ids) this._ssWant.add(id);
    if (!this._ssNext) {
      const after = this._ssBusy || Promise.resolve();
      this._ssNext = after.then(() => {
        this._ssNext = null;
        const list = [...this._ssWant];
        this._ssWant.clear();
        const run = this._sampleStatusRound(list);
        this._ssBusy = run;
        return run.then(() => {
          if (this._ssBusy === run) this._ssBusy = null;
        });
      });
    }
    return this._ssNext;
  }

  /** One `get sampleStatus` for `list`: a one-slot patch per sampler, so the answer is per instrument. */
  _sampleStatusRound(list) {
    if (!list.length) return Promise.resolve();
    const patches = list.map((id) => ({ slots: [{ instrument: { type: 'sampler', id } }] }));
    // O-AW-4: until this round's answer is applied, a `samples` event for one of these ids re-asks it (`_onLoad`)
    for (const id of list) this._ssAsking.set(id, (this._ssAsking.get(id) || 0) + 1);
    const answered = () => {
      for (const id of list) {
        const n = (this._ssAsking.get(id) || 1) - 1;
        if (n > 0) this._ssAsking.set(id, n);
        else this._ssAsking.delete(id);
      }
    };
    return this._req('get', { what: 'sampleStatus', patches }).then(
      (r) => {
        answered();
        const loaded = r && Array.isArray(r.loaded) ? r.loaded : null;
        const failed = r && Array.isArray(r.failed) ? r.failed : [];
        if (!loaded || loaded.length !== list.length) {
          this._warn('engine sampleStatus: the reply does not match the request');
          return;
        }
        const first = Array.isArray(r.first) ? r.first : [];
        list.forEach((id, i) => {
          this._markSamples(id, loaded[i] === true, failed[i] === true);
          this._markFirst(id, loaded[i] === true || first[i] === true);
        });
      },
      (err) => {
        answered();
        this._warn(`engine sampleStatus failed: ${err && err.message}`);
      },
    );
  }

  async _refreshInstruments(reload = false, tell = false) {
    const list = await this._req('get', reload ? { what: 'instruments', reload: true } : { what: 'instruments' });
    const was = JSON.stringify(this._instrumentsAll);
    this._setInstruments(Array.isArray(list) ? list : []);
    // the core says nothing when the list is complete (the start, a Rescan): whoever used the old one hears it here
    if (tell || JSON.stringify(this._instrumentsAll) !== was) this._emit('instruments', { count: this._instruments.length });
    return this._instruments;
  }

  _setInstruments(all) {
    this._instrumentsAll = all;
    this._instruments = all.filter((e) => !e.hidden);
    this._samplers.clear();
    for (const e of all) {
      if (!e.ref || e.ref.type !== 'sampler') continue;
      const midi = Array.isArray(e.range) ? e.range[0] : 0;
      this._samplers.set(e.ref.id, { id: e.ref.id, layers: [{ samples: [{ url: this._sampleUrl(e.ref.id), midi }] }] });
    }
  }

  // ----------------------------------------------------------------------------------------------- lifecycle
  get latency() {
    return this._latency;
  }

  set latency(v) {
    this._latency = v;
  }

  get latencyMs() {
    return this._st.latencyMs;
  }

  get ctx() {
    return this._ctx;
  }

  get sleepState() {
    return this._st.sleep;
  }

  start() {
    if (!this._startP) {
      this._clock.startRequested();
      this._startP = this._doStart();
      this._startP.catch(() => {
        this._startP = null; // a failed start can be retried
      });
    }
    return this._startP;
  }

  async _doStart() {
    await this._ready();
    await this._audioReq({ action: 'start', latency: this._latency, ...this._bufferArg() });
    this._started = true;
    await this._refreshInstruments();
    return this;
  }

  async restart({ latency, sinkId } = {}) {
    await this._ready();
    if (latency !== undefined) this._latency = latency;
    this._epoch += 1;
    this._tokens.clear();
    const args = { action: 'restart', latency: this._latency, ...this._bufferArg() };
    if (typeof sinkId === 'string') args.deviceId = sinkId;
    this._clock.startRequested();
    await this._audioReq(args);
    this._started = true;
    return this;
  }

  async setSinkId(id) {
    await this._ready();
    await this._audioReq({ action: 'output', deviceId: id === 'default' ? '' : String(id ?? '') });
    return true;
  }

  async sleep({ ramp = 0.15 } = {}) {
    if (!this._started || this._st.sleep !== 'awake') return false;
    const r = await this._req('audio', { action: 'sleep', ramp });
    return !!(r && r.done);
  }

  async wake({ ramp } = {}) {
    if (!this._started) return false;
    const r = await this._req('audio', { action: 'wake', ...(Number.isFinite(ramp) ? { ramp } : {}) });
    return !!(r && r.done);
  }

  sleepBlockers() {
    return Array.from(this._blockers);
  }

  setLowResource(on) {
    const v = !!on;
    this._lowResource = v;
    this._send('config', { lowResource: v });
    if (v) this._slots = [null, null, null, null];
    return v;
  }

  /** `audio` start/restart: the requested buffer (D2), only once something asked for one (contract: 0 = host's). */
  _bufferArg() {
    return this._bufferFrames ? { bufferFrames: this._bufferFrames } : {};
  }

  /**
   * 2.0 (native DECISIONS D1): voices per sound, 32 | 64 | 128. Sends `config {polyphony}`.
   * @param {number} n
   * @returns {Promise<object>} the audio settings native reported (see `audioconfig`); never rejects
   */
  setPolyphony(n) {
    const v = Number(n);
    if (![32, 64, 128].includes(v)) {
      this._warn(`engine.setPolyphony: ${n} is not 32, 64 or 128`);
      return Promise.resolve({ ...this._audioCfg });
    }
    return this._configReq({ polyphony: v }, { polyphony: v });
  }

  /**
   * 2.0 (D4): total live voices across all sounds: 'auto' | 128 | 256 | 512 | 'off' (also 0). Sends
   * `config {voiceLimit}` with 'off' as 0; the reply's voiceLimitEffective is the number Auto chose (0 = off).
   * @param {'auto'|'off'|number} v
   * @returns {Promise<object>} the audio settings native reported; never rejects
   */
  setVoiceLimit(v) {
    const n = Number(v);
    const wire = v === 'off' || v === 0 ? 0 : v === 'auto' ? 'auto' : [128, 256, 512].includes(n) ? n : null;
    if (wire === null) {
      this._warn(`engine.setVoiceLimit: ${v} is not auto, 128, 256, 512 or off`);
      return Promise.resolve({ ...this._audioCfg });
    }
    return this._configReq({ voiceLimit: wire }, { voiceLimit: wire });
  }

  /**
   * 2.0 (D2): the audio buffer to ask the device for, 64 | 128 | 256 | 512 frames. It travels as `audio {bufferFrames}`
   * on the next start/restart; with {restart:true} (the default) a running engine restarts now. The controller passes
   * {restart:false} and restarts through restartAudio(), which re-applies the song afterwards.
   * @param {number} n
   * @param {{restart?:boolean}} [opts]
   * @returns {Promise<object>} the audio settings after the restart (bufferFrames = what the device granted)
   */
  async setBufferFrames(n, { restart = true } = {}) {
    const v = Number(n);
    if (![64, 128, 256, 512].includes(v)) {
      this._warn(`engine.setBufferFrames: ${n} is not 64, 128, 256 or 512`);
      return { ...this._audioCfg };
    }
    this._bufferFrames = v;
    this._takeAudioCfg({}); // bufferRequested
    if (restart && this._started) await this.restart();
    return { ...this._audioCfg };
  }

  // ----------------------------------------------------------------------------------------------- songs, memory
  /**
   * @param {object} patch
   * @param {{first?:boolean, carry?:boolean, padFade?:number, pads?:number[]}} [o] NEXTSONG (D91), only to a core with
   *   'firstNotes': answered once the first notes are decoded; held notes and the room keep the old song's sound; the
   *   pads (places of the song that plays) take padFade seconds once let go
   */
  async prepare(patch, o = {}) {
    await this.start();
    const epoch = this._epoch;
    const r = await this._req('prepare', { patch, ...(this.firstNotes ? o : {}) });
    const token = r && r.token;
    if (!Number.isInteger(token)) throw new BridgeError('internal', 'prepare reply without a token', { op: 'prepare' });
    for (const [t, e] of this._tokens) if (t < token) e.superseded = true;
    this._tokens.set(token, { patch, epoch, committed: false, superseded: epoch !== this._epoch });
    this._latestToken = Math.max(this._latestToken, token);
    // O-AW-4: a prepare is answered once its samples are decoded; ask only for samplers not known decoded yet, and
    // don't hold the token back for it (the switch is the hot path)
    this._refreshSampleStatus(this._samplerIdsOf([patch]).filter((id) => !this._loaded.has(this._sampleUrl(id))));
    return token;
  }

  /** Synchronous like the JS engine: the shim knows the latest token and whether it was committed (6.6). */
  commit(token, { when } = {}) {
    const e = this._tokens.get(token);
    const ok = !!e && !e.committed && !e.superseded && e.epoch === this._epoch && token === this._latestToken;
    if (!ok) return false;
    e.committed = true;
    this._applyPatchMirror(e.patch);
    this._paramsDrop(''); // CORE2B: every slot / fx value now comes from the committed patch
    for (const t of this._tokens.keys()) if (t <= token) this._tokens.delete(t);
    this._tokens.set(token, e);
    this._req('commit', { token, ...this._whenArg(when) }).then(
      (r) => {
        if (!r || r.committed === false) this._warn('engine.commit failed: native did not accept the token');
      },
      (err) => this._warn(`engine.commit failed: ${err && err.message}`),
    );
    return true;
  }

  /** NEXTSONG (D91): `parts` = 'all' | 'first' per patch; `now` = a switch waits for it. */
  async preload(patches, { pin = 'auto', parts, now } = {}) {
    await this.start();
    await this._req('cache', { action: 'preload', patches: patches || [], pin,
      ...(parts && this.firstNotes ? { parts } : {}), ...(now && this.firstNotes ? { now: true } : {}) });
    // O-AW-4: resolve once the facade knows what this preload decoded (a deferred or evicted sampler reads false)
    await this._refreshSampleStatus(this._samplerIdsOf(patches));
    return true;
  }

  async estimatePreloadMB(patches, { parts } = {}) {
    await this.start();
    const r = await this._req('cache', { action: 'estimate', patches: patches || [],
      ...(parts && this.firstNotes ? { parts } : {}) });
    return r;
  }

  retainReverb(patches) {
    if (!this._started) return false;
    this._send('cache', { action: 'retainReverb', patches: patches || [] });
    return true;
  }

  async reloadManifests() {
    await this.start();
    const r = await this._refreshInstruments(true);
    // S re-check R1: a rescan drops the core's buffers of every user sample path (CacheServiceImpl::reloadManifests,
    // cache_.invalidate), so a `true` the shim holds may be stale now: ask again for every sampler it knows about
    const pre = this._sampleUrl('');
    const known = new Set([...this._loaded.keys(), ...this._failed].map((u) => String(u).slice(pre.length)));
    await this._refreshSampleStatus([...known]);
    return r;
  }

  listInstruments() {
    return this._instruments;
  }

  get cache() {
    return this._cacheFacade;
  }

  get registry() {
    return this._registryFacade;
  }

  _debugStats() {
    return { ...ZERO_STATS, ...this._stats, lowResource: this._lowResource };
  }

  // ----------------------------------------------------------------------------------------------- parameters
  setParam(path, value, { when, glide = 0 } = {}) {
    if (!this._validPath(path)) {
      this._warn(`Unknown parameter "${path}"`);
      return false;
    }
    const m = /^slots\.(\d+)\./.exec(path);
    if (m && this._patch && !this._patch.slots[Number(m[1])]) return false; // empty slot: nothing to set
    this._mirrorSet(path, value);
    this._paramLocal(path, value);
    const v = value === undefined ? null : value;
    const g = Number.isFinite(glide) && glide > 0 ? glide : 0;
    if (Number.isFinite(when)) {
      this._flushSets();
      this._link.send('set', { path, value: v, ...(g ? { glide: g } : {}), when });
      return true;
    }
    this._pendingSets.push(g ? [path, v, g] : [path, v]);
    if (!this._setScheduled) {
      this._setScheduled = true;
      queueMicrotask(() => this._flushSets());
    }
    return true;
  }

  /**
   * CORE2B (PARITY "UI parity" row 1): the value the engine holds for `path`, synchronously like audio.js getParam
   * (contracted since minor 5; native answers `get {what:'param', path}`). Answered from the mirror, in this order:
   * the core's last answer for the path (unless a later setParam or commit overtook it), else this shim's clamped
   * setParam value since the last commit, else the committed patch (`patchParam`). Every read that is not a core
   * answer sends one `get param` (FIFO behind the pending sets), so the next read returns the core's value.
   * @param {string} path
   * @returns {*} PARAMS value space; undefined for an invalid path, an empty slot or an unset optional row
   */
  getParam(path) {
    if (!this._validPath(path)) return undefined;
    const e = this._params.get(path);
    if (!e || !e.confirmed) this._askParam(path);
    return e ? e.value : patchParam(this._patch, path, this._instrumentsAll);
  }

  /** CORE2B: setParam's value as the core will hold it (PARAMS clamp; instrument params as sent), unconfirmed. */
  _paramLocal(path, value) {
    let v = value;
    if (!describe(path)?.dynamic) {
      try {
        v = clampParam(path, value);
      } catch {
        v = value;
      }
    }
    this._paramGen.set(path, (this._paramGen.get(path) || 0) + 1);
    this._params.set(path, { value: v, confirmed: false });
  }

  /** CORE2B: forget mirrored values under `prefix` ('' = all) so getParam asks the core again. */
  _paramsDrop(prefix) {
    if (!prefix) {
      this._paramEpoch++;
      this._params.clear();
      return;
    }
    for (const k of [...this._params.keys()]) {
      if (k.startsWith(prefix)) {
        this._params.delete(k);
        this._paramGen.set(k, (this._paramGen.get(k) || 0) + 1);
      }
    }
  }

  /** CORE2B: one `get param` for `path`; its answer is kept unless a setParam / commit came after the request. */
  _askParam(path) {
    if (!this._started || this._unavailable) return;
    if (this._info && Number(this._info.minor) < 5) return; // a core before CORE2B has no `get param`: mirror only
    const gen = this._paramGen.get(path) || 0;
    const epoch = this._paramEpoch;
    const tag = `${epoch}:${gen}`;
    if (this._paramAsk.get(path) === tag) return; // this write's answer is on its way (an older one is not enough)
    this._paramAsk.set(path, tag);
    const done = () => {
      if (this._paramAsk.get(path) === tag) this._paramAsk.delete(path);
    };
    this._req('get', { what: 'param', path }).then(
      (r) => {
        done();
        if (!r || r.path !== path || epoch !== this._paramEpoch || gen !== (this._paramGen.get(path) || 0)) return;
        this._params.set(path, { value: r.value, confirmed: true });
      },
      (err) => {
        done();
        // CORE2B N2 (E2): a path the core refuses as unknown stays refused until a write or commit for it, so the
        // refusal is mirrored as a confirmed undefined (the core's own answer) instead of re-sent on every read
        if (err && err.code === 'unknown-param' && epoch === this._paramEpoch
          && gen === (this._paramGen.get(path) || 0)) {
          this._params.set(path, { value: undefined, confirmed: true });
        }
        // an older core (minor < 5) refuses `what: 'param'`: keep the mirror, say so once
        this._warn(`engine.getParam failed: ${err && err.message}`);
      },
    );
  }

  setTranspose(semis) {
    this._transpose = clamp(Math.round(Number(semis) || 0), -48, 48);
    this._send('song', { transpose: this._transpose });
  }

  setRouting(r, { when } = {}) {
    this._send('song', { routing: r || {}, ...this._whenArg(when) });
  }

  setTempo(bpm) {
    const t = Number(bpm);
    this._tempo = t > 0 ? t : null;
    this._send('song', { tempo: this._tempo });
  }

  setTimeSig(sig, { newBar } = {}) {
    this._send('song', { timeSig: String(sig), ...(newBar !== undefined ? { newBar: !!newBar } : {}) });
  }

  setKeyContext(pc, minor) {
    this._send('song', { key: { pc: mod12(pc), minor: !!minor } });
  }

  setMono(on) {
    this._send('config', { mono: !!on });
  }

  /**
   * settings.dynamicRange (T12 O1; audio.js setDynamicRange): how far the sampled instruments spread soft from loud,
   * 1..6 (TOUCH D43; 1 = the built-in spans). Validated like the web engine (validDynRange; a non-number = 1) and
   * sent as `config {dynamicRange}`; native clamps the same way and keeps it for samplers built later.
   * @param {number} range
   * @returns {number} the range in use
   */
  setDynamicRange(range) {
    const v = validDynRange(range) ?? 1;
    this._dynRange = v;
    this._send('config', { dynamicRange: v });
    return v;
  }

  /**
   * 2.0 (native DECISIONS D5): settings.droneFreeze. true (default) = the drone plays a frozen loop while low-resource
   * mode is on (1.x); false = always the live drone. Sends `config {droneFreeze}`; the web engine has no counterpart
   * (it always freezes in low-resource mode), so the controller calls this only when the engine has it.
   * @param {boolean} on
   * @returns {boolean} the new state
   */
  setDroneFreeze(on) {
    const v = on !== false;
    this._droneFreeze = v;
    this._send('config', { droneFreeze: v });
    return v;
  }

  eqAudition(slot, mode = 'on', { when } = {}) {
    const i = Number(slot);
    if (!Number.isInteger(i) || i < 0 || i >= this._slotLimit()) return false;
    const eqAudition = { slot: i, mode: mode === 'bypass' ? 'bypass' : 'on' };
    this._send('config', { eqAudition, ...this._whenArg(when) });
    return true;
  }

  getEqResponse(slot, freqs, { perBand = false } = {}) {
    const cfg = this._patch && this._patch.slots[slot];
    if (!cfg || !freqs) return null;
    const fs = this._st.sampleRate;
    const nyq = fs / 2;
    const f = Array.from(freqs, (x) => Math.min(x, nyq));
    const eq = cfg.eq || {};
    const total = Float32Array.from(eqResponseDb(eq, f, fs));
    if (!perBand) return total;
    const model = readEq(eq);
    const bands = {};
    const curve = (spec) => Float32Array.from(f, (hz) => (spec ? magDb(rbjCoeffs(spec, fs), hz, fs) : 0));
    for (const s of cutFilters(model)) bands[s.cut === 'low' ? 'lc' : 'hc'] = curve(s);
    for (const b of model.bands) bands[`b${b.k}`] = curve(bandFilter(b));
    return { total, bands };
  }

  getSlotPlayRange(slot) {
    const cfg = this._patch && this._patch.slots[slot];
    if (!cfg) return null;
    const octave = Number(cfg.octave) || 0;
    const trans = Number(cfg.transpose) || 0;
    const physLow = Number.isFinite(cfg.lowNote) ? cfg.lowNote : 0;
    const physHigh = Number.isFinite(cfg.highNote) ? cfg.highNote : 127;
    const shift = this._transpose + 12 * octave + trans;
    const lo = Math.max(0, physLow + shift);
    const hi = Math.min(127, physHigh + shift);
    let range = null;
    if (cfg.instrument && cfg.instrument.type === 'sampler') {
      const e = this._instrumentsAll.find((x) => x.ref && x.ref.type === 'sampler' && x.ref.id === cfg.instrument.id);
      if (e && Array.isArray(e.range)) range = [e.range[0], e.range[1]];
    }
    const out = { lowNote: null, highNote: null, sampledLow: null, sampledHigh: null, transpose: shift };
    Object.assign(out, { physLow, physHigh, instrumentRange: range });
    if (lo > hi) return out;
    out.lowNote = lo;
    out.highNote = hi;
    const sl = range ? Math.max(lo, range[0]) : lo;
    const sh = range ? Math.min(hi, range[1]) : hi;
    if (sl <= sh) {
      out.sampledLow = sl;
      out.sampledHigh = sh;
    }
    return out;
  }

  _applyPatchMirror(patch) {
    const p = JSON.parse(JSON.stringify(patch || {}));
    // T00c (D3): a song may carry up to NATIVE_SLOT_COUNT slots; the mirror keeps at least the web engine's 4
    const n = Math.min(NATIVE_SLOT_COUNT, Math.max(SLOT_COUNT, Array.isArray(p.slots) ? p.slots.length : 0));
    p.slots = Array.from({ length: n }, (_, i) => (p.slots && p.slots[i]) || null);
    this._patch = p;
  }

  /** Slot indices of the committed song: max(4, its slot entries) <= NATIVE_SLOT_COUNT (T00c, D3); 4 before one. */
  _slotLimit() {
    return this._patch ? this._patch.slots.length : SLOT_COUNT;
  }

  /**
   * The web PARAMS grammar (slots.0..3), plus slots.4..15 of the committed song (T00c, D3: the native core takes
   * 16 slots; the UI wave moves the grammar itself).
   * @param {string} path
   * @returns {boolean}
   */
  _validPath(path) {
    if (isValidPath(path)) return true;
    const m = /^slots\.(\d+)\.(.+)$/.exec(path);
    if (!m || String(Number(m[1])) !== m[1]) return false;
    const i = Number(m[1]);
    return i >= SLOT_COUNT && i < NATIVE_SLOT_COUNT && !!(this._patch && this._patch.slots[i]) &&
      isValidPath(`slots.0.${m[2]}`);
  }

  _mirrorSet(path, value) {
    if (!this._patch) return;
    const segs = path.split('.');
    let o;
    let rest;
    if (segs[0] === 'slots') {
      o = this._patch.slots[Number(segs[1])];
      rest = segs.slice(2);
    } else if (segs[0] === 'fx') {
      this._patch.fx = this._patch.fx || {};
      o = this._patch.fx[segs[1]] = this._patch.fx[segs[1]] || {};
      rest = segs.slice(2);
    } else if (segs[0] === 'master') {
      this._patch.fx = this._patch.fx || {};
      o = this._patch.fx.master = this._patch.fx.master || {};
      rest = segs.slice(1);
    } else return; // drone.*: not mirrored here
    if (!o) return;
    for (let i = 0; i < rest.length - 1; i++) {
      if (!o[rest[i]] || typeof o[rest[i]] !== 'object') o[rest[i]] = {};
      o = o[rest[i]];
    }
    o[rest[rest.length - 1]] = value;
  }

  // ----------------------------------------------------------------------------------------------- perform input
  noteOn(note, vel = 100, { when, touch, from, fade, spot } = {}) {
    if (!this._started) return false;
    if (!(Number(vel) > 0)) return this.noteOff(note, { when, from });
    if (this._runtime.faded && !Number.isFinite(when)) this._runtimeNow({ faded: false }); // audio.js: a note un-fades
    this._send('play', {
      e: 'on', n: clampMidi(note), vel: clamp(Math.round(Number(vel)), 1, 127),
      ...(touch ? { touch } : {}), ...this._whenArg(when), ...this._fromArg(from),
      ...(Number.isFinite(fade) && this.noteFades ? { fade: clamp(fade, 0, 8) } : {}), // ATTACK (D72)
      ...(Number.isInteger(spot) && this.surroundAvailable ? { spot } : {}), // SURROUND (D75): a plugin's note
    });
    return true;
  }

  noteOff(note, { when, from } = {}) {
    if (!this._started) return false;
    this._send('play', { e: 'off', n: clampMidi(note), ...this._whenArg(when), ...this._fromArg(from) });
    return true;
  }

  /**
   * ALIVE (D99): the pedal's place, 0 (up) to 1 (down). It holds nothing and lets go of nothing (`sustain` does): a
   * piano made for half pedalling damps by it. Only to a core with `pedalDepths`.
   * @param {number} value
   * @returns {boolean}
   */
  pedalDepth(value) {
    if (!this._started || !this.pedalDepths) return false;
    this._send('play', { e: 'pedal', value });
    return true;
  }
  /** @returns {boolean} the core takes the pedal's place: hello capability 'pedalDepth' (minor 14) */
  get pedalDepths() {
    return !!(this._info && Array.isArray(this._info.caps) && this._info.caps.includes('pedalDepth'));
  }

  sustain(down, { when, from } = {}) {
    if (!this._started) return false;
    const f = this._fromArg(from);
    if (!Number.isFinite(when)) {
      // UIC: answered at once like audio.js (`pedal`), confirmed by the next tick. KBD (D42): with a source this is
      // one input's pedal, and the sustain is the OR of the inputs' pedals (as the core keeps it)
      if (f.from) {
        if (down) this._pedalBy.add(f.from.port);
        else this._pedalBy.delete(f.from.port);
        this._pedal = this._pedalBy.size > 0;
      } else this._pedal = !!down;
      this._optimistic('pedal', this._pedal);
    }
    this._send('play', { e: 'pedal', down: !!down, ...this._whenArg(when), ...f });
    return true;
  }

  /**
   * KBD (D42): true once the core said it takes a note's / pedal's source (`play {from}`) and the layer filters
   * (`song {inputs}`): hello capability 'noteSource' (minor 6). The controller then sends every source's notes and
   * pedal with their source, and the Edit view shows the layers' Keyboard / Channel pickers.
   * @returns {boolean}
   */
  get noteSources() {
    return !!(this._info && Array.isArray(this._info.caps) && this._info.caps.includes('noteSource'));
  }

  /**
   * PLAYNOTES (D67): true once the core said it aims a source's notes at one place (`play {from: {slot}}`): hello
   * capability 'noteSlot' (minor 8). The controller then plays a plugin's play.notes `place`.
   * @returns {boolean}
   */
  get noteSlots() {
    return !!(this._info && Array.isArray(this._info.caps) && this._info.caps.includes('noteSlot'));
  }

  /**
   * NEXTSONG (D91): true once the core said it plays a song from its first notes on and can load only those ahead: hello
   * capability 'firstNotes' (minor 13; `prepare {first, carry, padFade, pads}`, `cache {parts, now}`).
   * @returns {boolean}
   */
  get firstNotes() {
    return !!(this._info && Array.isArray(this._info.caps) && this._info.caps.includes('firstNotes'));
  }

  /**
   * NEXTSONG (D91): could a switch to this patch play at once?
   * @param {object} patch
   * @returns {boolean} true when the first notes of every sampler in it are decoded (or it has none)
   */
  firstNotesReady(patch) {
    return this._samplerIdsOf([patch]).every((id) => !this._samplers.has(id) || this._first.has(id));
  }

  /**
   * ATTACK (D72): true once the core said it takes a note's own fade-in (`play {fade}`) and plays slots.<i>.attack:
   * hello capability 'noteFade' (minor 10).
   * @returns {boolean}
   */
  get noteFades() {
    return !!(this._info && Array.isArray(this._info.caps) && this._info.caps.includes('noteFade'));
  }

  /**
   * SOUNDFX (D105): true once the core said it plays the effects of one sound (slots.<i>.fx*): hello capability 'soundFx'
   * (minor 18).
   * @returns {boolean}
   */
  get soundFx() {
    return !!(this._info && Array.isArray(this._info.caps) && this._info.caps.includes('soundFx'));
  }

  /**
   * ATTACK (D73): true once the core said it moves the level of a plugin's own notes (`play {e:'level'}`): hello
   * capability 'noteLevel' (minor 10).
   * @returns {boolean}
   */
  get noteLevels() {
    return !!(this._info && Array.isArray(this._info.caps) && this._info.caps.includes('noteLevel'));
  }

  /**
   * AFTERGLOW (D97): true once the core said it can send more of a plugin's own notes to the song's Room (`room` in
   * `play {e:'level'}`): hello capability 'noteRoom' (minor 15).
   * @returns {boolean}
   */
  get noteRooms() {
    return !!(this._info && Array.isArray(this._info.caps) && this._info.caps.includes('noteRoom'));
  }

  /**
   * ATTACK (D73): move that level from where it is now; null = the session is over (back to 1).
   * @param {{level:number, secs:number, slot?:number, cut?:number, room?:number}|null} l  slot: one place (absent =
   *   every one); room (AFTERGLOW, D97): how much more goes to the Room, 0..1
   * @param {{when?:number}} [o]
   * @returns {boolean} false when the core does not take it
   */
  pluginLevel(l, { when } = {}) {
    if (!this.noteLevels || !this._started) return false;
    const m = { e: 'level', ...this._whenArg(when) };
    if (l) {
      Object.assign(m, { level: l.level, seconds: l.secs });
      if (Number.isInteger(l.slot)) m.slot = l.slot;
      if (Number.isFinite(l.cut)) m.cut = l.cut;
      if (Number.isFinite(l.room) && this.noteRooms) m.room = l.room;
    }
    this._send('play', m);
    return true;
  }

  /**
   * SURROUND (D75): true once the core said it can place a plugin's music around the listener: hello capability
   * 'surround' (minor 11; the Mac's core, not the iPad's).
   * @returns {boolean}
   */
  get surroundAvailable() {
    return !!(this._info && Array.isArray(this._info.caps) && this._info.caps.includes('surround'));
  }

  /**
   * STEMS (D78): true once the core said a recording can have each part in its own file: hello capability 'recParts'
   * (minor 12).
   * @returns {boolean}
   */
  get recordsParts() {
    return !!(this._info && Array.isArray(this._info.caps) && this._info.caps.includes('recParts'));
  }

  /**
   * SURROUND (D75): how placed music comes out from now on. The core itself turns it off under Mono output.
   * @param {'off'|'headphones'|'speakers'} mode
   * @returns {boolean} false when the core has none
   */
  setSurround(mode) {
    if (!this.surroundAvailable) return false;
    this._send('config', { surround: mode });
    return true;
  }

  /**
   * SURROUND (D75): a plugin's spot (0..15) is at `pos`; what sounds in it glides there, 10 degrees a second at most.
   * @param {number} spot
   * @param {{az:number, el:number, dist:number, width:number}} pos  degrees, metres
   * @param {number} [secs]
   * @returns {boolean} false when the core has none
   */
  pluginSpot(spot, pos, secs = 0) {
    if (!this.surroundAvailable) return false;
    this._send('play', { e: 'spot', spot, pos, seconds: secs });
    return true;
  }

  /**
   * SOUNDS (D71): true once the core said it plays plugins' recordings (op `sound`): hello capability 'sounds'
   * (minor 9).
   * @returns {boolean}
   */
  get sounds() {
    return !!(this._info && Array.isArray(this._info.caps) && this._info.caps.includes('sounds'));
  }

  /**
   * AUHOST (D90): true once the core said it takes instruments the shell renders (type 'au'): hello capability 'ext'
   * (minor 13).
   * @returns {boolean}
   */
  get externals() {
    return !!(this._info && Array.isArray(this._info.caps) && this._info.caps.includes('ext'));
  }

  /**
   * SOUNDS (D71): play, change or stop a plugin's recording by its ref.
   * @param {'play'|'set'|'stop'} action
   * @param {{ref?:string, owner?:string, loop?:boolean, gain?:number, room?:number, fade?:number, offset?:number,
   *   pos?:object|'around', secs?:number}} [o] pos, secs: SURROUND (D75)
   * @returns {Promise<object>} the core's answer; rejects with a BridgeError (busy, not-started, bad-request, …)
   */
  pluginSound(action, o = {}) {
    if (!this.sounds) return Promise.reject(new BridgeError('unsupported', 'this engine cannot play sounds'));
    const m = { action };
    for (const k of ['ref', 'owner']) if (typeof o[k] === 'string') m[k] = o[k];
    for (const k of ['gain', 'room', 'fade', 'offset']) if (Number.isFinite(o[k])) m[k] = o[k];
    if (typeof o.loop === 'boolean') m.loop = o.loop;
    if (o.pos !== undefined && this.surroundAvailable) {
      m.pos = o.pos;
      if (Number.isFinite(o.secs)) m.secs = o.secs;
    }
    return this._link.request('sound', m);
  }

  /**
   * KBD (D42): each layer's Keyboard / Channel filter, resolved by the controller (a named keyboard that is not
   * connected is sent as Any). Sent as `song {inputs}`, only to a core with 'noteSource'.
   * @param {Array<{keyboard?:string, channel?:number}|null>} inputs  one entry per slot (missing = Any)
   * @param {{when?:number}} [o]
   * @returns {boolean} false when the core does not take it
   */
  setLayerInputs(inputs, { when } = {}) {
    if (!this.noteSources) return false;
    const src = Array.isArray(inputs) ? inputs : [];
    const list = [];
    for (let i = 0; i < MAX_SLOTS; i++) {
      const x = src[i];
      const o = {};
      if (x && typeof x.keyboard === 'string' && x.keyboard) o.keyboard = x.keyboard;
      if (x && Number.isInteger(x.channel) && x.channel >= 1 && x.channel <= 16) o.channel = x.channel;
      list.push(Object.keys(o).length ? o : null);
    }
    this._send('song', { inputs: list, ...this._whenArg(when) });
    return true;
  }

  /** KBD: `from` as the wire takes it ({port, keyboard?, channel?, slot?}); nothing without a port. */
  _fromArg(from) {
    if (!from || typeof from.port !== 'string' || !from.port) return {};
    const f = { port: from.port };
    if (typeof from.keyboard === 'string' && from.keyboard) f.keyboard = from.keyboard;
    if (Number.isInteger(from.channel) && from.channel >= 1 && from.channel <= 16) f.channel = from.channel;
    // PLAYNOTES (D67): a plugin note aimed at one place (only to a core with 'noteSlot': controller.canAimPlaces)
    if (Number.isInteger(from.slot) && from.slot >= 0 && from.slot < MAX_SLOTS && this.noteSlots) f.slot = from.slot;
    return { from: f };
  }

  pitchBend(x, { when } = {}) {
    if (!this._started) return;
    this._send('play', { e: 'bend', x: clamp(Number(x) || 0, -1, 1), ...this._whenArg(when) });
  }

  modWheel(v, o) {
    return this.setWheel('mod', v, o);
  }

  expression(v, o) {
    return this.setWheel('expr', v, o);
  }

  volumeCC(v, o) {
    return this.setWheel('vol', v, o);
  }

  setWheel(source, v, { when, glide } = {}) {
    if (!WHEEL_SOURCES.includes(source) || !this._started) return false;
    const g = source === 'virtual' && Number.isFinite(glide) && glide > 0 ? { glide } : {};
    if (!Number.isFinite(when) && !g.glide) this._wheelNow(source, clamp(Number(v) || 0, 0, 1));
    this._send('play', { e: 'wheel', src: source, value: clamp(Number(v) || 0, 0, 1), ...g, ...this._whenArg(when) });
    return true;
  }

  swell(start, { when } = {}) {
    if (!this._started) return false;
    // UIC: audio.js swell(undefined) starts unless an up-swell runs; a start makes `swelling` true at once
    const up = start === undefined ? !this._runtime.swelling : !!start;
    if (up && !Number.isFinite(when)) this._runtimeNow({ swelling: true, modOwner: 'virtual' });
    this._send('play', { e: 'swell', ...(start === undefined ? {} : { start: !!start }), ...this._whenArg(when) });
    return true;
  }

  allNotesOff({ when } = {}) {
    if (!Number.isFinite(when)) {
      // UIC: audio.js allNotesOff lifts the pedal and ends a swell at the call
      this._pedal = false;
      this._pedalBy.clear(); // KBD: the core's panic lifts every input's pedal
      this._optimistic('pedal', false);
      this._runtimeNow({ swelling: false });
    }
    this._send('play', { e: 'panic', ...this._whenArg(when) });
  }

  fadeOutAll(seconds = 6, { when } = {}) {
    const s = Number.isFinite(Number(seconds)) ? Number(seconds) : 6;
    if (!Number.isFinite(when)) this._runtimeNow({ faded: true }); // UIC: audio.js `_fade` is set at the call
    this._send('play', { e: 'fade', seconds: Math.max(0.05, s), ...this._whenArg(when) });
  }

  noteInput({ when } = {}) {
    this._send('play', { e: 'input', ...this._whenArg(when) });
  }

  /**
   * UIC: the wheel as audio.js `_setWheel` leaves it, at once: virtual takes the mod wheel (and ends a swell); a
   * hardware mod value counts only while the hardware owns the wheel (pickup is native's: the tick tells); expression
   * and volume always.
   */
  _wheelNow(source, v) {
    if (source === 'virtual') this._runtimeNow({ modOwner: 'virtual', swelling: false }, { mod: v });
    else if (source === 'mod') {
      if (this._runtime.modOwner !== 'virtual') this._runtimeNow(null, { mod: v });
    } else this._runtimeNow(null, { [source]: v });
  }

  wheelValues() {
    const r = this._runtime;
    return { mod: r.wheel.mod, expr: r.wheel.expr, vol: r.wheel.vol, owner: r.modOwner, swelling: !!r.swelling };
  }

  getRuntimeState() {
    const r = this._runtime;
    return { wheel: { ...r.wheel }, modOwner: r.modOwner, faded: !!r.faded };
  }

  /** No-op: native state survives device restarts (contract 6.6). */
  applyRuntimeState() {}

  get pedal() {
    return this._pedal;
  }

  // ----------------------------------------------------------------------------------------------- click, clock
  /**
   * The JS engine answers synchronously with {t0, downbeat}. Native answers later (the `click` event carries the
   * downbeat), so the return is the shim's estimate: truthy when the click can start, null when it cannot.
   */
  clickStart({ countIn = 0, quietAfter = false, when } = {}) {
    if (!this._started || !(this._tempo > 0)) return null;
    const t0 = Math.max(Number.isFinite(when) ? when : 0, this._clock.currentTime()) + 0.06;
    this._req('click', { action: 'start', countIn, quietAfter, ...this._whenArg(when) }).catch(
      (err) => this._warn(`engine.clickStart failed: ${err && err.message}`),
    );
    return { t0, downbeat: null };
  }

  clickStop({ when } = {}) {
    const was = !!(this._click && (this._click.running || this._click.counting));
    // UIC: audio.js stops the metronome at the call, so clickState() says so at once; native's `click` event confirms
    if (was && !Number.isFinite(when)) this._click = { ...this._click, running: false, counting: false };
    this._send('click', { action: 'stop', ...this._whenArg(when) });
    return was;
  }

  setClick(cfg = {}, { when } = {}) {
    if (!this._started) return null;
    // OUT (D42): `output` may also be a pair number (2 = 'aux' = 3–4, 3 = 5–6, …) on a core with 'outputs'
    const pair = this.outputsAvailable && Number.isInteger(cfg.output) && cfg.output >= 2 && cfg.output <= 8
      ? cfg.output : cfg.output === 'aux' ? 2 : 1;
    const aux = this._st.channels >= 2 * pair;
    const out = pair > 1 && aux ? 'aux' : 'main';
    const args = { action: 'config', ...this._whenArg(when) };
    if (Number.isFinite(cfg.level)) args.level = clamp(cfg.level, 0, 1);
    if (cfg.record !== undefined) args.record = !!cfg.record;
    if (cfg.output !== undefined) args.output = out === 'aux' && pair > 2 ? pair : out;
    this._send('click', args);
    return { output: out, auxAvailable: pair > 1 ? aux : this._st.channels >= 4, ...(pair > 2 ? { pair } : {}) };
  }

  clickState() {
    return this._click ? { ...this._click } : null;
  }

  clickOutputs() {
    return { aux: this._st.channels >= 4, channels: this._st.channels };
  }

  /**
   * OUT (D42): true once the core said it plays layers, the drone and the click on output pairs: hello capability
   * 'outputs' (minor 7). The controller then sends live routing edits (setOutputs) and the views show the pickers.
   * @returns {boolean}
   */
  get outputsAvailable() {
    return !!(this._info && Array.isArray(this._info.caps) && this._info.caps.includes('outputs'));
  }

  /**
   * OUT (D42): the output pairs of the device now. pairs = floor(channels / 2) (1 = Main only); deviceId = the
   * device the core opened (the key of its pair names).
   * @returns {{available:boolean, channels:number, pairs:number, deviceId:string}}
   */
  outputPairs() {
    const channels = Number(this._st.channels) || 2;
    return { available: this.outputsAvailable, channels, pairs: Math.max(1, Math.floor(channels / 2)),
      deviceId: String(this._st.deviceId || 'default') };
  }

  /** LEVELS (D112): true once the core said it measures a song's loudness: hello capability 'loudness' (minor 20). */
  get measuresLoudness() {
    return !!(this._info && Array.isArray(this._info.caps) && this._info.caps.includes('loudness'));
  }

  /**
   * LEVELS (D112): how loud a song is when `phrase` is played on it, by an engine beside the one that plays: no sound.
   * @param {object} patch as prepare() takes it
   * @param {{notes:number[][], pedal:number[][], seconds:number, tempo?:number}} phrase shared/even-out.js PHRASE
   * @returns {Promise<{lufs?:number, peak?:number, stopped?:boolean}>} lufs absent: nothing to hear
   */
  songLoudness(patch, { notes, pedal, seconds, tempo = 0 }) {
    return this._req('loudness', { action: 'measure', patch, notes, pedal, seconds, ...(tempo > 0 ? { tempo } : {}) },
      { timeoutMs: 120000 });
  }

  /** LEVELS (D112): songs still to be measured answer {stopped: true}, and what it took is freed. */
  stopLoudness() {
    this._send('loudness', { action: 'stop' });
  }

  /**
   * SEQ (D106): true once the core said it plays a place's own step pattern and the key note (the rows
   * slots.<i>.steps, arpSwing, keyNote and arp 'steps'): hello capability 'steps' (minor 19).
   * @returns {boolean}
   */
  get stepPatterns() {
    return !!(this._info && Array.isArray(this._info.caps) && this._info.caps.includes('steps'));
  }

  /**
   * OUTCOMP (D101): true once the core said an output pair can go without the songs' compressor: hello capability
   * 'outputComp' (minor 16).
   * @returns {boolean}
   */
  get outputComp() {
    return !!(this._info && Array.isArray(this._info.caps) && this._info.caps.includes('outputComp'));
  }

  /**
   * OUTCOMP (D101): the output pairs (2..8) that the song's compressor leaves alone from now on; every other has it.
   * @param {number[]} pairs  the whole list
   * @returns {boolean} false when the core can't
   */
  setCompOff(pairs) {
    if (!this.outputComp) return false;
    this._send('config', { compOff: pairs.slice() });
    return true;
  }

  /**
   * OUT (D42): the requested output pair of each layer and of the drone for the current song (song pair numbers:
   * 1 / null = Main, 2 = Out 3–4, … 8). A song switch carries the layers' pairs in its patch (slots[i].output); this
   * is for live edits and the drone. The core plays a pair the device lacks on Main and warns once.
   * @param {{slots?:Array<number|null>, drone?:number|null}} o  absent = unchanged
   * @param {{when?:number}} [w]
   * @returns {boolean} false when the core does not take it
   */
  setOutputs(o = {}, { when } = {}) {
    if (!this.outputsAvailable || !this._started) return false;
    const pairOf = (v) => (Number.isInteger(v) && v >= 2 && v <= 8 ? v : null);
    const outputs = {};
    if (Array.isArray(o.slots)) outputs.slots = o.slots.slice(0, NATIVE_SLOT_COUNT).map(pairOf);
    if (o.drone !== undefined) outputs.drone = pairOf(o.drone);
    this._send('song', { outputs, ...this._whenArg(when) });
    return true;
  }

  /**
   * MIDIOUT (D103): true once the core said that places can play external synths: hello capability 'midiOut' (minor 17).
   * @returns {boolean}
   */
  get midiOuts() {
    return !!(this._info && Array.isArray(this._info.caps) && this._info.caps.includes('midiOut'));
  }

  /**
   * MIDIOUT (D103): the external synth of each place of the song that plays (a song switch carries them in its patch).
   * What sounds on a synth that a place leaves ends there.
   * @param {Array<object|null>} list  slots[i].midiOut, the whole list
   * @returns {boolean} false when the core does not take it
   */
  setMidiOuts(list, { when } = {}) {
    if (!this.midiOuts || !this._started) return false;
    this._send('song', { midiOut: list.slice(0, NATIVE_SLOT_COUNT), ...this._whenArg(when) });
    return true;
  }

  /**
   * MIDI clock out is native (contract 3.10/5). The sink function itself cannot run natively; only whether one is
   * attached, and its port id when the app tags it (`sink.portId`), reach native. Gap: see SHELL.md.
   */
  setClockSink(fn) {
    this._clockSink = typeof fn === 'function' ? fn : null;
    this._send('config', { midiClock: { port: fn ? (fn.portId ?? 'auto') : null } });
  }

  // ----------------------------------------------------------------------------------------------- meters
  _newPeak() {
    return { pending: 0, last: 0, perf: 0, unread: false };
  }

  get analyserL() {
    return this._analysers[0];
  }

  get analyserR() {
    return this._analysers[1];
  }

  get recordTap() {
    return this._tap;
  }

  _touchMeters() {
    if (this._meterRate !== METER_RATE_ACTIVE) {
      this._meterRate = METER_RATE_ACTIVE;
      this._sendMeters();
    }
    this._armSweep();
  }

  _sendMeters() {
    const slots = [];
    this._slotRead.forEach((t, i) => {
      if (t) slots.push(i);
    });
    this._send('config', { meters: { rate: this._meterRate ?? METER_RATE_IDLE, slots, rta: this._rtaOn } });
  }

  _armSweep() {
    if (this._sweepTimer !== null) return;
    this._sweepTimer = this._timers.setTimeout(() => {
      this._sweepTimer = null;
      this._sweep();
    }, 1000);
  }

  /** Unsubscribes meters nobody read for METER_IDLE_MS; drops to the idle tick rate when none is left. */
  _sweep() {
    const now = this._now();
    let change = false;
    let any = false;
    this._slotRead.forEach((t, i) => {
      if (!t) return;
      if (now - t > METER_IDLE_MS) {
        this._slotRead[i] = 0;
        this._slots[i] = null;
        change = true;
      } else any = true;
    });
    if (this._rtaOn) {
      if (now - this._rta.readAt > METER_IDLE_MS) {
        this._rtaOn = false;
        this._rta.b64 = null;
        this._rta.bytes = null;
        change = true;
      } else any = true;
    }
    const lastPeakRead = this._lastPeakRead || 0;
    if (now - lastPeakRead <= METER_IDLE_MS) any = true;
    if (!any && this._meterRate !== METER_RATE_IDLE) {
      this._meterRate = METER_RATE_IDLE;
      change = true;
    }
    if (change) this._sendMeters();
    if (any) this._armSweep();
  }

  _readPeak(ch) {
    if (this._st.state !== 'running' || this._st.sleep === 'asleep') return 0;
    const now = this._now();
    this._lastPeakRead = now;
    this._touchMeters();
    const p = this._peaks[ch];
    if (p.unread) {
      const v = p.pending;
      p.pending = 0;
      p.unread = false;
      return v;
    }
    return now - p.perf < PEAK_FRESH_MS ? p.last : 0;
  }

  _readRta(ch, arr) {
    const now = this._now();
    this._rta.readAt = now;
    if (!this._rtaOn) {
      this._rtaOn = true;
      if (this._meterRate === METER_RATE_ACTIVE) this._sendMeters(); // else _touchMeters sends the new set
    }
    this._touchMeters();
    if (!this._rta.bytes && this._rta.b64) {
      try {
        const bin = atob(this._rta.b64);
        const b = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
        this._rta.bytes = b;
      } catch {
        this._rta.b64 = null;
      }
    }
    const b = this._rta.bytes;
    const n = Math.min(arr.length, 1024);
    const off = ch * 1024;
    for (let i = 0; i < n; i++) arr[i] = b && b.length >= off + 1024 ? -b[off + i] / 2 : -120;
    for (let i = n; i < arr.length; i++) arr[i] = -120;
  }

  slotLevel(i) {
    if (!Number.isInteger(i) || i < 0 || i >= this._slotLimit() || !this._started) return null;
    if (!this._patch || !this._patch.slots[i] || this._lowResource) return { peak: 0, rms: 0 };
    const now = this._now();
    const added = !this._slotRead[i];
    this._slotRead[i] = now;
    if (added && this._meterRate === METER_RATE_ACTIVE) this._sendMeters(); // else _touchMeters sends the new set
    this._touchMeters();
    const s = this._slots[i];
    return s ? { peak: Number(s[0]) || 0, rms: Number(s[1]) || 0 } : { peak: 0, rms: 0 };
  }

  // ----------------------------------------------------------------------------------------------- shutdown
  /** Close the link and timers (tests, hot reload). Underscore: not part of the contract. */
  _dispose() {
    if (this._sweepTimer !== null) this._timers.clearTimeout(this._sweepTimer);
    this._sweepTimer = null;
    this._link.close();
  }
}
