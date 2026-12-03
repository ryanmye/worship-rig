// Lane PL4 (PLUGINS-PROPOSAL §5, §4.3): window.rig.plugins, what Settings › Plugins (views/settings-plugins.js)
// calls. Main-page code (not the plugin side's app/js/native-plugin/, PL4 review N10). A classic document-start
// script for the Mac app's main page, but NOT one of app/js/native-shell/*.js: Swift
// injects it only while the developer switch is on (RigHost.attachPlugins, after the shell script), so with the switch
// off the page has no plugin code, no rig.plugins and no Plugins category (PL2's "nothing loads", extended to the UI).
// The phone remote never sees any of it (remote-ops.js has no plugin op; RigShellRouter answers rig:// main frames
// only).
//
//   rig.plugins.list()                 → {plugins:[…], problems:{id: why}, safeStart, api}  (RigPlugins.list)
//   rig.plugins.install()              → {ok, id, version} | {ok:false, cancelled} | {ok:false, error, code}
//                                        a folder picked in the native panel, copied and hashed off the main thread,
//                                        installed disabled (PL2 review S1)
//   rig.plugins.reload(id)             → the same, from the folder it was installed from
//   rig.plugins.approve(id, version, permissions) → {ok} | {ok:false, error}   the permission sheet's Enable: the
//                                        version and the permissions it showed (the host refuses others: review N1)
//   rig.plugins.setEnabled(id, on)     → {ok} | {ok:false, error:'needs approval'}
//   rig.plugins.start(id) / stop(id)   → {ok} | {ok:false, error}
//   rig.plugins.remove(id)             → {ok} | {ok:false, error}   the plugin's folder, data and secrets (never what
//                                        it added to My Samples / My Pads / patch packs)
//   rig.plugins.settings(id)           → {ok, fields, values, secrets:{key: isSet}, version}   never a secret's value
//   rig.plugins.saveSettings(id, values, secrets, unset) → {ok} | {ok:false, error, key}   `unset`: plain fields
//                                        left empty, dropped (an optional host or number: review N7)
//   rig.plugins.logs(id)               → {lines:[{at, level, text}]}   cleaned and redacted by the host
//   rig.plugins.onChange(cb)           → unsubscribe; cb() when a plugin's state, status or logs changed (coalesced)
//   rig.plugins.watch(on)              → Settings › Plugins is on show or not: Swift pushes changes only while
//                                        it is (review N9)
(function () {
  'use strict';
  var w = window;
  var rig = w.rig;
  var shell = w.__rigShell;
  if (!rig || rig.shell !== 'native' || rig.platform !== 'macos' || !shell || typeof shell.call !== 'function') return;
  if (rig.plugins) return; // injected once per document

  var cbs = [];
  shell.pluginChanged = function () {
    cbs.slice().forEach(function (cb) {
      try { cb(); } catch (e) { console.warn('[rig] plugin change handler failed', e); }
    });
  };
  var str = function (v) { return typeof v === 'string' ? v : ''; };
  var obj = function (v) { return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; };
  var byId = function (m) { return function (id) { return shell.call(m, { id: str(id) }); }; };

  rig.plugins = Object.freeze({
    list: function () { return shell.call('pluginList'); },
    install: function () { return shell.call('pluginInstallFromFolder'); },
    reload: byId('pluginReload'),
    approve: function (id, version, permissions) {
      return shell.call('pluginApprove', { id: str(id), version: str(version), permissions: obj(permissions) });
    },
    setEnabled: function (id, on) { return shell.call('pluginSetEnabled', { id: str(id), on: on === true }); },
    start: byId('pluginStart'),
    stop: byId('pluginStop'),
    remove: byId('pluginRemove'),
    settings: byId('pluginSettings'),
    saveSettings: function (id, values, secrets, unset) {
      return shell.call('pluginSetSettings', { id: str(id), values: obj(values), secrets: obj(secrets),
        unset: Array.isArray(unset) ? unset.filter(function (k) { return typeof k === 'string'; }) : [] });
    },
    watch: function (on) { return shell.call('pluginWatch', { on: on === true }); },
    logs: byId('pluginLogs'),
    onChange: function (cb) {
      if (typeof cb !== 'function') return function () {};
      cbs.push(cb);
      return function () { cbs = cbs.filter(function (f) { return f !== cb; }); };
    },
  });
})();
