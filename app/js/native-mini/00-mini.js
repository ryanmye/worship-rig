// Native shell, the menu-bar popover's document-start script (lane N7; docs/menubar-mode.md "Native side: as
// built"). Swift (RigMenuBar.swift) injects every app/js/native-mini/*.js, and nothing else, into the popover's own
// WKWebView on rig://app/mini.html: the main page's files (app/js/native-shell: window.rig, the core bridge) are not
// there, and the popover has no `rig` message handler, so it can never post to the core. Its only handler is
// `rigShell`, answered by RigMenuBar's popover router (miniCommand, miniLastState, miniPlugins, miniPlugin,
// getMenuBarState, miniClose).
//
// What views/mini.js (through shared/bus.js) and nothing else needs, the shape of 1.x preload.js:
//   rig.miniSubscribe(cb)   cb(stateJson) for every state the relay pushes, plus the last one right away
//                           (miniLastState); in order: a state is taken only when its seq is newer than the last one
//                           this subscriber took (preload.js; shared/bus-relay.js createSeqFilter is the same rule)
//   rig.miniCommand(json)   → {ok} | {error}: RigBus checks it (rig_bus_check_command, 4 KB) and relays it to the
//                           main page; openMain is the shell's own
//   rig.miniPluginSubscribe(cb)   (2.6, D81) cb({open, ack, list}): the cards of plugins that play by themselves
//                           (RigPluginPanels.swift), pushed while the popover is open, and the last one right away
//   rig.miniPlugin({do, id, item, value, n})   the user's input on a card, its Start / Stop, and which card shows
//   rig.getMenuBarState() / rig.onMenuBarState(cb)   as on the main page (90-menubar.js)
//   __rigShell.miniState(json, seq)   Swift → page: a push (only while the popover is shown)
//   __rigShell.miniPlugins(json)      Swift → page: the plugin cards (only while the popover is shown)
//   __rigShell.menuBarState(text)     Swift → page: the menu-bar state changed
// Esc that the page left alone (mini.js takes it while its key sheet is open) closes the popover, as 1.x's
// before-input-event did.
(function () {
  'use strict';
  var w = window;
  var shell = w.__rigShell = w.__rigShell || {};
  if (typeof shell.miniState === 'function') return; // injected once per document
  shell.native = true;
  shell.mini = true;

  var call = function (m, a) {
    var h = w.webkit && w.webkit.messageHandlers && w.webkit.messageHandlers.rigShell;
    if (!h || typeof h.postMessage !== 'function') return Promise.resolve({ error: 'shell unavailable' });
    var p;
    try {
      p = h.postMessage(Object.assign({}, a || {}, { m: m }));
    } catch (e) {
      return Promise.resolve({ error: String((e && e.message) || e) });
    }
    return Promise.resolve(p).then(function (r) {
      return r === undefined || r === null ? null : r;
    }, function (e) {
      return { error: String((e && e.message) || e) };
    });
  };

  var subs = [];
  shell.miniState = function (json, seq) {
    subs.slice().forEach(function (s) { s.take(json, seq); });
  };
  var cardCbs = [];
  var toCards = function (cbs, json) {
    var msg;
    try { msg = JSON.parse(json); } catch (e) { return; }
    cbs.slice().forEach(function (cb) {
      try { cb(msg); } catch (e) { console.warn('[rig] miniPluginSubscribe handler failed', e); }
    });
  };
  shell.miniPlugins = function (json) {
    shell.cardsPushed = true;
    toCards(cardCbs, json);
  };
  var stateCbs = [];
  shell.menuBarState = function (text) {
    var s;
    try { s = JSON.parse(text); } catch (e) { return; }
    stateCbs.slice().forEach(function (cb) {
      try { cb(s); } catch (e) { console.warn('[rig] menu-bar state handler failed', e); }
    });
  };

  if (w.rig) return; // a window.rig that is not ours: leave it alone
  w.rig = {
    isElectron: false,
    shell: 'native',
    platform: 'macos',
    mini: true,
    miniSubscribe: function (cb) {
      if (typeof cb !== 'function') return function () {};
      var sub = {
        seen: 0,
        live: true,
        take: function (json, seq) {
          if (!sub.live || typeof json !== 'string' || typeof seq !== 'number' || !(seq > sub.seen)) return;
          sub.seen = seq;
          shell.lastSeq = seq; // diagnostics: the self-test's `menubar` step compares it with RigBus.seq
          try { cb(json); } catch (e) { console.warn('[rig] miniSubscribe handler failed', e); }
        },
      };
      subs.push(sub);
      call('miniLastState').then(function (r) {
        if (r && typeof r.json === 'string') sub.take(r.json, r.seq);
      });
      return function () {
        sub.live = false;
        subs = subs.filter(function (s) { return s !== sub; });
      };
    },
    miniCommand: function (json) {
      return call('miniCommand', { json: typeof json === 'string' ? json : JSON.stringify(json) }).then(function (r) {
        return r === null ? { error: 'no reply' } : r;
      });
    },
    miniPluginSubscribe: function (cb) {
      if (typeof cb !== 'function') return function () {};
      cardCbs.push(cb);
      shell.cardsPushed = false;
      call('miniPlugins').then(function (r) {
        // a push that came meanwhile is newer than this answer
        if (r && typeof r.json === 'string' && !shell.cardsPushed) toCards([cb], r.json);
      });
      return function () { cardCbs = cardCbs.filter(function (f) { return f !== cb; }); };
    },
    miniPlugin: function (m) { return call('miniPlugin', m); },
    getMenuBarState: function () { return call('getMenuBarState'); },
    onMenuBarState: function (cb) {
      if (typeof cb !== 'function') return function () {};
      stateCbs.push(cb);
      return function () { stateCbs = stateCbs.filter(function (f) { return f !== cb; }); };
    },
  };

  if (typeof w.addEventListener === 'function') {
    w.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      call('miniClose');
    });
  }
})();
