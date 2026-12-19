// Native shell, document-start script 35 (lane N5): the app window and the quit path (Swift: RigApp, a
// RigShellFeature, native/apple/Sources/Shared/RigApp.swift). Nothing here is a window.rig member: Swift calls these
// on __rigShell, as Electron's main.js calls into its page.
//   __rigShell.windowVisible(v, force)  Swift → page: one DOM event 'rig:window-visible' {detail:{visible}} per change
//                                       (main.js listens, as for Electron's preload). The page starts out visible, so
//                                       a first `true` sends nothing; `force` re-sends the current value.
//   __rigShell.quitQuery()              Swift asks before the app quits (and the iPad when it goes to the background):
//                                       JSON text {hooked, recording, state, library, error?}. `recording`: a take
//                                       that is starting, recording or stopping (the controller's recordingState(),
//                                       n5-skeptic S1; else recording()). `library` is the controller's libraryJSON()
//                                       or null (pristine / secondary / not booted yet): 1.x finishClose.
//   __rigShell.quitStop(timeoutMs)      after "Stop Recording and Quit": awaits the controller's stopRecording()
//                                       (resolves once the core has closed the WAV). Resolves with JSON text
//                                       {stopped, recording, error?}; never rejects; at most timeoutMs (default 3 s).
//                                       stopped: no error and nothing busy afterwards (a stop that resolved with an
//                                       error is not stopped: Swift then has the core close the file, S1).
//   on load                             asks the shell `windowState` once: a page (re)loaded while the window is
//                                       hidden or minimised hears it (Swift's own events only come on a change).
(function () {
  'use strict';
  var w = window;
  var rig = w.rig;
  var shell = w.__rigShell;
  if (!rig || rig.shell !== 'native' || !shell || typeof shell.call !== 'function') return;
  if (typeof shell.windowVisible === 'function') return; // injected once per document

  var errText = function (e) { return String((e && e.message) || e); };
  var last = true;
  shell.windowVisible = function (v, force) {
    if (typeof v !== 'boolean' || (v === last && force !== true)) return false;
    last = v;
    if (typeof w.dispatchEvent !== 'function' || typeof w.CustomEvent !== 'function') return false;
    try {
      w.dispatchEvent(new w.CustomEvent('rig:window-visible', { detail: { visible: v } }));
    } catch (e) {
      console.warn('[rig] window-visible handler failed', e);
    }
    return true;
  };

  var BUSY = { starting: true, recording: true, stopping: true };
  var stateNow = function () {
    return typeof shell.recordingState === 'function' ? String(shell.recordingState()) : null;
  };
  var recordingNow = function () {
    var st = stateNow();
    if (st !== null) return BUSY[st] === true;
    return typeof shell.recording === 'function' && !!shell.recording();
  };

  shell.quitQuery = function () {
    var out = { hooked: typeof shell.recording === 'function', recording: false, state: null, library: null };
    try {
      out.state = stateNow();
      out.recording = recordingNow();
    } catch (e) {
      out.error = 'recording: ' + errText(e);
    }
    try {
      var lib = typeof shell.library === 'function' ? shell.library() : null;
      out.library = typeof lib === 'string' && lib.length > 2 ? lib : null; // main.js: info.library.length > 2
    } catch (e) {
      out.error = (out.error ? out.error + '; ' : '') + 'library: ' + errText(e);
    }
    return JSON.stringify(out);
  };

  shell.quitStop = function (timeoutMs) {
    var ms = typeof timeoutMs === 'number' && timeoutMs > 0 ? Math.min(timeoutMs, 10000) : 3000;
    return new Promise(function (resolve) {
      var done = false;
      var timer = null;
      var finish = function (stopped, error) {
        if (done) return;
        done = true;
        if (timer !== null && typeof w.clearTimeout === 'function') w.clearTimeout(timer);
        var rec = false;
        try { rec = recordingNow(); } catch (e) { /* reported as not recording */ }
        var o = { stopped: stopped && !rec, recording: rec };
        if (error) o.error = error;
        resolve(JSON.stringify(o));
      };
      if (typeof shell.stopRecording !== 'function') return finish(false, 'no stopRecording');
      if (typeof w.setTimeout === 'function') timer = w.setTimeout(function () { finish(false, 'timeout'); }, ms);
      var p;
      try {
        p = shell.stopRecording();
      } catch (e) {
        return finish(false, errText(e));
      }
      Promise.resolve(p).then(function (r) {
        var err = r && r.error ? String(r.error) : null;
        finish(!err, err);
      }, function (e) {
        finish(false, errText(e));
      });
    });
  };

  if (typeof w.addEventListener === 'function') {
    w.addEventListener('load', function () {
      shell.call('windowState').then(function (r) {
        if (r && r.visible === false) shell.windowVisible(false, true);
        else if (r && r.visible === true) shell.windowVisible(true);
      });
    });
  }
})();
