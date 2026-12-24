// Native shell, document-start script 50: My Samples and the app's folders (lane N2; Swift: RigSamples, a
// RigShellFeature). The 1.x members of the same names (preload.js / main.js), so Settings and the controller need no
// change: they already call each one only when it exists.
//   rig.userSamplesDir()          → {path, exists, roots}                   the My Samples home and every scan root
//   rig.rescanUserSamples()       → {count, instruments:[{id, name, pack}], packs:[{slug, dir, count}], roots,
//                                    errors} | {error}
//       the shell rescans the roots (rig_hostkit, server.js scanUserSamples), rewrites the merged manifest the core
//       reads (absolute file paths) and calls rig_set_paths; controller.rescanUserSamples then sends
//       engine.reloadManifests(), whose `get instruments {reload}` lists the new `user:` samplers in the picker.
//   rig.openUserSamplesFolder()   → {ok:true, path} | {error, path}
//       creates the folder (+ README.txt the first time, as 1.x) and shows it in Finder / Files
//   rig.openFolder(kind)          → {ok:true} | {error}
//       kind: recordings | backups | userSamples | pads (pads: the folder RigPads uses, lane N4; {error:'no folder'}
//       before one is chosen)
//   rig.revealFile(path)          → {ok:true} | {error}
//       Mac only (S6: a file inside Recordings or Backups); the iPad has no Finder (the file is in Files › Recordings)
//   rig.openDoc(name)             → {ok:true} | {error}
//       a bundled docs/<name>.md (name ^[a-z0-9-]{1,64}$) in the Mac's app for .md; the iPad opens it on GitHub
//   rig.deletableSamples()        → {instruments:[{id, name, pack, alone, blocked}], packs:[{slug, count, entries,
//                                    whole, blocked}]} | {error}                          (Mac and Windows only)
//   rig.trashUserSamples(ids)     → {ok, trashed:[{id, pack, what, path}], refused:[{id, why}], errors} | {error}
//       lane DELSOUNDS: Settings › Sounds & Samples › Delete sounds. `ids` are `user:<id>` strings only (never paths;
//       the shell looks each one up in a fresh scan, rig_hostkit sample_delete.h) and go to the macOS Trash. The page
//       rescans afterwards. The iPad and every remote have no such member (R9: Mac only;
//       Windows has it too, with its Recycle Bin).
// No audio crosses rig://: the core reads the sample files itself.
(function () {
  'use strict';
  var rig = window.rig;
  var shell = window.__rigShell;
  if (!rig || rig.shell !== 'native' || !shell || typeof shell.call !== 'function') return;
  if (typeof rig.rescanUserSamples === 'function') return; // injected once per document

  rig.userSamplesDir = function () { return shell.call('userSamplesDir'); };
  rig.rescanUserSamples = function () { return shell.call('rescanUserSamples'); };
  rig.openUserSamplesFolder = function () { return shell.call('openUserSamplesFolder'); };
  rig.openFolder = function (kind) {
    return shell.call('openFolder', { kind: kind === undefined || kind === null ? '' : String(kind) });
  };
  rig.openDoc = function (name) {
    return shell.call('openDoc', { name: name === undefined || name === null ? '' : String(name) });
  };
  if (rig.platform === 'macos' || rig.platform === 'windows') {
    rig.revealFile = function (path) {
      return shell.call('revealFile', { path: path === undefined || path === null ? '' : String(path) });
    };
    // the answer is JSON text ({json}), parsed here so names reach the page exactly as hostkit wrote them
    var parsed = function (r) {
      if (!r || typeof r.json !== 'string') return r && r.error ? r : { error: 'no answer' };
      try {
        return JSON.parse(r.json);
      } catch (e) {
        return { error: 'bad answer' };
      }
    };
    rig.deletableSamples = function () {
      return shell.call('deletableSamples').then(parsed);
    };
    rig.trashUserSamples = function (ids) {
      var list = (Array.isArray(ids) ? ids : []).filter(function (x) { return typeof x === 'string' && x; });
      return shell.call('trashUserSamples', { ids: list.slice(0, 5000) }).then(parsed);
    };
  }
})();
