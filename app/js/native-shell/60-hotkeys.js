// Native shell, document-start script 60 (lane N8; docs/menubar-mode.md "Global hotkeys", "Native side: global
// shortcuts"): the Mac's global shortcuts. Swift side: RigHotkeys (a RigShellFeature over Carbon RegisterEventHotKey,
// native/apple/Sources/Shared/RigHotkeys.swift). The iPad has no system-wide shortcuts: nothing here runs there, so
// Settings shows no Global shortcuts block. Windows: RegisterHotKey (native/windows/src/desk), the same call and
// answers.
//
// The state machine is 1.x's (global-hotkeys.js createHotkeys: states, pause, press-to-test with its 10 s safety,
// the master step from the value sent last), ported here so it runs in the page, with the OS work injected: one
// `apply(accs)` that replaces every combination the shell holds by `accs` and answers 'ok' | 'taken' | 'invalid' for
// each (Swift: unregister ours, then RegisterEventHotKey each; eventHotKeyExistsErr → taken). One call per change, not
// one per shortcut: Swift does the swap in one main-thread turn, so no press can see half of it. test/unit/shell/
// global-hotkeys.test.mjs runs 1.x's cases against both modules (__rigShell.hotkeysCore is this file's core).
//
//   rig.setHotkeys(cfg)          → Promise<HotkeyStatus>   shell-mirror.js mirrors settings.hotkeys, as with Electron
//   rig.pauseHotkeys(on)         → Promise<HotkeyStatus | {error}>   Settings is recording a combination
//   rig.getHotkeyStatus()        → Promise<HotkeyStatus>   {on, paused, keys:{<id>:{accelerator, state}}}
//   rig.onHotkeyStatus(cb)       → unsubscribe; cb(HotkeyStatus) on every change
//   rig.testHotkey(id, acc?)     → Promise<{ok, id, accelerator, timeoutMs} | {error, state?}>   press-to-test
//   rig.cancelHotkeyTest()       → Promise<{ok: true}>
//   rig.onHotkeyTest(cb)         → unsubscribe; cb({id, accelerator, fired, reason?})
//   __rigShell.hotkey(acc)       Swift → page, by evaluateJavaScript (it reaches a hidden, throttled page at once, as
//                                N7's commands): a press of a combination this document registered. Answers the bus
//                                command type it sent, or null (none: unknown, swallowed by a test, no master yet);
//                                Swift pumps the bus state after a command (RigBus.afterLocalCommand)
//   __rigShell.hotkeysDoc        this document's token: Swift asks for it after a main-frame commit and lets go of
//                                registrations another document made (a reload, the crash page)
// A press becomes a bus command into this page's own bus (__rigShell.bus, 40-bus.js), the path a remote or popover
// command takes, so shared/bus.js checks it again and no new engine path exists. masterNow reads the controller's
// current state (menuBarState), not a published one: it never lags.
// Argument checks are main.js's (rig:pauseHotkeys / rig:testHotkey), before anything reaches Swift.
(function () {
  'use strict';
  var w = window;
  var rig = w.rig;
  var shell = w.__rigShell;
  if (!rig || rig.shell !== 'native' || !shell || typeof shell.call !== 'function') return;
  if (rig.platform !== 'macos' && rig.platform !== 'windows') return;
  if (typeof rig.setHotkeys === 'function') return; // injected once per document

  // ---- 1.x global-hotkeys.js, constant for constant (test/unit/shell/global-hotkeys.test.mjs keeps them in step)
  var HOTKEY_IDS = ['nextSong', 'prevSong', 'panic', 'masterUp', 'masterDown', 'nextScene', 'prevScene'];
  var MASTER_STEP_DB = 2;
  var MASTER_FLOOR_DB = -40;
  var MASTER_MAX = 2;
  var MASTER_PENDING_MS = 1500;
  var HOTKEY_TEST_SAFETY_MS = 10000;
  var ACC_RE = /^[A-Za-z0-9+\-=[\]\\;',./`]{1,80}$/;
  var STRONG_MODS = {
    control: 'Control', ctrl: 'Control', alt: 'Alt', option: 'Alt', command: 'Command', cmd: 'Command',
    super: 'Command', meta: 'Command', commandorcontrol: 'CommandOrControl', cmdorctrl: 'CommandOrControl',
  };
  var STATES = { ok: true, taken: true, invalid: true };
  // n8-skeptic N3: the combination a spelling names (RigHotkeys.parse's modifier and key aliases), so
  // `Alt+Control+Command+K` and `Ctrl+Option+Cmd+k` are one combination, never sent to the shell twice
  var MOD_CANON = {
    control: 'control', ctrl: 'control', alt: 'alt', option: 'alt', shift: 'shift', command: 'command',
    cmd: 'command', super: 'command', meta: 'command', commandorcontrol: 'command', cmdorctrl: 'command',
  };
  var KEY_ALIAS = { enter: 'return', esc: 'escape' };
  var has = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); };
  var isObj = function (v) { return !!v && typeof v === 'object' && !Array.isArray(v); };

  /** v11-decisions R-4: a function key, or two different ones of ⌃ ⌥ ⌘ (⇧ doesn't count). */
  function isStrongAccelerator(acc) {
    if (typeof acc !== 'string' || !acc) return false;
    var parts = acc.split('+').map(function (s) { return s.trim().toLowerCase(); });
    var key = parts[parts.length - 1];
    if (/^f([1-9]|1\d|2[0-4])$/.test(key)) return true;
    var mods = {};
    var n = 0;
    parts.slice(0, -1).forEach(function (m) {
      var c = has(STRONG_MODS, m) ? STRONG_MODS[m] : null;
      if (c && !mods[c]) {
        mods[c] = true;
        n += 1;
      }
    });
    return n >= 2;
  }

  /** The combination behind an accelerator, as a string: sorted modifiers, then the key (aliases resolved). */
  function comboKey(acc) {
    var parts = acc.split('+').map(function (p) { return p.trim().toLowerCase(); });
    var key = parts[parts.length - 1];
    if (has(KEY_ALIAS, key)) key = KEY_ALIAS[key];
    var mods = {};
    parts.slice(0, -1).forEach(function (m) { mods[has(MOD_CANON, m) ? MOD_CANON[m] : '?' + m] = true; });
    return Object.keys(mods).sort().concat([key]).join('+');
  }

  /** One master step in dB from the current linear master (0..2), 4 decimals. */
  function masterStep(value, dir, stepDb) {
    var step = stepDb === undefined ? MASTER_STEP_DB : stepDb;
    var v = Number.isFinite(value) ? Math.min(MASTER_MAX, Math.max(0, value)) : 0;
    var db = v > 0 ? 20 * Math.log10(v) : -Infinity;
    var next;
    if (dir > 0) next = db < MASTER_FLOOR_DB ? MASTER_FLOOR_DB : db + step;
    else {
      next = db - step;
      if (next < MASTER_FLOOR_DB - 1e-9) return 0;
    }
    return Math.round(Math.min(MASTER_MAX, Math.pow(10, next / 20)) * 1e4) / 1e4;
  }

  /** The page's payload → {on, keys}; anything off-shape is dropped. */
  function sanitizeHotkeyConfig(cfg) {
    var o = isObj(cfg) ? cfg : {};
    var src = isObj(o.keys) ? o.keys : {};
    var keys = {};
    HOTKEY_IDS.forEach(function (id) {
      keys[id] = typeof src[id] === 'string' && ACC_RE.test(src[id]) ? src[id] : '';
    });
    return { on: o.on === true, keys: keys };
  }

  /** The bus command a press sends, or null (master with no state yet, an unknown id). */
  function hotkeyCommand(id, master) {
    if (id === 'nextSong' || id === 'prevSong' || id === 'panic') return { v: 1, type: id };
    if (id === 'nextScene' || id === 'prevScene') return { v: 1, type: id };
    if (id === 'masterUp' || id === 'masterDown') {
      if (!Number.isFinite(master)) return null;
      return { v: 1, type: 'master', value: masterStep(master, id === 'masterUp' ? 1 : -1) };
    }
    return null;
  }

  /**
   * The registrar, 1.x's createHotkeys with the OS swap injected. set / pause / dispose resolve once the shell has
   * answered (they run one after another, each with the newest config); status / fire / press / test are synchronous.
   * @param {{apply: function(string[]): (Promise<string[]|null>|string[]|null), send: function(object): void,
   *   masterNow: function(): (number|null), now?: function(): number, onStatus?: function(object): void,
   *   onTest?: function(object): void, setTimer?: Function, clearTimer?: Function, testSafetyMs?: number}} o
   */
  function createHotkeys(o) {
    var now = o.now || Date.now;
    // the test's safety timer only: a late one is harmless (fire checks `until` itself)
    var setTimer = o.setTimer || function (fn, ms) {
      return typeof w.setTimeout === 'function' ? w.setTimeout(fn, ms) : null;
    };
    var clearTimer = o.clearTimer || function (h) {
      if (h !== null && typeof w.clearTimeout === 'function') w.clearTimeout(h);
    };
    var testSafetyMs = o.testSafetyMs > 0 ? o.testSafetyMs : HOTKEY_TEST_SAFETY_MS;
    var testing = null; // {id, accelerator, until, timer} while Settings tests one shortcut
    var cfg = sanitizeHotkeyConfig(null);
    var paused = false;
    var held = new Map(); // accelerator → id, as the shell holds them now
    var states = {}; // id → 'ok' | 'taken' | 'invalid' | 'none' | 'off' | 'paused'
    var pendingMaster = null; // {value, at}: the master this module sent last
    var chain = Promise.resolve();

    function endTest(reason) {
      if (!testing) return;
      var t = testing;
      testing = null;
      clearTimer(t.timer);
      if (reason && o.onTest) o.onTest({ id: t.id, accelerator: t.accelerator, fired: false, reason: reason });
    }

    function fire(id) {
      if (testing && testing.id === id) {
        // v11-hotkey-test: the press under test is reported and swallowed; one press ends the test
        var live = now() <= testing.until;
        var accelerator = testing.accelerator;
        endTest(null);
        if (live) {
          if (o.onTest) o.onTest({ id: id, accelerator: accelerator, fired: true });
          return null;
        }
      }
      var master = o.masterNow();
      if (id === 'masterUp' || id === 'masterDown') {
        if (pendingMaster && now() - pendingMaster.at < MASTER_PENDING_MS) master = pendingMaster.value;
      }
      var cmd = hotkeyCommand(id, master);
      if (!cmd) return null;
      if (cmd.type === 'master') pendingMaster = { value: cmd.value, at: now() };
      o.send(cmd);
      return cmd;
    }

    function status() {
      var keys = {};
      HOTKEY_IDS.forEach(function (id) { keys[id] = { accelerator: cfg.keys[id], state: states[id] || 'off' }; });
      return { on: cfg.on, paused: paused, keys: keys };
    }

    /** One swap: what this module decides alone (off, none, paused, R-4, a repeat), then the shell for the rest. */
    function applyNow() {
      var want = [];
      var ids = [];
      var seen = {};
      HOTKEY_IDS.forEach(function (id) {
        var acc = cfg.keys[id];
        if (!cfg.on) states[id] = 'off';
        else if (!acc) states[id] = 'none';
        else if (paused) states[id] = 'paused';
        else if (!isStrongAccelerator(acc)) states[id] = 'invalid'; // never reaches the shell
        else if (seen[comboKey(acc)]) states[id] = 'invalid'; // 1.x: one combination, one action (N3)
        else {
          seen[comboKey(acc)] = true;
          want.push(acc);
          ids.push(id);
        }
      });
      held.clear(); // a press of the old set while the swap is on its way does nothing
      var done = function (answer) {
        var list = Array.isArray(answer) ? answer : [];
        want.forEach(function (acc, i) {
          var st = typeof list[i] === 'string' && STATES[list[i]] ? list[i] : 'invalid';
          if (st === 'ok') held.set(acc, ids[i]);
          states[ids[i]] = st;
        });
        // a test only holds while its combination is still registered (pause, off, a new combination end it)
        if (testing && (states[testing.id] !== 'ok' || cfg.keys[testing.id] !== testing.accelerator)) {
          endTest('changed');
        }
        var s = status();
        if (o.onStatus) o.onStatus(s);
        return s;
      };
      var r;
      try {
        r = o.apply(want);
      } catch (e) {
        return done(null);
      }
      if (r && typeof r.then === 'function') return r.then(done, function () { return done(null); });
      return done(r);
    }

    function apply() {
      var p = chain.then(applyNow, applyNow);
      chain = p.then(function () {}, function () {});
      return p;
    }

    return {
      /** Mirror settings.hotkeys (re-registers everything). @returns {Promise<object>} the status */
      set: function (next) {
        cfg = sanitizeHotkeyConfig(next);
        return apply();
      },
      /** Settings is recording a new combination: let go of ours so the keys reach the page. */
      pause: function (on) {
        paused = !!on;
        return apply();
      },
      status: status,
      /** A press of an action (1.x's way in; the shell's comes through press). @returns {object|null} */
      fire: fire,
      /** The shell's press: a combination this document holds. @returns {object|null} the command sent */
      press: function (acc) {
        var id = typeof acc === 'string' ? held.get(acc) : undefined;
        return id ? fire(id) : null;
      },
      /** v11-hotkey-test: the next press of `id` is reported through onTest and does not run its action. */
      test: function (id, accelerator) {
        if (typeof id !== 'string' || HOTKEY_IDS.indexOf(id) < 0) return { error: 'unknown shortcut' };
        if (accelerator !== undefined && (typeof accelerator !== 'string' || !ACC_RE.test(accelerator))) {
          return { error: 'bad accelerator' };
        }
        endTest(null);
        var acc = cfg.keys[id];
        if (states[id] !== 'ok' || !acc) return { error: 'not registered', state: states[id] || 'off' };
        if (accelerator !== undefined && accelerator !== acc) return { error: 'not registered', state: 'changed' };
        testing = { id: id, accelerator: acc, until: now() + testSafetyMs, timer: null };
        testing.timer = setTimer(function () { endTest('timeout'); }, testSafetyMs);
        return { ok: true, id: id, accelerator: acc, timeoutMs: testSafetyMs };
      },
      cancelTest: function () {
        endTest(null);
        return { ok: true };
      },
      testing: function () { return testing ? testing.id : null; },
      /** Let go of everything (the shell's swap to nothing). @returns {Promise<void>} */
      dispose: function () {
        endTest(null);
        held.clear();
        HOTKEY_IDS.forEach(function (id) { states[id] = 'off'; });
        var p = chain.then(function () { return o.apply([]); }).then(function () {}, function () {});
        chain = p;
        return p;
      },
      registered: function () { return Array.from(held.keys()); },
    };
  }

  shell.hotkeysCore = {
    HOTKEY_IDS: HOTKEY_IDS.slice(), MASTER_STEP_DB: MASTER_STEP_DB, MASTER_FLOOR_DB: MASTER_FLOOR_DB,
    MASTER_PENDING_MS: MASTER_PENDING_MS, HOTKEY_TEST_SAFETY_MS: HOTKEY_TEST_SAFETY_MS, ACC_RE: ACC_RE,
    STRONG_MODS: STRONG_MODS, isStrongAccelerator: isStrongAccelerator, masterStep: masterStep,
    sanitizeHotkeyConfig: sanitizeHotkeyConfig, hotkeyCommand: hotkeyCommand, createHotkeys: createHotkeys,
    comboKey: comboKey,
  };

  // ---- window.rig over RigHotkeys
  var doc = 'd' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  shell.hotkeysDoc = doc;
  var statusCbs = [];
  var testCbs = [];
  var copy = function (v) { return JSON.parse(JSON.stringify(v)); };
  var emit = function (list, v, what) {
    list.slice().forEach(function (cb) {
      try { cb(copy(v)); } catch (e) { console.warn('[rig] ' + what + ' handler failed', e); }
    });
  };
  var subscribe = function (list) {
    return function (cb) {
      if (typeof cb !== 'function') return function () {};
      list.push(cb);
      return function () {
        var i = list.indexOf(cb);
        if (i >= 0) list.splice(i, 1);
      };
    };
  };
  var masterNow = function () {
    var c = w.__rig && w.__rig.controller;
    if (!c || typeof c.menuBarState !== 'function') return null;
    try {
      var m = c.menuBarState().master;
      return Number.isFinite(m) ? m : null;
    } catch (e) {
      return null;
    }
  };
  var hk = createHotkeys({
    apply: function (accs) {
      return shell.call('hotkeysApply', { accs: accs, doc: doc }).then(function (r) {
        if (!r || r.error || !Array.isArray(r.states)) {
          if (accs.length) console.warn('[rig] hotkeysApply:', (r && r.error) || 'no states');
          return null;
        }
        return r.states;
      });
    },
    send: function (cmd) {
      if (typeof shell.bus !== 'function') return console.warn('[rig] hotkey: no bus for', cmd.type);
      shell.bus(JSON.stringify(cmd));
    },
    masterNow: masterNow,
    onStatus: function (s) { emit(statusCbs, s, 'hotkey status'); },
    onTest: function (ev) { emit(testCbs, ev, 'hotkey test'); },
  });
  var answer = function (v) { return Promise.resolve(copy(v)); };

  rig.setHotkeys = function (cfg) { return hk.set(cfg).then(copy); };
  rig.pauseHotkeys = function (on) {
    if (typeof on !== 'boolean') return answer({ error: 'expected a boolean' });
    return hk.pause(on).then(copy);
  };
  rig.getHotkeyStatus = function () { return answer(hk.status()); };
  rig.onHotkeyStatus = subscribe(statusCbs);
  rig.testHotkey = function (id, accelerator) {
    if (typeof id !== 'string' || id.length > 32) return answer({ error: 'expected a shortcut id' });
    var acc = accelerator === null ? undefined : accelerator; // preload.js sends null for "not given"
    if (acc !== undefined && (typeof acc !== 'string' || acc.length > 80)) {
      return answer({ error: 'expected an accelerator' });
    }
    return answer(hk.test(id, acc));
  };
  rig.cancelHotkeyTest = function () { return answer(hk.cancelTest()); };
  rig.onHotkeyTest = subscribe(testCbs);
  shell.hotkey = function (acc) {
    var cmd = hk.press(acc);
    return cmd ? cmd.type : null;
  };
})();
