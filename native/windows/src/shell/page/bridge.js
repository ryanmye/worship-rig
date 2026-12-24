// The Windows app's document-start script, before app/js/native-shell/*.js: the two message handlers the Mac's page
// talks to, over WebView2's chrome.webview (src/shell/webview.cpp is the other end).
//   page → app   strings: 'E' + a BRIDGE v1 message (or an array of them), as JSON text, for rig_post
//                         'S' + {id, b}: a rigShell call {m, ...}; its answer comes back under the same id
//                         'A' + {id, v} | {id, x}: the answer to an `ask` of the app's
//   app → page   objects: {e:[...]} engine messages in order; {r:id, v} | {r:id, x} an answer to 'S'
(function () {
  'use strict';
  var w = window;
  var cv = w.chrome && w.chrome.webview;
  if (!cv || w.top !== w || w.location.protocol !== 'rig:' || w.location.host !== 'app' || w.__rigWin) return;
  var post = cv.postMessage.bind(cv);
  var waiting = Object.create(null);
  var doc = Math.random().toString(36).slice(2, 8) + '-'; // an answer to the page before a reload finds nobody
  var n = 0;

  // Keyboards come through the app (native-midi.js), not through the browser's own MIDI, which would hold the ports
  try { delete w.Navigator.prototype.requestMIDIAccess; } catch (e) { /* not there */ }

  var handlers = {
    rig: { postMessage: function (m) { post('E' + JSON.stringify(m)); } },
    rigShell: {
      postMessage: function (b) {
        return new Promise(function (resolve, reject) {
          var id = doc + (n += 1);
          waiting[id] = { ok: resolve, no: reject };
          post('S' + JSON.stringify({ id: id, b: b }));
        });
      },
    },
  };
  Object.defineProperty(w, 'webkit', { value: { messageHandlers: handlers } });
  w.__rigNative = { queue: [], receive: function (b) { this.queue.push(b); } };

  cv.addEventListener('message', function (ev) {
    var d = ev.data;
    if (!d || typeof d !== 'object') return;
    if (d.e) {
      w.__rigNative.receive(d.e);
      return;
    }
    var p = waiting[d.r];
    if (!p) return;
    delete waiting[d.r];
    if (typeof d.x === 'string') p.no(new Error(d.x));
    else p.ok(d.v);
  });

  w.__rigWin = {
    /** A rigShell call that tells the app where `files` (Files dropped or picked here) lie: windows.js, drop.js. */
    withFiles: function (b, files) {
      return new Promise(function (resolve, reject) {
        var id = doc + (n += 1);
        waiting[id] = { ok: resolve, no: reject };
        try {
          cv.postMessageWithAdditionalObjects('S' + JSON.stringify({ id: id, b: Object.assign({}, b, { files: id }) }), files);
        } catch (e) { // an older WebView2, or something that is no file
          delete waiting[id];
          reject(e);
        }
      });
    },
    /** The app runs __rigWin.ask(id, f) and gets what f returns, promises included. */
    ask: function (id, f) {
      Promise.resolve().then(f).then(function (v) {
        post('A' + JSON.stringify({ id: id, v: v === undefined ? null : v }));
      }, function (e) {
        post('A' + JSON.stringify({ id: id, x: String((e && e.stack) || e) }));
      });
    },
  };
})();
