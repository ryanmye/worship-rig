// Lane N7: menu-bar mode in the native Mac shell, the parts that run on Linux.
//   - app/js/shared/bus-relay.js, the model of the Swift relay (RigBus local fan-out + RigMenuBar), against
//     test/phase2/mini/fixtures/bus-messages.json: the checks (rig_bus_check_* rules), seq, dedupe, push only while
//     the popover is shown, openMain kept by the shell, `via` refused from a local page
//   - the popover's own document-start script (app/js/native-mini) over a fake rigShell: preload.js's seq ordering
//   - the page side (app/js/native-shell/90-menubar.js): setMenuBarMode / getMenuBarState / setLoginItem /
//     getLoginItem / onMenuBarState / busPump, Mac only
//   - end to end: views' shared/bus.js mini endpoint → polyfill → relay → 40-bus.js → bus.js main endpoint, and back
//   - the Swift twins, read as text: the same caps, the `via` rule, the dedupe, the pump calls
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { ROOT, loadShell, loadMini, fakeHandler, plain, miniFiles, MINI_DIR } from './fake-shell.mjs';
import {
  checkBusState, checkBusCommand, createRelay, createSeqFilter, RELAY_STATE_MAX, RELAY_COMMAND_MAX,
} from '../../../app/js/shared/bus-relay.js';
import { createBus } from '../../../app/js/shared/bus.js';

const SWIFT = path.join(ROOT, 'native/apple/Sources/Shared');
const swift = (f) => fs.readFileSync(path.join(SWIFT, f), 'utf8');
const FIX = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/phase2/mini/fixtures/bus-messages.json'), 'utf8'));
const flush = () => new Promise((r) => setImmediate(r));

/** A fixture entry's JSON text (big ones are built: the `from` entry plus a `pad` field). */
function textOf(list, x) {
  if (x.json !== undefined) return x.json;
  const o = JSON.parse(list[x.build.from].json);
  o.pad = 'x'.repeat(x.build.pad);
  return JSON.stringify(o);
}
const same = (got, want, note) => {
  if (want !== null && want.startsWith('too large')) assert.match(String(got), /^too large/, note);
  else assert.equal(got, want, note);
};
const STATE = FIX.states[0].json;
const STATE2 = FIX.states[1].json;

test('fixtures: every state and command gets rig_bus_check_*\'s reason (or none)', () => {
  assert.ok(FIX.states.length >= 10 && FIX.commands.length >= 15);
  for (const x of FIX.states) same(checkBusState(textOf(FIX.states, x)), x.error, `state: ${x.note}`);
  for (const x of FIX.commands) same(checkBusCommand(textOf(FIX.commands, x)), x.error, `command: ${x.note}`);
  assert.equal(checkBusState({ v: 1 }), 'expected a JSON string');
  assert.equal(checkBusCommand(undefined), 'expected a JSON string');
  // the caps are in string length (UTF-16 units), as main.js and rig_bus.h
  assert.equal(RELAY_STATE_MAX, 65536);
  assert.equal(RELAY_COMMAND_MAX, 4096);
  const h = fs.readFileSync(path.join(ROOT, 'native/core/include/rig/rig_bus.h'), 'utf8');
  assert.match(h, /#define RIG_BUS_STATE_MAX 65536/);
  assert.match(h, /#define RIG_BUS_COMMAND_MAX 4096/);
});

/** A relay with recording hooks. */
function relayRig() {
  const out = { delivered: [], pushed: [], opened: 0, states: [], after: [] };
  const relay = createRelay({
    deliver: (j) => out.delivered.push(j),
    openMain: () => { out.opened += 1; },
    push: (j, seq) => out.pushed.push([j, seq]),
    onState: (s) => out.states.push(s),
    afterCommand: (m) => out.after.push(m.type),
  });
  return { relay, out };
}

test('relay: publish counts seq only for a changed state; pushes only while shown; the newest once on show', () => {
  const { relay, out } = relayRig();
  assert.equal(relay.lastState(), null);
  assert.deepEqual(relay.publish(STATE), { ok: true, seq: 1, changed: true });
  assert.deepEqual(relay.publish(STATE), { ok: true, seq: 1, changed: false }, 'the pump re-sends: nothing new');
  assert.deepEqual(out.pushed, [], 'hidden popover: no push');
  assert.equal(out.states.length, 1, 'the status menu saw the change once');
  assert.deepEqual(relay.publish(STATE2), { ok: true, seq: 2, changed: true });
  relay.setShown(true);
  assert.deepEqual(out.pushed, [[STATE2, 2]], 'shown: the newest only');
  relay.setShown(true);
  assert.equal(out.pushed.length, 1, 'already sent: not again');
  relay.publish(STATE);
  assert.deepEqual(out.pushed.at(-1), [STATE, 3]);
  relay.setShown(false);
  relay.publish(STATE2);
  assert.equal(out.pushed.length, 2, 'closed again: no push');
  assert.deepEqual(relay.lastState(), { json: STATE2, seq: 4 });
  // invalid: an error, and the last state stays
  for (const x of FIX.states.filter((s) => s.error !== null)) {
    const r = relay.publish(textOf(FIX.states, x));
    assert.ok(r.error, x.note);
  }
  assert.deepEqual(relay.lastState(), { json: STATE2, seq: 4 });
  // the page reloads: its state is gone; the same text from the new page is news (seq goes on)
  relay.pageGone();
  assert.equal(relay.lastState(), null);
  assert.deepEqual(relay.publish(STATE2), { ok: true, seq: 5, changed: true });
  // the popover's page reloaded: it has seen nothing, so the next show pushes again
  relay.setShown(true);
  assert.deepEqual(out.pushed.at(-1), [STATE2, 5]);
  relay.miniReloaded();
  relay.setShown(true);
  assert.deepEqual(out.pushed.at(-1), [STATE2, 5]);
  assert.equal(out.pushed.length, 4);
});

test('relay: commands checked, openMain kept by the shell, via refused, the pump after each delivered one', () => {
  const { relay, out } = relayRig();
  for (const x of FIX.commands) {
    const r = relay.command(textOf(FIX.commands, x));
    if (x.error === null) assert.deepEqual(r, { ok: true }, x.note);
    else assert.ok(r.error, x.note);
  }
  const valid = FIX.commands.filter((x) => x.error === null);
  assert.equal(out.opened, 1, 'openMain: the shell shows the window');
  assert.deepEqual(out.delivered, valid.filter((x) => x.note !== 'openMain').map((x) => x.json),
    'everything else to the main page, as sent');
  assert.equal(out.after.length, out.delivered.length);
  assert.deepEqual(relay.command(FIX.remoteCommand.json), { error: FIX.remoteCommand.error });
  assert.equal(out.delivered.includes(FIX.remoteCommand.json), false);
});

test('seq filter: in order, and a stale "last state" reply never overwrites a newer push', () => {
  const got = [];
  const take = createSeqFilter((j) => got.push(j));
  assert.equal(take('a', 2), true);
  assert.equal(take('stale', 1), false);
  assert.equal(take('dup', 2), false);
  assert.equal(take({}, 3), false, 'not a string');
  assert.equal(take('b', 3), true);
  assert.deepEqual(got, ['a', 'b']);
});

test('popover script: files, members, seq ordering as createSeqFilter, the last state on subscribe', async () => {
  for (const f of miniFiles()) {
    assert.match(f, /^\d{2}-[a-z0-9-]+\.js$/, f);
    const src = fs.readFileSync(path.join(MINI_DIR, f), 'utf8');
    assert.ok(!/^\s*(import|export)\s/m.test(src), `${f}: a classic script`);
    for (const [i, line] of src.split('\n').entries()) assert.ok(line.length <= 120, `${f}:${i + 1} > 120 columns`);
  }
  let release;
  const lastReply = new Promise((r) => { release = r; });
  const { win, handler } = loadMini({ handlers: { miniLastState: () => lastReply, miniCommand: () => ({ ok: true }),
    getMenuBarState: () => ({ on: true }) } });
  const rig = win.rig;
  assert.deepEqual(plain({ ...rig }), { isElectron: false, shell: 'native', platform: 'macos', mini: true });
  for (const m of ['miniSubscribe', 'miniCommand', 'getMenuBarState', 'onMenuBarState']) {
    assert.equal(typeof rig[m], 'function', m);
  }
  assert.equal(rig.busPublish, undefined, 'the popover publishes nothing');
  assert.equal(win.webkit.messageHandlers.rig, undefined, 'and has no line to the core');
  const got = [];
  const off = rig.miniSubscribe((j) => got.push(j));
  win.__rigShell.miniState('s3', 3); // a push lands before the last-state reply
  release({ json: 's2', seq: 2 }); // stale
  await flush();
  win.__rigShell.miniState('s3 again', 3);
  win.__rigShell.miniState('s4', 4);
  win.__rigShell.miniState(42, 5);
  win.__rigShell.miniState('no seq');
  const model = [];
  const take = createSeqFilter((j) => model.push(j));
  [['s3', 3], ['s2', 2], ['s3 again', 3], ['s4', 4], [42, 5], ['no seq', undefined]].forEach(([j, s]) => take(j, s));
  assert.deepEqual(got, model);
  assert.deepEqual(got, ['s3', 's4']);
  off();
  win.__rigShell.miniState('s9', 9);
  assert.deepEqual(got, ['s3', 's4'], 'unsubscribed');
  // a second subscriber has its own seq (preload: per call)
  const got2 = [];
  rig.miniSubscribe((j) => got2.push(j));
  await flush();
  assert.deepEqual(got2, ['s2'], 'its own last-state reply');
  assert.deepEqual(plain(await rig.miniCommand({ v: 1, type: 'panic' })), { ok: true });
  assert.equal(handler.calls.find((c) => c.m === 'miniCommand').json, '{"v":1,"type":"panic"}', 'objects as text');
  assert.deepEqual(plain(await rig.getMenuBarState()), { on: true });
  const mb = [];
  const offMb = rig.onMenuBarState((s) => mb.push(plain(s)));
  win.__rigShell.menuBarState('{"on":false}');
  win.__rigShell.menuBarState('nope');
  offMb();
  win.__rigShell.menuBarState('{"on":true}');
  assert.deepEqual(mb, [{ on: false }]);
});

test('popover script: the plugin cards (D81): the last ones on subscribe, never over a newer push; input as it is', async () => {
  const waiting = [];
  const { win, handler } = loadMini({ handlers: { miniPlugins: () => new Promise((r) => waiting.push(r)),
    miniPlugin: () => ({ ok: true }) } });
  const got = [];
  const off = win.rig.miniPluginSubscribe((m) => got.push(m.open));
  waiting[0]({ json: '{"open":1,"list":[]}' });
  await flush();
  assert.deepEqual(got, [1], 'the last one right away');
  win.rig.miniPluginSubscribe((m) => got.push(`b${m.open}`));
  win.__rigShell.miniPlugins('{"open":3,"list":[]}');
  waiting[1]({ json: '{"open":2,"list":[]}' }); // stale: the push came first
  win.__rigShell.miniPlugins('nope');
  await flush();
  assert.deepEqual(got, [1, 3, 'b3']);
  off();
  win.__rigShell.miniPlugins('{"open":4,"list":[]}');
  assert.deepEqual(got, [1, 3, 'b3', 'b4']);
  await win.rig.miniPlugin({ do: 'input', id: 'org.example.a', item: 'mood', value: 'rain', n: 1 });
  assert.deepEqual(plain(handler.calls.at(-1)),
    { m: 'miniPlugin', do: 'input', id: 'org.example.a', item: 'mood', value: 'rain', n: 1 });
});

test('popover script: Esc the page left alone closes the popover; injected twice / a foreign rig', async () => {
  const { win, handler, fire, run } = loadMini({ handlers: { miniClose: () => ({ ok: true }) } });
  fire('keydown', { key: 'Escape', defaultPrevented: true });
  fire('keydown', { key: 'Escape', metaKey: true });
  fire('keydown', { key: 'a' });
  assert.equal(handler.calls.filter((c) => c.m === 'miniClose').length, 0);
  fire('keydown', { key: 'Escape' });
  await flush();
  assert.equal(handler.calls.filter((c) => c.m === 'miniClose').length, 1);
  const first = win.rig.miniSubscribe;
  run();
  assert.equal(win.rig.miniSubscribe, first, 'once per document');
  const foreign = loadMini({ pre: (w) => { w.rig = { mine: true }; } });
  assert.deepEqual(plain(foreign.win.rig), { mine: true });
  const noReply = loadMini({ handler: { postMessage: () => Promise.resolve(undefined) } });
  assert.deepEqual(plain(await noReply.win.rig.miniCommand('{}')), { error: 'no reply' });
});

test('90-menubar.js: the Mac members; non-booleans refused before Swift; onMenuBarState; busPump; none on the iPad',
  async () => {
    const answers = { setMenuBarMode: (b) => ({ on: b.on, tray: b.on }), getMenuBarState: () => ({ on: false }),
      setLoginItem: (b) => ({ loginItem: b.on }),
      getLoginItem: () => ({ openAtLogin: false, status: 'notRegistered' }) };
    const { win, handler } = loadShell({ handlers: answers });
    const rig = win.rig;
    assert.deepEqual(plain(await rig.setMenuBarMode(true)), { on: true, tray: true });
    assert.deepEqual(plain(await rig.setMenuBarMode(1)), { error: 'expected a boolean' });
    assert.deepEqual(plain(await rig.setLoginItem('yes')), { error: 'expected a boolean' });
    assert.deepEqual(plain(await rig.setLoginItem(false)), { loginItem: false });
    assert.deepEqual(plain(await rig.getMenuBarState()), { on: false });
    assert.deepEqual(plain(await rig.getLoginItem()), { openAtLogin: false, status: 'notRegistered' });
    assert.deepEqual(handler.calls.map((c) => [c.m, c.on]), [['setMenuBarMode', true], ['setLoginItem', false],
      ['getMenuBarState', undefined], ['getLoginItem', undefined]]);
    const seen = [];
    const off = rig.onMenuBarState((s) => seen.push(plain(s)));
    rig.onMenuBarState(() => { throw new Error('x'); });
    win.__rigShell.menuBarState('{"on":true,"popoverOpen":true}');
    win.__rigShell.menuBarState('{');
    off();
    win.__rigShell.menuBarState('{"on":false}');
    assert.deepEqual(seen, [{ on: true, popoverOpen: true }]);
    // the pump: no controller yet → false; then publishState with force + immediate
    assert.equal(win.__rigShell.busPump(), false);
    const calls = [];
    win.__rig = { controller: { publishState: (o) => calls.push(plain(o)) } };
    assert.equal(win.__rigShell.busPump(), true);
    assert.deepEqual(calls, [{ immediate: true }], 'n7-skeptic S1: not force (the flush branch runs)');
    win.__rig.controller.publishState = () => { throw new Error('boom'); };
    assert.equal(win.__rigShell.busPump(), false);
    const ipad = loadShell({ config: { platform: 'ipados' } });
    for (const m of ['setMenuBarMode', 'getMenuBarState', 'setLoginItem', 'getLoginItem', 'onMenuBarState']) {
      assert.equal(ipad.win.rig[m], undefined, `${m}: no menu bar on iPadOS`);
    }
    assert.equal(ipad.win.__rigShell.busPump, undefined);
  });

test('end to end: the popover\'s bus → polyfill → relay → 40-bus.js → the controller\'s bus, and the state back',
  async () => {
    let mainWin = null;
    let miniWin = null;
    const relay = createRelay({
      deliver: (j) => mainWin.__rigShell.bus(j),
      openMain: () => {},
      push: (j, seq) => miniWin.__rigShell.miniState(j, seq),
    });
    const main = loadShell({ handlers: { busPublish: (b) => relay.publish(b.json) } });
    mainWin = main.win;
    const mini = loadMini({ handlers: {
      miniCommand: (b) => relay.command(b.json),
      miniLastState: () => relay.lastState(),
    } });
    miniWin = mini.win;
    const warns = [];
    const mainBus = createBus({ role: 'main', rig: mainWin.rig, BroadcastChannel: null, warn: (m) => warns.push(m) });
    const miniBus = createBus({ role: 'mini', rig: miniWin.rig, BroadcastChannel: null, hello: false,
      warn: (m) => warns.push(m) });
    assert.deepEqual(mainBus.transport, { publish: 'rig', commands: 'rig', subscribe: 'none', command: 'none' });
    assert.deepEqual(miniBus.transport, { publish: 'none', commands: 'none', subscribe: 'rig', command: 'rig' });
    const commands = [];
    mainBus.onCommand((c) => commands.push(c));
    const state = JSON.parse(STATE);
    assert.equal(mainBus.publish(state), true); // before the popover exists
    await flush();
    const states = [];
    miniBus.subscribe((s) => states.push(s));
    await flush();
    assert.deepEqual(states, [], 'the popover asked before the first publish, and is not shown yet');
    relay.setShown(true);
    assert.deepEqual(states.map((s) => s.current.id), ['factory:sunday'], 'shown: the newest state');
    // a popover page that loads now gets it from its subscribe (miniLastState)
    const late = loadMini({ handlers: { miniLastState: () => relay.lastState() } });
    const lateGot = [];
    late.win.rig.miniSubscribe((j) => lateGot.push(JSON.parse(j).current.id));
    await flush();
    assert.deepEqual(lateGot, ['factory:sunday']);
    assert.equal(miniBus.command({ type: 'selectMode', id: 'factory:still' }), true);
    await flush();
    assert.deepEqual(plain(commands), [{ v: 1, type: 'selectMode', id: 'factory:still' }]);
    mainBus.flush();
    mainBus.publish({ ...state, current: { id: 'factory:still', name: 'Still Waters', key: 'G' } });
    mainBus.flush();
    await flush();
    assert.deepEqual(states.map((s) => s.current.id), ['factory:sunday', 'factory:still'], 'pushed while shown');
    // hello: bus.js answers with its last state; unchanged, so the relay pushes nothing new
    miniBus.command({ type: 'hello' });
    await flush();
    assert.equal(states.length, 2);
    assert.equal(relay.seq, 2);
    // a forged via never reaches the controller
    assert.ok((await miniWin.rig.miniCommand('{"v":1,"type":"nextSong","via":"remote"}')).error);
    assert.equal(commands.length, 2, 'selectMode and hello only');
    assert.deepEqual(warns, []);
    mainBus.close();
    miniBus.close();
  });

test('the Swift twins (as text): caps from rig_bus, via refused, dedupe, push while shown, the pump', () => {
  const bus = swift('RigBus.swift');
  assert.match(bus, /rig_bus_check_command/, 'RigBus checks local commands with rig_bus_check_command');
  assert.match(bus, /via is set by the relay only/);
  assert.match(bus, /json != lastState|json == lastState/, 'the unchanged-state rule');
  const mb = swift('RigMenuBar.swift');
  for (const s of ['__rigShell.miniState', '__rigShell.busPump', '__rigShell.menuBarState', 'popoverShown',
    'popoverHidden', 'windowShown', 'windowHidden', 'windowFollowDocument', 'trayHidden', 'trayShown',
    'inactiveSchedulingPolicy', 'setActivationPolicy', '"js/native-mini"']) {
    assert.ok(mb.includes(s), `RigMenuBar.swift: ${s}`);
  }
  const popover = /static let popoverMethods: \[String\] = \[([^\]]*)\]/.exec(mb);
  assert.ok(popover, 'the popover router lists its methods');
  const pm = [...popover[1].matchAll(/"([A-Za-z]+)"/g)].map((x) => x[1]).sort();
  const js = fs.readFileSync(path.join(MINI_DIR, '00-mini.js'), 'utf8');
  const called = [...new Set([...js.matchAll(/call\('([A-Za-z]+)'/g)].map((x) => x[1]))].sort();
  assert.deepEqual(pm, called, 'every popover call has a Swift answer, and nothing more');
  assert.deepEqual(called, ['getMenuBarState', 'miniClose', 'miniCommand', 'miniLastState', 'miniPlugin', 'miniPlugins']);
  // PLUGCARD (D81): the cards go to an open popover only, and its page is heard only while it is open
  assert.match(mb, /func pushCards\(_ json: String\) \{\n\s*guard miniShown,/);
  assert.match(mb, /let ok = miniShown && host\?\.pluginPanels\?\.card\(body\) == true/);
  // the hooks N5 left open, and the self-test's isolation
  assert.match(mb, /RigAppDelegate\.keepsRunningWithoutWindow = \{ \[weak self\] in self\?\.on \?\? false \}/);
  assert.match(mb, /host\.app\.onVisibility = /);
  assert.match(mb, /NSApp\.terminate\(nil\)/, 'Quit from the status menu: N5\'s quit path');
  const host = swift('RigHost.swift');
  assert.match(host, /router\.register\(menuBarHandler\)/);
  assert.match(host, /menuBarHandler\.persist = false\n\s*menuBarHandler\.managesApp = false/);
  assert.match(swift('RigAppDelegate.swift'), /host\.menuBar\.showMain\(\)/, 'reopen shows a hidden window');
  assert.match(swift('RigPower.swift'), /case menubar/);
  // the pump timings the docs give
  assert.match(mb, /static let pumpEvery: TimeInterval = 0\.25/);
  assert.match(mb, /static let pumpAfterCommand: \[TimeInterval\] = \[0\.05, 0\.3\]/);
});

// n7-skeptic S2: RigMenuBar.trayIsHidden is 1.x tray-visibility.js's rule in AppKit coordinates. A JS twin of the
// Swift (the lines checked below) against 1.x on a grid of frames and two screens, and the self-test's fixture table
// (RigSelfTest stepMenuBarTray) against 1.x's answers.
const require = createRequire(import.meta.url);
const { trayIsHidden: trayV1 } = require(path.join(ROOT, 'tray-visibility.js'));
const SCREENS = [{ x: 0, y: 0, w: 1512, h: 982 }, { x: 1512, y: 0, w: 1920, h: 1080 }]; // main first, AppKit
const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
  * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
/** The screen a frame belongs to: most overlap, else the main one (Electron screen.getDisplayMatching, roughly). */
const matching = (f) => SCREENS.reduce((best, s) => (overlap(s, f) > overlap(best, f) ? s : best), SCREENS[0]);
function swiftTwin(f) {
  if (!f || !(f.w > 0) || !(f.h > 0)) return true;
  const main = SCREENS[0];
  let best = null;
  let bestArea = 0;
  for (const sc of SCREENS) {
    const a = overlap(sc, f);
    if (a > bestArea) { bestArea = a; best = sc; }
  }
  const d = best || main;
  const topY = main.y + main.h - (f.y + f.h);
  if (f.x <= 0 && topY <= 0 && f.x <= d.x) return true;
  return f.y + f.h <= d.y || f.x + f.w <= d.x;
}
const P = SCREENS[0].h;
const v1 = (f) => {
  if (!f) return trayV1(null, null);
  const d = matching(f);
  return trayV1({ x: f.x, y: P - (f.y + f.h), width: f.w, height: f.h },
    { x: d.x, y: P - (d.y + d.h), width: d.w, height: d.h });
};

test('trayIsHidden (n7-skeptic S2): the Swift rule is 1.x\'s, slid-up menu bars included', () => {
  const src = swift('RigMenuBar.swift');
  for (const line of ['let topY: CGFloat = main.maxY - f.maxY',
    'if f.minX <= 0 && topY <= 0 && f.minX <= d.minX { return true }', 'let below: Bool = f.maxY <= d.minY',
    'let left: Bool = f.maxX <= d.minX', 'guard let f = frame, f.width > 0, f.height > 0 else { return true }']) {
    assert.ok(src.includes(line), `RigMenuBar.swift: ${line}`);
  }
  let n = 0;
  for (const x of [-200, -38, 0, 1, 600, 1300, 1490, 1512, 2000, 3400, 3500]) {
    for (const y of [-100, -24, 0, 400, 958, 960, 982, 1000, 1056, 1080, 1200]) {
      for (const [w, h] of [[38, 24], [0, 24], [38, 0]]) {
        const f = { x, y, w, h };
        assert.equal(swiftTwin(f), v1(f), `frame ${JSON.stringify(f)}`);
        n++;
      }
    }
  }
  assert.ok(n > 300);
  assert.equal(swiftTwin(null), true);
  // the self-test's fixtures: every expectation is 1.x's answer
  const st = swift('RigSelfTest.swift');
  const body = st.slice(st.indexOf('private func stepMenuBarTray()'), st.indexOf('private func stepMenuBarHidden()'));
  const re = /\((nil|NSRect\(x: (-?\d+), y: (-?\d+), width: (\d+), height: (\d+)\)), (true|false), "([^"]+)"\)/g;
  const rows = [...body.matchAll(re)];
  assert.ok(rows.length >= 9, `${rows.length} fixture rows`);
  assert.ok(rows.some((r) => /slid up/.test(r[7])), 'an auto-hidden / full-screen menu bar frame is pinned');
  for (const r of rows) {
    const f = r[1] === 'nil' ? null : { x: +r[2], y: +r[3], w: +r[4], h: +r[5] };
    assert.equal(r[6] === 'true', v1(f), `fixture "${r[7]}"`);
    assert.equal(r[6] === 'true', swiftTwin(f), `fixture "${r[7]}" (twin)`);
  }
});
