// Plugin API 1.0 (lane PL2; native/docs/PLUGINS-PROPOSAL.md §2.3, §3.2, §3.4): the channel between a plugin's page
// and Worship Rig. A classic script. RigPluginRunner (native/apple/Sources/Shared/RigPluginRunner.swift) injects it at
// document start into the plugin's hidden web view, in an ISOLATED content world ('rig-plugin-channel'), after one
// line `var __rigPluginChannelConfig = {rate, burst, maxChars, bigChars, bigRate, bigBurst};`. Nothing in the main app,
// Chrome or Electron loads it.
//
// Why an isolated world: the native handler `rigPlugin` is registered in that world only, so the plugin's own code
// (the page world) has no native handler at all (nor rigShell, rig, rigExs: none exist in this view). It talks
// through the MessagePort this script hands to page.js, and this script rate-limits in the plugin's own WebContent
// process: a plugin posting in a tight loop burns its own CPU, and at most `rate` messages a second (plus one drop
// report a second) cross to the app (measured: a direct page-world handler let a flood back the app up for > 4 s;
// LANE.md). RigPluginSession (Swift) checks everything again; this is the first gate, not the authority.
//
// The plugin's transport is PL1's (worship-rig-plugins spec/api.md §7): page.js, in the page world, gives the plugin
// `window.webkit.messageHandlers.rigPlugin.postMessage(text)` and calls `window.__rigPlugin.receive(text)`; both ends
// are this script's port. The port is posted to the window at once, as {rigPluginPort: 1}; page.js takes the first.
//
// Frames to the host (webkit.messageHandlers.rigPlugin, this world only):
//   {k:'up', rtc, wt, md, sp}  first, before any plugin code: typeof RTCPeerConnection / WebTransport /
//                           navigator.mediaDevices / speechSynthesis. They reach the network past the content rule
//                           list and the CSP, capture, or make sound with no gesture (PL2 review S4), so the host
//                           refuses to run the plugin unless all four are 'undefined' (fail closed)
//   {k:'msg', s}            one plugin message, as the plugin sent it (a string of at most maxChars; lane PL3: an
//                           importer's out.write chunk may make it up to bigChars, and every such message also takes
//                           its length from a bucket of bigRate characters a second, burst bigBurst)
//   {k:'drop', n, bad}      at most once a second: messages dropped here (over the bucket) and refused (not a string,
//                           over maxChars) since the last report; the host counts them toward §4.5's limits
// From the host: callAsyncJavaScript('__rigPluginIn(s)') in this world → the port → page.js → __rigPlugin.receive.
(function () {
  'use strict';
  var w = window;
  var h = w.webkit && w.webkit.messageHandlers && w.webkit.messageHandlers.rigPlugin;
  if (!h || w.__rigPluginIn) return;
  var cfg = (typeof __rigPluginChannelConfig === 'object' && __rigPluginChannelConfig) || {};
  var rate = typeof cfg.rate === 'number' && cfg.rate > 0 ? cfg.rate : 100;
  var burst = typeof cfg.burst === 'number' && cfg.burst >= 1 ? cfg.burst : 200;
  var maxChars = typeof cfg.maxChars === 'number' && cfg.maxChars > 0 ? cfg.maxChars : 65536;
  var bigChars = typeof cfg.bigChars === 'number' && cfg.bigChars > maxChars ? cfg.bigChars : maxChars;
  var bigRate = typeof cfg.bigRate === 'number' && cfg.bigRate > 0 ? cfg.bigRate : 0;
  var bigBurst = typeof cfg.bigBurst === 'number' && cfg.bigBurst >= bigChars ? cfg.bigBurst : bigChars;
  var now = function () {
    return (w.performance && w.performance.now) ? w.performance.now() / 1000 : Date.now() / 1000;
  };
  var post = function (o) {
    try { h.postMessage(o); } catch (e) { /* the view is going away */ }
  };

  post({
    k: 'up',
    rtc: typeof w.RTCPeerConnection,
    wt: typeof w.WebTransport,
    md: typeof (w.navigator && w.navigator.mediaDevices),
    // never read speechSynthesis (lane PLCI): on WebKit 7620-7621 (macOS 15) the property stays with the switch
    // off, and reading it ends this page's process (RigSpeechGate in RigPluginPolicy.swift); `in` doesn't read it
    sp: 'speechSynthesis' in w ? 'present' : 'undefined',
  });

  var tokens = burst;
  var last = now();
  var take = function () {
    var t = now();
    tokens = Math.min(burst, tokens + Math.max(0, t - last) * rate);
    last = t;
    if (tokens >= 1) {
      tokens -= 1;
      return true;
    }
    return false;
  };

  // PL3: the characters of messages over maxChars (an importer's out.write chunks), a bucket of their own
  var bigTokens = bigBurst;
  var bigLast = now();
  var takeBig = function (n) {
    var t = now();
    bigTokens = Math.min(bigBurst, bigTokens + Math.max(0, t - bigLast) * bigRate);
    bigLast = t;
    if (bigTokens >= n) {
      bigTokens -= n;
      return true;
    }
    return false;
  };

  var ch = new MessageChannel();
  var dropped = 0;
  var bad = 0;
  var timer = null;
  var report = function () {
    timer = null;
    if (!dropped && !bad) return;
    post({ k: 'drop', n: dropped, bad: bad });
    dropped = 0;
    bad = 0;
  };
  var later = function () {
    if (timer === null) timer = setTimeout(report, 1000);
  };
  // §3.4: a call over the limit is answered here, so the plugin learns why at once (its own process does the work)
  var refuse = function (s) {
    var id = null;
    try {
      var m = JSON.parse(s);
      if (m && m.t === 'call' && (typeof m.id === 'string' || typeof m.id === 'number')) id = m.id;
    } catch (e) { /* not JSON: nothing to answer */ }
    if (id === null) return;
    ch.port1.postMessage(JSON.stringify({ v: 1, t: 'result', id: id, ok: false,
      error: { code: 'rate-limited', message: 'over ' + rate + ' messages a second' } }));
  };
  ch.port1.onmessage = function (e) {
    var s = e.data;
    if (typeof s !== 'string' || s.length > bigChars) {
      bad += 1;
      later();
      return;
    }
    if (!take() || (s.length > maxChars && !takeBig(s.length))) {
      dropped += 1;
      refuse(s);
      later();
      return;
    }
    post({ k: 'msg', s: s });
  };
  Object.defineProperty(w, '__rigPluginIn', {
    value: function (s) {
      if (typeof s === 'string') ch.port1.postMessage(s);
      return true;
    },
  });
  // at once: page.js (document start, page world) listens before any plugin code runs; the event is a task, so the
  // order of the two document-start scripts doesn't matter
  w.postMessage({ rigPluginPort: 1 }, '*', [ch.port2]);
})();
