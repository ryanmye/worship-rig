// The full remote's link to the Mac (D49; native/docs/lanes/REMOTE-FULL.md §4.7, §9 step 5, and the Status notes
// of busv2-review rounds 1–4): pairing over HTTP, then one WebSocket speaking bus v2: {auth} → hello (with `have`,
// so a reconnect within the Mac's patch ring gets only what it missed) → welcome → snap / patch / ctl / ev / ack /
// tier / trust / bye. It gives every message an id (PANIC too: an id is allowed there and buys an ack), routes acks
// back to their request, pings, and reconnects.
//
// Close codes it acts on (REMOTE.md §2.4, busv2-review S5, round 3 N3-4):
// - 4001 + reason: the pairing ended. 'removed' / 'forgotten' (the Mac took this device away): the page must never
//   pair again by itself, not from a stored #p= code nor otherwise (it would undo the Remove while the pairing window
//   is open); the state says so and stays until a person enters a code. 'evicted': may offer to pair again.
//   'address-changed' (O4): must pair again. Anything else ('not-paired', 'remote-off'): pair again.
// - 4002 (no auth in time), 1001, a network drop: reconnect with backoff.
// - 1013 ("full", try again later) and 1008 (over the budget): reconnect later, not at once.
// Pure: no DOM. The WebSocket constructor, fetch, storage, timers and the clock are injected (node tests use fakes).

/** Close codes (rig_remote server). */
export const CLOSE = Object.freeze({ NOT_PAIRED: 4001, AUTH_TIMEOUT: 4002, TRY_LATER: 1013, POLICY: 1008,
  TOO_BIG: 1009 });
/** busv2-review S5 / Q3: reasons after which this page never pairs again on its own. */
export const NO_AUTO_PAIR = Object.freeze(['removed', 'forgotten']);
/** The token (and the removed flag) in localStorage; the basic page has its own key. */
export const TOKEN_KEY = 'worship-rig.remote.full.token';
export const BLOCK_KEY = 'worship-rig.remote.full.blocked';
export const T = Object.freeze({
  PING_MS: 10000, // ping a live socket this often
  CHECK_MS: 2500, // views review B1: back in the foreground, a live socket must answer a ping within this
  SILENT_MS: 25000, // nothing heard for this long: the socket is dead, replace it
  OPEN_MS: 8000, // a socket must open and get its welcome this soon
  ACK_MS: 10000, // a request with no ack this long resolves {ok:false, error:'timeout'}
  BACKOFF_MS: [500, 1000, 2000, 4000, 8000], // reconnects in a row
  LATER_MS: 3000, // 1013 / 1008: at least this long before the next try (Retry-After 2 s, plus a margin)
});

/**
 * Round 5 B5-2: a prefix for this page load's request ids (`c<prefix>-<n>`), so a reloaded page (the same device)
 * never reuses the last page's ids: base 36, 8 characters. Math.random is enough (uniqueness, not secrecy).
 */
export function loadPrefix(random = Math.random) {
  let s = '';
  for (let i = 0; i < 8; i++) s += Math.floor(random() * 36).toString(36);
  return s;
}

/** Pairing errors (POST /api/pair) in the words the person reads (as the basic page). */
export function pairMessage(error, status, retryAfter) {
  switch (error) {
    case 'wrong-code': return 'That code is not right. Check Settings › Mac › Remote on the Mac.';
    case 'too-many-tries': return `Too many tries. Wait ${retryAfter || 60} seconds.`;
    case 'paused': return `Too many tries. Wait ${retryAfter || 60} seconds, then use the new code on the Mac.`;
    case 'bad-code-format': return 'The code is 6 digits.';
    case 'pairing-closed':
      return 'Pairing is closed. On the Mac, press New code in Settings › Mac › Remote, then try again.';
    case 'too-many-phones':
      return 'Eight devices are paired and in use. On the Mac, remove one in Settings › Mac › Remote, then try '
        + 'again.';
    default:
      return status === 0 ? 'Can’t reach the Mac. Is this device on the same Wi-Fi?' : `Pairing failed (${status}).`;
  }
}

/** What the person reads after the Mac ended this device's pairing (bye / close 4001 reason). */
export function endedMessage(reason) {
  switch (reason) {
    // Ryan 2026-11-29: a Remove closes the pairing window until New code
    case 'removed': return 'This device was removed at the Mac. To pair it again, press New code on the Mac, then '
      + 'enter the new code.';
    case 'forgotten': return 'The Mac forgot all devices. Enter the code to pair again.';
    case 'evicted': return 'Another device took this one’s place. Pair again to come back.';
    case 'address-changed': return 'This device’s Wi-Fi address changed. Pair again (and ask for full access again).';
    case 'remote-off': return 'The remote was switched off at the Mac.';
    default: return 'This device isn’t paired any more. Enter the code again.';
  }
}

const safeStorage = (s) => ({
  get: (k) => {
    try {
      return s ? s.getItem(k) : null;
    } catch {
      return null;
    }
  },
  set: (k, v) => {
    try {
      if (!s) return;
      if (v === null || v === undefined) s.removeItem(k);
      else s.setItem(k, v);
    } catch {
      /* private mode: memory only */
    }
  },
});

/**
 * @param {object} o
 * @param {() => string} o.wsUrl the WebSocket URL (`ws://<host>/ws`)
 * @param {Function} o.WebSocket the constructor
 * @param {Function} [o.fetch] for /api/pair
 * @param {Storage} [o.storage] localStorage (token, removed flag)
 * @param {() => string} [o.name] this device's name for hello (≤ 40 code points; the Mac cleans it)
 * @param {() => (number|null)} [o.have] the seq of the base this page holds (hello.have)
 * @param {(msg:object) => void} o.onMessage every message but ack / pong / welcome
 * @param {{setTimeout:Function, clearTimeout:Function}} [o.timers]
 * @param {() => number} [o.now]
 * @returns {object} the transport (an EventTarget: 'state', 'welcome', 'tier', 'trust', 'ended')
 */
export function createTransport(o) {
  const api = new EventTarget();
  const timers = o.timers || {
    setTimeout: (...a) => globalThis.setTimeout(...a),
    clearTimeout: (t) => globalThis.clearTimeout(t),
  };
  const now = o.now || (() => Date.now());
  const store = safeStorage(o.storage === undefined ? globalThis.localStorage : o.storage);
  let memToken = null;
  let ws = null;
  let state = 'idle'; // idle | unpaired | blocked | connecting | live | waiting (retry later)
  let ended = null; // the last end reason ('removed', …)
  let welcome = null;
  let helloSent = false; // on this socket
  let tries = 0;
  let retryTimer = null;
  let pingTimer = null;
  let openTimer = null;
  let heard = 0;
  let seq = 0;
  const prefix = o.idPrefix || loadPrefix(); // round 5 B5-2
  let stopped = false;
  let lastClose = null;
  const pending = new Map(); // id → {resolve, timer}

  const emit = (type, detail) => api.dispatchEvent(Object.assign(new Event(type), { detail }));
  const setState = (s, detail = {}) => {
    if (s === state && !detail.force) return;
    state = s;
    emit('state', { state: s, ...detail });
  };
  const getToken = () => store.get(TOKEN_KEY) || memToken;
  const setToken = (t) => {
    memToken = t || null;
    store.set(TOKEN_KEY, t || null);
  };
  const blocked = () => store.get(BLOCK_KEY);

  function clearTimers() {
    for (const t of [retryTimer, pingTimer, openTimer]) if (t !== null) timers.clearTimeout(t);
    retryTimer = pingTimer = openTimer = null;
  }
  /** Every request still waiting gets {ok:false, error}: nothing waits for an ack across sockets. */
  function failPending(error) {
    for (const [, p] of pending) {
      timers.clearTimeout(p.timer);
      p.resolve({ t: 'ack', id: p.id, ok: false, error });
    }
    pending.clear();
  }
  function drop() {
    const s = ws;
    ws = null;
    welcome = null;
    helloSent = false;
    clearTimers();
    if (s) {
      s.onopen = s.onmessage = s.onclose = s.onerror = null;
      try {
        s.close();
      } catch {
        /* already closed */
      }
    }
    failPending('offline');
  }

  function schedule(ms) {
    if (stopped || retryTimer !== null) return;
    retryTimer = timers.setTimeout(() => {
      retryTimer = null;
      connect();
    }, ms);
  }
  function ping() {
    pingTimer = timers.setTimeout(() => {
      pingTimer = null;
      if (!ws) return;
      if (now() - heard >= T.SILENT_MS) { // a ping left unanswered: Wi-Fi gone, the Mac asleep
        lastClose = { code: 0, reason: 'silent' };
        drop();
        setState('connecting', { why: 'silent' });
        schedule(T.BACKOFF_MS[0]);
        return;
      }
      rawSend({ t: 'ping' });
      ping();
    }, T.PING_MS);
  }

  function rawSend(msg) {
    if (!ws || ws.readyState !== 1) return false;
    try {
      ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  function onMessage(e) {
    heard = now();
    let m;
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    }
    if (!m || typeof m !== 'object') return;
    if (!m.t) { // the v1 view the server sends after auth: now hello (bus v2)
      if (!helloSent) {
        helloSent = true;
        rawSend({ t: 'hello', v: 2, have: o.have ? o.have() : null, name: o.name ? o.name() : '' });
      }
      return;
    }
    switch (m.t) {
      case 'welcome':
        welcome = m;
        tries = 0;
        if (openTimer !== null) timers.clearTimeout(openTimer);
        openTimer = null;
        store.set(BLOCK_KEY, null);
        ended = null;
        setState('live', { force: true, tier: m.tier });
        emit('welcome', m);
        return;
      case 'ack': {
        const p = pending.get(m.id);
        if (!p) return;
        pending.delete(m.id);
        timers.clearTimeout(p.timer);
        p.resolve(m);
        return;
      }
      case 'pong':
        return;
      case 'tier':
        if (welcome) welcome = { ...welcome, tier: m.tier };
        emit('tier', m);
        return;
      case 'trust':
        emit('trust', m);
        return;
      case 'bye':
        ended = typeof m.reason === 'string' ? m.reason : 'not-paired';
        return; // the close (4001) follows
      default:
        o.onMessage(m);
    }
  }

  function onClose(e) {
    const code = e && e.code;
    const reason = (e && e.reason) || ended || '';
    lastClose = { code, reason };
    drop();
    if (stopped) return;
    if (code === CLOSE.NOT_PAIRED) {
      const why = ended || reason || 'not-paired';
      ended = why;
      setToken(null);
      // busv2-review S5 / Q3: after a Remove or Forget all, never pair again by ourselves
      if (NO_AUTO_PAIR.includes(why)) {
        store.set(BLOCK_KEY, why);
        setState('blocked', { reason: why, message: endedMessage(why) });
      } else {
        setState('unpaired', { reason: why, message: endedMessage(why) });
      }
      emit('ended', { reason: why });
      return;
    }
    tries += 1;
    if (code === CLOSE.TRY_LATER || code === CLOSE.POLICY) {
      setState('waiting', { code, why: code === CLOSE.TRY_LATER ? 'full' : 'busy' });
      schedule(Math.max(T.LATER_MS, T.BACKOFF_MS[Math.min(tries, T.BACKOFF_MS.length) - 1]));
      return;
    }
    setState('connecting', { code });
    schedule(T.BACKOFF_MS[Math.min(tries, T.BACKOFF_MS.length) - 1]);
  }

  function connect() {
    if (stopped) return;
    const token = getToken();
    if (!token) {
      const b = blocked();
      if (b) setState('blocked', { reason: b, message: endedMessage(b) });
      else setState('unpaired', { reason: null, message: '' });
      return;
    }
    drop();
    setState('connecting');
    let s;
    try {
      s = new o.WebSocket(o.wsUrl());
    } catch {
      tries += 1;
      schedule(T.BACKOFF_MS[Math.min(tries, T.BACKOFF_MS.length) - 1]);
      return;
    }
    ws = s;
    heard = now();
    s.onopen = () => {
      heard = now();
      s.send(JSON.stringify({ auth: token }));
      ping();
    };
    s.onmessage = onMessage;
    s.onerror = () => {};
    s.onclose = onClose;
    openTimer = timers.setTimeout(() => { // never opened, or no welcome: try again
      openTimer = null;
      if (ws === s && !welcome) {
        lastClose = { code: 0, reason: 'open-timeout' };
        drop();
        tries += 1;
        setState('connecting', { why: 'timeout' });
        schedule(T.BACKOFF_MS[Math.min(tries, T.BACKOFF_MS.length) - 1]);
      }
    }, T.OPEN_MS);
  }

  /**
   * Send a message that wants an answer: gets an id (c<load prefix>-1, -2, …), resolves with its ack (or
   * {ok:false, error:'offline' | 'timeout'}). Every message but PANIC must have one (busv2-review round 2), and
   * PANIC may.
   * @param {object} msg without id
   * @returns {Promise<{t:'ack', id:string, ok:boolean, error?:string, ret?:*}>}
   */
  api.request = (msg) => {
    seq += 1;
    const id = `c${prefix}-${seq}`; // ≤ 32 of [A-Za-z0-9_-] (the server's id rule) for 10^20 requests
    return new Promise((resolve) => {
      if (!welcome || !rawSend({ ...msg, id })) {
        resolve({ t: 'ack', id, ok: false, error: 'offline' });
        return;
      }
      const timer = timers.setTimeout(() => {
        pending.delete(id);
        resolve({ t: 'ack', id, ok: false, error: 'timeout' });
      }, T.ACK_MS);
      pending.set(id, { id, resolve, timer });
    });
  };
  /** Send without an answer (trust, sub). @returns {boolean} sent */
  api.send = (msg) => !!welcome && rawSend(msg);

  /**
   * Pair with the 6-digit code (POST /api/pair), then connect. A person's act: also lifts the removed block.
   * @param {string} code
   * @returns {Promise<{ok:boolean, message?:string}>}
   */
  api.pair = async (code) => {
    let status = 0;
    let data = null;
    let retryAfter = null;
    try {
      const r = await o.fetch('/api/pair', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
      });
      status = r.status;
      retryAfter = r.headers && typeof r.headers.get === 'function' ? r.headers.get('Retry-After') : null;
      data = await r.json().catch(() => null);
    } catch {
      status = 0;
    }
    if (status === 200 && data && typeof data.token === 'string') {
      setToken(data.token);
      store.set(BLOCK_KEY, null);
      ended = null;
      tries = 0;
      connect();
      return { ok: true };
    }
    return { ok: false, message: pairMessage(data && data.error, status, retryAfter) };
  };
  /** Connect with the stored token, if any (else state 'unpaired' or 'blocked'). */
  api.start = () => {
    stopped = false;
    connect();
  };
  /** Reconnect now (the page came back to the foreground). */
  api.reconnect = () => {
    if (stopped || state === 'blocked' || state === 'unpaired') return;
    if (retryTimer !== null) timers.clearTimeout(retryTimer);
    retryTimer = null;
    connect();
  };
  /**
   * Views review B1: the page came back to the foreground. A socket that is not live reconnects now; a live one is
   * pinged and kept when anything is heard within CHECK_MS (dropping a healthy socket on every visibility change sent
   * a phone through 'connecting' and a fresh welcome each time it came back from Messages).
   * @returns {'reconnect'|'checking'|'none'}
   */
  api.check = () => {
    if (stopped || state === 'blocked' || state === 'unpaired') return 'none';
    if (state !== 'live' || !ws || ws.readyState !== 1) {
      api.reconnect();
      return 'reconnect';
    }
    const asked = now();
    rawSend({ t: 'ping' });
    timers.setTimeout(() => {
      if (stopped || state !== 'live' || heard >= asked) return;
      lastClose = { code: 0, reason: 'silent' };
      drop();
      setState('connecting', { why: 'silent' });
      connect();
    }, T.CHECK_MS);
    return 'checking';
  };
  api.stop = () => {
    stopped = true;
    drop();
    setState('idle');
  };
  Object.defineProperties(api, {
    idPrefix: { get: () => prefix },
    state: { get: () => state },
    welcome: { get: () => welcome },
    tier: { get: () => (welcome ? welcome.tier : null) },
    device: { get: () => (welcome ? welcome.device : null) },
    ended: { get: () => ended },
    blocked: { get: () => blocked() },
    paired: { get: () => !!getToken() },
    lastClose: { get: () => lastClose },
  });
  return api;
}

/**
 * The QR link's pairing code (REMOTE-FULL §4.12; busv2-review S5 / Q3; round 5 S5-1): it may pair this device once,
 * by itself, only if the device has no pairing now and was not removed or forgotten at the Mac. It is disarmed by the
 * first welcome (the device was paired already: an old pairing that later ends must never be undone by a code that
 * sat in this page) and by the first unpaired state (used, or only offered: evicted / address-changed / blocked).
 * @param {object} transport
 * @param {string|null} code
 * @returns {{readonly armed:boolean}}
 */
export function armQrCode(transport, code) {
  let armed = !!code;
  const disarm = () => {
    armed = false;
    transport.removeEventListener('welcome', disarm);
    transport.removeEventListener('state', onState);
  };
  function onState(e) {
    const d = e.detail || {};
    if (d.state !== 'unpaired' || !armed) return;
    disarm();
    if (NO_AUTO_PAIR.includes(d.reason) || transport.blocked) return;
    if (d.reason === 'evicted' || d.reason === 'address-changed') return; // offered (the shell fills it in)
    transport.pair(code);
  }
  if (armed) {
    transport.addEventListener('welcome', disarm);
    transport.addEventListener('state', onState);
  }
  return { get armed() { return armed; } };
}
