// The Windows app's last document-start script: files dropped on the window, and Settings' "Add a folder…" / "Add a zip…".
//   a shared setlist (.rigset)      what is in it, and Add (SHARE, D110)
//   a library or a song (.json)     the same import as the Import… buttons, whose own field gets the file
//   a chord chart (.cho, .txt, …)   Perform's chart dialog of the song that is on, with the file read
//   a folder or a zip               the app looks what it is (src/files/bring.h): sound packs go into My Samples, a folder of
//                                   pads can become My Pads
// Dragging inside the page (setlists) has no files and is left alone. Under Perform Lock nothing is taken.
//   rig.addSamples('folder' | 'zip')  → {said, bad} | {canceled:true}: the app's own dialog, then the same as a drop
(function () {
  'use strict';
  var w = window;
  var d = w.document;
  var rig = w.rig;
  var shell = w.__rigShell;
  if (!rig || rig.platform !== 'windows' || !shell || typeof shell.call !== 'function' || rig.addSamples) return;
  var CHART = /\.(cho|chopro|chordpro|chord|crd|pro|txt|csv)$/i;
  var AUDIO = /\.(wav|aiff?|flac|m4a|aac|mp3|ogg|opus|caf)$/i;
  var busy = false;

  function app() { return w.__rig || {}; }
  function say(text, kind, ms) {
    var ui = app().ui;
    return ui && ui.toast ? ui.toast(text, kind || 'info', ms ? { ms: ms } : {}) : null;
  }
  function locked() {
    var s = app().store;
    return !!(s && s.get().settings.performLock);
  }
  /** Gives a hidden file field of the page this file, as if it had been picked there. */
  function feed(input, file) {
    var dt = new w.DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new w.Event('change', { bubbles: true }));
  }
  function until(f) {
    return new Promise(function (resolve) {
      var n = 50;
      (function look() {
        var x = f();
        if (x || !(n -= 1)) return resolve(x || null);
        return w.setTimeout(look, 100);
      })();
    });
  }

  // ---- libraries and songs
  function readJson(file) {
    return file.text().then(function (text) {
      var v = null;
      try { v = JSON.parse(text); } catch (e) { /* the import says it */ }
      return { file: file, text: text, v: v };
    });
  }
  function importAll(files) {
    return Promise.all(files.map(readJson)).then(function (all) {
      var share = app().ctx.share;
      if (share && all.some(function (x) { return share.receive(x.text); })) return null; // one dialog at a time
      if (all.length === 1) {
        var v = all[0].v;
        if (v && (v.instruments || Array.isArray(v) && v[0] && v[0].layers)) {
          return say('That is the list of a sound pack. Drop its whole folder instead.', 'warn');
        }
        if (!(v && (v.kind === 'song' || (!v.songs && v.patch)))) { // a library: Settings asks about its device settings
          if (!app().ctx.openSettings || app().ctx.openSettings({ section: 'backups' }) === false) return null;
          return until(function () { return d.querySelector('input[aria-label="Import library file"]'); }).then(function (input) {
            if (input) feed(input, all[0].file);
          });
        }
      }
      var songs = 0;
      var sets = 0;
      var bad = [];
      all.forEach(function (x) {
        var r = app().store.importJSON(x.text);
        if (r.ok) {
          songs += r.songIds.length;
          sets += r.setlistIds.length;
        } else bad.push(x.file.name + ': ' + (r.error || 'not a Worship Rig file'));
      });
      if (songs) say('Imported ' + songs + (songs === 1 ? ' song' : ' songs') + (sets ? ' and ' + sets + (sets === 1 ? ' setlist' : ' setlists') : ''));
      if (bad.length) say(bad.slice(0, 3).join(' '), 'error');
      return null;
    });
  }

  // ---- a chart
  function chart(file) {
    var a = app();
    var song = a.store.currentSong();
    if (!song) return say('Choose a song first: a chart belongs to a song.', 'warn');
    if (a.store.get().settings.chartView === false) return say('Chord charts are switched off (Settings › Perform layout).', 'warn');
    a.ctx.closeSettings();
    a.ctx.setView('perform');
    return Promise.resolve(a.setChartView(true)).then(function () {
      var v = a.views.chart;
      return v && v.openEdit();
    }).then(function () {
      return until(function () { return d.querySelector('[data-testid="v6-ce-file"]'); });
    }).then(function (input) {
      if (input) feed(input, file);
      else say('The chart could not be opened here. Use “Add a chart…” in Perform.', 'error');
    });
  }

  // ---- folders and zips
  function added(r) {
    if (!r || r.canceled) return r || { canceled: true };
    var c = app().controller;
    var done = Promise.resolve();
    if (r.error) r = { said: r.error, bad: true };
    if (r.added) {
      done = Promise.resolve(c.rescanUserSamples()).then(function () {
        w.dispatchEvent(new w.CustomEvent('rig-instruments-changed'));
        return r.songs && c.rescanPatchPacks ? c.rescanPatchPacks() : null;
      });
    } else if (r.pads) {
      app().store.set('settings.padFolder', { kind: 'electron', path: r.pads.path, name: r.pads.name });
      done = Promise.resolve(c.reloadPads());
    }
    return done.catch(function (e) { console.warn('[rig] after adding', e); }).then(function () {
      if (r.said) say(r.said, r.bad ? 'warn' : 'info', 12000);
      return r;
    });
  }
  function bring(ask) {
    if (busy) {
      say('One is being added already.', 'warn');
      return Promise.resolve({ canceled: true });
    }
    busy = true;
    var note = null;
    var timer = w.setTimeout(function () { note = say('Adding. A large pack takes a moment; you can keep playing.', 'info', 600000); }, 1200);
    var end = function () {
      busy = false;
      w.clearTimeout(timer);
      if (note && note.dismiss) note.dismiss();
    };
    return ask().then(function (r) {
      end();
      return added(r);
    }, function (e) {
      end();
      console.warn('[rig] adding', e);
      return added({ error: 'Windows didn’t say where that is. Use “Add a folder…” in Settings › Sounds & Samples.' });
    });
  }
  rig.addSamples = function (kind) {
    return bring(function () { return shell.call('addSamples', { kind: kind === 'zip' ? 'zip' : 'folder' }); });
  };

  // ---- the drop itself
  var shade = null;
  function show(on) {
    if (on && !shade && d.body) {
      shade = d.createElement('div');
      shade.setAttribute('data-testid', 'drop-shade');
      shade.style.cssText = 'position:fixed;inset:0;z-index:2147483000;pointer-events:none;display:grid;place-items:center;'
        + 'background:rgba(0,0,0,.55);color:#fff;font:600 20px/1.5 "Segoe UI",sans-serif;text-align:center;'
        + 'outline:3px dashed rgba(255,255,255,.7);outline-offset:-18px';
      shade.textContent = locked() ? 'Perform lock is on' : 'Drop a setlist, a library, a song, a chord chart, a sound pack or a pad folder';
      d.body.appendChild(shade);
    } else if (!on && shade) {
      shade.remove();
      shade = null;
    }
  }
  function files(ev) {
    var t = ev.dataTransfer && ev.dataTransfer.types;
    return !!t && Array.prototype.indexOf.call(t, 'Files') >= 0;
  }
  w.addEventListener('dragenter', function (ev) {
    if (!files(ev)) return;
    ev.preventDefault();
    show(true);
  }, true);
  w.addEventListener('dragover', function (ev) {
    if (!files(ev)) return;
    ev.preventDefault();
    ev.stopPropagation();
    ev.dataTransfer.dropEffect = locked() ? 'none' : 'copy';
    show(true);
  }, true);
  w.addEventListener('dragleave', function (ev) { if (files(ev) && !ev.relatedTarget) show(false); }, true);
  w.addEventListener('drop', function (ev) {
    if (!files(ev)) return;
    ev.preventDefault(); // or the browser would open it
    ev.stopPropagation();
    show(false);
    if (!app().store || !app().ctx) return;
    if (locked()) {
      say('Perform lock is on. Unlock it to add files.', 'warn');
      return;
    }
    var items = Array.prototype.slice.call(ev.dataTransfer.items || []);
    var folder = items.map(function (i) {
      var e = i.kind === 'file' && i.webkitGetAsEntry ? i.webkitGetAsEntry() : null;
      return !!(e && e.isDirectory);
    });
    var all = Array.prototype.slice.call(ev.dataTransfer.files);
    var big = all.filter(function (f, i) { return folder[i] || /\.zip$/i.test(f.name); });
    var json = all.filter(function (f, i) { return !folder[i] && /\.(json|rigset)$/i.test(f.name); });
    var charts = all.filter(function (f, i) { return !folder[i] && CHART.test(f.name); });
    var sounds = all.filter(function (f, i) { return !folder[i] && AUDIO.test(f.name); });
    w.focus();
    if (big.length) bring(function () { return w.__rigWin.withFiles({ m: 'addDropped' }, big); });
    if (json.length) importAll(json);
    if (charts.length) chart(charts[0]);
    if (charts.length > 1) say('One chart at a time: “' + charts[0].name + '” was taken.', 'warn');
    if (big.length || json.length || charts.length) return;
    say(sounds.length ? 'Single sound files can’t be added. A sound pack is a folder with a manifest.json, and pads are a folder of files named by their key.'
      : 'Worship Rig can’t use that file.', 'warn', 10000);
  }, true);
})();
