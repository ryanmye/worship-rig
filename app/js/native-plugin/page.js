// Plugin API 1.0 (lane PL2): PL1's transport in the plugin's own page world (worship-rig-plugins spec/api.md §7).
// A classic script. RigPluginRunner injects it at document start, main frame only, in the PAGE world of the plugin's
// hidden web view, before the entry module runs. Nothing in the main app, Chrome or Electron loads it.
//
//   plugin → host: window.webkit.messageHandlers.rigPlugin.postMessage(text)   (text: one message as JSON text)
//   host → plugin: window.__rigPlugin.receive(text)                            (the SDK defines it before hello)
//
// Both go through the MessagePort channel.js (isolated world) posts to the window as {rigPluginPort: 1}; this script
// keeps the first one and ignores any later one. It checks nothing: channel.js and the host (RigPluginSession) do.
// The page world has no native handler at all, so `window.webkit` here is this script's object, not WebKit's; a
// plugin that replaces it only loses its own channel. Holding the port gives no more than postMessage does: the same
// limiter and the same checks are on the other end.
(function () {
  'use strict';
  var w = window;
  var QUEUE_MAX = 1000; // messages a plugin sends before the port arrives (a few at most: the port comes first)
  var port = null;
  var out = [];
  var inbox = [];
  var deliver = function (s) {
    var r = w.__rigPlugin;
    if (r && typeof r.receive === 'function') {
      try { r.receive(s); } catch (e) { /* the plugin's own error */ }
      return true;
    }
    return false;
  };
  var flushIn = function () {
    while (inbox.length && deliver(inbox[0])) inbox.shift();
  };
  var onPort = function (e) {
    if (port || !e || !e.data || e.data.rigPluginPort !== 1 || !e.ports || !e.ports[0]) return;
    port = e.ports[0];
    w.removeEventListener('message', onPort);
    port.onmessage = function (m) {
      flushIn();
      if (inbox.length || !deliver(m.data)) {
        if (inbox.length < QUEUE_MAX) inbox.push(m.data);
        // the SDK may define __rigPlugin a little later: try again on the next turn
        setTimeout(flushIn, 0);
      }
    };
    while (out.length) port.postMessage(out.shift());
  };
  w.addEventListener('message', onPort);
  var handler = Object.freeze({
    postMessage: function (text) {
      if (port) port.postMessage(text);
      else if (out.length < QUEUE_MAX) out.push(text);
    },
  });
  var webkit = Object.freeze({ messageHandlers: Object.freeze({ rigPlugin: handler }) });
  try {
    Object.defineProperty(w, 'webkit', { value: webkit, configurable: true, writable: false, enumerable: false });
  } catch (e) {
    try { w.webkit = webkit; } catch (e2) { /* no channel: the plugin never says hello and the host drops it */ }
  }
})();
