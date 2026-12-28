// Plugin API 1.0, lane PL2 (PLUGINS-PROPOSAL §3.2 `rig.act`, §3.3, §4.1): a plugin's granted actions on the Mac's main
// page. Loaded only when RigPlugins (Swift) first calls __rigShell.pluginAct, which exists only while the developer
// switch is on and only for a plugin's `rig.act` (main.js); Chrome, Electron, the iPad and a Mac with the switch off
// never request this file.
//
//   RigPluginSession (Swift: grant, §3.4 rates) → RigPlugins.act → __rigShell.pluginAct(from, msg) → act() here →
//   remote-host.js receive(), the phone's path, at the trusted tier: remote-ops.js's checks and shapes, its
//   attribution ("Changed by <plugin>" toast, the patch's `by`), its per-device budget and PANIC handling.
//
// `from` is made by Swift from the installed plugin ({plugin, name, session, granted}); the plugin's own message only
// gave `name` and `args`. The device is 'plugin:<id>' (pluginDevice), never a phone's id: tierOf answers 'trusted'
// only for a device whose plugin acted through here this session (PL1 review S3: the source is stamped, not read).
// One remote-host instance serves every plugin; it is made on the first act and disposed after IDLE_MS without one.

// Lane PL7 (integrations, rig.get / rig.subscribe): the same remote-host instance's feed is the plugins' state. Its
// `publish` keeps a mirror (shared/plugin-topics.js applyFeed: a snap, then patches and ctl, as a phone keeps one),
// and each topic is a fixed view of it (topicValue). `state(from, req)` answers Swift's rig.get and sets the topics
// Swift's subscribers watch; a watched topic whose value changed goes to Swift through `o.emit(topic, value)`
// (main.js: rigShell `pluginStateEvent`), which fans it out to the subscribed plugins at most 20 a second per topic.
// While any topic is watched the instance stays (no idle disposal).

import { createRemoteHost } from './remote-host.js';
import { lateBaseline } from './remote-mac.js';
import { pluginDevice, pluginGate, pluginMessage } from './shared/plugin-ops.js';
import { cleanPluginText, cleanPluginName } from './shared/plugin-text.js';
import { TOPICS, applyFeed, createMirror, topicValue, topicsFor } from './shared/plugin-topics.js';
import { bundleFor, createKeysEar } from './shared/plugin-keys.js';
import { PLAY_CAPS, checkAway, checkEvents, checkLevel, checkPos, checkSpots, createPlayScheduler } from './shared/plugin-play.js';

// lane PL4: the cleaning moved to shared/plugin-text.js (Settings › Plugins draws the same text); main.js's toast
// still imports it from here
export { cleanPluginText, cleanPluginName };

/** How long the remote-host instance lives with no plugin act (it watches the store while it lives). */
export const IDLE_MS = 60000;
/** Several changes of the list of sounds in this time are one new state (ms). */
const LIST_MS = 150;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * @param {object} o
 * @param {object} o.store
 * @param {object} o.controller
 * @param {object} [o.engine]
 * @param {(text:string, kind?:string, opts?:object) => *} [o.toast]
 * @param {() => (object|null)} [o.baseline] Perform's Revert snapshot, read late (main.js ctx.macBaseline)
 * @param {Function} [o.createHost] createRemoteHost (tests)
 * @param {{setTimeout:Function, clearTimeout:Function}} [o.timers]
 * @param {object} [o.quick] shared/quick-timers.js: the notes' and the feed's timers, on time while the window is hidden
 * @param {number} [o.idleMs]
 * @param {(topic:string, value:*) => void} [o.emit] lane PL7: a watched topic's new value (to Swift)
 * @returns {{act:(from:object, msg:object) => Promise<object>, state:(from:object, req:object) => Promise<object>,
 *   lag:() => (object|null), dispose:() => void, readonly live:boolean, readonly watched:Array<string>}}
 */
export function createPluginActions(o) {
  const make = o.createHost || createRemoteHost;
  const timers = o.timers || {
    setTimeout: (...a) => globalThis.setTimeout(...a),
    clearTimeout: (t) => globalThis.clearTimeout(t),
  };
  const idleMs = Number.isFinite(o.idleMs) ? o.idleMs : IDLE_MS;
  const names = new Map(); // device → its plugin's name, for the toast
  let host = null;
  let base = null;
  let idle = null;
  // lane PL7: the feed's mirror, the topics Swift watches, and the JSON of the last value sent for each
  const mirror = createMirror();
  let watched = new Set();
  const lastSent = new Map();
  const emit = typeof o.emit === 'function' ? o.emit : () => {};

  // INSTLIST (2.13): only a snap carries the list of sounds, so a list that changes later (My Samples read after the
  // plugins started) left their places with the ids for names. `listed`: the list the mirror's snap was made from.
  let listed = null;
  let relist = null;
  const listNow = () => {
    try {
      return JSON.stringify((o.engine?.listInstruments?.() || []).map((x) => [x?.ref?.type, x?.ref?.id, x?.name, x?.group, x?.category]));
    } catch {
      return listed;
    }
  };
  const onList = () => {
    if (relist !== null || !mirror.lib) return; // the next snap has it
    relist = timers.setTimeout(() => {
      relist = null;
      if (host && mirror.lib && listNow() !== listed) askSnapshot();
    }, LIST_MS);
    relist?.unref?.();
  };

  const askSnapshot = () => {
    listed = listNow();
    // the server's own notice (from.device null): remote-host publishes a snap at once, synchronously
    host?.receive({ device: null }, { t: 'need', what: 'snapshot' });
  };
  /** One frame remote-host published (what a phone would get): into the mirror, then the watched topics. */
  const feed = (frame) => {
    const what = applyFeed(mirror, frame);
    if (what === 'gap') return askSnapshot(); // a patch out of order: take a new base, as a phone does
    if (!what || !watched.size) return;
    for (const t of topicsFor(what)) {
      if (!watched.has(t)) continue;
      const v = topicValue(t, mirror) ?? null;
      const j = JSON.stringify(v);
      if (lastSent.get(t) === j) continue;
      lastSent.set(t, j);
      try {
        emit(t, v);
      } catch (err) {
        console.warn('[plugins] a state event could not be sent', err);
      }
    }
  };

  const start = () => {
    o.engine?.addEventListener?.('instruments', onList);
    o.controller?.addEventListener?.('user-samples', onList); // a Rescan
    base = typeof o.baseline === 'function' ? lateBaseline(o.baseline) : null;
    host = make({
      store: o.store, controller: o.controller, engine: o.engine || null,
      publish: feed, // lane PL7: the plugins' state (rig.get / rig.subscribe) is this feed, as a phone's is
      reply: () => {}, // the ack is receive()'s return value
      // trusted, the cap (§3.3), and only for a device stamped here this session
      tierOf: (device) => (names.has(device) ? 'trusted' : null),
      baseline: base || undefined,
      quick: o.quick,
      onEdited: (e) => {
        if (typeof o.toast === 'function' && isObj(e)) o.toast(`Changed by ${cleanPluginName(names.get(e.device))}`);
      },
    });
  };
  const stop = () => {
    if (idle !== null) timers.clearTimeout(idle);
    idle = null;
    if (relist !== null) timers.clearTimeout(relist);
    relist = null;
    o.engine?.removeEventListener?.('instruments', onList);
    o.controller?.removeEventListener?.('user-samples', onList);
    if (host) {
      try {
        host.dispose();
      } catch (err) {
        console.warn('[plugins] remote-host dispose failed', err);
      }
    }
    host = null;
    if (base) base.dispose();
    base = null;
    mirror.lib = null;
    mirror.ctl = null;
    mirror.seq = null;
    mirror.inst = null;
    lastSent.clear();
  };
  const touch = () => {
    if (idle !== null) timers.clearTimeout(idle);
    // lane PL7: kept while a plugin watches a topic (its events come from this instance's feed)
    idle = timers.setTimeout(() => (watched.size ? touch() : stop()), idleMs);
    idle?.unref?.();
  };
  /** The instance, with a base in its mirror. */
  const ensure = () => {
    if (!host) start();
    if (!mirror.lib) askSnapshot();
    touch();
  };

  /**
   * One granted action. Never throws: a refusal is an ack {ok:false, error}.
   * @param {{plugin:string, name:string, session:number, granted:Array<string>}} from stamped by RigPlugins (Swift)
   * @param {{id:string, name:string, args?:Array<*>}} msg
   * @returns {Promise<{ok:boolean, ret?:*, error?:string}>}
   */
  async function act(from, msg) {
    if (!isObj(from) || !isObj(msg)) return { ok: false, error: 'invalid' };
    const device = pluginDevice(from.plugin);
    if (!device || typeof msg.id !== 'string') return { ok: false, error: 'invalid' };
    const gate = pluginGate(msg.name, from.granted);
    if (gate) return { ok: false, error: gate };
    const m = pluginMessage(msg.name, msg.args, msg.id);
    if (!m) return { ok: false, error: 'invalid' };
    names.set(device, cleanPluginName(from.name));
    if (!host) start();
    touch();
    const session = Number.isInteger(from.session) ? from.session : 0;
    let a;
    try {
      a = await host.receive({ device, tier: 'trusted', name: names.get(device), session }, m);
    } catch {
      a = null;
    }
    if (!isObj(a)) return { ok: false, error: 'failed' };
    const out = { ok: a.ok === true };
    if (a.ret !== undefined) out.ret = a.ret;
    if (!out.ok) out.error = typeof a.error === 'string' ? a.error : 'failed';
    return out;
  }

  /**
   * Lane PL7: Swift's rig.get and the topics its subscribers watch. Swift checked the plugin's `read` permission and
   * the rates; `from.read` (Swift's stamp of the granted topics) is checked again here for a get.
   *   {op:'get', what}      → {ok, value} | {ok:false, error}
   *   {op:'watch', topics}  → {ok, values:{topic: value}}   the whole set watched from now on (the union of every
   *                           subscribed plugin's topics; [] = none), with each one's value now
   * @param {{read?:Array<string>}} from
   * @param {{op:string, what?:string, topics?:Array<string>}} req
   * @returns {Promise<object>}
   */
  async function state(from, req) {
    if (!isObj(from) || !isObj(req)) return { ok: false, error: 'invalid' };
    if (req.op === 'get') {
      if (!TOPICS.includes(req.what)) return { ok: false, error: 'invalid' };
      if (!Array.isArray(from.read) || !from.read.includes(req.what)) return { ok: false, error: 'no-permission' };
      ensure();
      return { ok: true, value: topicValue(req.what, mirror) ?? null };
    }
    if (req.op === 'watch') {
      const want = new Set(Array.isArray(req.topics) ? req.topics.filter((t) => TOPICS.includes(t)) : []);
      const values = {};
      if (!want.size) {
        watched = want;
        lastSent.clear();
        if (host) touch();
        return { ok: true, values };
      }
      // the base first (its snap is published synchronously), then the new set: a new topic's value goes out once,
      // in this answer, not also as a push (Swift sends the answer's values as the first state.<topic>)
      ensure();
      watched = want;
      for (const t of [...lastSent.keys()]) if (!watched.has(t)) lastSent.delete(t);
      for (const t of watched) {
        values[t] = topicValue(t, mirror) ?? null;
        lastSent.set(t, JSON.stringify(values[t]));
      }
      return { ok: true, values };
    }
    return { ok: false, error: 'invalid' };
  }

  // PLAYNOTES (2.2): a plugin's notes (`play.*`), made on the first play call
  let playHost = null;
  /**
   * PLAYNOTES: Swift's play.start / play.notes / play.stop for a plugin (it checked the permission, the rates and the
   * events' shape first), and its {op:'end'} when the plugin's run ends, {op:'config'} when "Keep playing quietly
   * while I play" changes. Never throws.
   * @param {{plugin:string, session:number, under?:boolean}} from stamped by Swift
   * @param {{op:string, events?:Array<object>, under?:boolean}} req
   * @returns {Promise<object>}
   */
  async function play(from, req) {
    if (!isObj(from) || !isObj(req) || !pluginDevice(from.plugin)) return { ok: false, error: 'invalid' };
    if (!playHost) {
      if (req.op === 'end' || req.op === 'config') return { ok: true, value: null };
      playHost = createPlayHost({ controller: o.controller, engine: o.engine,
        timers: typeof o.timers?.setInterval === 'function' ? o.timers : o.quick, emit: o.emitPlay,
        emitAll: o.emitPlayAll });
    }
    return playHost.handle(from, req);
  }

  // AFTERGLOW (2.9, D97): the plugins that hear the player's notes (`keys.listen`), made on the first call
  let keysHost = null;
  /**
   * AFTERGLOW: Swift's keys.listen {on} for a plugin (it checked the `keys` permission), and its {op:'end'} when the run
   * ends. Never throws.
   * @param {{plugin:string, session:number}} from stamped by Swift
   * @param {{op:'listen'|'end', on?:boolean}} req
   * @returns {Promise<object>}
   */
  async function keys(from, req) {
    if (!isObj(from) || !isObj(req) || !pluginDevice(from.plugin)) return { ok: false, error: 'invalid' };
    if (!keysHost) {
      if (req.op !== 'listen' || req.on !== true) return { ok: true, value: { listening: false } };
      keysHost = createKeysHost({ controller: o.controller, emit: o.emitKeys,
        timers: typeof o.timers?.setInterval === 'function' ? o.timers : o.quick });
    }
    return keysHost.handle(from, req);
  }

  // SOUNDS (2.3): the plugins' recordings (`sounds.*`), made on the first call
  let soundHost = null;
  /**
   * SOUNDS: Swift's sounds.play / .set / .stop for a plugin, its {op:'end'} when the run ends, {op:'config'} when "Keep
   * playing quietly while I play" changes. Never throws.
   * @param {{plugin:string, session:number, under?:boolean}} from stamped by Swift
   * @param {{op:string, id?:string, ref?:string, under?:boolean}} req
   * @returns {Promise<object>}
   */
  async function sound(from, req) {
    if (!isObj(from) || !isObj(req) || !pluginDevice(from.plugin)) return { ok: false, error: 'invalid' };
    if (!soundHost) {
      if (req.op === 'end' || req.op === 'config') return { ok: true, value: null };
      soundHost = createSoundHost({ controller: o.controller, emit: o.emitSound,
        timers: typeof o.timers?.setInterval === 'function' ? o.timers : o.quick });
    }
    return soundHost.handle(from, req);
  }

  return {
    act,
    state,
    play,
    sound,
    keys,
    /** Lane PL8 (M4): the instance's lag governor now (remote-host `lag()`), or null when there is none. */
    lag: () => (host ? host.lag() : null),
    dispose: () => {
      watched = new Set();
      stop();
      playHost?.dispose();
      playHost = null;
      soundHost?.dispose();
      soundHost = null;
      keysHost?.dispose();
      keysHost = null;
    },
    get live() {
      return host !== null;
    },
    get watched() {
      return [...watched];
    },
  };
}

/**
 * PLAYNOTES (Rig 2.2, plugin API 1.1 `play`): one plugin's play session at a time, on the main page. The plugin's
 * notes wait in a shared/plugin-play.js queue (Rig's caps) and go to controller.pluginNote PLAY_CAPS.lookaheadSec
 * before they are due, each with its exact engine time; nothing far ahead is ever queued in the engine, so a stop
 * really stops.
 *
 * Every note the session started is released, and the session ends (event play.stopped {reason}), on:
 *   - 'player': the player plays a note (any key, MIDI note or on-screen key), unless the user turned on "Keep playing
 *     quietly while I play" for this plugin (from.under): then notes that start while the player plays are played at
 *     most PLAY_CAPS.underVelMax loud and the plugin gets play.player {playing};
 *   - 'panic': PANIC (the engine already silenced everything; a note-on already queued for the next moment gets a
 *     forced note-off at its own time);
 *   - 'audio': the audio engine restarted;
 *   - Swift's {op:'end'}: the plugin's run ended (Stop, Pause all plugins, disable, remove, update, a crash, a
 *     revocation, quit), or the plugin called play.stop: no event then.
 * A song switch releases the notes and keeps the session (event play.released {reason:'song'}): no plugin note is
 * left sounding on a song that is gone, and background music can go on with the new song's sounds.
 * @param {object} o
 * @param {object} o.controller controller.js (pluginNote, onPlayerNote, events 'action' / 'song' / 'statechange')
 * @param {object} [o.engine] for engine time (ctx.currentTime)
 * @param {{setInterval:Function, clearInterval:Function}} [o.timers]
 * @param {() => number} [o.now] ms
 * ATTACK (Rig 2.4, API 1.3): play.level moves the level of the session's own notes (controller.pluginLevel; the core
 * never touches the player's). It goes back to 1 with every way out above and at a song switch: notes that are leaving
 * keep the level they have, new ones are at 1. PANIC and Fade out are also told (play.stopped) to every plugin that has
 * played in this run and has no session open now (o.emitAll), so one that waits for the player to finish doesn't start
 * again after them.
 * FULLER (2.6, D82): o.timers are quick timers in the app: with the page's own, once a second in a hidden window, all notes due
 * within a second were played together.
 * AFTERGLOW (Rig 2.9, API 1.7, D97): a session opened with `away` leaves faster than its places' own release: when the
 * player plays, or the plugin stops, the level of its notes goes to 0 within that many seconds (the player's never move).
 * PAUSEKEY (Rig 2.14.3, D116): Swift's {op:'fade', secs}: the Mac's pause key, for this one plugin. Its notes are released and
 * their level goes to 0 within `secs` (the player's never move), and it hears play.stopped {reason:'fade'}, as after
 * Fade out: the user ended it, it stays quiet until it is started again. `key: true` beside the reason is for Swift alone,
 * which has to tell this end from a Fade out by hand.
 * @param {(id:string, session:number, name:string, data:object) => void} [o.emit] an event for the plugin (to Swift)
 * @param {(reason:'panic'|'fade', except:string|null) => void} [o.emitAll] play.stopped {reason} for every plugin that
 *   has played in its run, but for `except` (to Swift, which knows the runs)
 * @param {object} [o.caps]
 * @returns {{handle:(from:object, req:object) => object, dispose:() => void, readonly session:object|null}}
 */
export function createPlayHost(o) {
  const caps = o.caps || PLAY_CAPS;
  const c = o.controller;
  const timers = o.timers || {
    setInterval: (...a) => globalThis.setInterval(...a),
    clearInterval: (t) => globalThis.clearInterval(t),
  };
  const nowMs = o.now || (() => (globalThis.performance?.now ? globalThis.performance.now() : Date.now()));
  const emit = typeof o.emit === 'function' ? o.emit : () => {};
  const TICK_MS = 40;
  let s = null; // {id, session, t0, under, sched, timer, ducking}
  let lastPlayer = -Infinity; // ms of the player's last note-on (kept while the host lives)
  // Fade out (2.3): the core restores the master at the next note-on, a plugin's too. So nothing new plays from here
  // on, the notes that sound fade with the master, and no session opens until it is over (ms).
  let fadeUntil = -Infinity;

  const sec = () => (s ? (nowMs() - s.t0) / 1000 : 0);
  const ctxNow = () => {
    const t = o.engine?.ctx?.currentTime;
    return Number.isFinite(t) ? t : null;
  };
  const tell = (name, data) => {
    if (!s) return;
    try {
      emit(s.id, s.session, name, data);
    } catch (err) {
      console.warn('[plugins] a play event could not be sent', err);
    }
  };
  const tellAll = (reason) => {
    try {
      o.emitAll?.(reason, s ? s.id : null); // the open session has its own event
    } catch (err) {
      console.warn('[plugins] a play event could not be sent', err);
    }
  };
  /** The level this session moved goes back to 1 (nothing is sent for a session that never moved it). */
  const levelBack = () => {
    if (s?.leveled) c.pluginLevel?.(null);
    if (s) s.leveled = false;
  };
  // AFTERGLOW (D97): the notes of a session that was opened with `away`, on their way out: {at (ms), timer}
  let leaving = null;
  const left = () => {
    if (!leaving) return;
    timers.clearInterval(leaving.timer);
    leaving = null;
    c.pluginLevel?.(null); // what still rings keeps the level it has: none
  };
  const leave = (secs) => {
    left();
    if (c.canLevelPlugins?.() !== true || c.pluginLevel({ level: 0, secs }) === false) return;
    const at = nowMs() + secs * 1000 + TICK_MS;
    leaving = { timer: timers.setInterval(() => { if (nowMs() >= at) left(); }, TICK_MS) };
    leaving.timer?.unref?.();
    s.leveled = false; // `left` puts it back
  };
  /** Hand ops (session times) to the controller with engine times. */
  const send = (ops, force = false) => {
    if (!s || !ops.length) return;
    const t = sec();
    const base = ctxNow();
    const playing = nowMs() - lastPlayer < caps.underHoldSec * 1000;
    for (const op of ops) {
      const when = base === null ? undefined : base + Math.max(0, op.at - t);
      // PLAYNOTES (12-21): `place` aims the note at one place of the song (controller.pluginNote skips it when the
      // engine can't, rather than playing it on every place)
      const at = op.place === undefined ? {} : { place: op.place };
      if (op.op === 'on') {
        const vel = s.under && playing ? Math.min(op.vel, caps.underVelMax) : op.vel;
        // ATTACK (D72): the note's own fade-in
        const fade = op.fade === undefined ? {} : { fade: op.fade };
        // SURROUND (D75): the number the engine knows this session's spot by
        const spot = s.spots.has(op.spot) ? { spot: s.spots.get(op.spot) } : {};
        c.pluginNote(s.id, true, op.note, vel, { when, ...at, ...fade, ...spot });
      } else c.pluginNote(s.id, false, op.note, 0, { when, force, ...at });
    }
  };
  const tick = () => {
    if (!s) return;
    if (s.fading && nowMs() >= fadeUntil) return end('fade', { quiet: true });
    if (s.ducking && !s.fading && nowMs() - lastPlayer >= caps.underHoldSec * 1000) {
      s.ducking = false;
      tell('play.player', { playing: false });
    }
    send(s.sched.due(sec() + caps.lookaheadSec));
  };
  /** End the session: release (or, after a PANIC / restart, forget) every note; tell the plugin unless it asked. */
  const end = (reason, { release = true, quiet = false, away = 0, key = false } = {}) => {
    if (!s) return;
    const t = sec();
    if (away) leave(away);
    else if (s.away && release && (reason === 'player' || reason === 'plugin')) leave(s.away);
    send(release ? s.sched.releaseAll(t) : s.sched.forget(t), !release);
    levelBack();
    if (!quiet) tell('play.stopped', key ? { reason, key } : { reason });
    timers.clearInterval(s.timer);
    s = null;
  };

  const offPlayer = typeof c?.onPlayerNote === 'function' ? c.onPlayerNote(() => {
    lastPlayer = nowMs();
    fadeUntil = -Infinity; // the player's note ends a Fade out (the core's rule)
    if (!s) return;
    if (s.fading) return end('player', { quiet: true });
    if (!s.under) return end('player');
    if (!s.ducking) {
      s.ducking = true;
      tell('play.player', { playing: true });
    }
  }) : () => {};
  /** Fade out: like PANIC for the plugin (it stays stopped until it is started again), but its notes fade away. */
  const fade = (seconds) => {
    fadeUntil = nowMs() + seconds * 1000;
    if (!s || s.fading) return;
    s.sched.dropPending(sec());
    tell('play.stopped', { reason: 'fade' });
    s.fading = true;
  };
  const onAction = (e) => {
    if (e?.detail?.type === 'panic') tellAll('panic');
    if (e?.detail?.type === 'panic') end('panic', { release: false, quiet: s?.fading === true });
    if (e?.detail?.type === 'fadeOutAll') tellAll('fade');
    if (e?.detail?.type === 'fadeOutAll') fade(Number(e.detail.seconds) || 6);
  };
  const onSong = () => {
    if (!s) return;
    send(s.sched.releaseAll(sec()));
    levelBack();
    if (!s.fading) tell('play.released', { reason: 'song' });
  };
  const onState = (e) => {
    if (e?.detail?.state === 'restarted') end('audio', { release: false, quiet: s?.fading === true });
  };
  c?.addEventListener?.('action', onAction);
  c?.addEventListener?.('song', onSong);
  c?.addEventListener?.('statechange', onState);

  const fail = (error, message) => ({ ok: false, error, message });

  /**
   * @param {{plugin:string, session:number, under?:boolean}} from
   * @param {{op:string, events?:Array<object>, under?:boolean}} req
   */
  function handle(from, req) {
    const id = from.plugin;
    const mine = s && !s.fading && s.id === id && s.session === from.session;
    switch (req.op) {
      case 'start': {
        if (nowMs() < fadeUntil) return fail('busy', 'Worship Rig is fading out');
        if (s?.fading) end('fade', { quiet: true });
        if (typeof c?.pluginNote !== 'function') return fail('failed', 'this Worship Rig cannot play plugin notes');
        if (mine) return { ok: true, value: { now: sec() } };
        if (s && s.id !== id) return fail('busy', 'another plugin is playing');
        if (s) end('stopped', { quiet: true }); // the same plugin's older run
        if (from.under !== true && nowMs() - lastPlayer < caps.quietSec * 1000) {
          return fail('busy', 'the player is playing');
        }
        const why = checkAway(req.away, caps);
        if (why) return fail('invalid', why);
        left();
        s = { id, session: from.session, t0: nowMs(), away: req.away || 0, under: from.under === true, sched: createPlayScheduler(caps),
          timer: null, ducking: false, fading: false, leveled: false, spots: new Map() };
        s.timer = timers.setInterval(tick, TICK_MS);
        s.timer?.unref?.();
        // places: whether notes can be aimed at one place; level: whether play.level works (Swift adds the rest of
        // `caps`)
        // SURROUND (D75): surround: the mode that plays; no field: this Rig can't
        return { ok: true, value: { now: 0, places: c.canAimPlaces?.() === true,
          level: c.canLevelPlugins?.() === true,
          ...(c.canRoomPlugins?.() === true ? { room: true } : {}), // AFTERGLOW (D97)
          ...(c.canSurround?.() === true ? { surround: { mode: c.surroundState().mode } } : {}) } };
      }
      case 'notes': {
        if (!mine) return fail('stopped', 'no play session: call play.start');
        const chk = checkEvents(req.events, caps);
        if (!chk.ok) return fail(chk.code, chk.message);
        const lost = chk.events.find((e) => e.spot !== undefined && !s.spots.has(e.spot));
        if (lost) return fail('invalid', `play.notes: no spot ${lost.spot}: call play.spots first`);
        const r = s.sched.add(chk.events, sec());
        if (!r.ok) return fail(r.code, r.message);
        tick();
        return { ok: true, value: { now: sec(), queued: r.queued } };
      }
      case 'spots': { // SURROUND (D75): the session's named places round the listener, added or moved
        if (!mine) return fail('stopped', 'no play session: call play.start');
        const chk = checkSpots(req, caps);
        if (!chk.ok) return fail(chk.code, chk.message);
        if (c.canSurround?.() !== true) return fail('failed', 'this Worship Rig has no Surround');
        const fresh = chk.spots.filter((x) => !s.spots.has(x.id));
        if (s.spots.size + fresh.length > caps.spotsMax) {
          return fail('too-large', `play.spots: at most ${caps.spotsMax} spots a session`);
        }
        for (const x of fresh) s.spots.set(x.id, s.spots.size);
        for (const x of chk.spots) c.pluginSpot(s.spots.get(x.id), x.pos, chk.secs);
        return { ok: true, value: { spots: s.spots.size } };
      }
      case 'level': {
        if (!mine) return fail('stopped', 'no play session: call play.start');
        const chk = checkLevel(req, caps);
        if (!chk.ok) return fail(chk.code, chk.message);
        if (c.canLevelPlugins?.() !== true || c.pluginLevel(chk.value) === false) {
          return fail('failed', 'this engine cannot move the level of plugin notes');
        }
        s.leveled = true;
        return { ok: true, value: { level: chk.value.level } };
      }
      case 'stop':
        if (mine) end('plugin', { quiet: true });
        return { ok: true, value: null };
      case 'end':
        if (s && s.id === id) end('stopped', { quiet: true });
        return { ok: true, value: null };
      case 'fade': // PAUSEKEY (D116)
        if (s && s.id === id && !s.fading) end('fade', { away: req.secs > 0 ? req.secs : 0, key: true });
        return { ok: true, value: null };
      case 'config':
        if (s && s.id === id) s.under = req.under === true;
        return { ok: true, value: null };
      default:
        return fail('invalid', 'unknown play op');
    }
  }

  return {
    handle,
    dispose() {
      end('stopped', { quiet: true });
      left();
      offPlayer();
      c?.removeEventListener?.('action', onAction);
      c?.removeEventListener?.('song', onSong);
      c?.removeEventListener?.('statechange', onState);
    },
    get session() {
      return s ? { id: s.id, session: s.session, under: s.under, pending: s.sched.pending,
        sounding: s.sched.sounding } : null;
    },
  };
}

/**
 * AFTERGLOW (Rig 2.9, plugin API 1.7 `keys`, D97): which plugins hear the player's notes, on the main page.
 *
 * With nobody listening there is no ear at all: nothing is noted, and the controller tells nobody. While somebody
 * listens, shared/plugin-keys.js holds what sounds and what waits for the next bundle (a second or two), nothing older.
 * Forgotten, with the plugins told (event keys.forget {reason}): a PANIC ('panic'), another song ('song'), a restart of
 * the audio ('audio'). When the last listener's run ends or it stops listening, the ear goes too.
 *
 * What was played is never written down: no console line, no status, no stats, no store; only `emit`.
 * @param {object} o
 * @param {object} o.controller controller.js (onPlayerKeys, events 'action', 'song', 'statechange')
 * @param {{setInterval:Function, clearInterval:Function}} [o.timers]
 * @param {() => number} [o.now] ms
 * @param {(id:string, session:number, name:string, data:object) => void} [o.emit] an event for the plugin (to Swift)
 * @returns {{handle:(from:object, req:object) => object, dispose:() => void, readonly listening:string[],
 *   readonly size:number}}
 */
export function createKeysHost(o) {
  const c = o.controller;
  const timers = o.timers || {
    setInterval: (...a) => globalThis.setInterval(...a),
    clearInterval: (t) => globalThis.clearInterval(t),
  };
  const nowMs = o.now || (() => (globalThis.performance?.now ? globalThis.performance.now() : Date.now()));
  const sec = () => nowMs() / 1000;
  const TICK_MS = 50;
  /** plugin id → {session, t0} */
  const who = new Map();
  let ear = null; // {keys, off, timer}

  const tell = (name, data) => {
    for (const [id, w] of [...who]) {
      try {
        o.emit?.(id, w.session, name, data(w));
      } catch {
        console.warn('[plugins] a keys event could not be sent');
      }
    }
  };
  const tick = () => {
    const t = sec();
    const b = ear.keys.take(t);
    if (b) tell('keys.notes', (w) => bundleFor(b, t, w.t0));
  };
  const forget = (reason) => {
    if (!ear) return;
    ear.keys.forget();
    tell('keys.forget', () => ({ reason }));
  };
  const listen = () => {
    const keys = createKeysEar();
    const off = c.onPlayerKeys((e) => {
      if (e.type === 'on') keys.on(e.note, e.vel, e.src, sec());
      else if (e.type === 'off') keys.off(e.note, e.src, sec());
      else if (e.type === 'pedal') keys.pedal(e.down, sec());
      else { // everything was let go at once
        keys.pedal(false, sec());
        keys.forget();
      }
    });
    ear = { keys, off, timer: timers.setInterval(tick, TICK_MS) };
    ear.timer?.unref?.();
  };
  const deaf = () => {
    if (!ear) return;
    timers.clearInterval(ear.timer);
    ear.off();
    ear.keys.forget();
    ear = null;
  };
  const drop = (id) => {
    who.delete(id);
    if (!who.size) deaf();
  };

  const onAction = (e) => {
    if (e?.detail?.type === 'panic') forget('panic');
  };
  const onSong = () => forget('song');
  const onState = (e) => {
    if (e?.detail?.state === 'restarted') forget('audio');
  };
  c?.addEventListener?.('action', onAction);
  c?.addEventListener?.('song', onSong);
  c?.addEventListener?.('statechange', onState);

  function handle(from, req) {
    const id = from.plugin;
    if (req.op === 'end') {
      if (who.has(id)) drop(id);
      return { ok: true, value: null };
    }
    if (req.op !== 'listen' || typeof req.on !== 'boolean') return { ok: false, error: 'invalid', message: 'keys.listen {on}' };
    if (!req.on) {
      drop(id);
      return { ok: true, value: { listening: false } };
    }
    if (typeof c?.onPlayerKeys !== 'function') {
      return { ok: false, error: 'failed', message: 'this Worship Rig cannot tell what is played' };
    }
    if (who.get(id)?.session !== from.session) who.set(id, { session: from.session, t0: sec() });
    if (!ear) listen();
    return { ok: true, value: { listening: true, now: Math.round((sec() - who.get(id).t0) * 1000) / 1000 } };
  }

  return {
    handle,
    dispose() {
      who.clear();
      deaf();
      c?.removeEventListener?.('action', onAction);
      c?.removeEventListener?.('song', onSong);
      c?.removeEventListener?.('statechange', onState);
    },
    get listening() {
      return [...who.keys()];
    },
    /** How many notes it holds (the tests). */
    get size() {
      return ear ? ear.keys.size : 0;
    },
  };
}

/** SURROUND (D75): a sounds.play / .set call's `pos` as the core takes it ({}: there is none), for a sound {loop}. */
function soundPos(req, sound) {
  if (req.pos === undefined || req.pos === null) return {};
  const secs = Number.isFinite(req.secs) ? { secs: req.secs } : {};
  if (req.pos === 'around') return sound.loop ? { pos: 'around' } : { error: 'pos: around is for a loop' };
  const chk = checkPos(req.pos);
  return chk.ok ? { pos: chk.pos, ...secs } : { error: `pos: ${chk.why}` };
}

/** SOUNDS: how a plugin's sounds give way to the player. */
export const SOUND_RULES = Object.freeze({
  /** the player played: everything fades out over this (unless "Keep playing quietly while I play" is on) */
  playerFadeSec: 2,
  /** ... and with it on: this share of each sound's gain while the player plays */
  duckGain: 0.5,
  duckInSec: 0.5,
  duckOutSec: 3,
});

/**
 * SOUNDS (Rig 2.3, plugin API 1.2 `sounds`, D71): the stop rules of the plugins' recordings, on the main page. The core
 * plays them (controller.pluginSound, by ref; Swift told it the files) and stops them by itself on PANIC and at the end
 * of a Fade out; this keeps which plugin plays what, and:
 *   - 'player': the player plays a note (as createPlayHost): all fade out, or with from.under go on at half gain until
 *     PLAY_CAPS.underHoldSec after the last note;
 *   - 'panic', 'fade': the core's word (its `sound` event, in order with its answers);
 *   - 'audio': the audio restarted;
 *   - Swift's {op:'end'}: the run ended (Swift tells the core itself too). No event then;
 *   - Swift's {op:'fade', secs}: the Mac's pause key (PAUSEKEY, D114): it fades, the plugin hears 'fade'.
 * A song switch changes nothing.
 * @param {object} o
 * @param {object} o.controller controller.js (canPlaySounds, pluginSound, onPlayerNote, events 'sound', 'statechange')
 * @param {{setInterval:Function, clearInterval:Function}} [o.timers]
 * @param {() => number} [o.now] ms
 * @param {(id:string, session:number, name:string, data:object) => void} [o.emit] an event for the plugin (to Swift)
 * @returns {{handle:(from:object, req:object) => Promise<object>, dispose:() => void, readonly playing:object}}
 */
export function createSoundHost(o) {
  const c = o.controller;
  const timers = o.timers || {
    setInterval: (...a) => globalThis.setInterval(...a),
    clearInterval: (t) => globalThis.clearInterval(t),
  };
  const nowMs = o.now || (() => (globalThis.performance?.now ? globalThis.performance.now() : Date.now()));
  const R = SOUND_RULES;
  /** plugin id → {session, under, sounds: sound id → {ref, gain}} */
  const runs = new Map();
  let lastPlayer = -Infinity;
  let duckTimer = null;

  const tell = (id, run, name, data) => {
    try {
      o.emit?.(id, run.session, name, data);
    } catch (err) {
      console.warn('[plugins] a sound event could not be sent', err);
    }
  };
  const quiet = (p) => Promise.resolve(p).catch(() => {});
  const ducked = () => duckTimer !== null;
  const gainOf = (run, gain) => (run.under && ducked() ? gain * R.duckGain : gain);
  const regain = (run, fade) => {
    for (const s of run.sounds.values()) quiet(c.pluginSound('set', { ref: s.ref, gain: gainOf(run, s.gain), fade }));
  };
  const stopAll = (id, run, reason, fade, key = false) => {
    if (!run.sounds.size) return;
    run.sounds.clear();
    if (fade !== null) quiet(c.pluginSound('stop', { owner: id, fade }));
    if (reason) tell(id, run, 'sounds.stopped', key ? { reason, key } : { reason });
  };
  const unduck = () => {
    if (duckTimer === null) return;
    timers.clearInterval(duckTimer);
    duckTimer = null;
    for (const run of runs.values()) if (run.under) regain(run, R.duckOutSec);
  };
  const duck = () => {
    if (ducked()) return;
    duckTimer = timers.setInterval(() => {
      if (nowMs() - lastPlayer >= PLAY_CAPS.underHoldSec * 1000) unduck();
    }, 250);
    duckTimer?.unref?.();
    for (const run of runs.values()) if (run.under) regain(run, R.duckInSec);
  };

  const offPlayer = typeof c?.onPlayerNote === 'function' ? c.onPlayerNote(() => {
    lastPlayer = nowMs();
    let under = false;
    for (const [id, run] of runs) {
      if (!run.sounds.size) continue;
      if (run.under) under = true;
      else stopAll(id, run, 'player', R.playerFadeSec);
    }
    if (under) duck();
  }) : () => {};
  const onSound = (e) => {
    const d = e?.detail || {};
    if (d.state === 'stopped') {
      for (const [id, run] of runs) stopAll(id, run, d.reason === 'fade' ? 'fade' : 'panic', null);
      return;
    }
    for (const [id, run] of runs) {
      for (const [sid, s] of run.sounds) {
        if (s.ref !== d.ref) continue;
        run.sounds.delete(sid);
        return tell(id, run, 'sounds.ended', { id: sid, reason: d.state === 'ended' ? 'end' : 'error' });
      }
    }
  };
  const onState = (e) => {
    if (e?.detail?.state !== 'restarted') return;
    for (const [id, run] of runs) stopAll(id, run, 'audio', 0);
  };
  c?.addEventListener?.('sound', onSound);
  c?.addEventListener?.('statechange', onState);

  const fail = (error, message, more = {}) => ({ ok: false, error, message, ...more });

  /**
   * @param {{plugin:string, session:number, under?:boolean}} from
   * @param {{op:string, id?:string, ref?:string, loop?:boolean, gain?:number, room?:number, fade?:number,
   *   offset?:number, under?:boolean}} req
   */
  async function handle(from, req) {
    const id = from.plugin;
    let run = runs.get(id);
    switch (req.op) {
      case 'play': {
        if (c?.canPlaySounds?.() !== true) return fail('failed', 'this Worship Rig can’t play sounds');
        if (run && run.session !== from.session) { // the same plugin's older run
          stopAll(id, run, null, 0);
          run = null;
        }
        const was = !!run?.sounds.has(req.id);
        if (from.under !== true && nowMs() - lastPlayer < PLAY_CAPS.quietSec * 1000) {
          return fail('busy', 'the player is playing', { was });
        }
        if (!run) runs.set(id, (run = { session: from.session, under: false, sounds: new Map() }));
        run.under = from.under === true;
        if (run.under && nowMs() - lastPlayer < PLAY_CAPS.underHoldSec * 1000) duck();
        const before = run.sounds.get(req.id);
        const mine = { ref: req.ref, gain: req.gain, loop: req.loop === true };
        const where = soundPos(req, mine);
        if (where.error) return fail('invalid', where.error, { was });
        run.sounds.set(req.id, mine);
        try {
          await c.pluginSound('play', { ref: req.ref, loop: req.loop, gain: gainOf(run, req.gain), room: req.room,
            fade: req.fade, offset: req.offset, ...where });
        } catch (err) {
          if (run.sounds.get(req.id) === mine) {
            if (before) run.sounds.set(req.id, before);
            else run.sounds.delete(req.id);
          }
          return fail(err?.code === 'busy' ? 'busy' : 'failed', String(err?.message || 'it can’t be played'), { was });
        }
        return { ok: true, value: null };
      }
      case 'set': {
        const s = run && run.session === from.session ? run.sounds.get(req.id) : null;
        if (!s) return { ok: true, value: { playing: false } };
        const where = soundPos(req, s);
        if (where.error) return fail('invalid', where.error);
        if (Number.isFinite(req.gain)) s.gain = req.gain;
        try {
          const r = await c.pluginSound('set', { ref: s.ref, room: req.room, fade: req.fade, ...where,
            ...(Number.isFinite(req.gain) ? { gain: gainOf(run, req.gain) } : {}) });
          return { ok: true, value: { playing: r?.playing === true } };
        } catch (err) {
          return fail('failed', String(err?.message || 'it failed'));
        }
      }
      case 'stop':
        if (!run || run.session !== from.session) return { ok: true, value: null };
        if (req.id === undefined) stopAll(id, run, null, req.fade);
        else {
          const s = run.sounds.get(req.id);
          run.sounds.delete(req.id);
          if (s) quiet(c.pluginSound('stop', { ref: s.ref, fade: req.fade }));
        }
        return { ok: true, value: null };
      case 'end':
        if (run) {
          stopAll(id, run, null, 0);
          runs.delete(id);
        }
        return { ok: true, value: null };
      case 'fade': // PAUSEKEY (D116): the Mac's pause key, for this one plugin
        if (run) stopAll(id, run, 'fade', req.secs > 0 ? req.secs : 0, true);
        return { ok: true, value: null };
      case 'config':
        if (run) {
          run.under = req.under === true;
          if (ducked()) regain(run, R.duckInSec);
        }
        return { ok: true, value: null };
      default:
        return fail('invalid', 'unknown sound op');
    }
  }

  return {
    handle,
    dispose() {
      if (duckTimer !== null) timers.clearInterval(duckTimer);
      duckTimer = null;
      for (const [id, run] of runs) stopAll(id, run, null, 0);
      runs.clear();
      offPlayer();
      c?.removeEventListener?.('sound', onSound);
      c?.removeEventListener?.('statechange', onState);
    },
    get playing() {
      return Object.fromEntries([...runs].map(([id, r]) => [id, [...r.sounds.keys()]]));
    },
  };
}
