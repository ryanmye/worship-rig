// v11-electron: global-hotkeys.js (Electron main side) with a fake globalShortcut — registration states, pause,
// off/dispose unregister everything, presses become valid contract-v1 bus commands, master steps in dB.
// Lane N8: every case runs twice, against 1.x's module and against the native Mac shell's port
// (app/js/native-shell/60-hotkeys.js, __rigShell.hotkeysCore, loaded as RigShellScripts injects it). The port's OS
// work is one async `apply(accs)` swap (RigHotkeys.swift); here it goes to the same fake globalShortcut, so a case
// sees the same registrations and presses through either module. set / pause / dispose are awaited (the port's
// resolve once the shell answers; 1.x's return at once).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { commandError } from '../../../app/js/shared/bus.js';
import { loadShell, plain } from '../native-shell/fake-shell.mjs';

const require = createRequire(import.meta.url);
const electron = require('../../../global-hotkeys.js');
const native = loadShell({ config: { platform: 'macos', menuOwnsShortcuts: true, keepsAwake: true } })
  .win.__rigShell.hotkeysCore;

const db = (v) => 20 * Math.log10(v);
const KEYS = {
  nextSong: 'Control+Alt+Command+]', prevSong: 'Control+Alt+Command+[', panic: 'Control+Alt+Command+P',
  masterUp: 'Control+Alt+Command+=', masterDown: 'Control+Alt+Command+-',
  nextScene: 'Control+Alt+Command+.', prevScene: 'Control+Alt+Command+,', // v11-scenes
};

/** A globalShortcut stand-in: `taken` are held by "another app" (register → false), `bad` throw like Electron does. */
function fakeShortcuts({ taken = [], bad = [] } = {}) {
  const held = new Map();
  return {
    held,
    register(acc, cb) {
      if (bad.includes(acc)) throw new TypeError('conversion failure');
      if (taken.includes(acc) || held.has(acc)) return false;
      held.set(acc, cb);
      return true;
    },
    unregister(acc) {
      held.delete(acc);
    },
    press(acc) {
      const cb = held.get(acc);
      if (cb) cb();
      return !!cb;
    },
  };
}

/**
 * The port over a globalShortcut: RigHotkeys' swap (unregister ours, register each; register false → taken, a
 * throw → invalid), answered on a later turn as the shell's reply is; a press goes in through `press(acc)`, as
 * Swift's `__rigShell.hotkey(acc)` does.
 */
function nativeCreate({ shortcuts, ...o }) {
  const mine = new Set();
  const hk = native.createHotkeys({
    ...o,
    apply: (accs) => {
      for (const a of mine) shortcuts.unregister(a);
      mine.clear();
      const states = accs.map((acc) => {
        try {
          const ok = shortcuts.register(acc, () => hk.press(acc)) === true;
          if (ok) mine.add(acc);
          return ok ? 'ok' : 'taken';
        } catch {
          return 'invalid';
        }
      });
      return new Promise((resolve) => setImmediate(() => resolve(states)));
    },
  });
  return hk;
}

const IMPLS = [
  { name: '1.x global-hotkeys.js', m: electron, create: (o) => electron.createHotkeys(o) },
  { name: 'native 60-hotkeys.js', m: native, create: nativeCreate },
];

/** Both modules' answers as plain JSON (the port's objects come from the vm realm). */
function wrap(hk) {
  const p = (v) => (v && typeof v.then === 'function' ? v.then(plain) : Promise.resolve(plain(v)));
  return {
    set: (c) => p(hk.set(c)),
    pause: (on) => p(hk.pause(on)),
    status: () => plain(hk.status()),
    fire: (id) => plain(hk.fire(id)),
    test: (id, acc) => plain(hk.test(id, acc)),
    cancelTest: () => plain(hk.cancelTest()),
    testing: () => hk.testing(),
    dispose: () => p(hk.dispose()),
    registered: () => plain(hk.registered()),
  };
}

function setup(impl, o = {}) {
  const sc = fakeShortcuts(o);
  const sent = [];
  const statuses = [];
  const tests = []; // v11-hotkey-test: onTest events
  let t = 1000;
  let master = o.master === undefined ? 0.5 : o.master;
  // fake timers (main's test-mode safety timeout): advance() runs the ones that fall due
  const timers = new Map();
  let nextTimer = 1;
  const hk = wrap(impl.create({
    shortcuts: sc,
    send: (c) => sent.push(plain(c)),
    masterNow: () => master,
    now: () => t,
    onStatus: (s) => statuses.push(plain(s)),
    onTest: (e) => tests.push(plain(e)),
    setTimer: (fn, ms) => {
      timers.set(nextTimer, { fn, at: t + ms });
      return nextTimer++;
    },
    clearTimer: (h) => timers.delete(h),
  }));
  const advance = (ms) => {
    t += ms;
    for (const [h, tm] of [...timers]) {
      if (tm.at <= t && timers.delete(h)) tm.fn();
    }
    return t;
  };
  return { sc, sent, statuses, tests, timers, hk, advance, setMaster: (v) => (master = v) };
}

test('lane N8: the port keeps 1.x\'s constants and accelerator rule', () => {
  assert.deepEqual(plain(native.HOTKEY_IDS), [...electron.HOTKEY_IDS]);
  assert.equal(native.MASTER_STEP_DB, electron.MASTER_STEP_DB);
  assert.equal(native.MASTER_FLOOR_DB, electron.MASTER_FLOOR_DB);
  assert.equal(native.HOTKEY_TEST_SAFETY_MS, electron.HOTKEY_TEST_SAFETY_MS);
  const src = require('node:fs').readFileSync(require.resolve('../../../global-hotkeys.js'), 'utf8');
  assert.ok(src.includes(`const ACC_RE = ${native.ACC_RE.source.replace(/^/, '/')}/;`), 'ACC_RE differs');
  assert.ok(src.includes('const MASTER_PENDING_MS = 1500;') && native.MASTER_PENDING_MS === 1500);
  for (const acc of ['F1', 'F24', 'F25', 'Shift+F5', 'A', 'Command+A', 'Shift+Command+A', 'Control+Alt+A',
    'Ctrl+Option+X', 'Cmd+Meta+X', 'CmdOrCtrl+Alt+K', 'Super+Control+1', 'Control+Control+A', '', 'Control+Alt+',
    'command+cmd+Q', 'Command+CommandOrControl+Q']) {
    assert.equal(native.isStrongAccelerator(acc), electron.isStrongAccelerator(acc), acc);
  }
});

for (const impl of IMPLS) {
  const { masterStep, hotkeyCommand, sanitizeHotkeyConfig, MASTER_FLOOR_DB, HOTKEY_TEST_SAFETY_MS } = impl.m;
  const n = (s) => `${impl.name}: ${s}`;

  test(n('masterStep: ±2 dB, silence below −40 dB, the first step up from silence lands at −40 dB, capped at 2'),
    () => {
      assert.ok(Math.abs(db(masterStep(0.5, 1)) - (db(0.5) + 2)) < 0.01);
      assert.ok(Math.abs(db(masterStep(0.5, -1)) - (db(0.5) - 2)) < 0.01);
      assert.equal(masterStep(0, -1), 0);
      assert.ok(Math.abs(db(masterStep(0, 1)) - MASTER_FLOOR_DB) < 0.01);
      assert.equal(masterStep(10 ** (-39 / 20), -1), 0, '−39 dB − 2 → below the floor → silent');
      assert.equal(masterStep(2, 1), 2);
      assert.equal(masterStep(1.9, 1), 2);
      assert.equal(masterStep(NaN, 1), masterStep(0, 1));
      // ten steps down and ten up come back (rounding stays small)
      let v = 1;
      for (let i = 0; i < 10; i++) v = masterStep(v, -1);
      for (let i = 0; i < 10; i++) v = masterStep(v, 1);
      assert.ok(Math.abs(v - 1) < 1e-3, String(v));
    });

  test(n('hotkeyCommand: every press is a valid contract-v1 bus command'), () => {
    for (const id of ['nextSong', 'prevSong', 'panic', 'masterUp', 'masterDown', 'nextScene', 'prevScene']) {
      const c = plain(hotkeyCommand(id, 0.5));
      assert.equal(commandError(c), null, `${id}: ${JSON.stringify(c)}`);
    }
    assert.equal(hotkeyCommand('masterUp', null), null, 'no state yet: master keys do nothing');
    assert.equal(hotkeyCommand('formatDisk', 0.5), null);
    assert.deepEqual(plain(hotkeyCommand('panic', null)), { v: 1, type: 'panic' });
    assert.deepEqual(plain(hotkeyCommand('nextScene', null)), { v: 1, type: 'nextScene' }, 'v11-scenes');
    assert.deepEqual(plain(hotkeyCommand('prevScene', null)), { v: 1, type: 'prevScene' });
    // v11-decisions (Ryan, checklist Q3): next / previous step the setlist's songs, never the menu-bar modes
    assert.deepEqual(plain(hotkeyCommand('nextSong', null)), { v: 1, type: 'nextSong' });
    assert.deepEqual(plain(hotkeyCommand('prevSong', null)), { v: 1, type: 'prevSong' });
    assert.equal(hotkeyCommand('nextMode', null), null, 'the pre-rename ids are not actions any more');
  });

  test(n('sanitizeHotkeyConfig: only known ids and accelerator-shaped strings survive'), () => {
    const s = plain(sanitizeHotkeyConfig({ on: 'yes',
      keys: { nextSong: 'Control+Alt+N', panic: 'rm -rf /;', zap: 'F1', prevSong: 7 } }));
    assert.equal(s.on, false);
    assert.deepEqual(s.keys, {
      nextSong: 'Control+Alt+N', prevSong: '', panic: '', masterUp: '', masterDown: '', nextScene: '', prevScene: '',
    });
    assert.deepEqual(sanitizeHotkeyConfig(null).keys.panic, '');
    assert.equal(sanitizeHotkeyConfig([1]).on, false);
  });

  test(n('register: ok / taken (another app) / invalid (Electron throws) / none; status pushed each time'),
    async () => {
      const { sc, hk, statuses } = setup(impl, { taken: [KEYS.panic], bad: [KEYS.masterUp] });
      const s = await hk.set({ on: true, keys: { ...KEYS, masterDown: '', nextScene: '', prevScene: '' } });
      assert.deepEqual(Object.fromEntries(Object.entries(s.keys).map(([k, v]) => [k, v.state])), {
        nextSong: 'ok', prevSong: 'ok', panic: 'taken', masterUp: 'invalid', masterDown: 'none', nextScene: 'none',
        prevScene: 'none',
      });
      assert.equal(s.keys.nextSong.accelerator, KEYS.nextSong);
      assert.deepEqual([...sc.held.keys()].sort(), [KEYS.nextSong, KEYS.prevSong].sort());
      assert.equal(statuses.length, 1);
      assert.deepEqual(hk.status(), s);
    });

  test(n('v11-decisions R-4: main refuses a single plain key (state invalid, never registered), whatever the page '
    + 'sends'), async () => {
    const { sc, hk } = setup(impl);
    const keys = { nextSong: 'A', prevSong: 'Space', panic: 'Return', masterUp: 'Shift+X', masterDown: 'Command+C',
      nextScene: 'F13', prevScene: 'Control+Alt+Command+,' };
    const s = await hk.set({ on: true, keys });
    assert.deepEqual(Object.fromEntries(Object.entries(s.keys).map(([k, v]) => [k, v.state])), {
      nextSong: 'invalid', prevSong: 'invalid', panic: 'invalid', masterUp: 'invalid', masterDown: 'invalid',
      nextScene: 'ok', prevScene: 'ok',
    });
    assert.equal(s.keys.nextSong.accelerator, 'A', 'the status names what was refused');
    assert.deepEqual([...sc.held.keys()].sort(), ['Control+Alt+Command+,', 'F13']);
  });

  test(n('off and dispose unregister everything; re-setting replaces the old combinations'), async () => {
    const { sc, hk } = setup(impl);
    await hk.set({ on: true, keys: KEYS });
    assert.equal(sc.held.size, 7);
    await hk.set({ on: true, keys: { ...KEYS, nextSong: 'Control+Alt+Command+N' } });
    assert.ok(sc.held.has('Control+Alt+Command+N') && !sc.held.has(KEYS.nextSong), 'the old one is released');
    assert.equal(sc.held.size, 7);
    const off = await hk.set({ on: false, keys: KEYS });
    assert.equal(sc.held.size, 0);
    assert.ok(Object.values(off.keys).every((k) => k.state === 'off'));
    await hk.set({ on: true, keys: KEYS });
    await hk.dispose();
    assert.equal(sc.held.size, 0);
    assert.deepEqual(hk.registered(), []);
  });

  test(n('pause (Settings is recording a combination) lets go, unpause takes them back'), async () => {
    const { sc, hk } = setup(impl);
    await hk.set({ on: true, keys: KEYS });
    const p = await hk.pause(true);
    assert.equal(sc.held.size, 0);
    assert.equal(p.paused, true);
    assert.ok(Object.values(p.keys).every((k) => k.state === 'paused'));
    await hk.pause(false);
    assert.equal(sc.held.size, 7);
  });

  test(n('presses send the existing bus commands; master steps from the value just sent, then from the state'),
    async () => {
      const { sc, hk, sent, advance, setMaster } = setup(impl, { master: 0.5 });
      await hk.set({ on: true, keys: KEYS });
      sc.press(KEYS.nextSong);
      sc.press(KEYS.prevSong);
      sc.press(KEYS.panic);
      assert.deepEqual(sent.splice(0), [{ v: 1, type: 'nextSong' }, { v: 1, type: 'prevSong' },
        { v: 1, type: 'panic' }]);
      sc.press(KEYS.nextScene); // v11-scenes
      sc.press(KEYS.prevScene);
      assert.deepEqual(sent.splice(0), [{ v: 1, type: 'nextScene' }, { v: 1, type: 'prevScene' }]);
      // two quick presses: the second steps from the first (the published state is throttled to ≤ 4/s)
      sc.press(KEYS.masterUp);
      advance(100);
      sc.press(KEYS.masterUp);
      assert.equal(sent.length, 2);
      assert.ok(Math.abs(db(sent[1].value) - (db(0.5) + 4)) < 0.02, JSON.stringify(sent));
      // later, the published state wins again (someone moved the fader meanwhile)
      advance(5000);
      setMaster(1);
      sc.press(KEYS.masterDown);
      assert.ok(Math.abs(db(sent[2].value) - -2) < 0.02, JSON.stringify(sent[2]));
      for (const c of sent) assert.equal(commandError(c), null);
    });

  test(n('master keys before any state do nothing (no command)'), async () => {
    const { sc, hk, sent } = setup(impl, { master: null });
    await hk.set({ on: true, keys: KEYS });
    sc.press(KEYS.masterUp);
    assert.deepEqual(sent, []);
    assert.equal(hk.fire('masterDown'), null);
  });

  // ---- v11-hotkey-test: Settings' press-to-test (L11-3: macOS can't report a combination another app holds)

  test(n('test mode: the press under test is reported and swallowed (a test of Next song never switches songs)'),
    async () => {
      const { sc, hk, sent, tests } = setup(impl);
      await hk.set({ on: true, keys: KEYS });
      const r = hk.test('nextSong', KEYS.nextSong);
      assert.deepEqual(r, { ok: true, id: 'nextSong', accelerator: KEYS.nextSong, timeoutMs: HOTKEY_TEST_SAFETY_MS });
      assert.equal(hk.testing(), 'nextSong');
      // another shortcut still does its job meanwhile
      sc.press(KEYS.panic);
      assert.deepEqual(sent.splice(0), [{ v: 1, type: 'panic' }]);
      assert.equal(hk.testing(), 'nextSong');
      sc.press(KEYS.nextSong);
      assert.deepEqual(sent, [], 'the action is not sent');
      assert.deepEqual(tests.splice(0), [{ id: 'nextSong', accelerator: KEYS.nextSong, fired: true }]);
      assert.equal(hk.testing(), null, 'one press ends the test');
      // the next press runs the action again
      sc.press(KEYS.nextSong);
      assert.deepEqual(sent.splice(0), [{ v: 1, type: 'nextSong' }]);
      assert.deepEqual(tests, []);
      // fire() (the accelerator callback and the self-test's way in) is the same path
      hk.test('masterUp');
      assert.equal(hk.fire('masterUp'), null);
      assert.deepEqual(sent, [], 'a master test does not change the master');
      assert.equal(tests.length, 1);
    });

  test(n('test mode: the safety timeout ends it if the page goes away (no event lost, nothing stays swallowed)'),
    async () => {
      const { sc, hk, sent, tests, timers, advance } = setup(impl);
      await hk.set({ on: true, keys: KEYS });
      hk.test('prevSong');
      assert.equal(timers.size, 1);
      advance(HOTKEY_TEST_SAFETY_MS - 1);
      assert.equal(hk.testing(), 'prevSong', 'still on just before the safety timeout');
      advance(1);
      assert.equal(hk.testing(), null);
      assert.deepEqual(tests.splice(0), [{ id: 'prevSong', accelerator: KEYS.prevSong, fired: false,
        reason: 'timeout' }]);
      sc.press(KEYS.prevSong);
      assert.deepEqual(sent, [{ v: 1, type: 'prevSong' }], 'after the timeout the press runs the action');
      assert.deepEqual(tests, []);
      assert.equal(timers.size, 0);
    });

  test(n('test mode: a press after the deadline runs the action even if the timer never ran'), async () => {
    const { sc, hk, sent, tests, timers, advance } = setup(impl);
    await hk.set({ on: true, keys: KEYS });
    hk.test('nextScene');
    timers.clear(); // a safety timer that never ran (e.g. the Mac slept through it)
    advance(HOTKEY_TEST_SAFETY_MS + 1);
    sc.press(KEYS.nextScene);
    assert.deepEqual(sent, [{ v: 1, type: 'nextScene' }], 'never swallowed past the deadline');
    assert.deepEqual(tests, []);
    assert.equal(hk.testing(), null);
  });

  test(n('test mode: cancel is silent; a second test replaces the first; refused ids and accelerators'),
    async () => {
      const { sc, hk, sent, tests, timers } = setup(impl, { taken: [KEYS.panic] });
      await hk.set({ on: true, keys: { ...KEYS, masterDown: '' } });
      hk.test('nextSong');
      assert.deepEqual(hk.cancelTest(), { ok: true });
      assert.equal(hk.testing(), null);
      assert.equal(timers.size, 0, 'the safety timer is cleared');
      sc.press(KEYS.nextSong);
      assert.deepEqual(sent.splice(0), [{ v: 1, type: 'nextSong' }]);
      assert.deepEqual(tests, [], 'a cancel from the page sends no event');
      // one at a time
      hk.test('nextSong');
      hk.test('prevSong');
      assert.equal(hk.testing(), 'prevSong');
      assert.equal(timers.size, 1, 'the first test\'s timer is gone');
      sc.press(KEYS.nextSong);
      assert.deepEqual(sent.splice(0), [{ v: 1, type: 'nextSong' }], 'the replaced test no longer swallows');
      sc.press(KEYS.prevSong);
      assert.deepEqual(sent, []);
      assert.deepEqual(tests.splice(0).map((e) => [e.id, e.fired]), [['prevSong', true]]);
      // refused
      assert.deepEqual(hk.test('formatDisk'), { error: 'unknown shortcut' });
      assert.deepEqual(hk.test(7), { error: 'unknown shortcut' });
      assert.deepEqual(hk.test('nextSong', 'rm -rf /;'), { error: 'bad accelerator' });
      assert.deepEqual(hk.test('nextSong', 42), { error: 'bad accelerator' });
      assert.deepEqual(hk.test('panic'), { error: 'not registered', state: 'taken' }, 'another app holds it');
      assert.deepEqual(hk.test('masterDown'), { error: 'not registered', state: 'none' });
      assert.deepEqual(hk.test('nextSong', 'Control+Alt+Command+N'), { error: 'not registered', state: 'changed' },
        'Settings shows a combination main does not hold (yet)');
      assert.equal(hk.testing(), null);
    });

  test(n('test mode ends when its combination goes: pause (recording), a new combination, off, dispose'),
    async () => {
      const { hk, tests, timers } = setup(impl);
      await hk.set({ on: true, keys: KEYS });
      hk.test('nextSong');
      await hk.set({ on: true, keys: { ...KEYS, panic: 'Control+Alt+Command+K' } });
      assert.equal(hk.testing(), 'nextSong', 'another row changing keeps the test');
      await hk.pause(true);
      assert.equal(hk.testing(), null);
      assert.deepEqual(tests.splice(0).map((e) => [e.id, e.fired, e.reason]), [['nextSong', false, 'changed']]);
      await hk.pause(false);
      hk.test('nextSong');
      await hk.set({ on: true, keys: { ...KEYS, nextSong: 'Control+Alt+Command+N' } });
      assert.equal(hk.testing(), null);
      assert.equal(tests.splice(0)[0].reason, 'changed');
      hk.test('prevSong');
      await hk.set({ on: false, keys: KEYS });
      assert.equal(hk.testing(), null);
      await hk.set({ on: true, keys: KEYS });
      hk.test('prevSong');
      await hk.dispose();
      assert.equal(hk.testing(), null);
      assert.equal(timers.size, 0);
    });
}

// ---- lane N8: what only the port has (its async swap)

test('native port: overlapping set / pause calls run one swap at a time, each with the newest config', async () => {
  const sc = fakeShortcuts();
  const swaps = [];
  let open = 0;
  let maxOpen = 0;
  const hk = native.createHotkeys({
    send: () => {}, masterNow: () => 0.5,
    apply: (accs) => {
      open += 1;
      maxOpen = Math.max(maxOpen, open);
      swaps.push([...accs]);
      for (const a of [...sc.held.keys()]) sc.unregister(a);
      for (const a of accs) sc.register(a, () => {});
      return new Promise((r) => setTimeout(() => {
        open -= 1;
        r(accs.map(() => 'ok'));
      }, 5));
    },
  });
  const a = hk.set({ on: true, keys: KEYS });
  const b = hk.set({ on: true, keys: { ...KEYS, panic: 'Control+Alt+Command+K' } });
  const c = hk.pause(true);
  const [sa, sb, scc] = (await Promise.all([a, b, c])).map(plain);
  assert.equal(maxOpen, 1, 'never two swaps in flight');
  assert.equal(swaps.length, 3);
  assert.equal(swaps[2].length, 0, 'the paused swap holds nothing');
  assert.equal(sc.held.size, 0);
  assert.equal(scc.paused, true);
  // the first two ran after all three calls were made: both already saw the newest panic (and the pause, for b)
  assert.equal(sa.keys.panic.accelerator, 'Control+Alt+Command+K');
  assert.equal(sb.keys.panic.state, 'paused');
});

test('native port: a shell that fails or answers off-shape leaves every candidate invalid, holds nothing', async () => {
  for (const answer of [null, { error: 'shell unavailable' }, ['ok'], Promise.reject(new Error('x'))]) {
    if (answer instanceof Promise) answer.catch(() => {});
    const hk = native.createHotkeys({ send: () => {}, masterNow: () => 0.5, apply: () => answer });
    const s = plain(await hk.set({ on: true, keys: { ...KEYS, masterDown: '' } }));
    const st = Object.values(s.keys).map((k) => k.state);
    if (Array.isArray(answer)) {
      assert.equal(s.keys.nextSong.state, 'ok', 'the one answered');
      assert.deepEqual(st.slice(1), ['invalid', 'invalid', 'invalid', 'none', 'invalid', 'invalid']);
    } else {
      assert.deepEqual(st, ['invalid', 'invalid', 'invalid', 'invalid', 'none', 'invalid', 'invalid']);
    }
    assert.deepEqual(plain(hk.registered()), Array.isArray(answer) ? [KEYS.nextSong] : []);
  }
});

test('native port: a press of a combination it does not hold (stale, or mid-swap) does nothing', async () => {
  const sent = [];
  let release;
  const hk = native.createHotkeys({ send: (c) => sent.push(plain(c)), masterNow: () => 0.5,
    apply: (accs) => new Promise((r) => { release = () => r(accs.map(() => 'ok')); }) });
  const p = hk.set({ on: true, keys: KEYS });
  await new Promise((r) => setImmediate(r));
  assert.equal(hk.press(KEYS.nextSong), null, 'not held until the shell answers');
  release();
  await p;
  assert.deepEqual(plain(hk.press(KEYS.nextSong)), { v: 1, type: 'nextSong' });
  assert.equal(hk.press('Control+Alt+Command+Z'), null);
  assert.equal(hk.press(42), null);
  const q = hk.set({ on: true, keys: { ...KEYS, nextSong: 'Control+Alt+Command+N' } });
  await new Promise((r) => setImmediate(r));
  assert.equal(hk.press(KEYS.prevSong), null, 'mid-swap: nothing is held');
  release();
  await q;
  assert.equal(hk.press(KEYS.nextSong), null, 'the old combination is gone');
  assert.deepEqual(sent, [{ v: 1, type: 'nextSong' }]);
});

test('native port: a duplicate combination is invalid and never reaches the shell (1.x: one combination, one '
  + 'action)', async () => {
  const asked = [];
  const hk = native.createHotkeys({ send: () => {}, masterNow: () => 0.5,
    apply: (accs) => { asked.push(...accs); return accs.map(() => 'ok'); } });
  const s = plain(await hk.set({ on: true, keys: { ...KEYS, prevSong: KEYS.nextSong.toLowerCase() } }));
  assert.equal(s.keys.nextSong.state, 'ok');
  assert.equal(s.keys.prevSong.state, 'invalid');
  assert.equal(asked.filter((a) => a.toLowerCase() === KEYS.nextSong.toLowerCase()).length, 1);
});

test('native port (n8-skeptic N3): one combination under two spellings is one combination', async () => {
  const k = native.comboKey;
  assert.equal(k('Alt+Control+Command+K'), k('Control+Alt+Command+K'));
  assert.equal(k('Ctrl+Option+Cmd+k'), k('Control+Alt+Command+K'));
  assert.equal(k('CmdOrCtrl+Alt+K'), k('Command+Alt+K'), 'CommandOrControl is ⌘ on the Mac');
  assert.equal(k('Control+Alt+Enter'), k('Control+Alt+Return'));
  assert.equal(k('Control+Alt+Esc'), k('Control+Alt+Escape'));
  assert.notEqual(k('Control+Alt+K'), k('Control+Alt+Shift+K'));
  assert.notEqual(k('Control+Alt+K'), k('Control+Alt+L'));
  const asked = [];
  const hk = native.createHotkeys({ send: () => {}, masterNow: () => 0.5,
    apply: (accs) => { asked.push(...accs); return accs.map(() => 'ok'); } });
  const s = plain(await hk.set({ on: true, keys: { ...KEYS, nextSong: 'Control+Alt+Command+K',
    prevSong: 'Alt+Control+Command+K' } }));
  assert.equal(s.keys.nextSong.state, 'ok');
  assert.equal(s.keys.prevSong.state, 'invalid');
  assert.deepEqual(asked.filter((a) => /K$/.test(a)), ['Control+Alt+Command+K'], 'only the first reaches the shell');
});
