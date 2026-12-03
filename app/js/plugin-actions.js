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

import { createRemoteHost } from './remote-host.js';
import { lateBaseline } from './remote-mac.js';
import { pluginDevice, pluginGate, pluginMessage } from './shared/plugin-ops.js';

/** How long the remote-host instance lives with no plugin act (it watches the store while it lives). */
export const IDLE_MS = 60000;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const NAME_MAX = 64;

/**
 * Display text for a plugin's name (PL1 review N8: Swift cleaned it already; again here, as a toast is drawn here).
 * @param {*} s
 * @returns {string}
 */
export function cleanPluginName(s) {
  const t = String(typeof s === 'string' ? s : '')
    // C0 / C1 controls and line separators → a space; bidi controls and zero-width marks go
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/[\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g, '')
    .replace(/ {2,}/g, ' ')
    .trim();
  return t.length > NAME_MAX ? `${t.slice(0, NAME_MAX - 1)}…` : t || 'a plugin';
}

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
 * @returns {{act:(from:object, msg:object) => Promise<object>, dispose:() => void, readonly live:boolean}}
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

  const start = () => {
    base = typeof o.baseline === 'function' ? lateBaseline(o.baseline) : null;
    host = make({
      store: o.store, controller: o.controller, engine: o.engine || null,
      publish: () => {}, // no feed: a plugin reads nothing through this instance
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
  };
  const touch = () => {
    if (idle !== null) timers.clearTimeout(idle);
    idle = timers.setTimeout(stop, idleMs);
    idle?.unref?.();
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

  return {
    act,
    dispose: stop,
    get live() {
      return host !== null;
    },
  };
}
