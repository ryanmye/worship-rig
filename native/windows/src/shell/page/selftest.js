// Self-test only, before every other script: what a browser would log as an error, told to the app.
(function () {
  'use strict';
  var w = window;
  var cv = w.chrome && w.chrome.webview;
  if (!cv || w.top !== w || w.__rigSelfTest) return;
  w.__rigSelfTest = true;
  function text(args) {
    return Array.prototype.map.call(args, function (x) {
      if (x instanceof Error) return String(x.stack || x);
      if (x && typeof x === 'object') { try { return JSON.stringify(x); } catch (e) { return String(x); } }
      return String(x);
    }).join(' ').slice(0, 600);
  }
  function report(kind, msg) {
    cv.postMessage('S' + JSON.stringify({ id: 'selftest', b: { m: 'selfTestError', kind: kind, text: String(msg) } }));
  }
  var orig = w.console.error;
  w.console.error = function () {
    report('console.error', text(arguments));
    return orig.apply(w.console, arguments);
  };
  w.addEventListener('error', function (ev) {
    var t = ev && ev.target;
    if (t && t !== w && (t.src || t.href)) report('resource', t.src || t.href);
    else report('error', (ev && ev.message) + ' @ ' + (ev && ev.filename) + ':' + (ev && ev.lineno));
  }, true);
  w.addEventListener('unhandledrejection', function (ev) {
    var r = ev && ev.reason;
    report('unhandledrejection', (r && (r.stack || r.message)) || r);
  });
  w.addEventListener('securitypolicyviolation', function (ev) {
    report('csp', ev.violatedDirective + ' ' + ev.blockedURI);
  });
})();
