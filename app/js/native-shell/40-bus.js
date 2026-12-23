// Native shell, document-start script 40 (remote lane, D45; native/docs/lanes/REMOTE.md §2.6): the Mac command bus
// and the browser remote. Swift side: RigBus (native/apple/Sources/Shared/RigBus.swift) over rig_bus.h / rig_remote.h.
//   rig.busPublish(stateJson)  → {ok:true} | {error}: Swift checks it (rig_bus_check_state, bus.js's rules and
//                                main.js's 64 KB cap) and hands it to the remote (later also N7's popover)
//   rig.onBusCommand(cb)       → cb(commandJson) for each command the shell relays; returns unsubscribe. Swift calls
//                                __rigShell.bus(json). shared/bus.js parses and checks it again, as with Electron.
//   rig.remote (macOS, Windows) = {info(), setEnabled(on), newCode(), forgetAll(), onInfo(cb)}: Settings › Remote.
//                                info() etc. resolve with the rig_remote_info_json object (or {error}); onInfo(cb) gets
//                                the same object whenever it changes (Swift calls __rigShell.remoteInfo(jsonText)).
//                                RigBus adds `fullRemote` (the setting) and `screenLocked` to every info object;
//                                Windows also `firewall` and `network`: may phones come in (remote_shell.cpp)
// Full remote (D49, REMOTE-FULL §4.6 / §4.15, step 8; off by default: nothing below runs until "Full remote (beta)"):
//   rig.remote.setFullRemote(on)      the setting; Swift restarts a running server with v2 on / off (phones pair again)
//   rig.remote.allow(device, check)   Settings' Allow, with the check number the person confirmed or picked (S2)
//   rig.remote.deny / setControl / remove (device), setTier(device, 'control'), removePairing(id) (round 2 S2-1)
//   D52: rig.remote.allowScope(device, check, 'charts'|'full') (grant less than asked), setCharts(device) (Make
//        charts: lowering only), setTier(device, 'charts'), setPhonesCanApprove(on) ("Phones can approve requests")
//   rig.remote.onRemote(cb)           cb(from, msgJson) for each v2 message; `from` = {device, tier, name}, the tier
//                                     re-stamped by RigBus with rig_remote_v2_tier on delivery (never above the
//                                     server's stamp; round 2 N2-5). Server notices have device null.
//   rig.remote.remotePublish(json) / remoteReply(device, json)   remote-host's publish / reply
//   rig.remote.tier(device)           'trusted' | 'charts' | 'control' | null, synchronous (remote-host's tierOf;
//                                     busv2-review S6): a map RigBus keeps here, pushed on every registry change
//                                     (__rigShell.remoteTiers), taken from every info's `devices` and from each
//                                     delivered message's `now` (rig_remote_v2_tier as RigBus delivered it), so it is
//                                     never older than the message
//   rig.remote.screenLocked(), onScreenLocked(cb)   the Mac's screen lock (R12, __rigShell.remoteScreenLocked)
// shared/bus.js picks its transport per method, so with busPublish / onBusCommand here the controller's bus goes
// through the shell instead of BroadcastChannel.
(function () {
  'use strict';
  var rig = window.rig;
  var shell = window.__rigShell;
  if (!rig || rig.shell !== 'native' || !shell || typeof shell.call !== 'function') return;
  if (typeof rig.busPublish === 'function') return; // injected twice into one document

  var commandCbs = [];
  rig.busPublish = function (json) {
    return shell.call('busPublish', { json: typeof json === 'string' ? json : JSON.stringify(json) });
  };
  rig.onBusCommand = function (cb) {
    if (typeof cb !== 'function') return function () {};
    commandCbs.push(cb);
    return function () { commandCbs = commandCbs.filter(function (f) { return f !== cb; }); };
  };
  shell.bus = function (json) {
    if (typeof json !== 'string') return;
    commandCbs.slice().forEach(function (cb) {
      try { cb(json); } catch (e) { console.warn('[rig] bus command handler failed', e); }
    });
  };

  // the browser remote is served by the Mac app (D34) and the Windows app (native/windows/src/remote), not the iPad's
  if (rig.platform !== 'macos' && rig.platform !== 'windows') return;
  var infoCbs = [];
  var v2Cbs = [];
  var lockCbs = [];
  var tiers = {}; // device id → 'trusted' | 'charts' | 'control' (REMOTE-FULL round 2 N2-5, D52)
  var screenLocked = false;
  // D52: 'charts' (Charts & notes) too: RigBus maps rig_remote_v2_tier 3 to it and ranks the stamp the same way
  var isTier = function (t) { return t === 'trusted' || t === 'charts' || t === 'control'; };
  var isId = function (d) { return typeof d === 'string' && d.length > 0 && d.length <= 64; };
  // the tier map from an info object: its `devices` is the whole registry (absent while v2 is off: no devices)
  function takeInfo(info) {
    if (!info || typeof info !== 'object' || info.error) return info;
    var next = {};
    if (Array.isArray(info.devices)) {
      info.devices.forEach(function (d) {
        if (d && isId(d.id) && isTier(d.tier)) next[d.id] = d.tier;
      });
    }
    tiers = next;
    if (typeof info.screenLocked === 'boolean') setLocked(info.screenLocked);
    return info;
  }
  function setLocked(on) {
    if (on === screenLocked) return;
    screenLocked = on;
    lockCbs.slice().forEach(function (cb) {
      try { cb(on); } catch (e) { console.warn('[rig] screen lock handler failed', e); }
    });
  }
  // every call() name is spelled out (polyfill.test.mjs matches each against a Swift feature's methods)
  var took = function (p) { return p.then(takeInfo); };
  var noDevice = function (d) { return isId(d) ? null : Promise.resolve({ error: 'no such device' }); };
  var listen = function (list, cb) {
    if (typeof cb !== 'function') return function () {};
    list.push(cb);
    return function () {
      var i = list.indexOf(cb);
      if (i >= 0) list.splice(i, 1);
    };
  };
  rig.remote = {
    info: function () { return took(shell.call('remoteInfo')); },
    setEnabled: function (on) { return took(shell.call('remoteSetEnabled', { on: on === true })); },
    newCode: function () { return took(shell.call('remoteNewCode')); },
    forgetAll: function () { return took(shell.call('remoteForgetAll')); },
    onInfo: function (cb) { return listen(infoCbs, cb); },
    setFullRemote: function (on) { return took(shell.call('remoteSetFull', { on: on === true })); },
    allow: function (device, check) {
      if (!isId(device) || typeof check !== 'number' || check % 1 !== 0) {
        return Promise.resolve({ error: 'no such request' });
      }
      return took(shell.call('remoteAllow', { device: device, check: check }));
    },
    deny: function (device) { return noDevice(device) || took(shell.call('remoteDeny', { device: device })); },
    setControl: function (device) {
      return noDevice(device) || took(shell.call('remoteSetControl', { device: device }));
    },
    setTier: function (device, tier) {
      // only down: Allow (with its check number) is the one way up (R2)
      if (tier === 'charts') return rig.remote.setCharts(device);
      if (tier !== 'control') return Promise.resolve({ error: 'only control or charts: Allow raises a tier' });
      return rig.remote.setControl(device);
    },
    allowScope: function (device, check, scope) {
      if (!isId(device) || typeof check !== 'number' || check % 1 !== 0 || (scope !== 'charts' && scope !== 'full')) {
        return Promise.resolve({ error: 'no such request' });
      }
      return took(shell.call('remoteAllowScope', { device: device, check: check, scope: scope }));
    },
    setCharts: function (device) {
      return noDevice(device) || took(shell.call('remoteSetCharts', { device: device }));
    },
    setPhonesCanApprove: function (on) {
      return took(shell.call('remoteSetPhonesCanApprove', { on: on === true }));
    },
    remove: function (device) { return noDevice(device) || took(shell.call('remoteRemove', { device: device })); },
    removePairing: function (id) {
      if (!isId(id)) return Promise.resolve({ error: 'no such pairing' });
      return took(shell.call('remoteRemovePairing', { id: id }));
    },
    onRemote: function (cb) { return listen(v2Cbs, cb); },
    remotePublish: function (json) {
      return shell.call('remotePublish', { json: typeof json === 'string' ? json : JSON.stringify(json) });
    },
    remoteReply: function (device, json) {
      if (!isId(device)) return Promise.resolve({ error: 'no such device' });
      var text = typeof json === 'string' ? json : JSON.stringify(json);
      return shell.call('remoteReply', { device: device, json: text });
    },
    tier: function (device) {
      return isId(device) && Object.prototype.hasOwnProperty.call(tiers, device) ? tiers[device] : null;
    },
    screenLocked: function () { return screenLocked; },
    onScreenLocked: function (cb) { return listen(lockCbs, cb); },
  };
  shell.remoteInfo = function (text) {
    var info;
    try { info = JSON.parse(text); } catch (e) { return; }
    takeInfo(info);
    infoCbs.slice().forEach(function (cb) {
      try { cb(info); } catch (e) { console.warn('[rig] remote info handler failed', e); }
    });
  };
  shell.remoteTiers = function (text) {
    var map;
    try { map = JSON.parse(text); } catch (e) { return; }
    if (!map || typeof map !== 'object' || Array.isArray(map)) return;
    var next = {};
    Object.keys(map).forEach(function (d) {
      if (isId(d) && isTier(map[d])) next[d] = map[d];
    });
    tiers = next;
  };
  shell.remoteScreenLocked = function (on) {
    if (typeof on === 'boolean') setLocked(on);
  };
  shell.remoteV2 = function (fromText, msgText) {
    var from;
    try { from = JSON.parse(fromText); } catch (e) { return; }
    if (!from || typeof from !== 'object' || typeof msgText !== 'string') return;
    if (from.device !== null && from.device !== undefined) {
      if (!isId(from.device) || !isTier(from.tier)) return;
      // RigBus's reading at delivery (`now`) is the freshest there is; `tier` is the message's own (never above it)
      tiers[from.device] = isTier(from.now) ? from.now : from.tier;
    }
    v2Cbs.slice().forEach(function (cb) {
      try { cb(from, msgText); } catch (e) { console.warn('[rig] remote message handler failed', e); }
    });
  };
})();
