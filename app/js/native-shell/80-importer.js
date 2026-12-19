// Native shell, document-start script 80 (lane N6b; NATIVE-GAPS row 1e, "### N6" steps 2-5): Settings › My Samples
// › "Import from GarageBand / Logic…" in the Mac app. 1.x's members (preload.js), names, shapes and events
// unchanged, so settings-import.js mounts and runs as it does under Electron (it checks garageBandScan /
// garageBandImport):
//   rig.garageBandScan({reindex}) → {ok, out, roots, encoder, instruments:[{key, name, id, …}], parseErrors,
//                                    truncated, limits} | {error}
//   rig.garageBandImport(keys)    → {ok, total} | {error}        keys from the latest scan only; never a path
//   rig.garageBandCancel()        → {ok}
//   rig.garageBandStatus()        → {state: idle|importing|done|cancelled|failed, items, busy, …}
//   rig.onGarageBandProgress(cb)  → unsubscribe; cb(snapshot) ≤ 10/s and on every state change
// Swift side: RigImporter (a RigShellFeature; native/apple/Sources/Shared/RigImporter.swift). It relays each call to
// the importer page (app/exs-host.html in a hidden WKWebView of its own, where 1.x's importer-host.js state machine and
// the importer core run: app/js/native-exs) and pushes that page's snapshots here:
//   __rigShell.garageBandProgress(json)   Swift → page, by evaluateJavaScript (reaches a hidden page at once)
//   __rigShell.garageBandGone(reason)     the importer page went away (its WebContent process died) mid-import: the
//                                         last snapshot ends as importer-host.js ends a dead worker's run (failed /
//                                         worker-exit, or cancelled while stopping), and is what garageBandStatus
//                                         answers until the next run
// Step 5 (rescan through N2): Settings rescans after a run that installed something (settings-import.js autoRescan →
// controller.rescanUserSamples → rig.rescanUserSamples + engine.reloadManifests). When nothing here listens for
// progress (no Settings mounted), this file asks the controller itself, once per run, through the menu id
// 'rescanUserSamples' (the same path as the Rig menu's Rescan).
(function () {
  'use strict';
  var w = window;
  var rig = w.rig;
  var shell = w.__rigShell;
  if (!rig || rig.shell !== 'native' || !shell || typeof shell.call !== 'function') return;
  if (rig.platform !== 'macos') return; // no GarageBand library on the iPad
  if (typeof rig.garageBandScan === 'function') return; // injected once per document

  var TERMINAL = { done: 1, cancelled: 1, failed: 1 };
  var cbs = [];
  var last = null; // the latest snapshot
  var rescanned = null; // startedAt of the run already rescanned for

  var isSnap = function (s) { return !!s && typeof s === 'object' && Array.isArray(s.items); };
  var copy = function (s) { return JSON.parse(JSON.stringify(s)); };

  function emit(s) {
    cbs.slice().forEach(function (cb) {
      try { cb(copy(s)); } catch (e) { console.warn('[rig] import progress handler failed', e); }
    });
    if (TERMINAL[s.state] && s.imported > 0 && rescanned !== s.startedAt) {
      rescanned = s.startedAt;
      // Settings' own autoRescan covers it when it listens; otherwise the controller (Rig › Rescan's path)
      if (!cbs.length && typeof shell.menu === 'function') shell.menu('rescanUserSamples');
    }
  }

  shell.garageBandProgress = function (json) {
    var s;
    try { s = typeof json === 'string' ? JSON.parse(json) : json; } catch (e) { return; }
    if (!isSnap(s)) return;
    last = s;
    emit(s);
  };

  /** importer-host.js's finish() for a worker that exited mid-run. */
  shell.garageBandGone = function (reason) {
    if (!last || last.state !== 'importing') return;
    var s = copy(last);
    var state = s.cancelling ? 'cancelled' : 'failed';
    s.items.forEach(function (it) {
      if (it.state === 'waiting' || it.state === 'converting') it.state = state === 'failed' ? 'failed' : 'cancelled';
    });
    s.state = state;
    s.error = state === 'failed' ? 'worker-exit' : null;
    if (state === 'failed') s.message = 'the importer stopped (' + String(reason || 'gone').slice(0, 100) + ')';
    s.finishedAt = Date.now();
    s.imported = s.items.filter(function (it) { return it.state === 'done'; }).length;
    s.failed = s.items.filter(function (it) { return it.state === 'failed'; }).length;
    last = s;
    emit(s);
  };

  rig.garageBandScan = function (opts) {
    return shell.call('garageBandScan', { reindex: !!(opts && opts.reindex === true) });
  };
  rig.garageBandImport = function (keys) {
    // main.js rig:garageBandImport's check (Swift and the importer page check again)
    var bad = !Array.isArray(keys) || keys.length > 1000 || keys.some(function (k) {
      return typeof k !== 'string' || k.length > 64;
    });
    if (bad) return Promise.resolve({ error: 'bad-request' });
    return shell.call('garageBandImport', { keys: keys.slice() });
  };
  rig.garageBandCancel = function () { return shell.call('garageBandCancel'); };
  rig.garageBandStatus = function () {
    return shell.call('garageBandStatus').then(function (r) {
      // no importer page (never opened, dropped when idle, or gone): the last run as this page saw it
      if (!(r && r.noPage)) return r;
      return last ? Object.assign(copy(last), { busy: null }) :
        { state: 'idle', items: [], busy: null };
    });
  };
  rig.onGarageBandProgress = function (cb) {
    if (typeof cb !== 'function') return function () {};
    cbs.push(cb);
    return function () { cbs = cbs.filter(function (f) { return f !== cb; }); };
  };
})();
