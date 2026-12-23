// The Windows app's last document-start script, after app/js/native-shell/*.js: what only Windows has.
//   rig.revealFile(path)   a recording or a backup, in Explorer
//   rig.copyDetails()      {ok, text}: what a bug report needs, on the clipboard
//   rig.openLogs()         the folder with the log files
//   rig.openReleases()     the page with newer versions, in the browser. The app itself never goes online
(function () {
  'use strict';
  var w = window;
  var rig = w.rig;
  var shell = w.__rigShell;
  if (!rig || rig.platform !== 'windows' || !shell || typeof shell.call !== 'function' || rig.copyDetails) return;
  rig.revealFile = function (path) { return shell.call('revealFile', { path: String(path || '') }); };
  rig.copyDetails = function () { return shell.call('copyDetails'); };
  rig.openLogs = function () { return shell.call('openFolder', { kind: 'logs' }); };
  rig.openReleases = function () { return shell.call('openReleases'); };

  // the title bar follows the page's theme
  function tone() {
    shell.call('titleBar', { dark: w.document.documentElement.dataset.mode !== 'light' });
  }
  w.addEventListener('DOMContentLoaded', function () {
    tone();
    new w.MutationObserver(tone).observe(w.document.documentElement, { attributes: true, attributeFilter: ['data-mode'] });
  });

  // An empty library with backups beside it is a lost one: the app looks and asks (App::offerBackup)
  w.addEventListener('load', function () {
    var tries = 240;
    (function look() {
      var s = w.__rig && w.__rig.store;
      if (s && shell.menuReady()) {
        if (s.pristine === true) shell.call('libraryEmpty');
        return;
      }
      if ((tries -= 1) > 0) w.setTimeout(look, 250);
    })();
  });
})();
