// Lane PL4 (PLUGINS-PROPOSAL §5, §4.3): window.rig.plugins, what Settings › Plugins (views/settings-plugins.js)
// calls. Main-page code (not the plugin side's app/js/native-plugin/, PL4 review N10). A classic document-start
// script for the Mac app's main page, but NOT one of app/js/native-shell/*.js: Swift injects it
// (RigHost.attachPlugins, after the shell script). PLUGINS21 (2.1, D65): in every Mac launch, so Settings › Plugins
// shows for everyone (Installed and Available); before 2.1 only with the developer switch on. PLUGFOLDER (2.1.x,
// D66): install (Add a plugin from a folder) and reload (Update from folder) answer for everyone too.
// The phone remote never sees any of it (remote-ops.js has no plugin op; RigShellRouter answers rig:// main frames
// only).
//
//   rig.plugins.list()                 → {plugins:[…], problems:{id: why}, safeStart, api, paused, developer}
//                                        (RigPlugins.list; PLUGINS21 adds each plugin's keyId, blocked, revoked,
//                                        origin and update {version, pending, needsApproval}; PLUGFOLDER adds
//                                        fromFolder)
// Lane PLUGINS21 (the catalogue: RigPluginCatalogHost):
//   rig.plugins.catalog(refresh)       → {ok, available:[{id, name, version, minRig, kind, description, size,
//                                        permissionsSummary, state: install|installed|update|older|needs-rig|folder,
//                                        installed?}], off, fetching, installing, seq?, fetchedAt?, error?}
//                                        `refresh`: read it again first (only while update checks are on)
//   rig.plugins.installAvailable(id)   → {ok, id, version} | {ok:false, error, code}   download, check the SHA-256,
//                                        the zip, SIGNATURE.json and a pinned key; installed disabled (the sheet next)
//   rig.plugins.setAutoUpdate(id, on)  → {ok} | {ok:false, error}   PLUGAUTO (2.6, D80): "Update automatically".
//                                        list(): each plugin's autoUpdate (null: it can't), updatesFrom ('catalogue' |
//                                        'folder' | null), folderChanged and lastUpdate {version, at (ms)}
// Lane PLUGSOUNDS (2.8, D96: the sampled sounds a plugin brings to My Samples; RigPluginPacks):
//   list(): each plugin's soundPack (null: none) {name, version, size, bytes, state: checking|ready|getting|waiting|
//                                        missing|old|changed, wanted (null: never asked), can, got, total, why}
//   catalog(): an offer's soundPack {name, version, size}
//   rig.plugins.approve(…, sounds)     → sounds true / false: the sheet's answer about them (left out: not asked)
//   rig.plugins.getSounds(id)          → {ok}   get them, or bring them up to date; list() and onProgress say how it goes
//   rig.plugins.replaceSounds(id)      → {ok}   the same, though the folder there isn't Rig's (it goes to the Trash)
//   rig.plugins.cancelDownload(id)     → {ok}   the plugin's own download, or its sounds'
//   rig.plugins.soundIds(id)           → {ok, ids, known, name}   the instruments My Samples has from its folder; known:
//                                        false when it isn't as Rig left it (Remove leaves it then)
//   rig.plugins.remove(id, sounds)     → {ok, soundsStayed?}   sounds true: its folder goes to the Trash too
//   rig.plugins.onProgress(cb)         → unsubscribe; cb({id, got, total, over}) in bytes, while watched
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
//   rig.plugins.watch(on, who)         → Settings › Plugins is on show or not: Swift pushes changes only while
//                                        it is (review N9)
// PACKS (2.9, D100: sound packs, Settings › Sounds & Samples › More sounds; shared/sound-packs.js):
//   catalog(): packs [{id, name, version, description, size, group, label, state: install|installed|update|older}]: signed
//                                        `content` plugins that have only a soundPack; entries of one group are its sizes
//   installAvailable(id) of one        → also the yes to its sounds: they are on their way when it answers
//   list() has the installed ones too (kind 'content'); getSounds, cancelDownload, soundIds and remove(id, true) as above
// Lane PL3 (an importer's picks and runs; RigPluginImports, the same rigShell, registered only with the switch on):
//   rig.plugins.grants(id)             → {grants:[{index, pick, label, types, picked}]}   picked: the name, or null
//   rig.plugins.pickGrant(id, index)   → {ok, picked} | {ok:false, cancelled} | {ok:false, error}   the open panel
//   rig.plugins.revokeGrant(id, index) → {ok}   index omitted: every pick; a running importer stops (`revoked`)
//   rig.plugins.scan(id)               → {ok, items, pages} | {ok:false, code, error}   starts it if need be
//   rig.plugins.importItems(id, keys)  → {ok, imported, failed, installed, error}
//   rig.plugins.cancelImport(id)       → {ok}
//   rig.plugins.importState(id)        → {state, items, installed, bytes, files, aborted}
// Lane PL7 (the integration kind; RigPluginIntegrations / RigPlugins):
//   rig.plugins.invoke(id, name)       → {ok} | {ok:false, code, error}   a learned pedal or MIDI button on
//                                        `plugin:<id>:<name>` (controller.js): the host sends action.invoke if
//                                        `name` is one of the running integration's exports (5/s, not paused)
//   rig.plugins.pauseAll(on)           → {ok, paused}   Pause all plugins: running integrations stop, none starts
//   list(): `paused`, and each running integration's `net` {open, connecting, lastAddress, lastError}
//   rig.plugins.hasExport(control)     → true while `plugin:<id>:<name>` is an export of an installed, enabled,
//                                        approved integration (sync: controller.js asks on every learned press).
//                                        Swift pushes the list (__rigShell.pluginExports) on each install, remove,
//                                        enable and approval; the first one is asked for here (pl7-skeptic S1)
(function () {
  'use strict';
  var w = window;
  var rig = w.rig;
  var shell = w.__rigShell;
  if (!rig || rig.shell !== 'native' || !shell || typeof shell.call !== 'function') return;
  if (rig.platform !== 'macos' && rig.platform !== 'windows') return;
  if (rig.plugins) return; // injected once per document

  var cbs = [];
  shell.pluginChanged = function () {
    cbs.slice().forEach(function (cb) {
      try { cb(); } catch (e) { console.warn('[rig] plugin change handler failed', e); }
    });
  };
  var bars = [];
  var watching = Object.create(null);
  shell.pluginProgress = function (p) {
    bars.slice().forEach(function (cb) {
      try { cb(p); } catch (e) { console.warn('[rig] plugin progress handler failed', e); }
    });
  };
  var str = function (v) { return typeof v === 'string' ? v : ''; };
  // pl7-skeptic S1: the export controls a learned button may fire now (a key learned to one that is gone plays again)
  var live = Object.create(null);
  var pushed = false;
  var setLive = function (list) {
    live = Object.create(null);
    (Array.isArray(list) ? list : []).forEach(function (c) { if (typeof c === 'string') live[c] = true; });
  };
  shell.pluginExports = function (list) {
    pushed = true;
    setLive(list);
  };
  try {
    Promise.resolve(shell.call('pluginExports')).then(function (r) {
      if (!pushed && r && Array.isArray(r.controls)) setLive(r.controls);
    }, function () {});
  } catch (e) { /* an older host: no export is live */ }
  var obj = function (v) { return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; };
  var byId = function (m) { return function (id) { return shell.call(m, { id: str(id) }); }; };

  rig.plugins = Object.freeze({
    list: function () { return shell.call('pluginList'); },
    install: function () { return shell.call('pluginInstallFromFolder'); },
    catalog: function (refresh) { return shell.call('pluginCatalog', { refresh: refresh === true }); },
    installAvailable: byId('pluginInstallAvailable'),
    reload: byId('pluginReload'),
    setAutoUpdate: function (id, on) { return shell.call('pluginSetAutoUpdate', { id: str(id), on: on === true }); },
    approve: function (id, version, permissions, sounds) {
      var b = { id: str(id), version: str(version), permissions: obj(permissions) };
      if (typeof sounds === 'boolean') b.sounds = sounds;
      return shell.call('pluginApprove', b);
    },
    getSounds: byId('pluginPackGet'),
    replaceSounds: byId('pluginPackReplace'),
    cancelDownload: byId('pluginDownloadCancel'),
    soundIds: byId('pluginPackInstruments'),
    onProgress: function (cb) {
      if (typeof cb !== 'function') return function () {};
      bars.push(cb);
      return function () { bars = bars.filter(function (f) { return f !== cb; }); };
    },
    setEnabled: function (id, on) { return shell.call('pluginSetEnabled', { id: str(id), on: on === true }); },
    start: byId('pluginStart'),
    stop: byId('pluginStop'),
    remove: function (id, sounds) { return shell.call('pluginRemove', { id: str(id), sounds: sounds === true }); },
    settings: byId('pluginSettings'),
    saveSettings: function (id, values, secrets, unset) {
      return shell.call('pluginSetSettings', { id: str(id), values: obj(values), secrets: obj(secrets),
        unset: Array.isArray(unset) ? unset.filter(function (k) { return typeof k === 'string'; }) : [] });
    },
    // PACKS (2.9, D100): Settings › Sounds & Samples watches too (`who`): Swift pushes while either is on show
    watch: function (on, who) {
      watching[str(who) || 'plugins'] = on === true;
      return shell.call('pluginWatch', { on: Object.keys(watching).some(function (k) { return watching[k]; }) });
    },
    logs: byId('pluginLogs'),
    grants: byId('pluginGrantList'),
    pickGrant: function (id, index) {
      return shell.call('pluginGrantPick', { id: str(id), index: typeof index === 'number' ? index : -1 });
    },
    revokeGrant: function (id, index) {
      var b = { id: str(id) };
      if (typeof index === 'number') b.index = index;
      return shell.call('pluginGrantRevoke', b);
    },
    scan: byId('pluginImportScan'),
    importItems: function (id, keys) {
      return shell.call('pluginImportRun', { id: str(id),
        keys: Array.isArray(keys) ? keys.filter(function (k) { return typeof k === 'string'; }) : [] });
    },
    cancelImport: byId('pluginImportCancel'),
    importState: byId('pluginImportState'),
    invoke: function (id, name) { return shell.call('pluginInvoke', { id: str(id), name: str(name) }); },
    pauseAll: function (on) { return shell.call('pluginPauseAll', { on: on === true }); },
    // PLAYNOTES (API 1.1): "Keep playing quietly while I play" for one `play` integration (Rig keeps it)
    setPlayUnder: function (id, on) { return shell.call('pluginSetPlayUnder', { id: str(id), on: on === true }); },
    // WINDOW (API 1.2): a running plugin's own window, opened or brought to the front
    openWindow: byId('pluginWindowOpen'),
    // SOUNDS (API 1.2): a `sounds` plugin's recordings: {ok, sounds:[{id, label, user, loop, duration, bytes, playing,
    // missing?, credit?}], used, quota}; Rig's file picker ({ok, added, failed:[{name, why}]}); one of the user's own
    sounds: byId('pluginSounds'),
    addSounds: byId('pluginSoundsAdd'),
    // SOUNDFOLDER (D117): 'choose' (Rig's folder picker), 'look' (now) or 'leave'; `sounds` answers folder: {name, there, ids, failed}
    // or null
    soundFolder: function (id, action) { return shell.call('pluginSoundsFolder', { id: str(id), action: str(action) }); },
    removeSound: function (id, sound) { return shell.call('pluginSoundRemove', { id: str(id), sound: str(sound) }); },
    hasExport: function (control) { return typeof control === 'string' && live[control] === true; },
    onChange: function (cb) {
      if (typeof cb !== 'function') return function () {};
      cbs.push(cb);
      return function () { cbs = cbs.filter(function (f) { return f !== cb; }); };
    },
  });
})();
