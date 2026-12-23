// Native shell, document-start script 95 (AUHOST, 2.7, D90; Swift: RigAudioUnits, a RigShellFeature): Audio Unit
// instruments on the Mac. No iPad, no remote and no plugin page has this member.
//   rig.audioUnits.enable(on)              → {on}: Settings › Audio Units; off = nothing is scanned or loaded
//   rig.audioUnits.list()                  → [{id, name, maker}]: a scan of the names, nothing is opened
//   rig.audioUnits.openWindow(source, title) → {ok} | {error}: the plugin's own window; `source` from the core's `ext`
//   rig.audioUnits.keepWindows(sources)    another song plays: the other windows close, their settings kept first
//   rig.audioUnits.status(source)          → {window, tooBigKB, latency, late, rate, name} | {error}
//   rig.audioUnits.on(cb)                  cb({type:'window', source, open} | {type:'tooBig', source, kb})
(function () {
  'use strict';
  var rig = window.rig;
  var shell = window.__rigShell;
  if (!rig || rig.shell !== 'native' || !shell || typeof shell.call !== 'function') return;
  if (rig.platform !== 'macos' || rig.audioUnits) return;
  var cbs = [];
  rig.audioUnits = {
    enable: function (on) { return shell.call('auEnable', { on: on === true }); },
    list: function () {
      return shell.call('auList').then(function (r) { return r && Array.isArray(r.list) ? r.list : []; });
    },
    openWindow: function (source, title) {
      return shell.call('auOpenWindow', { source: Number(source) || 0, title: String(title || '') });
    },
    keepWindows: function (sources) {
      return shell.call('auKeepWindows', { sources: (Array.isArray(sources) ? sources : []).filter(Number.isInteger) });
    },
    status: function (source) { return shell.call('auStatus', { source: Number(source) || 0 }); },
    on: function (cb) {
      if (typeof cb !== 'function') return function () {};
      cbs.push(cb);
      return function () { cbs = cbs.filter(function (f) { return f !== cb; }); };
    },
  };
  shell.au = function (e) {
    cbs.slice().forEach(function (cb) {
      try { cb(e); } catch (err) { console.warn('[rig] audio unit handler failed', err); }
    });
  };
})();
