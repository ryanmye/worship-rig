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
  if (rig.platform === 'macos') {
    rig.revealFile = function (path) {
      return shell.call('revealFile', { path: path === undefined || path === null ? '' : String(path) });
    };
  }
})();
