// Plugin API 1.2 (WINDOW, D70): the bridge in the page of a plugin's own window. A classic script RigPluginWindow
// injects at document start, main frame only, in the PAGE world, after `var __rigWindowChannelConfig = {…};`, before any
// of the page's own code. Nothing in the main app, Chrome or Electron loads it.
//
//   window.rigWindow.send(data)      data (anything JSON) to the plugin's main page, as its `window.message` event.
//                                    True when it went out; false: not JSON, over the size, or over the rate
//   window.rigWindow.onMessage(fn)   fn(data) for each `window.send {data}` of the main page; answers a function that
//                                    takes it off. What came before the first one waits for it (the newest 120)
//
// It checks only to answer send()'s boolean; window-channel.js and RigPluginWindowInbox decide.
(function () {
  'use strict';
  var w = window;
  var cfg = (typeof __rigWindowChannelConfig === 'object' && __rigWindowChannelConfig) || {};
  try { delete w.__rigWindowChannelConfig; } catch (e) { /* a var: it stays, and says nothing secret */ }
  var rate = cfg.rate > 0 ? cfg.rate : 60;
  var burst = cfg.burst >= 1 ? cfg.burst : 120;
  var maxBytes = cfg.maxBytes > 0 ? cfg.maxBytes : 65000;
  var KEEP = 120;
  var port = null;
  var out = [];
  var early = [];
  var fns = [];
  var enc = new TextEncoder();
  var tokens = burst;
  var last = performance.now();
  var take = function () {
    var t = performance.now();
    tokens = Math.min(burst, tokens + Math.max(0, t - last) / 1000 * rate);
    last = t;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
  var give = function (data) {
    fns.slice().forEach(function (fn) {
      try { fn(data); } catch (e) { console.error(e); }
    });
  };
  var onPort = function (e) {
    if (port || !e || !e.data || e.data.rigWindowPort !== 1 || !e.ports || !e.ports[0]) return;
    port = e.ports[0];
    e.stopImmediatePropagation();
    w.removeEventListener('message', onPort, true);
    port.onmessage = function (m) {
      var data;
      try { data = JSON.parse(m.data); } catch (x) { return; }
      if (fns.length) return give(data);
      early.push(data);
      if (early.length > KEEP) early.shift();
    };
    while (out.length) port.postMessage(out.shift());
  };
  w.addEventListener('message', onPort, true);
  var api = Object.freeze({
    send: function (data) {
      var s;
      try { s = JSON.stringify(data); } catch (e) { return false; }
      if (typeof s !== 'string' || s.length > maxBytes || enc.encode(s).length > maxBytes || !take()) return false;
      if (port) port.postMessage(s);
      else out.push(s); // at most a burst: the port comes before the page has loaded
      return true;
    },
    onMessage: function (fn) {
      if (typeof fn !== 'function') throw new TypeError('rigWindow.onMessage needs a function');
      fns.push(fn);
      if (early.length) {
        var was = early;
        early = [];
        was.forEach(give);
      }
      return function () { fns = fns.filter(function (f) { return f !== fn; }); };
    },
  });
  Object.defineProperty(w, 'rigWindow', { value: api, enumerable: true });
})();
