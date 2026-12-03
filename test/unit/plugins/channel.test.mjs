// Lane PL2: app/js/native-plugin/channel.js (isolated world: the limiter and the native handler) and page.js (the
// plugin's page world: PL1's transport, worship-rig-plugins spec/api.md §7) over Node's MessageChannel, with a fake
// window per world. The WKWebView behaviour itself is the app self-test's (plugins-escape, plugins-flood).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const CHANNEL = fs.readFileSync(path.join(root, 'app/js/native-plugin/channel.js'), 'utf8');
const PAGE = fs.readFileSync(path.join(root, 'app/js/native-plugin/page.js'), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Two worlds over one fake window: `iso` (channel.js, with the native handler) and `page` (page.js, the plugin). */
function worlds(cfg = { rate: 100, burst: 200, maxChars: 65536 }, has = {}, define = {}) {
  const frames = [];
  const listeners = new Set();
  const ports = [];
  let clock = 0;
  const post = (data, _origin, transfer) => {
    for (const p of transfer || []) ports.push(p);
    setTimeout(() => {
      for (const l of [...listeners]) l({ data, ports: transfer || [] });
    }, 0);
  };
  const doc = { readyState: 'loading', addEventListener: () => {} };
  const iso = {
    webkit: { messageHandlers: { rigPlugin: { postMessage: (o) => frames.push(JSON.parse(JSON.stringify(o))) } } },
    postMessage: post, document: doc, MessageChannel, setTimeout, performance: { now: () => clock * 1000 },
    __rigPluginChannelConfig: cfg, ...has,
  };
  Object.defineProperties(iso, define);
  iso.window = iso;
  const page = {
    addEventListener: (t, f) => t === 'message' && listeners.add(f),
    removeEventListener: (t, f) => listeners.delete(f),
    postMessage: post, setTimeout, document: doc,
  };
  page.window = page;
  vm.runInNewContext(PAGE, page);
  vm.runInNewContext(CHANNEL, iso);
  return {
    frames, iso, page, post,
    tick: (s) => { clock += s; },
    close: () => ports.forEach((p) => p.close()),
  };
}

test('channel.js: the up frame first, with what the page has', () => {
  const w = worlds();
  assert.deepEqual(w.frames[0], { k: 'up', rtc: 'undefined', wt: 'undefined', md: 'undefined', sp: 'undefined' });
  w.close();
  // what a page that still has them reports (the host then refuses the run: RigPluginSession)
  const v = worlds(undefined, { RTCPeerConnection: function RTC() {}, WebTransport: function WT() {},
    navigator: { mediaDevices: {} }, speechSynthesis: { speak() {} } });
  v.close();
  assert.deepEqual(v.frames[0], { k: 'up', rtc: 'function', wt: 'function', md: 'object', sp: 'present' });
});

test('channel.js: the up frame never reads speechSynthesis (lane PLCI)', () => {
  // WebKit 7620-7621 (macOS 15) keeps the property with the switch off and ends the page's process when it is read
  // (macos-15 run 47089465384: "Received an invalid message 'WebPageProxy_SpeechSynthesisResetState'")
  let reads = 0;
  const w = worlds(undefined, {}, { speechSynthesis: { get: () => { reads += 1; return {}; } } });
  w.close();
  assert.equal(reads, 0, 'the getter ran');
  assert.equal(w.frames[0].sp, 'present');
});

test('page.js: webkit.messageHandlers.rigPlugin.postMessage(text) reaches the host, early ones too', async () => {
  const w = worlds();
  const h = w.page.webkit.messageHandlers.rigPlugin;
  h.postMessage('{"v":1,"t":"hello"}'); // before the port arrives
  await sleep(20);
  h.postMessage('{"v":1,"t":"log"}');
  await sleep(20);
  assert.deepEqual(w.frames.slice(1).map((f) => f.s), ['{"v":1,"t":"hello"}', '{"v":1,"t":"log"}']);
  assert.ok(Object.isFrozen(h) && Object.isFrozen(w.page.webkit.messageHandlers), 'frozen');
  w.close();
});

test('page.js: host messages reach __rigPlugin.receive(text), buffered until it is defined', async () => {
  const w = worlds();
  await sleep(10);
  w.iso.__rigPluginIn('{"v":1,"t":"welcome"}');
  await sleep(20);
  const got = [];
  w.page.__rigPlugin = { receive: (s) => got.push(s) };
  w.iso.__rigPluginIn('{"v":1,"t":"ping","n":1}');
  await sleep(20);
  assert.deepEqual(got, ['{"v":1,"t":"welcome"}', '{"v":1,"t":"ping","n":1}']);
  w.close();
});

test('page.js keeps the first port: a second {rigPluginPort} (the plugin\'s own) is ignored', async () => {
  const w = worlds();
  await sleep(10);
  const evil = new MessageChannel();
  const seen = [];
  evil.port1.onmessage = (e) => seen.push(e.data);
  w.post({ rigPluginPort: 1 }, '*', [evil.port2]);
  await sleep(10);
  w.page.webkit.messageHandlers.rigPlugin.postMessage('x');
  await sleep(20);
  assert.deepEqual(seen, []);
  assert.equal(w.frames.at(-1).s, 'x');
  evil.port1.close();
  w.close();
});

test('channel.js: a flood is cut to the burst in the plugin\'s process, calls answered rate-limited', async () => {
  const w = worlds({ rate: 10, burst: 5, maxChars: 100 });
  const answers = [];
  w.page.__rigPlugin = { receive: (s) => answers.push(JSON.parse(s)) };
  await sleep(10);
  const h = w.page.webkit.messageHandlers.rigPlugin;
  for (let i = 0; i < 50; i++) h.postMessage(JSON.stringify({ v: 1, t: 'call', id: i, method: 'rig.info' }));
  h.postMessage('y'.repeat(101)); // over maxChars
  h.postMessage({ not: 'a string' });
  await sleep(1200); // the drop report is once a second
  const msgs = w.frames.filter((f) => f.k === 'msg');
  const drops = w.frames.filter((f) => f.k === 'drop');
  assert.equal(msgs.length, 5, 'the burst only');
  assert.deepEqual(drops, [{ k: 'drop', n: 45, bad: 2 }]);
  assert.equal(answers.length, 45);
  assert.ok(answers.every((a) => a.t === 'result' && a.ok === false && a.error.code === 'rate-limited'));
  w.tick(1); // a second later: 10 more tokens
  for (let i = 0; i < 20; i++) h.postMessage('{"v":1,"t":"log"}');
  await sleep(20);
  assert.equal(w.frames.filter((f) => f.k === 'msg').length, 5 + 5, 'refilled up to the burst');
  w.close();
});

test('channel.js (PL3): over maxChars only up to bigChars, within a characters bucket of its own', async () => {
  const w = worlds({ rate: 100, burst: 200, maxChars: 100, bigChars: 1000, bigRate: 1000, bigBurst: 2500 });
  const answers = [];
  w.page.__rigPlugin = { receive: (s) => answers.push(JSON.parse(s)) };
  await sleep(10);
  const h = w.page.webkit.messageHandlers.rigPlugin;
  const big = (id, n) => JSON.stringify({ v: 1, t: 'call', id, method: 'out.write', args: { b64: 'A'.repeat(n) } });
  h.postMessage(big('a', 800)); // ~880 characters: from the 2500 burst
  h.postMessage(big('b', 800));
  h.postMessage(big('c', 800)); // the bucket has ~740 left: refused, answered rate-limited
  h.postMessage(big('d', 2000)); // over bigChars: bad
  await sleep(1200);
  const msgs = w.frames.filter((f) => f.k === 'msg').map((f) => JSON.parse(f.s).id);
  assert.deepEqual(msgs, ['a', 'b']);
  assert.deepEqual(w.frames.filter((f) => f.k === 'drop'), [{ k: 'drop', n: 1, bad: 1 }]);
  assert.deepEqual(answers.map((a) => [a.id, a.error.code]), [['c', 'rate-limited']]);
  w.tick(1); // 1000 characters later
  h.postMessage(big('e', 800));
  h.postMessage('{"v":1,"t":"log"}'); // small messages never touch the characters bucket
  await sleep(20);
  assert.deepEqual(w.frames.filter((f) => f.k === 'msg').slice(2).map((f) => JSON.parse(f.s).id ?? 'log'),
    ['e', 'log']);
  w.close();
  // an integration's channel (no bigChars): maxChars is the cap, as in PL2
  const v = worlds({ rate: 100, burst: 200, maxChars: 100 });
  await sleep(10);
  v.page.webkit.messageHandlers.rigPlugin.postMessage(big('x', 200));
  await sleep(1200);
  assert.equal(v.frames.filter((f) => f.k === 'msg').length, 0);
  assert.deepEqual(v.frames.filter((f) => f.k === 'drop'), [{ k: 'drop', n: 0, bad: 1 }]);
  v.close();
});

test('channel.js: __rigPluginIn can\'t be replaced, and nothing runs without the native handler', () => {
  const w = worlds();
  assert.throws(() => { 'use strict'; w.iso.__rigPluginIn = null; });
  const bare = { document: { readyState: 'complete' }, postMessage: () => assert.fail('posted'), MessageChannel };
  bare.window = bare;
  vm.runInNewContext(CHANNEL, bare);
  assert.equal(bare.__rigPluginIn, undefined);
  w.close();
});
