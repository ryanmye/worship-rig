// FULLER (2.6, D82): the page's timers that a player hears or sees the work of, on time also while Rig's window is hidden.
//
// WebKit runs a hidden page's timers about once a second. Most of the page's work can wait that long; a plugin's notes,
// a scene's glide, a learned knob and what the plugins and phones are told can't. Those use these timers: the page's own,
// and while the page is hidden and one is waiting, the shell calls tick() every 40 ms as well (`ask(true)`, the Mac's
// RigPageClock.swift). Whichever comes first runs it, once. With the window in front, and in a shell that has no such
// clock, they are the page's timers and nothing else. Pure: no DOM (main.js passes what it needs).

/** The shell's clock goes on this long after the last timer, so that a run of short ones asks for it once (ms). */
export const LINGER_MS = 1000;

/**
 * @param {object} o
 * @param {() => boolean} o.hidden whether the page is hidden now
 * @param {(on:boolean) => void} o.ask start or stop the shell's clock
 * @param {() => number} [o.now] ms
 * @param {{setTimeout:Function, clearTimeout:Function, setInterval:Function, clearInterval:Function}} [o.timers] the page's
 * @returns {{setTimeout:Function, clearTimeout:Function, setInterval:Function, clearInterval:Function, tick:() => void,
 *   visibility:() => void, readonly waiting:number}} `tick` is the shell's; `visibility` after the page is hidden or shown
 */
export function createQuickTimers(o) {
  const page = o.timers || globalThis;
  const now = o.now || (() => (globalThis.performance?.now ? globalThis.performance.now() : Date.now()));
  /** id → {fn, due, every: ms or null, page: the page's own timer} */
  const waiting = new Map();
  let nextId = 1;
  let asked = false;
  let emptySince = 0;

  const ask = (on) => {
    if (on === asked) return;
    asked = on;
    o.ask(on);
  };
  const check = () => {
    if (waiting.size && o.hidden()) ask(true);
  };
  const clear = (id) => {
    const t = waiting.get(id);
    if (!t) return;
    waiting.delete(id);
    if (t.every === null) page.clearTimeout(t.page);
    else page.clearInterval(t.page);
    if (!waiting.size) emptySince = now();
  };
  const run = (id) => {
    const t = waiting.get(id);
    if (!t) return;
    if (t.every === null) clear(id);
    else t.due = Math.max(t.due + t.every, now());
    t.fn();
  };
  const add = (fn, ms, every) => {
    const id = nextId++;
    const wait = Number.isFinite(ms) && ms > 0 ? ms : 0;
    const t = { fn, due: now() + wait, every: every ? wait : null, page: null };
    waiting.set(id, t);
    t.page = every ? page.setInterval(() => run(id), wait) : page.setTimeout(() => run(id), wait);
    check();
    return id;
  };

  return {
    setTimeout: (fn, ms) => add(fn, ms, false),
    setInterval: (fn, ms) => add(fn, ms, true),
    clearTimeout: clear,
    clearInterval: clear,
    tick() {
      const t = now();
      if (!o.hidden() || (!waiting.size && t - emptySince >= LINGER_MS)) return ask(false);
      const due = [...waiting].filter(([, x]) => x.due <= t).sort((a, b) => a[1].due - b[1].due);
      for (const [id] of due) {
        try {
          run(id);
        } catch (err) {
          console.error('[timers]', err); // the others still run, as the page's own would
        }
      }
      return undefined;
    },
    visibility() {
      if (o.hidden()) check();
      else ask(false);
    },
    get waiting() {
      return waiting.size;
    },
  };
}
