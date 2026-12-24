// Native shell, document-start script 55: My Pads, the pad folder (lane N4; Swift: RigPads, a RigShellFeature). The
// 1.x members of the same names (preload.js / main.js 'rig:choosePadFolder' / 'rig:listPads'), so Settings, Perform,
// the v6 drone views and the controller use them unchanged: each one already gates on the member being there.
//   rig.choosePadFolder()  → {path, name} | null (cancelled) | {error}
//       Mac: an NSOpenPanel for folders, the path kept in UserDefaults; iPad: the Files folder picker, kept as a
//       security-scoped bookmark (opened for the app's life: the core decodes pads on its own threads). Either way the
//       shell hands the folder to the core (rig_set_paths(e, NULL, dir)) before it answers.
//   rig.listPads()         → [{name, path}] | {error:'missing'} | {error}
//       rig_hostkit_list_pads (server.js walkPads: its caps, link checks and depth limit). `path` is relative to the
//       folder; the core opens <folder>/<path> itself, so there is no `url` (1.x served the files over HTTP). [] when
//       no folder is chosen; {error:'missing'} when it is gone (the drive is unplugged), which the controller turns
//       into its "Pad folder not found" warning.
//   rig.usePadFolder(path) → {path, name} | {error:'missing'} | {error}  (Mac and Windows only)
//       D11 (DECISIONS D54): a 1.1.1 device block's pad folder, adopted only when that folder is there. The iPad has
//       no way to open a path it was not given through the picker, so it has no such member and the block's folder
//       is skipped there.
// The listing comes back as JSON text ({json}) and is parsed here: the names reach the page exactly as hostkit wrote
// them, with no Foundation round trip.
(function () {
  'use strict';
  var rig = window.rig;
  var shell = window.__rigShell;
  if (!rig || rig.shell !== 'native' || !shell || typeof shell.call !== 'function') return;
  if (typeof rig.choosePadFolder === 'function') return; // injected once per document

  rig.choosePadFolder = function () {
    return shell.call('choosePadFolder').then(function (r) {
      if (r && r.canceled === true) return null;
      return r;
    });
  };
  rig.listPads = function () {
    return shell.call('listPads').then(function (r) {
      if (!r || typeof r.json !== 'string') return r && r.error ? r : { error: 'no listing' };
      try {
        return JSON.parse(r.json);
      } catch (e) {
        return { error: 'bad listing' };
      }
    });
  };
  if (rig.platform === 'macos' || rig.platform === 'windows') {
    rig.usePadFolder = function (path) {
      return shell.call('usePadFolder', { path: path === undefined || path === null ? '' : String(path) });
    };
  }
})();
