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

// lane PL4: the cleaning moved to shared/plugin-text.js (Settings › Plugins draws the same text); main.js's toast
// still imports it from here
export { cleanPluginText, cleanPluginName };

/** How long the remote-host instance lives with no plugin act (it watches the store while it lives). */
export const IDLE_MS = 60000;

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

  const askSnapshot = () => {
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
    base = typeof o.baseline === 'function' ? lateBaseline(o.baseline) : null;
    host = make({
      store: o.store, controller: o.controller, engine: o.engine || null,
      publish: feed, // lane PL7: the plugins' state (rig.get / rig.subscribe) is this feed, as a phone's is
      reply: () => {}, // the ack is receive()'s return value
      // trusted, the cap (§3.3), and only for a device stamped here this session
      tierOf: (device) => (names.has(device) ? 'trusted' : null),
      baseline: base || undefined,
      onEdited: (e) => {
        if (typeof o.toast === 'function' && isObj(e)) o.toast(`Changed by ${cleanPluginName(names.get(e.device))}`);
      },
    });
  };
  const stop = () => {
    if (idle !== null) timers.clearTimeout(idle);
    idle = null;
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

  return {
    act,
    state,
    /** Lane PL8 (M4): the instance's lag governor now (remote-host `lag()`), or null when there is none. */
    lag: () => (host ? host.lag() : null),
    dispose: () => {
      watched = new Set();
      stop();
    },
    get live() {
      return host !== null;
    },
    get watched() {
      return [...watched];
    },
  };
}
