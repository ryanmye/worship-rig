// Native shell, document-start script 90 (lane N7; docs/menubar-mode.md "Native side: as built"): menu-bar mode and
// Open at login on the Mac (Swift: RigMenuBar, a RigShellFeature, native/apple/Sources/Shared/RigMenuBar.swift; the
// login item is RigLoginItem.swift). The iPad has no menu bar: nothing here runs there, so Settings shows no rows.
// Windows: the icon by the clock with a menu, no popover (native/windows/src/desk); loginItemStatus is the start
// entry's.
//   rig.setMenuBarMode(on)   → MenuBarState | {error}: main.js mirrors settings.menuBarMode at start and on every
//                              change (the source of truth: status item, hide-on-close, Dock icon, window events)
//   rig.getMenuBarState()    → {on, popoverOpen, loginItem, windowVisible, tray, menuBarMode, windowDestroyed,
//                              trayBounds, trayHidden, loginItemStatus}: 1.x's shape plus the SMAppService status
//   rig.setLoginItem(on)     → MenuBarState | {error}: SMAppService.mainApp register / unregister
//   rig.getLoginItem()       → {openAtLogin, status}: what Settings › Open at login reads when it opens
//   rig.onMenuBarState(cb)   → cb(MenuBarState) on every change; returns unsubscribe (Swift calls
//                              __rigShell.menuBarState(jsonText))
//   __rigShell.busPump()     Swift → page: controller.publishState({immediate: true}): a changed state goes out now,
//                            past bus.js's 250 ms throttle, and so does one bus.js holds back; nothing when nothing is
//                            new (n7-skeptic S1). The page's own trailing publish waits on a timer, and a hidden page's
//                            timers are throttled (CI mac-check: 6 of 20 ticks of a 100 ms timer in 2 s while the
//                            window was ordered out), so the shell drives this from its own clock after a popover or
//                            status-menu command and while the popover is open.
// Non-booleans to the two setters answer {error} (1.x main.js 'expected a boolean'), before any message to Swift:
// a JS number would arrive as an NSNumber that Swift's `as? Bool` also accepts.
(function () {
  'use strict';
  var w = window;
  var rig = w.rig;
  var shell = w.__rigShell;
  if (!rig || rig.shell !== 'native' || !shell || typeof shell.call !== 'function') return;
  if (rig.platform !== 'macos' && rig.platform !== 'windows') return;
  if (typeof rig.setMenuBarMode === 'function') return; // injected once per document

  var notBool = function () { return Promise.resolve({ error: 'expected a boolean' }); };
  var stateCbs = [];
  rig.setMenuBarMode = function (on) {
    return typeof on === 'boolean' ? shell.call('setMenuBarMode', { on: on }) : notBool();
  };
  rig.getMenuBarState = function () { return shell.call('getMenuBarState'); };
  rig.setLoginItem = function (on) {
    return typeof on === 'boolean' ? shell.call('setLoginItem', { on: on }) : notBool();
  };
  rig.getLoginItem = function () { return shell.call('getLoginItem'); };
  rig.onMenuBarState = function (cb) {
    if (typeof cb !== 'function') return function () {};
    stateCbs.push(cb);
    return function () { stateCbs = stateCbs.filter(function (f) { return f !== cb; }); };
  };
  shell.menuBarState = function (text) {
    var s;
    try { s = JSON.parse(text); } catch (e) { return; }
    stateCbs.slice().forEach(function (cb) {
      try { cb(s); } catch (e) { console.warn('[rig] menu-bar state handler failed', e); }
    });
  };
  shell.busPump = function () {
    var c = w.__rig && w.__rig.controller;
    if (!c || typeof c.publishState !== 'function') return false;
    try {
      c.publishState({ immediate: true }); // n7-skeptic S1: not force: a state that went out is not sent again
    } catch (e) {
      console.warn('[rig] bus pump failed', e);
      return false;
    }
    return true;
  };
})();
