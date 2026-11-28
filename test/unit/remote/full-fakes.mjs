// Fakes for the full remote's page core tests (REMOTE-FULL §6 "node:test", §9 step 5): a WebSocket the test drives
// as the Mac's server would, a fetch for /api/pair, timers on a fake clock, and a Storage.

/** A manual clock with setTimeout / clearTimeout; advance(ms) runs what is due, in order. */
export function fakeClock() {
  let t = 1000;
  let next = 1;
  const due = new Map(); // id → {at, fn}
  const clock = {
    now: () => t,
    timers: {
      setTimeout(fn, ms = 0) {
        const id = next++;
        due.set(id, { at: t + Math.max(0, ms), fn });
        return id;
      },
      clearTimeout(id) {
        due.delete(id);
      },
    },
    /** Run every timer due within `ms` (and the ones they schedule inside it). */
    advance(ms) {
      const end = t + ms;
      for (;;) {
        let id = null;
        let at = Infinity;
        for (const [k, v] of due) if (v.at <= end && v.at < at) [id, at] = [k, v.at];
        if (id === null) break;
        const { fn } = due.get(id);
        due.delete(id);
        t = Math.max(t, at);
        fn();
      }
      t = end;
    },
    pending: () => due.size,
  };
  return clock;
}

/** A Storage on a Map. */
export function fakeStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
    _map: m,
  };
}

/**
 * A WebSocket class whose instances the test plays the server for: `FakeWS.last` is the newest socket; `sock.open()`,
 * `sock.recv(obj)` (a server message), `sock.close(code, reason)` (the server closes), `sock.sent` (parsed).
 */
export function fakeWebSocketClass() {
  class FakeWS {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      this.closedByClient = false;
      FakeWS.all.push(this);
      FakeWS.last = this;
    }
    send(text) {
      if (this.readyState !== 1) throw new Error('not open');
      this.sent.push(JSON.parse(text));
    }
    close() {
      this.closedByClient = true;
      this.readyState = 3;
    }
    // the test's side
    open() {
      this.readyState = 1;
      this.onopen?.({});
    }
    recv(obj) {
      this.onmessage?.({ data: JSON.stringify(obj) });
    }
    serverClose(code, reason = '') {
      this.readyState = 3;
      this.onclose?.({ code, reason });
    }
    /** Open, answer the auth with the v1 view and the hello with a welcome. */
    handshake(welcome = {}) {
      this.open();
      this.recv({ seq: 1, ready: true });
      const w = { t: 'welcome', v: 2, device: 'd1', tier: 'control', name: 'Phone', seq: 0, check: null, ...welcome };
      this.recv(w);
      return w;
    }
    sentOf(t) {
      return this.sent.filter((m) => m.t === t);
    }
  }
  FakeWS.all = [];
  FakeWS.last = null;
  return FakeWS;
}

/** A fetch for POST /api/pair: answers with `reply(body)` → {status, json, headers?}. */
export function fakeFetch(reply) {
  const calls = [];
  const fn = async (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    const r = reply(body, url);
    if (r instanceof Error) throw r;
    return {
      status: r.status,
      headers: { get: (k) => (r.headers || {})[k] ?? null },
      json: async () => r.json,
    };
  };
  fn.calls = calls;
  return fn;
}
