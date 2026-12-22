// FULLER (D82): app/js/shared/quick-timers.js, the timers that keep time while Rig's window is hidden, with a page whose own
// timers run once a second (as WebKit's do), and what uses them: a plugin's notes, a scene's glide, what plugins are told.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQuickTimers, LINGER_MS } from '../../../app/js/shared/quick-timers.js';
import { createPlayHost } from '../../../app/js/plugin-actions.js';

/** A page: hidden, its timers run only on whole seconds; the shell's clock ticks every 40 ms while asked for. */
function world({ hidden = true, clock = true } = {}) {
  let ms = 0;
  let next = 1;
  const own = new Map();
  const w = { hidden, asks: [], now: () => ms, own };
  const add = (fn, wait, every) => {
    own.set(next, { fn, at: ms + wait, every });
    return next++;
  };
  w.quick = createQuickTimers({
    hidden: () => w.hidden, ask: (on) => w.asks.push(on), now: () => ms,
    timers: { setTimeout: (f, t) => add(f, t, null), setInterval: (f, t) => add(f, t, t), clearTimeout: (i) => own.delete(i),
      clearInterval: (i) => own.delete(i) },
  });
  w.advance = (sec) => {
    for (const end = ms + sec * 1000; ms < end;) {
      ms += 10;
      if (!w.hidden || ms % 1000 === 0) {
        for (const [id, t] of [...own]) {
          if (t.at > ms || !own.has(id)) continue;
          if (t.every === null) own.delete(id);
          else t.at = ms + t.every;
          t.fn();
        }
      }
      if (clock && w.asks.at(-1) === true && ms % 40 === 0) w.quick.tick();
    }
  };
  return w;
}

test('hidden: a timeout and an interval keep their time, each runs once, and the clock is let go afterwards', () => {
  const w = world();
  const at = [];
  w.quick.setTimeout(() => at.push(w.now()), 50);
  const beats = [];
  const i = w.quick.setInterval(() => beats.push(w.now()), 100);
  assert.deepEqual(w.asks, [true]);
  w.advance(0.95);
  assert.deepEqual(at, [80], 'at the first tick after its time');
  assert.equal(beats.length, 9);
  w.quick.clearInterval(i);
  assert.equal(w.quick.waiting, 0);
  assert.equal(w.own.size, 0, 'nothing of the page is left behind');
  w.advance(LINGER_MS / 1000 + 0.1);
  assert.deepEqual(w.asks, [true, false]);
  w.quick.setTimeout(() => at.push('gone'), 50);
  assert.deepEqual(w.asks, [true, false, true], 'and asked for again');
});

test('without the shell’s clock, or with the window in front, they are the page’s own timers', () => {
  const late = world({ clock: false });
  const at = [];
  late.quick.setTimeout(() => at.push(late.now()), 50);
  late.advance(1.2);
  assert.deepEqual(at, [1000], 'a hidden page: once a second');
  const w = world({ hidden: false });
  w.quick.setTimeout(() => at.push(w.now()), 50);
  w.advance(1);
  assert.deepEqual([at[1], w.asks], [50, []]);
});

test('the window hides and comes back while one waits', () => {
  const w = world({ hidden: false });
  let n = 0;
  w.quick.setInterval(() => { n += 1; }, 40);
  w.advance(1);
  const seen = n;
  w.hidden = true;
  w.quick.visibility();
  assert.deepEqual(w.asks, [true]);
  w.advance(1);
  assert.ok(n - seen >= 24, `${n - seen} in the hidden second`);
  w.hidden = false;
  w.quick.visibility();
  assert.deepEqual(w.asks, [true, false]);
});

test('one that throws leaves the others alone', (t) => {
  t.mock.method(console, 'error', () => {});
  const w = world();
  let ran = 0;
  w.quick.setTimeout(() => { throw new Error('x'); }, 20);
  w.quick.setTimeout(() => { ran += 1; }, 20);
  w.advance(0.1);
  assert.equal(ran, 1);
});

/** A plugin's melody through the play host: how late each note reaches its time, in ms. */
function melody(w) {
  const got = [];
  const host = createPlayHost({ controller: { pluginNote: (id, on, note, vel, o) => on && got.push(o.when * 1000) },
    engine: { ctx: { get currentTime() { return w.now() / 1000; } } }, now: w.now, timers: w.quick });
  const from = { plugin: 'com.example.any', session: 1 };
  host.handle(from, { op: 'start' });
  const at = [0.5, 0.8, 1.1, 1.45, 1.9, 2.3];
  host.handle(from, { op: 'notes', events: at.map((x, i) => ({ at: x, note: 60 + i, vel: 60, dur: 0.25 })) });
  w.advance(4);
  host.handle(from, { op: 'stop' });
  return got.map((t, i) => Math.round(t - at[i] * 1000));
}

test('a plugin’s notes keep their time in a hidden window', () => {
  assert.deepEqual(melody(world()), [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(melody(world({ hidden: false })), [0, 0, 0, 0, 0, 0]);
  assert.ok(Math.max(...melody(world({ clock: false }))) >= 500, 'what was heard: a note half a second late');
});
