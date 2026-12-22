// Plugin API 1.2 (WINDOW, D70): the channel between the page of a plugin's own window and Worship Rig. A classic
// script, injected at document start by RigPluginWindow (native/apple/Sources/Shared/RigPluginWindows.swift) in the
// isolated content world 'rig-plugin-window', which the page's own code can't reach, after one line
// `var __rigWindowChannelConfig = {rate, burst, maxBytes};`. Nothing in the main app, Chrome or Electron loads it.
//
// The page has no host API: only the MessagePort this script hands to window-page.js. One message each way is the JSON
// text of the `data` the plugin sent. Rate and size are checked here, in the page's own process, so a flood never
// crosses to the app; RigPluginWindowInbox (Swift) is the authority.
//
// Frames to the host (webkit.messageHandlers.rigPluginWindow, this world only, main frame only):
//   {k:'up', rtc, wt, md, sp, ac, cb, sh}  first, before any plugin code: what the page has of WebRTC, WebTransport,
//                      capture, speech, Web Audio, the clipboard API and the share sheet. The host closes the window
//                      unless each is 'undefined' (RigPluginWindowSandbox: fail closed)
//   {k:'msg', s}       one message for the plugin's main page
//   {k:'song', by}     ⌘→ (1) or ⌘← (-1) outside a text field: Next / Previous Song, which Rig's menu shows but leaves
//                      to the page (RigMenus `hints`). The host acts only when its window has just had that key itself
(function () {
  'use strict';
  var w = window;
  var h = w.webkit && w.webkit.messageHandlers && w.webkit.messageHandlers.rigPluginWindow;
  if (!h || w.__rigWindowIn) return;

  // nothing is dragged out of the page or dropped into it. These listeners are the first on the window: the page can't
  // get in front of them or take them away. (The view refuses both too: RigPluginWindowView.)
  var refuse = function (e) {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  ['dragstart', 'dragenter', 'dragover', 'drop'].forEach(function (t) { w.addEventListener(t, refuse, true); });
  if (w !== w.top) return;

  var cfg = (typeof __rigWindowChannelConfig === 'object' && __rigWindowChannelConfig) || {};
  var rate = cfg.rate > 0 ? cfg.rate : 60;
  var burst = cfg.burst >= 1 ? cfg.burst : 120;
  var maxBytes = cfg.maxBytes > 0 ? cfg.maxBytes : 65000;
  var post = function (o) {
    try { h.postMessage(o); } catch (e) { /* the view is going away */ }
  };
  var nav = w.navigator || {};
  post({
    k: 'up',
    rtc: typeof w.RTCPeerConnection,
    wt: typeof w.WebTransport,
    md: typeof nav.mediaDevices,
    sp: 'speechSynthesis' in w ? 'present' : 'undefined', // never read it (channel.js, lane PLCI)
    ac: typeof (w.AudioContext || w.webkitAudioContext),
    cb: typeof nav.clipboard,
    sh: typeof nav.share,
  });

  w.addEventListener('keydown', function (e) {
    if (!e.isTrusted || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    if (e.code !== 'ArrowRight' && e.code !== 'ArrowLeft') return;
    var t = e.composedPath ? e.composedPath()[0] : e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || ''))) return;
    refuse(e);
    if (!e.repeat) post({ k: 'song', by: e.code === 'ArrowRight' ? 1 : -1 });
  }, true);

  var tokens = burst;
  var last = w.performance.now();
  var take = function () {
    var t = w.performance.now();
    tokens = Math.min(burst, tokens + Math.max(0, t - last) / 1000 * rate);
    last = t;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
  var enc = new TextEncoder();
  var ch = new MessageChannel();
  ch.port1.onmessage = function (e) {
    var s = e.data;
    if (typeof s !== 'string' || !s || s.length > maxBytes || enc.encode(s).length > maxBytes || !take()) return;
    post({ k: 'msg', s: s });
  };
  Object.defineProperty(w, '__rigWindowIn', {
    value: function (s) {
      if (typeof s === 'string') ch.port1.postMessage(s);
      return true;
    },
  });
  w.postMessage({ rigWindowPort: 1 }, '*', [ch.port2]);
})();
