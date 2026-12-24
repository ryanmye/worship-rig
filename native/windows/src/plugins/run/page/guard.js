// The first script in every frame of a plugin's page, in the page's own world: what a plugin may not have goes before
// any of its code runs. WebRTC and WebTransport reach the network past the page's rules, speech sounds without PANIC,
// the rest asks the person, opens something outside the page, or reads the clipboard. What is left is told once (`seen`:
// a function the app put there, gone again when this script ends); the app runs nothing when something it knows is still
// there. The browser's own flags and the refused requests stand behind this (page.cpp).
(function () {
  'use strict';
  var w = window;
  var nav = w.navigator;
  var windowPage = __RIG_WINDOW__;
  var seen = w.rigPluginSeen;
  var was = [];
  var drop = function (o, name) {
    try {
      if (o && name in o) {
        was.push(name);
        delete o[name];
        if (name in o) Object.defineProperty(o, name, { value: undefined, writable: false, configurable: false });
      }
    } catch (e) { /* the report below says that it stayed */ }
  };
  // gone for good: nothing can put these back, as the browser does with window.chrome a moment later
  var gone = function (name) {
    drop(w, name);
    try {
      Object.defineProperty(w, name, { get: function () {}, set: function () {}, configurable: false });
    } catch (e) { /* the report below says that it stayed */ }
  };
  var dropAll = function (o, names) { names.forEach(function (n) { drop(o, n); }); };
  ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport', 'speechSynthesis', 'chrome'].forEach(gone);
  dropAll(w, ['RTCDataChannel', 'SpeechSynthesisUtterance', 'SpeechRecognition', 'webkitSpeechRecognition', 'showOpenFilePicker',
    'showSaveFilePicker', 'showDirectoryPicker', 'PaymentRequest', 'documentPictureInPicture', 'EyeDropper',
    'Notification', 'PushManager', 'IdleDetector', 'queryLocalFonts', 'getScreenDetails', 'PresentationRequest',
    'print', 'rigPluginSeen']);
  dropAll(w.Navigator && w.Navigator.prototype, ['mediaDevices', 'getUserMedia', 'webkitGetUserMedia', 'share',
    'canShare', 'clipboard', 'bluetooth', 'usb', 'serial', 'hid', 'credentials', 'xr', 'requestMIDIAccess',
    'geolocation', 'registerProtocolHandler', 'unregisterProtocolHandler', 'presentation', 'contacts', 'keyboard',
    'serviceWorker', 'setAppBadge', 'clearAppBadge', 'login', 'wakeLock', 'getInstalledRelatedApps']);
  var el = w.Element && w.Element.prototype;
  dropAll(el, ['requestPointerLock', 'requestFullscreen', 'webkitRequestFullscreen', 'webkitRequestFullScreen']);
  drop(w.HTMLVideoElement && w.HTMLVideoElement.prototype, 'requestPictureInPicture');
  var doc = w.Document && w.Document.prototype;
  if (doc && doc.execCommand) {
    var exec = doc.execCommand;
    Object.defineProperty(doc, 'execCommand', { value: function (name) {
      if (/^(copy|cut|paste)$/i.test(String(name))) return false;
      return exec.apply(this, arguments);
    } });
  }
  if (windowPage) { // it gets clicks and keys, and a click would let it sound
    dropAll(w, ['AudioContext', 'webkitAudioContext', 'MediaRecorder', 'MediaSource', 'ManagedMediaSource', 'Audio']);
    var media = w.HTMLMediaElement && w.HTMLMediaElement.prototype;
    if (media) {
      Object.defineProperty(media, 'play', { value: function () {
        return Promise.reject(new DOMException('no sound in a plugin’s window', 'NotAllowedError'));
      } });
      Object.defineProperty(media, 'autoplay', { value: false });
    }
  }
  if (w !== w.top || typeof seen !== 'function') return;
  seen(JSON.stringify({
    rtc: typeof w.RTCPeerConnection,
    wt: typeof w.WebTransport,
    md: typeof nav.mediaDevices,
    sp: typeof w.speechSynthesis,
    ac: typeof (w.AudioContext || w.webkitAudioContext),
    cb: typeof nav.clipboard,
    sh: typeof nav.share,
    was: was,
  }));
})();
