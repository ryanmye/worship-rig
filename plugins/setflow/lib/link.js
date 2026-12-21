// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Ryan Ye
//
// The connection to a SetFlow host, through Rig's net broker (api.md §9.4: net.ws.*, net.http; the page itself has
// no network). One WebSocket, opened to the `host` setting on the port the manifest's `net` entry grants; a musician's
// hello; every message handed to `onMessage`. When it drops it reconnects with backoff (1, 2, 5, 10, 10… s) and
// never touches Rig's audio itself (keepPlayingOnDisconnect, D39). HTTP for the session's sections and the
// controller's two POSTs.

import { WS_PATH, parseMessage } from './setflow.js';

export const BACKOFF_MS = Object.freeze([1000, 2000, 5000, 10000]);
/** SetFlow's default port (its server's PORT); the manifest's grant wins. */
export const DEFAULT_PORT = 5280;
/** Rig's net.http limit is 1 a second (api.md §12): requests are spaced at least this far apart. */
const HTTP_GAP_MS = 1100;
/**
 * At most this many requests wait their turn; more are refused at once (`busy`). The plugin makes one sections fetch
 * at a time and one press's POST at a time, so this is reached only by a fault, and a press never waits seconds
 * behind a backlog (review S6).
 */
const HTTP_MAX_WAITING = 4;

/**
 * The port a `net` grant allows for `proto` on the `$setting:host` entry (so the manifest is the one place it is
 * written), or SetFlow's default.
 * @param {*} grants welcome.grants
 * @param {string} proto 'ws' | 'http'
 * @returns {number}
 */
export function grantedPort(grants, proto) {
  const net = grants && Array.isArray(grants.net) ? grants.net : [];
  const e = net.find((x) => x && x.proto === proto && x.host === '$setting:host' && Number.isInteger(x.port));
  return e ? e.port : DEFAULT_PORT;
}

/**
 * Why Rig refused the host (a `scope` refusal), in the status line's words: the broker's own message, which says
 * which rule it was ("the host (public) is not on the local network", …). SetFlow on the Rig Mac itself is allowed
 * since Rig 2.1 (permissions.md `net`, "This Mac": a lan entry's declared port), so a refusal is never the old
 * blanket "the host is this Mac", and guessing the reason sent the user the wrong way (lane SETFLOWTEST).
 * @param {*} message the broker's message
 * @returns {string}
 */
export function scopeWhy(message) {
  const m = typeof message === 'string' ? message.trim().slice(0, 200) : '';
  // as it is, no prefix: the status line is cut at 80 characters, and Rig's words already say what was refused
  return m || 'that address is not on the local network';
}

/** A host as a URL authority: an IPv6 literal goes in brackets. */
const authority = (host, port) => `${host.includes(':') ? `[${host}]` : host}:${port}`;

export class SetFlowLink {
  /**
   * @param {object} o
   * @param {(method: string, args: object) => Promise<*>} o.call the SDK's call
   * @param {() => object} o.settings
   * @param {object} o.grants
   * @param {string} o.clientId
   * @param {(msg: object) => void} o.onMessage a parsed SetFlow message
   * @param {(state: 'connecting'|'open'|'retrying'|'bad-config', detail: string, why?: string) => void} o.onState
   *   detail: the status line's words; why: a retry's reason alone (the panel's "Not reachable" line)
   * @param {(level: string, text: string) => void} o.log
   * @param {number[]} [o.backoff]
   * @param {(fn: Function, ms: number) => *} [o.setTimer]
   * @param {(t: *) => void} [o.clearTimer]
   * @param {() => number} [o.now]
   */
  constructor(o) {
    this.o = o;
    this.backoff = o.backoff || BACKOFF_MS;
    this.setTimer = o.setTimer || ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = o.clearTimer || ((t) => clearTimeout(t));
    this.now = o.now || (() => Date.now());
    this.sock = null;
    this.state = 'idle';
    this.attempt = 0;
    this.retryTimer = null;
    this.stopped = false;
    this.gen = 0; // bumped on every (re)connect and stop: a late answer from an older attempt is ignored
    this.httpChain = Promise.resolve();
    this.httpWaiting = 0;
    this.lastHttp = -Infinity;
    this.stats = { opens: 0, closes: 0, messages: 0, bad: 0 };
  }

  get host() {
    const h = this.o.settings().host;
    return typeof h === 'string' && h.trim() ? h.trim() : null;
  }

  get wsUrl() {
    return `ws://${authority(this.host, grantedPort(this.o.grants, 'ws'))}${WS_PATH}`;
  }

  /** @param {string} path */
  httpUrl(path) {
    return `http://${authority(this.host, grantedPort(this.o.grants, 'http'))}${path}`;
  }

  /** Connect now (or again, after a settings change). */
  async connect() {
    const gen = ++this.gen;
    this.clearTimer(this.retryTimer);
    this.retryTimer = null;
    if (this.sock) this.closeQuietly();
    if (this.stopped) return;
    if (!this.host) {
      this.state = 'bad-config';
      this.o.onState('bad-config', 'Set the SetFlow host in the settings');
      return;
    }
    this.state = 'connecting';
    this.o.onState('connecting', `Connecting to ${this.host}`);
    let sock;
    try {
      ({ sock } = await this.o.call('net.ws.open', { url: this.wsUrl }));
    } catch (e) {
      if (gen !== this.gen) return;
      // invalid / no-permission / scope: the host setting can't be reached as asked; still retried (the user may fix
      // the network), but the status says why
      return this.retry(e && e.code === 'scope' ? scopeWhy(e.message) : (e && e.message) || 'failed');
    }
    if (gen !== this.gen || this.stopped) {
      this.o.call('net.ws.close', { sock }).catch(() => {});
      return;
    }
    this.sock = sock;
    this.attempt = 0;
    this.state = 'open';
    this.stats.opens++;
    this.send({ type: 'hello', clientId: this.o.clientId, role: 'musician' });
    this.o.onState('open', `Connected to ${this.host}`);
  }

  /** A net.ws.message event. */
  onWsMessage(data) {
    if (!data || data.sock !== this.sock) return;
    this.stats.messages++;
    const m = parseMessage(data.text);
    if (!m) {
      this.stats.bad++;
      return;
    }
    this.o.onMessage(m);
  }

  /**
   * A net.ws.closed event: SetFlow went away, or Rig closed the socket (a limit). Returns whether it was this link's
   * socket: a close for an older one (already replaced) means nothing to the follower (review N5).
   * @returns {boolean}
   */
  onWsClosed(data) {
    if (!data || data.sock !== this.sock) return false;
    this.sock = null;
    this.stats.closes++;
    if (this.stopped) return true;
    const why = data.reason ? `closed (${data.code || ''} ${data.reason})` : 'SetFlow went away';
    this.retry(why);
    return true;
  }

  retry(why) {
    if (this.stopped) return;
    const ms = this.backoff[Math.min(this.attempt, this.backoff.length - 1)];
    this.attempt++;
    this.state = 'retrying';
    this.o.onState('retrying', `SetFlow lost (${why}); still playing. Retrying in ${Math.round(ms / 1000)} s`, why);
    this.clearTimer(this.retryTimer);
    const gen = this.gen;
    this.retryTimer = this.setTimer(() => {
      if (gen === this.gen) this.connect();
    }, ms);
  }

  /**
   * Send one JSON message on the socket. Resolves false when there is no socket.
   * @param {object} msg
   * @returns {Promise<boolean>}
   */
  async send(msg) {
    if (!this.sock) return false;
    try {
      await this.o.call('net.ws.send', { sock: this.sock, text: JSON.stringify(msg) });
      return true;
    } catch (e) {
      this.o.log('warn', `send ${msg.type}: ${e && e.code}`);
      return false;
    }
  }

  /**
   * One HTTP request to SetFlow, spaced under Rig's 1-a-second limit. Resolves {status, json}; rejects with the
   * broker's RigError.
   * @param {string} path
   * @param {{method?: string, body?: object, guard?: () => void}} [o] guard: called when the request's turn comes,
   *   just before it goes; a throw cancels it (the request may have waited over a second in the queue)
   */
  http(path, { method = 'GET', body, guard } = {}) {
    if (this.httpWaiting >= HTTP_MAX_WAITING) {
      return Promise.reject(Object.assign(new Error('too many SetFlow requests waiting'), { code: 'busy' }));
    }
    this.httpWaiting++;
    const run = async () => {
      this.httpWaiting--;
      const wait = this.lastHttp + HTTP_GAP_MS - this.now();
      if (wait > 0) await new Promise((r) => this.setTimer(r, wait));
      if (guard) guard();
      this.lastHttp = this.now();
      const args = { url: this.httpUrl(path), method };
      if (body !== undefined) {
        args.headers = { 'content-type': 'application/json' };
        args.body = JSON.stringify(body);
      }
      const r = await this.o.call('net.http', args);
      let json = null;
      try {
        json = JSON.parse(r.body);
      } catch {
        // not JSON: the caller looks at the status
      }
      return { status: r.status, json };
    };
    const p = this.httpChain.then(run, run);
    this.httpChain = p.catch(() => {});
    return p;
  }

  closeQuietly() {
    const sock = this.sock;
    this.sock = null;
    if (sock) this.o.call('net.ws.close', { sock }).catch(() => {});
  }

  /** Stop for good (the plugin is stopping): no reconnect. */
  stop() {
    this.stopped = true;
    this.gen++;
    this.clearTimer(this.retryTimer);
    this.retryTimer = null;
    this.closeQuietly();
  }

  /** The Mac woke (system.wake, api.md §10): reconnect now rather than at the next backoff step. */
  wake() {
    if (this.stopped) return;
    this.attempt = 0;
    this.connect();
  }
}
