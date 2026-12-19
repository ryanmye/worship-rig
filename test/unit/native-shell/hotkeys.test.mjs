// Lane N8: global shortcuts in the native Mac shell, the parts that run on Linux.
//   - the page side (app/js/native-shell/60-hotkeys.js) over a fake rigShell: window.rig's hotkey members (Mac only),
//     main.js's argument checks, one `hotkeysApply` swap per change with this document's token, a press from Swift
//     (__rigShell.hotkey) into the page's own bus (40-bus.js), press-to-test, the master from the controller
//   - Settings › Mac › Global shortcuts (views/settings-mac.js mountHotkeys) on the mini DOM over that rig: Mac symbols
//     and the "macOS can't tell" hint for platform 'macos' (n0-skeptic O2), the states in words
//   - the Swift twin, read as text (RigHotkeys.swift): the key table is the recorder's physical keys, the parse cases
//     agree with shared/hotkeys.js, the one method, RigHost's hooks, Carbon linked; RigMenus' own shortcuts can never
//     be a global one (R-4)
// The state machine itself is test/unit/shell/global-hotkeys.test.mjs (1.x's cases against both modules).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadShell, plain } from './fake-shell.mjs';
import { helpers } from '../remote/mini-dom.mjs';
import { createStore, memoryStorage } from '../../../app/js/store.js';
import { parseAccelerator, isStrongAccelerator, DEFAULT_HOTKEYS, acceleratorFromEvent } from
  '../../../app/js/shared/hotkeys.js';
import { mountHotkeys, isMacPlatform, HOTKEY_STATE_TEXT } from '../../../app/js/views/settings-mac.js';

const SWIFT = path.join(ROOT, 'native/apple/Sources/Shared');
const swift = (f) => fs.readFileSync(path.join(SWIFT, f), 'utf8');
const flush = () => new Promise((r) => setImmediate(r));
const MAC = { platform: 'macos', menuOwnsShortcuts: true, keepsAwake: true };
const KEYS = { ...DEFAULT_HOTKEYS };
const MEMBERS = ['setHotkeys', 'pauseHotkeys', 'getHotkeyStatus', 'onHotkeyStatus', 'testHotkey', 'cancelHotkeyTest',
  'onHotkeyTest'];

/**
 * The shell with a RigHotkeys stand-in: `taken` / `bad` answer as Carbon would (eventHotKeyExistsErr / a parse
 * failure), everything else 'ok'. `apply` overrides the whole answer.
 */
function shellWith({ taken = [], bad = [], apply, config = MAC, controller } = {}) {
  const swaps = [];
  const s = loadShell({
    config,
    handlers: {
      hotkeysApply: (b) => {
        swaps.push(b);
        if (apply) return apply(b);
        return { states: b.accs.map((a) => (taken.includes(a) ? 'taken' : bad.includes(a) ? 'invalid' : 'ok')),
          codes: b.accs.map(() => 0), held: b.accs.length };
      },
    },
    pre: (win) => { if (controller) win.__rig = { controller }; },
  });
  const bus = [];
  if (s.win.rig.onBusCommand) s.win.rig.onBusCommand((j) => bus.push(JSON.parse(j)));
  return { ...s, swaps, bus };
}

const states = (s) => Object.fromEntries(Object.entries(s.keys).map(([k, v]) => [k, v.state]));

test('the members exist in the Mac shell only, once per document; the core is exposed for the shared tests', () => {
  const mac = shellWith();
  for (const m of MEMBERS) assert.equal(typeof mac.win.rig[m], 'function', m);
  assert.equal(typeof mac.win.__rigShell.hotkey, 'function');
  assert.match(mac.win.__rigShell.hotkeysDoc, /^d[0-9a-z]{6,}$/);
  assert.equal(typeof mac.win.__rigShell.hotkeysCore.createHotkeys, 'function');
  const first = mac.win.rig.setHotkeys;
  const doc = mac.win.__rigShell.hotkeysDoc;
  mac.run(); // injected twice into one document: nothing is replaced
  assert.equal(mac.win.rig.setHotkeys, first);
  assert.equal(mac.win.__rigShell.hotkeysDoc, doc);
  const ipad = loadShell({ config: { platform: 'ipados' } }).win;
  for (const m of MEMBERS) assert.equal(ipad.rig[m], undefined, `iPad: ${m}`);
  assert.equal(ipad.__rigShell.hotkey, undefined);
  // a window.rig that is not ours (Electron's preload) is left alone
  const other = loadShell({ config: MAC, pre: (w) => { w.rig = { isElectron: true, platform: 'darwin' }; } }).win;
  assert.equal(other.rig.setHotkeys, undefined);
});

test('setHotkeys: one hotkeysApply swap with this document\'s token; the status has Electron\'s shape', async () => {
  const { win, handler, swaps } = shellWith({ taken: [KEYS.panic] });
  const pushed = [];
  win.rig.onHotkeyStatus((s) => pushed.push(s));
  assert.deepEqual(plain(await win.rig.getHotkeyStatus()), { on: false, paused: false,
    keys: Object.fromEntries(Object.keys(KEYS).map((k) => [k, { accelerator: '', state: 'off' }])) });
  assert.equal(handler.calls.length, 0, 'nothing is asked before the first mirror (nothing registers while off)');
  const s = plain(await win.rig.setHotkeys({ on: true, keys: { ...KEYS, masterDown: '', prevScene: 'A' } }));
  assert.deepEqual(states(s), { nextSong: 'ok', prevSong: 'ok', panic: 'taken', masterUp: 'ok', masterDown: 'none',
    nextScene: 'ok', prevScene: 'invalid' });
  assert.equal(s.on, true);
  assert.equal(s.paused, false);
  assert.equal(s.keys.panic.accelerator, KEYS.panic);
  assert.equal(swaps.length, 1);
  assert.deepEqual(handler.calls[0], { m: 'hotkeysApply', doc: win.__rigShell.hotkeysDoc,
    accs: [KEYS.nextSong, KEYS.prevSong, KEYS.panic, KEYS.masterUp, KEYS.nextScene] },
  'a plain key never reaches Swift; none is skipped');
  assert.deepEqual(plain(pushed), [s]);
  pushed[0].keys.nextSong.state = 'mutated'; // a listener gets its own copy
  assert.equal(plain(await win.rig.getHotkeyStatus()).keys.nextSong.state, 'ok');
  // off: the swap to nothing
  const off = plain(await win.rig.setHotkeys({ on: false, keys: KEYS }));
  assert.ok(Object.values(off.keys).every((k) => k.state === 'off'));
  assert.deepEqual(plain(swaps.at(-1).accs), []);
});

test('pauseHotkeys / testHotkey: main.js\'s argument checks, answered before anything reaches Swift', async () => {
  const { win, handler } = shellWith();
  await win.rig.setHotkeys({ on: true, keys: KEYS });
  const n = handler.calls.length;
  assert.deepEqual(plain(await win.rig.pauseHotkeys('yes')), { error: 'expected a boolean' });
  assert.deepEqual(plain(await win.rig.pauseHotkeys(1)), { error: 'expected a boolean' });
  assert.deepEqual(plain(await win.rig.testHotkey(42)), { error: 'expected a shortcut id' });
  assert.deepEqual(plain(await win.rig.testHotkey('x'.repeat(33))), { error: 'expected a shortcut id' });
  assert.deepEqual(plain(await win.rig.testHotkey('nextSong', 7)), { error: 'expected an accelerator' });
  assert.deepEqual(plain(await win.rig.testHotkey('nextSong', 'x'.repeat(81))), { error: 'expected an accelerator' });
  assert.deepEqual(plain(await win.rig.testHotkey('formatDisk')), { error: 'unknown shortcut' });
  assert.equal(handler.calls.length, n, 'no message to Swift for any of them');
  const p = plain(await win.rig.pauseHotkeys(true));
  assert.equal(p.paused, true);
  assert.ok(Object.values(p.keys).every((k) => k.state === 'paused'));
  assert.deepEqual(handler.calls.at(-1).accs, [], 'recording: we hold nothing, so the keys reach the page');
  await win.rig.pauseHotkeys(false);
  assert.equal(handler.calls.at(-1).accs.length, 7);
  // null = "not given" (preload.js), as main.js reads it
  assert.equal(plain(await win.rig.testHotkey('nextSong', null)).ok, true);
  assert.deepEqual(plain(await win.rig.cancelHotkeyTest()), { ok: true });
});

test('a press from Swift goes into the page\'s own bus; its answer is the command type (Swift pumps then)',
  async () => {
    const { win, bus } = shellWith({ controller: { menuBarState: () => ({ master: 0.5 }) } });
    await win.rig.setHotkeys({ on: true, keys: KEYS });
    assert.equal(win.__rigShell.hotkey(KEYS.nextSong), 'nextSong');
    assert.equal(win.__rigShell.hotkey(KEYS.panic), 'panic');
    assert.equal(win.__rigShell.hotkey(KEYS.prevScene), 'prevScene');
    assert.equal(win.__rigShell.hotkey(KEYS.masterUp), 'master');
    assert.deepEqual(bus.slice(0, 3), [{ v: 1, type: 'nextSong' }, { v: 1, type: 'panic' },
      { v: 1, type: 'prevScene' }]);
    assert.equal(bus[3].type, 'master');
    assert.ok(Math.abs(20 * Math.log10(bus[3].value) - (20 * Math.log10(0.5) + 2)) < 0.02, JSON.stringify(bus[3]));
    // not ours / not a string / nothing registered: nothing
    assert.equal(win.__rigShell.hotkey('Control+Alt+Command+Z'), null);
    assert.equal(win.__rigShell.hotkey(undefined), null);
    await win.rig.setHotkeys({ on: false, keys: KEYS });
    assert.equal(win.__rigShell.hotkey(KEYS.nextSong), null, 'off: a late press does nothing');
    assert.equal(bus.length, 4);
  });

test('master keys: from the controller\'s current state; with no controller (not booted) they do nothing',
  async () => {
    const none = shellWith();
    await none.win.rig.setHotkeys({ on: true, keys: KEYS });
    assert.equal(none.win.__rigShell.hotkey(KEYS.masterDown), null);
    assert.deepEqual(none.bus, []);
    const broken = shellWith({ controller: { menuBarState: () => { throw new Error('boom'); } } });
    await broken.win.rig.setHotkeys({ on: true, keys: KEYS });
    assert.equal(broken.win.__rigShell.hotkey(KEYS.masterDown), null);
    let master = 1;
    const live = shellWith({ controller: { menuBarState: () => ({ master }) } });
    await live.win.rig.setHotkeys({ on: true, keys: KEYS });
    live.win.__rigShell.hotkey(KEYS.masterDown);
    assert.ok(Math.abs(20 * Math.log10(live.bus[0].value) + 2) < 0.02);
    master = 0;
    await new Promise((r) => setTimeout(r, 1600)); // past MASTER_PENDING_MS: the state counts again
    live.win.__rigShell.hotkey(KEYS.masterUp);
    assert.ok(Math.abs(20 * Math.log10(live.bus[1].value) + 40) < 0.02, 'from silence: −40 dB');
  });

test('press-to-test: the press under test reaches onHotkeyTest and not the bus; Swift hears null', async () => {
  const { win, bus } = shellWith();
  const evs = [];
  win.rig.onHotkeyTest((e) => evs.push(plain(e)));
  await win.rig.setHotkeys({ on: true, keys: KEYS });
  const r = plain(await win.rig.testHotkey('prevSong', KEYS.prevSong));
  assert.deepEqual(r, { ok: true, id: 'prevSong', accelerator: KEYS.prevSong, timeoutMs: 10000 });
  assert.equal(win.__rigShell.hotkey(KEYS.prevSong), null, 'swallowed: no command, no pump');
  assert.deepEqual(evs, [{ id: 'prevSong', accelerator: KEYS.prevSong, fired: true }]);
  assert.deepEqual(bus, []);
  assert.equal(win.__rigShell.hotkey(KEYS.prevSong), 'prevSong', 'one press ends the test');
  // a test ends when its combination goes: the page hears 'changed'
  await win.rig.testHotkey('nextSong');
  await win.rig.pauseHotkeys(true);
  assert.deepEqual(evs.at(-1), { id: 'nextSong', accelerator: KEYS.nextSong, fired: false, reason: 'changed' });
});

test('a shell that cannot register (an error reply, no handler) leaves the candidates invalid and warns', async () => {
  const err = shellWith({ apply: () => ({ error: 'expected a list of accelerators' }) });
  const s = plain(await err.win.rig.setHotkeys({ on: true, keys: KEYS }));
  assert.ok(Object.values(s.keys).every((k) => k.state === 'invalid'), JSON.stringify(s));
  assert.ok(err.warns.some((w) => /hotkeysApply/.test(String(w[0]))));
  const gone = loadShell({ config: MAC, handler: null }).win;
  const s2 = plain(await gone.rig.setHotkeys({ on: true, keys: KEYS }));
  assert.ok(Object.values(s2.keys).every((k) => k.state === 'invalid'));
});

// ---- Settings › Mac › Global shortcuts (settings-mac.js) over the native rig

test('n0-skeptic O2: isMacPlatform takes Electron\'s darwin, the native shell\'s macos, and no platform', () => {
  for (const p of ['darwin', 'macos', undefined, null, '']) assert.equal(isMacPlatform(p), true, String(p));
  for (const p of ['ipados', 'win32', 'linux', 'MacOS']) assert.equal(isMacPlatform(p), false, p);
});

/** mountHotkeys on the mini DOM, over a store and a rig; window / document stubs for the recorder. */
function mount(rig) {
  const store = createStore({ storage: memoryStorage(), log: { warn() {}, error() {} } });
  const { h, btn, row, toggle } = helpers();
  const was = { window: globalThis.window, document: globalThis.document };
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  globalThis.document = { documentElement: { dataset: {}, setAttribute() {}, removeAttribute() {} } };
  const view = mountHotkeys({ store, rig, h, btn, row, toggle, testMs: 50 });
  const restore = () => Object.assign(globalThis, was);
  const q = (id) => view.el.querySelector(`[data-testid="${id}"]`);
  return { store, view, q, restore };
}

test('Settings over the native rig: ⌃⌥⌘ symbols and the macOS hint for platform macos; a taken row says so',
  async () => {
    const { win } = shellWith({ taken: [KEYS.panic] });
    const m = mount(win.rig);
    try {
      m.store.set('settings.hotkeys', { on: true, keys: KEYS });
      await win.rig.setHotkeys({ on: true, keys: KEYS }); // shell-mirror.js does this in the app
      await flush();
      assert.equal(m.q('hotkey-nextSong').textContent, '⌃⌥⌘]');
      assert.equal(m.q('hotkey-masterDown').textContent, '⌃⌥⌘-');
      assert.ok(m.q('hotkey-mac-taken'), 'the "macOS can\'t tell" hint');
      assert.equal(m.q('hotkey-state-panic').textContent, HOTKEY_STATE_TEXT.taken);
      assert.equal(m.q('hotkey-state-panic').dataset.state, 'taken');
      assert.equal(m.q('hotkey-state-nextSong').dataset.state, 'ok');
      assert.equal(m.q('hotkey-test-nextSong').disabled, false, 'Test: only where the shell holds it');
      assert.equal(m.q('hotkey-test-panic').disabled, true);
    } finally {
      m.view.destroy();
      m.restore();
    }
    // a non-Mac rig (as before: words, no hint)
    const other = mount({ platform: 'win32', setHotkeys: async () => ({}) });
    try {
      other.store.set('settings.hotkeys', { on: true, keys: KEYS });
      other.view.refresh();
      assert.equal(other.q('hotkey-nextSong').textContent, 'Ctrl+Alt+Super+]');
      assert.equal(other.q('hotkey-mac-taken'), null);
    } finally {
      other.view.destroy();
      other.restore();
    }
  });

// ---- the Swift twin, read as text

const RH = swift('RigHotkeys.swift');

/** RigHotkeys.keyCodes: name → kVK constant, as written. */
function swiftKeyTable() {
  const body = /static let keyCodes: \[String: Int\] = \[([\s\S]*?)\n {4}\]/.exec(RH);
  assert.ok(body, 'RigHotkeys.keyCodes not found');
  const out = {};
  for (const m of body[1].matchAll(/"((?:[^"\\]|\\.)+)": (kVK_\w+)/g)) {
    const name = m[1].replace(/\\(.)/g, '$1');
    assert.ok(!(name in out), `${name} twice`);
    out[name] = m[2];
  }
  return out;
}

// KeyboardEvent.code → the Mac's virtual key (Chromium / WebKit keycode tables: the same physical key)
const CODE_TO_KVK = {
  Minus: 'kVK_ANSI_Minus', Equal: 'kVK_ANSI_Equal', BracketLeft: 'kVK_ANSI_LeftBracket',
  BracketRight: 'kVK_ANSI_RightBracket', Backslash: 'kVK_ANSI_Backslash', Semicolon: 'kVK_ANSI_Semicolon',
  Quote: 'kVK_ANSI_Quote', Comma: 'kVK_ANSI_Comma', Period: 'kVK_ANSI_Period', Slash: 'kVK_ANSI_Slash',
  Backquote: 'kVK_ANSI_Grave', Space: 'kVK_Space', Tab: 'kVK_Tab', Backspace: 'kVK_Delete', Delete: 'kVK_ForwardDelete',
  Insert: 'kVK_Help', Enter: 'kVK_Return', Escape: 'kVK_Escape', ArrowUp: 'kVK_UpArrow', ArrowDown: 'kVK_DownArrow',
  ArrowLeft: 'kVK_LeftArrow', ArrowRight: 'kVK_RightArrow', Home: 'kVK_Home', End: 'kVK_End', PageUp: 'kVK_PageUp',
  PageDown: 'kVK_PageDown',
};
for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') CODE_TO_KVK[`Key${c}`] = `kVK_ANSI_${c}`;
for (let d = 0; d <= 9; d++) CODE_TO_KVK[`Digit${d}`] = `kVK_ANSI_${d}`;
for (let f = 1; f <= 20; f++) CODE_TO_KVK[`F${f}`] = `kVK_F${f}`;

test('Swift key table: every key the recorder can produce is the physical key it was recorded from', () => {
  const table = swiftKeyTable();
  for (const [code, kvk] of Object.entries(CODE_TO_KVK)) {
    const acc = acceleratorFromEvent({ code, ctrlKey: true, altKey: true, metaKey: true });
    assert.ok(acc, code);
    const key = parseAccelerator(acc).key;
    assert.equal(table[key.toLowerCase()], kvk, `${code} → ${acc}`);
  }
  // every key shared/hotkeys.js accepts has a row, except the ones a Mac keyboard lacks (→ invalid)
  const accepted = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', ...Array.from({ length: 24 }, (_, i) => `F${i + 1}`),
    '-', '=', '[', ']', '\\', ';', "'", ',', '.', '/', '`', 'space', 'tab', 'backspace', 'delete', 'insert', 'return',
    'enter', 'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown', 'escape', 'esc', 'plus'];
  for (const k of accepted) {
    const p = parseAccelerator(`Control+Alt+${k}`);
    assert.ok(!p.error, k);
    const has = k.toLowerCase() in table;
    assert.equal(has, !/^(F2[1-4]|plus)$/i.test(k), `${k}: ${has ? 'in' : 'not in'} the table`);
  }
  assert.equal(Object.keys(table).length, accepted.length - 5, 'nothing extra');
  // aliases go to their key
  assert.equal(table.enter, table.return);
  assert.equal(table.esc, table.escape);
  // every value is a distinct key (aliases aside)
  const values = Object.entries(table).filter(([k]) => k !== 'enter' && k !== 'esc').map(([, v]) => v);
  assert.equal(new Set(values).size, values.length);
});

test('Swift parse cases agree with shared/hotkeys.js (a combination Swift registers is one Settings can save)', () => {
  const body = /let cases: \[\(String, Combo\?\)\] = \[([\s\S]*?)\n {8}\]/.exec(RH);
  assert.ok(body, 'parseFailures cases not found');
  const cases = [...body[1].matchAll(/\("((?:[^"\\]|\\.)*)", (Combo\(|nil\))/g)]
    .map((m) => [m[1].replace(/\\(.)/g, '$1'), m[2] !== 'nil)']);
  assert.ok(cases.length >= 15, String(cases.length));
  const table = swiftKeyTable();
  for (const [acc, ok] of cases) {
    const p = parseAccelerator(acc);
    const js = !p.error && isStrongAccelerator(acc) && p.key.toLowerCase() in table;
    assert.equal(js, ok, `${acc}: Swift case says ${ok}, the JS rules ${js}`);
  }
  // the defaults all register
  for (const acc of Object.values(DEFAULT_HOTKEYS)) {
    assert.ok(parseAccelerator(acc).key.toLowerCase() in table, acc);
  }
});

test('Swift: one method, the swap\'s reply shape, the press path, the document check; RigHost and project.yml',
  () => {
    assert.match(RH, /let methods: \[String\] = \["hotkeysApply"\]/);
    assert.match(RH, /"states": result\.states, "codes": result\.codes, "held": held\.count/);
    assert.match(RH, /st == OSStatus\(eventHotKeyExistsErr\)\s*\{\s*return \("taken", st\)/);
    assert.match(RH, /window\.__rigShell\.hotkey\(\\\(RigBus\.jsString\(acc\)\)\)/, 'the press, by evaluateJavaScript');
    assert.match(RH, /afterLocalCommand\?\(\)/, 'N7\'s pumps after a command');
    assert.match(RH, /window\.__rigShell\.hotkeysDoc/, 'the token 60-hotkeys.js sets');
    assert.match(RH, /maxCount = 16/);
    assert.match(RH, /maxLength = 80/);
    assert.ok(RH.startsWith('// ') && /\n#if os\(macOS\)\n/.test(RH) && RH.trimEnd().endsWith('#endif'), 'macOS only');
    assert.ok(!/userData|passUnretained|Unmanaged/.test(RH.replace(/^\/\/.*$/gm, '')),
      'no pointer to the object goes into Carbon (static weak reference only)');
    const js = fs.readFileSync(path.join(ROOT, 'app/js/native-shell/60-hotkeys.js'), 'utf8');
    assert.match(js, /shell\.call\('hotkeysApply', \{ accs: accs, doc: doc \}\)/);
    assert.match(js, /shell\.hotkeysDoc = doc/);
    const host = swift('RigHost.swift');
    assert.match(host, /router\.register\(hotkeysHandler\)/);
    assert.match(host, /hotkeys\.host = self/);
    assert.match(host, /func pageDidCommit\(\) \{[\s\S]*?hotkeys\.pageCommitted\(\)[\s\S]*?\n {4}\}/);
    assert.match(host, /bus\.pageGone\(\)[^\n]*\n\s*#if os\(macOS\)\n\s*hotkeys\.pageGone\(\)/);
    const yml = fs.readFileSync(path.join(ROOT, 'native/apple/project.yml'), 'utf8');
    const mac = yml.slice(yml.indexOf('WorshipRig-macOS:'), yml.indexOf('WorshipRig-iPad:'));
    assert.match(mac, /- sdk: Carbon\.framework/);
  });

test('n8-skeptic S1: the main router answers only rig://app\'s main frame, before any method runs', () => {
  const router = swift('RigShellRouter.swift');
  const allowed = /static func allowed\(_ frame: WKFrameInfo\) -> Bool \{([\s\S]*?)\n {4}\}/.exec(router);
  assert.ok(allowed, 'RigShellRouter.allowed');
  assert.match(allowed[1], /guard frame\.isMainFrame else \{ return false \}/);
  assert.match(allowed[1], /origin\.protocol == RigSchemeHandler\.scheme && origin\.host == RigSchemeHandler\.host/);
  const handler = /func userContentController\([\s\S]*?\n {4}\}/.exec(router)[0];
  const guardAt = handler
    .indexOf('guard Self.allowed(message.frameInfo) else { return replyHandler(nil, "not allowed") }');
  assert.ok(guardAt > 0, 'the guard');
  assert.ok(guardAt < handler.indexOf('feature.handle('), 'before any feature sees the message');
  // the popover's router keeps its own (n7-skeptic N9)
  assert.match(swift('RigMenuBar.swift'), /message\.frameInfo\.isMainFrame,/);
});

test('n8-skeptic N1–N4: a bad swap lets go; no handler, no keys; one combination once; a failed check asks again',
  () => {
    const handle = /func handle\(_ m: String[\s\S]*?\n {4}\}/.exec(RH)[0];
    assert.equal((handle.match(/releaseAll\(\)\n\s*return reply\(bad, nil\)/g) || []).length, 2, 'N1: both refusals');
    assert.match(handle, /if let err = result\.error \{ return reply\(\["error": err/);
    const apply = /func apply\(_ accs: \[String\][\s\S]*?\n {4}\}/.exec(RH)[0];
    assert.match(apply, /guard Self\.installHandler\(\) else \{\s*return \(\[\], \[\], "the hot key handler/, 'N2');
    assert.ok(apply.indexOf('installHandler()') < apply.indexOf('register(acc, combo)'));
    assert.match(apply, /guard let combo = Self\.parse\(acc\), !seen\.contains\(combo\) else/, 'N3');
    const check = /private func checkOwner\(retry: Bool\) \{[\s\S]*?\n {4}\}/.exec(RH)[0];
    assert.match(check, /if error != nil \{\s*if retry \{[\s\S]*?checkOwner\(retry: false\)[\s\S]*?return\s*\}/, 'N4');
    // the compile fallbacks taken up front (n8-skeptic risks 1, 2, 4)
    assert.match(RH, /\nprivate func rigHotkeysCarbonHandler\(_ next: EventHandlerCallRef\?, _ event: EventRef\?,/);
    assert.match(RH, /InstallEventHandler\(GetEventDispatcherTarget\(\), rigHotkeysCarbonHandler, 1, &spec, nil,/);
    // CI 23ccee3 (97c4095): ByteCount isn't in scope through Carbon.HIToolbox; the buffer size is a plain Int
    assert.match(RH, /let size: Int = MemoryLayout<EventHotKeyID>\.size/);
    assert.ok(!/EventHandlerUPP = \{/.test(RH), 'no closure literal as the C pointer');
    const cases = /let cases: \[\(String, Combo\?\)\] = \[([\s\S]*?)\n {8}\]/.exec(RH)[1];
    assert.ok(!/\|/.test(cases), 'no | expressions inside the table');
  });

test('R-4 keeps the app\'s own menu shortcuts out of reach: none of RigMenus\' keys is a strong accelerator', () => {
  const menus = swift('RigMenus.swift');
  const items = [...menus.matchAll(/RigMenuItem\(id: "(\w+)", title: "[^"]*", key: "(.)", mods: \[([^\]]*)\]/g)];
  assert.ok(items.length >= 6, String(items.length));
  const NAME = { command: 'Command', shift: 'Shift', option: 'Alt', control: 'Control' };
  for (const [, id, key, mods] of items) {
    const ms = [...mods.matchAll(/\.(\w+)/g)].map((m) => NAME[m[1]]);
    const acc = [...ms, key === '.' || key === ',' ? key : key.toUpperCase()].join('+');
    assert.equal(isStrongAccelerator(acc), false, `${id}: ${acc} could be taken by a global shortcut`);
  }
});
