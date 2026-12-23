// Lane N5: app/js/native-shell/35-app.js (window visibility, the quit query) over a fake rigShell handler, plus the
// Swift tables the page depends on (RigMenus.swift ids and shortcuts, RigHost.shellConfig flags), read as text: the
// Swift compiles only on the CI Mac.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadShell, plain } from './fake-shell.mjs';

const flush = () => new Promise((r) => setImmediate(r));
const SWIFT = path.join(ROOT, 'native/apple/Sources/Shared');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

/** A window with DOM events and timers (the vm window of fake-shell has neither). */
function withDom(win) {
  const et = new EventTarget();
  win.addEventListener = et.addEventListener.bind(et);
  win.removeEventListener = et.removeEventListener.bind(et);
  win.dispatchEvent = et.dispatchEvent.bind(et);
  win.CustomEvent = CustomEvent;
  win.Event = Event;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
}

function visibleEvents(win) {
  const got = [];
  win.addEventListener('rig:window-visible', (e) => got.push(e.detail.visible));
  return got;
}

test('windowVisible: one rig:window-visible per change; the page starts visible; force re-sends', () => {
  const { win } = loadShell({ pre: withDom });
  const got = visibleEvents(win);
  const s = win.__rigShell;
  assert.equal(s.windowVisible(true), false, 'already visible: nothing');
  assert.equal(s.windowVisible(false), true);
  assert.equal(s.windowVisible(false), false, 'no repeat');
  assert.equal(s.windowVisible(false, true), true, 'force');
  assert.equal(s.windowVisible(true), true);
  assert.equal(s.windowVisible('no'), false);
  assert.equal(s.windowVisible(), false);
  assert.deepEqual(got, [false, false, true]);
});

test('on load: asks windowState once; a hidden window is told to the new page, a visible one sends nothing',
  async () => {
  for (const [visible, want] of [[false, [false]], [true, []], [undefined, []]]) {
    const { win, handler } = loadShell({ pre: withDom, handlers: { windowState: () => ({ visible }) } });
    const got = visibleEvents(win);
    win.dispatchEvent(new Event('load'));
    await flush();
    assert.deepEqual(handler.calls, [{ m: 'windowState' }]);
    assert.deepEqual(got, want, `visible ${visible}`);
  }
  // no handler at all (call resolves {error}): nothing, no throw
  const { win } = loadShell({ pre: withDom, handler: null });
  const got = visibleEvents(win);
  win.dispatchEvent(new Event('load'));
  await flush();
  assert.deepEqual(got, []);
});

test('quitQuery: JSON text; no controller yet → hooked false; throwing members are reported', () => {
  const { win } = loadShell({ pre: withDom });
  const s = win.__rigShell;
  assert.deepEqual(JSON.parse(s.quitQuery()), { hooked: false, recording: false, state: null, library: null });
  s.recording = () => true;
  s.library = () => '{"songs":{}}';
  assert.deepEqual(JSON.parse(s.quitQuery()), { hooked: true, recording: true, state: null,
    library: '{"songs":{}}' });
  // n5-skeptic S1: a take that is starting or stopping counts (recording() is only 'recording')
  s.recording = () => false;
  for (const [st, busy] of [['starting', true], ['stopping', true], ['recording', true], ['idle', false],
    ['unavailable', false]]) {
    s.recordingState = () => st;
    const q = JSON.parse(s.quitQuery());
    assert.equal(q.recording, busy, st);
    assert.equal(q.state, st);
  }
  delete s.recordingState;
  s.library = () => '{}'; // main.js: library.length > 2
  assert.equal(JSON.parse(s.quitQuery()).library, null);
  s.library = () => ({ not: 'text' });
  assert.equal(JSON.parse(s.quitQuery()).library, null);
  s.recording = () => { throw new Error('r'); };
  s.library = () => { throw new Error('l'); };
  assert.deepEqual(JSON.parse(s.quitQuery()), { hooked: true, recording: false, state: null, library: null,
    error: 'recording: r; library: l' });
});

test('quitStop: waits for stopRecording, caps the wait, reports errors; never rejects', async () => {
  const { win } = loadShell({ pre: withDom });
  const s = win.__rigShell;
  let rec = true;
  s.recording = () => rec;
  s.stopRecording = () => new Promise((r) => setTimeout(() => { rec = false; r({ path: '/x.wav' }); }, 20));
  assert.deepEqual(JSON.parse(await s.quitStop(1000)), { stopped: true, recording: false });
  rec = true;
  s.stopRecording = () => new Promise(() => {}); // never settles
  const t0 = Date.now();
  assert.deepEqual(JSON.parse(await s.quitStop(40)), { stopped: false, recording: true, error: 'timeout' });
  assert.ok(Date.now() - t0 < 1000);
  s.stopRecording = () => Promise.reject(new Error('disk full'));
  assert.deepEqual(JSON.parse(await s.quitStop(1000)), { stopped: false, recording: true, error: 'disk full' });
  s.stopRecording = () => { throw new Error('sync'); };
  assert.deepEqual(JSON.parse(await s.quitStop(1000)), { stopped: false, recording: true, error: 'sync' });
  // n5-skeptic S1: resolved with an error (a bridge timeout: the recorder goes idle anyway) is NOT stopped, so Swift
  // has the core close the file
  s.stopRecording = async () => { rec = false; return { error: 'short write' }; };
  assert.deepEqual(JSON.parse(await s.quitStop()), { stopped: false, recording: false, error: 'short write' });
  // still stopping afterwards: not stopped
  let st = 'recording';
  s.recordingState = () => st;
  s.stopRecording = async () => { st = 'stopping'; return {}; };
  assert.deepEqual(JSON.parse(await s.quitStop(1000)), { stopped: false, recording: true });
  delete s.recordingState;
  rec = true;
  s.stopRecording = async () => null; // said done but still recording: not stopped
  assert.equal(JSON.parse(await s.quitStop(1000)).stopped, false);
});

test('not ours / injected twice: nothing added to a foreign window.rig; one set of members', () => {
  const foreign = loadShell({ pre: (w) => { withDom(w); w.rig = { isElectron: true }; } }).win;
  assert.equal(foreign.__rigShell.windowVisible, undefined);
  const { win, run } = loadShell({ pre: withDom });
  const first = win.__rigShell.windowVisible;
  run();
  assert.equal(win.__rigShell.windowVisible, first);
});

// ---- the Swift side, as text

/** RigMenus.swift's table: `RigMenuItem(id: "...", title: "...", key: "x"|nil, mods: [...], ...)` rows. */
function menuRows() {
  const src = fs.readFileSync(path.join(SWIFT, 'RigMenus.swift'), 'utf8');
  const re = new RegExp('RigMenuItem\\(id: "([A-Za-z]+)", title: "([^"]+)", key: (nil|"[^"]+"), mods: \\[([^\\]]*)\\],'
    + '\\s*kind: \\.([a-z]+)(?:, macOnly: (true|false))?\\)', 'g');
  const rows = [...src.matchAll(re)];
  return rows.map((m) => ({
    id: m[1], title: m[2], key: m[3] === 'nil' ? null : m[3].slice(1, -1),
    mods: m[4].split(',').map((x) => x.trim().replace(/^\./, '')).filter(Boolean).sort(), kind: m[5],
    macOnly: m[6] === 'true',
  }));
}

/** The ids controller.js onMenu() switches on, and the ones main.js listens for (`openSettings`). */
function pageIds() {
  const ctl = read('app/js/controller.js');
  const body = ctl.slice(ctl.indexOf('function onMenu(id)'), ctl.indexOf('// ---- lifecycle'));
  const ids = [...body.matchAll(/case '([A-Za-z]+)':/g)].map((m) => m[1]);
  const main = read('app/js/main.js');
  if (/e\.detail\?\.id === 'openSettings'/.test(main)) ids.push('openSettings');
  return new Set(ids);
}

test('RigMenus: every 1.x Rig / App menu item that sends an id, with its 1.x shortcut; page ids the page handles',
  () => {
  const rows = menuRows();
  assert.ok(rows.length >= 17, `parsed ${rows.length} rows`);
  const ids = rows.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length, 'unique ids');
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  // main.js buildMenu(): the ids it sends with sendMenu(), and their accelerators (registerAccelerator:false → none)
  const want = {
    panic: ['.', ['command']], fadeOutAll: ['f', ['command', 'shift']], toggleView: ['e', ['command']],
    record: ['r', ['command']], openSettings: [',', ['command']], nextSong: [null, []], prevSong: [null, []],
    restartAudio: [null, []], rescanUserSamples: [null, []],
  };
  for (const [id, [k, mods]] of Object.entries(want)) {
    assert.ok(by[id], `menu item ${id}`);
    assert.equal(by[id].kind, 'page', `${id} goes to the page`);
    assert.equal(by[id].key, k, `${id} key`);
    assert.deepEqual(by[id].mods, [...mods].sort(), `${id} modifiers`);
  }
  // shown, not bound: text fields keep ⌘→ (REVIEW 1.17); the hint is added to the Mac's titles only (n5-skeptic N7)
  const swiftSrc = fs.readFileSync(path.join(SWIFT, 'RigMenus.swift'), 'utf8');
  assert.match(swiftSrc, /static let hints: \[String: String\] = \["nextSong": "⌘→", "prevSong": "⌘←"\]/);
  assert.equal(by.nextSong.title, 'Next Song');
  assert.equal(by.prevSong.title, 'Previous Song');
  // n5-skeptic N1 / S5: repeats ignored; the Edit menu keeps Speech (1.x) without Find
  assert.match(swiftSrc, /e\.type == \.keyDown, e\.isARepeat \{ return \}/);
  assert.match(swiftSrc, /CommandGroup\(replacing: \.textEditing\) \{ RigTextCommands\(\) \}/);
  for (const sel of ['startSpeaking:', 'stopSpeaking:', 'showGuessPanel:', 'orderFrontSubstitutionsPanel:']) {
    assert.ok(swiftSrc.includes(`send("${sel}")`), sel);
  }
  assert.ok(!/Find/.test(swiftSrc.slice(swiftSrc.indexOf('struct RigTextCommands'))), 'no Find item');
  const handled = pageIds();
  for (const r of rows.filter((x) => x.kind === 'page')) assert.ok(handled.has(r.id), `the page handles ${r.id}`);
  // the native ones: 1.x items that main.js did itself
  for (const id of ['importLatestBackup', 'openUserSamplesFolder', 'reloadWindow', 'openReadme',
    'openGarageBandGuide', 'openRecordingsFolder', 'openBackupsFolder', 'showWorshipRig', 'openMenuBarPanel']) {
    // lane N7: the last two are 1.x's L-30 way back (main.js buildMenu ids showWorshipRig / openMenuBarPanel)
    assert.ok(by[id], `menu item ${id}`);
    assert.equal(by[id].kind, 'shell', `${id} is done natively`);
  }
  // no two bound shortcuts alike
  const bound = rows.filter((r) => r.key).map((r) => `${r.mods.join('+')}+${r.key}`);
  assert.equal(new Set(bound).size, bound.length, bound.join(' '));
  // every shell id has a case in RigMenus.perform
  const src = fs.readFileSync(path.join(SWIFT, 'RigMenus.swift'), 'utf8');
  for (const r of rows.filter((x) => x.kind === 'shell')) assert.ok(src.includes(`case "${r.id}"`), `perform ${r.id}`);
});

test('RigHost.shellConfig: menuOwnsShortcuts on the Mac only, keepsAwake on both (lane N5)', () => {
  const host = fs.readFileSync(path.join(SWIFT, 'RigHost.swift'), 'utf8');
  const m = /static var shellConfig: \[String: Any\] \{([\s\S]*?)\n    \}/.exec(host);
  assert.ok(m, 'shellConfig');
  assert.match(m[1], /"menuOwnsShortcuts": menuOwnsShortcuts/);
  assert.match(m[1], /"keepsAwake": true/);
  assert.match(host, /#if os\(macOS\)\n\s*let menuOwnsShortcuts = true\n\s*#else\n\s*let menuOwnsShortcuts = false/);
  const cfg = { platform: 'macos', menuOwnsShortcuts: true, keepsAwake: true };
  assert.deepEqual(plain({ ...loadShell({ config: cfg }).win.rig, onMenu: undefined, remote: undefined, audioUnits: undefined }),
    { isElectron: false, shell: 'native', platform: 'macos', menuOwnsShortcuts: true, keepsAwake: true });
});
