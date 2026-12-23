// Before app/js/native-plugin/*channel.js, in the same isolated world: the native handler those scripts post to, made
// of the function the app put into this world only.
if (window === window.top && typeof rigPluginSend === 'function') {
  (function () {
    var send = rigPluginSend;
    var handler = { postMessage: function (o) { send(JSON.stringify(o)); } };
    Object.defineProperty(window, 'webkit', { value: { messageHandlers: { rigPlugin: handler, rigPluginWindow: handler } } });
  })();
}
