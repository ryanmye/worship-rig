// A plugin's window on Windows, in the channel's isolated world: the person clicked or typed in the page (a plugin may
// then ask for files), and Ctrl+Right / Ctrl+Left outside a text field is Next / Previous song. The app counts either
// only while this window has the keyboard and Windows had input just now. `key`, not `code`: a macro pad or a screen
// keyboard may send a key without its place on the keyboard, and then `code` is empty.
(function () {
  'use strict';
  var h = window === window.top && window.webkit && window.webkit.messageHandlers.rigPluginWindow;
  if (!h) return;
  window.addEventListener('pointerup', function (e) { if (e.isTrusted) h.postMessage({ k: 'input' }); }, true);
  window.addEventListener('keydown', function (e) {
    if (!e.isTrusted || e.repeat) return;
    if (!e.ctrlKey && !e.metaKey) { h.postMessage({ k: 'input' }); return; }
    if (e.metaKey || e.altKey || e.shiftKey || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return;
    var t = e.composedPath()[0];
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || ''))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    h.postMessage({ k: 'song', by: e.key === 'ArrowRight' ? 1 : -1 });
  }, true);
})();
