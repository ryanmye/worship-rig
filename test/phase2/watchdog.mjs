// A browser suite that waits for ever (remote-full hung three times on 2026-12-22: idle, no failure, nothing in the log).
// Playwright's evaluate, route.abort, unroute, close and a plain fetch have no time limit of their own, so one answer
// that never comes stops a suite silently. This says where: when no test has ended for `ms`, it prints every call that
// is still waiting (with the test's line), each page's address, requests that have no answer, WebSockets and last
// console lines, and then ends the run as failed.
//   const dog = createWatchdog({ suite: 'remote-full', kill: () => … });
//   dog.browser(await launch(pw));   every page, context, locator and route of it is followed from here
//   dog.step(name);                  a test starts; dog.step(null): it ended
//   dog.stop();                      the suite is done

const KEEP = 12; // console lines kept a page
const now = () => Date.now();
const ago = (t) => `${((now() - t) / 1000).toFixed(1)} s`;

/** The first line of a stack that is a test's own. */
function testLine(stack) {
  const l = String(stack).split('\n').slice(1).find((x) => /\/test\//.test(x) && !/watchdog\.mjs/.test(x));
  return l ? l.trim().replace(/^at /, '').replace(/^.*\/test\//, 'test/').replace(/\)$/, '') : '';
}

/**
 * @param {object} o
 * @param {string} o.suite
 * @param {number} [o.ms]  the longest a test may take without an end (RIG_WATCHDOG_MS overrides it)
 * @param {() => string[]} [o.more]  lines of the suite's own to print
 * @param {() => void} [o.kill]  stops what the suite started (its servers), before the process ends
 * @param {(code:number) => void} [o.exit]
 * @param {(line:string) => void} [o.log]
 */
export function createWatchdog({ suite, ms = Number(process.env.RIG_WATCHDOG_MS) || 60000, more = () => [],
  kill = () => {}, exit = (c) => process.exit(c), log = (l) => console.log(l) }) {
  const calls = new Map(); // id → {what, at, line}
  const pages = [];
  const patched = new WeakSet();
  let id = 0;
  let test = '(before the first test)';
  let since = now();
  let last = '(none)';
  let fired = false;

  /** Follow a promise: listed while it waits. */
  function follow(what, promise, line) {
    const k = (id += 1);
    calls.set(k, { what, at: now(), line });
    const end = () => calls.delete(k);
    promise.then(end, end);
    return promise;
  }
  /** Every method of `obj`'s class that answers with a promise is followed. */
  function patch(obj, name) {
    const proto = Object.getPrototypeOf(obj);
    if (patched.has(proto)) return;
    patched.add(proto);
    for (const k of Object.getOwnPropertyNames(proto)) {
      const d = Object.getOwnPropertyDescriptor(proto, k);
      if (k === 'constructor' || k.startsWith('_') || typeof d.value !== 'function' || !d.writable) continue;
      proto[k] = function followed(...a) {
        const { stack } = new Error();
        const r = d.value.apply(this, a);
        if (r && typeof r.then === 'function' && r !== this) {
          const arg = a.length ? ` ${String(typeof a[0] === 'object' ? '{…}' : a[0]).replace(/\s+/g, ' ').slice(0, 80)}`
            : '';
          follow(`${name}.${k}(${arg.trim()})`, r, testLine(stack));
        }
        return r;
      };
    }
  }
  function page(p) {
    const w = { p, at: now(), n: pages.length, open: new Map(), sockets: [], console: [], failed: [] };
    pages.push(w);
    patch(p, 'page');
    patch(p.mainFrame(), 'frame');
    patch(p.locator('body'), 'locator');
    p.on('request', (r) => w.open.set(r, { url: r.url(), at: now() }));
    p.on('requestfinished', (r) => w.open.delete(r));
    p.on('requestfailed', (r) => {
      w.open.delete(r);
      w.failed.push(`${r.url()} ${r.failure()?.errorText || ''}`);
    });
    p.on('websocket', (s) => {
      const e = { url: s.url(), at: now(), closed: 0, last: now() };
      w.sockets.push(e);
      s.on('close', () => (e.closed = now()));
      s.on('framereceived', () => (e.last = now()));
    });
    p.on('console', (m) => {
      w.console.push(`${m.type()}: ${m.text().slice(0, 200)}`);
      if (w.console.length > KEEP) w.console.shift();
    });
    p.on('crash', () => w.console.push('*** the page crashed'));
  }
  function browser(b) {
    patch(b, 'browser');
    b.on('disconnected', () => log(`  (watchdog: a browser went away during “${test}”)`));
    const make = b.newContext.bind(b);
    b.newContext = async (...a) => {
      const c = await make(...a);
      patch(c, 'context');
      c.on('page', page);
      return c;
    };
    return b;
  }

  function report() {
    const out = [`WATCHDOG ${suite}: no test ended for ${ago(since)}. Now in “${test}”; the last to end was “${last}”.`,
      `  waiting calls (${calls.size}):`];
    for (const c of calls.values()) out.push(`    ${ago(c.at)}  ${c.what}  ${c.line}`);
    for (const w of pages) {
      if (w.p.isClosed()) continue;
      out.push(`  page ${w.n} (${ago(w.at)} old) ${w.p.url()}`);
      for (const r of w.open.values()) out.push(`    no answer for ${ago(r.at)}: ${r.url}`);
      for (const s of w.sockets.slice(-3)) {
        out.push(`    socket ${s.url} ${s.closed ? `closed ${ago(s.closed)} ago` : `open, last message ${ago(s.last)} ago`}`);
      }
      for (const f of w.failed.slice(-4)) out.push(`    failed: ${f}`);
      for (const l of w.console) out.push(`    ${l}`);
    }
    try {
      out.push(...more().map((l) => `  ${l}`));
    } catch (err) {
      out.push(`  (more: ${err && err.message})`);
    }
    return out;
  }
  const timer = setInterval(() => {
    if (fired || now() - since < ms) return;
    fired = true;
    for (const l of report()) log(l);
    log(`\n${suite}: stopped by the watchdog, FAILED`);
    try {
      kill();
    } finally {
      exit(1);
    }
  }, Math.min(1000, ms / 4));

  return {
    browser,
    page,
    /** Follow any promise of the suite's own (a fetch). */
    follow: (what, promise) => follow(what, promise, testLine(new Error().stack)),
    step(name) {
      if (name === null) last = test;
      test = name === null ? `(after “${last}”)` : name;
      since = now();
    },
    report,
    stop: () => clearInterval(timer),
  };
}
