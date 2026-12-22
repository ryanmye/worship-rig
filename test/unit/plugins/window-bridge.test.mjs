// WINDOW (Rig 2.3, plugin API 1.2, D70): the two scripts of a plugin window's page, app/js/native-plugin/
// window-channel.js (isolated world) and window-page.js (page world), run together over a small fake page. What the
// real WebKit does with them is the self-test's (RigSelfTestWindow.swift).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const src = (f) => fs.readFileSync(path.join(root, 'app/js/native-plugin', f), 'utf8');
const CHANNEL = src('window-channel.js');
const PAGE = src('window-page.js');

/** A synchronous MessageChannel. */
class Port {
  postMessage(s) {
    const o = this.other;
    if (o.onmessage) o.onmessage({ data: s });
    else (o.held ||= []).push(s);
  }
}
class Channel {
  constructor() {
    this.port1 = new Port();
    this.port2 = new Port();
    this.port1.other = this.port2;
    this.port2.other = this.port1;
  }
}

/** The page: both worlds see one window's events and clock; only the isolated one has the native handler. */
function page({ cfg = {}, isolatedOnly = {}, define = () => {}, top = true } = {}) {
  const x = { frames: [], t: 1000, listeners: [], pagePort: null };
  const shared = {
    performance: { now: () => x.t }, TextEncoder, MessageChannel: Channel, console: { error() {} },
    addEventListener: (type, fn) => x.listeners.push({ type, fn }),
    removeEventListener: (type, fn) => { x.listeners = x.listeners.filter((l) => l.type !== type || l.fn !== fn); },
    postMessage: (data, _to, ports) => x.fire('message', { data, ports }),
    navigator: {},
  };
  x.fire = (type, e = {}) => {
    const ev = { prevented: false, stopped: false, ...e, preventDefault() { ev.prevented = true; },
      stopImmediatePropagation() { ev.stopped = true; } };
    for (const l of [...x.listeners]) if (l.type === type && !ev.stopped) l.fn(ev);
    return ev;
  };
  const world = (extra) => {
    const g = vm.createContext({ ...shared, ...extra });
    g.window = g;
    g.top = top ? g : {};
    vm.runInContext(`var __rigWindowChannelConfig = ${JSON.stringify(cfg)};`, g);
    return g;
  };
  x.page = world({});
  x.iso = world({ webkit: { messageHandlers: { rigPluginWindow: { postMessage: (f) => x.frames.push(f) } } },
    ...isolatedOnly });
  define(x.iso);
  // page.js first: it listens before the port is posted, as WebKit's order of tasks gives it
  vm.runInContext(PAGE, x.page);
  vm.runInContext(CHANNEL, x.iso);
  x.msgs = () => x.frames.filter((f) => f.k === 'msg').map((f) => f.s);
  return x;
}

test('the page gets rigWindow {send, onMessage} and nothing else of Rig\'s', () => {
  const x = page();
  assert.deepEqual(Object.keys(x.page.rigWindow).sort(), ['onMessage', 'send']);
  assert.ok(Object.isFrozen(x.page.rigWindow));
  assert.equal(x.page.webkit, undefined);
  assert.equal(x.page.__rigWindowIn, undefined);
  assert.throws(() => vm.runInContext('"use strict"; window.rigWindow = 1;', x.page), /read.only|Cannot/i);
});

test('the first frame says what the page has of what must be off', () => {
  assert.deepEqual({ ...page().frames[0] }, { k: 'up', rtc: 'undefined', wt: 'undefined', md: 'undefined', sp: 'undefined',
    ac: 'undefined', cb: 'undefined', sh: 'undefined' });
  const y = page({ isolatedOnly: { webkitAudioContext: function () {}, navigator: { clipboard: {}, share() {} } } });
  assert.deepEqual([y.frames[0].ac, y.frames[0].cb, y.frames[0].sh], ['function', 'object', 'function']);
  let read = false; // reading it ends the page on macOS 15 (channel.js, lane PLCI)
  const z = page({ define: (g) => Object.defineProperty(g, 'speechSynthesis', { get() { read = true; return {}; } }) });
  assert.deepEqual([z.frames[0].sp, read], ['present', false]);
});

test('both ways: send reaches the host as JSON text; a message reaches every onMessage', () => {
  const x = page();
  assert.equal(x.page.rigWindow.send({ a: [1, 'é'] }), true);
  assert.deepEqual(x.msgs(), ['{"a":[1,"é"]}']);
  const got = [];
  x.iso.__rigWindowIn('{"n":1}'); // before anyone listens: kept
  const off = x.page.rigWindow.onMessage((d) => got.push(['a', d.n]));
  x.page.rigWindow.onMessage(() => { throw new Error('its own bug'); });
  x.page.rigWindow.onMessage((d) => got.push(['b', d.n]));
  x.iso.__rigWindowIn('{"n":2}');
  off();
  x.iso.__rigWindowIn('{"n":3}');
  assert.deepEqual(got, [['a', 1], ['a', 2], ['b', 2], ['b', 3]]);
  assert.throws(() => x.page.rigWindow.onMessage('x'), /function/);
});

test('early messages: the newest 120 wait', () => {
  const x = page();
  for (let i = 0; i < 130; i++) x.iso.__rigWindowIn(String(i));
  const got = [];
  x.page.rigWindow.onMessage((d) => got.push(d));
  assert.deepEqual([got.length, got[0], got.at(-1)], [120, 10, 129]);
});

test('send says false for what isn\'t JSON, is too large, or is over the rate', () => {
  const x = page({ cfg: { rate: 60, burst: 120, maxBytes: 100 } });
  const w = x.page.rigWindow;
  const loop = {};
  loop.loop = loop;
  assert.deepEqual([w.send(undefined), w.send(() => {}), w.send(loop), w.send('x'.repeat(99))], [false, false, false, false]);
  assert.equal(w.send('é'.repeat(60)), false, 'bytes, not characters');
  assert.equal(w.send('x'.repeat(98)), true);
  let n = 1;
  for (let i = 0; i < 300; i++) if (w.send(i)) n += 1;
  assert.equal(n, 120);
  x.t += 500;
  n = 0;
  for (let i = 0; i < 300; i++) if (w.send(i)) n += 1;
  assert.equal(n, 30, '60 a second');
});

test('a page that goes round rigWindow meets the same limits in the isolated world', () => {
  // the page takes the port for itself, as a script of its own could
  const x = page({ cfg: { rate: 60, burst: 120, maxBytes: 100 } });
  let mine = null;
  x.listeners = [{ type: 'message', fn: (e) => { mine = e.ports?.[0]; } }];
  const iso = vm.createContext({ performance: { now: () => x.t }, TextEncoder, MessageChannel: Channel, navigator: {},
    addEventListener() {}, postMessage: (data, _t, ports) => x.fire('message', { data, ports }),
    webkit: { messageHandlers: { rigPluginWindow: { postMessage: (f) => x.frames.push(f) } } } });
  iso.window = iso;
  iso.top = iso;
  vm.runInContext('var __rigWindowChannelConfig = {rate: 60, burst: 120, maxBytes: 100};', iso);
  vm.runInContext(CHANNEL, iso);
  assert.ok(mine);
  x.frames.length = 0;
  mine.postMessage({ not: 'text' });
  mine.postMessage('');
  mine.postMessage('x'.repeat(101));
  mine.postMessage('é'.repeat(60));
  for (let i = 0; i < 1000; i++) mine.postMessage('1');
  assert.equal(x.msgs().length, 120);
});

test('drags and drops are stopped before the page\'s own listeners, in every frame', () => {
  for (const top of [true, false]) {
    const x = page({ top });
    let seen = 0;
    for (const t of ['dragstart', 'dragenter', 'dragover', 'drop']) {
      x.listeners.push({ type: t, fn: () => { seen += 1; } });
      assert.equal(x.fire(t).prevented, true, t);
    }
    assert.equal(seen, 0);
    if (!top) assert.deepEqual(x.frames, [], 'a frame inside the page has no channel');
  }
});

test('⌘→ and ⌘← are Next and Previous Song: only the user\'s own, outside a text field, once a press', () => {
  const x = page();
  const key = (o, tagName = 'BODY') => x.fire('keydown', { isTrusted: true, metaKey: true, code: 'ArrowRight',
    target: { tagName }, ...o });
  assert.equal(key({}).prevented, true);
  key({ code: 'ArrowLeft' });
  key({ repeat: true });
  assert.equal(key({ isTrusted: false }).prevented, false, 'a page\'s own event');
  key({ shiftKey: true });
  key({ metaKey: false });
  assert.equal(key({}, 'INPUT').prevented, false, 'text keeps its arrows');
  key({ target: { tagName: 'DIV', isContentEditable: true } });
  assert.deepEqual(x.frames.filter((f) => f.k === 'song').map((f) => f.by), [1, -1]);
});
