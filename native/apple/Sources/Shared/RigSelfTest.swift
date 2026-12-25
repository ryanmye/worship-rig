// `--self-test` (or RIG_SELFTEST=1): a UI-less launch of the macOS app that checks its first-launch path end to end
// and exits 0 (pass) or 1 (fail) after printing one JSON line to stdout (native/docs/MAC_CHECK.md "Self-test", E4).
// Written for the GitHub Actions macOS runner, which has no audio device, no MIDI and nobody watching. UNBUILT on
// Linux: nothing in this file has been compiled before CI runs it.
//
//   "Worship Rig.app/Contents/MacOS/Worship Rig" --self-test            (tools/mac/check.sh --stage selftest)
//
// What it does, in order (each step is one entry of `checks`; `required: false` entries are reported, not gated):
//   engine     rig_create succeeded (realtime core, desktop profile)
//   load       rig://app/index.html finished loading (WKNavigationDelegate didFinish)
//   hello      the page's BridgeEngine sent `hello` and the core replied ok, protocol 1, minor >= requiredMinor
//   boot       window.__rig.ready resolved and the engine object is a BridgeEngine (the native path, not Web Audio)
//   store      window.__rig.store exists, state.schema == 2, the factory library is seeded
//   shell      (lane N0) window.rig is the native shell's (shell 'native', isElectron false), getInfo().version is
//              the bundle's CFBundleShortVersionString, and the controller merged recording() / library() into
//              __rigShell without dropping menu() / menuReady() (the first-launch import needs both)
//   audio      the page's `audio start` reached the shell and the null output rendered frames without errors
//   note       (not required) a note-on through the core made signal on the null output (peak > -100 dBFS)
//   migration  (only with RIG_ELECTRON_BACKUPS) the RigLibrary first-launch offer against that folder, answered Yes
//              without a dialog, replaced the library with the backup (marker song present, schema 2). The fixture
//              folder also holds a newer, truncated rotation file: RigBackups.latestAnywhere must skip it and serve
//              the older good one (review E5 open item 3); serving it would leave the marker out and fail this step
//   packs      (lane N1) patch packs from My Samples: no /api/user-patches request while there is no pack; then two
//              packs written under <temp>/Samples (built from the current song by `packsProbe`, names with spaces
//              and non-ASCII): /api/health says userPatches, controller.rescanPatchPacks takes the auto song into the
//              library, the Song bank lists the 2 bank songs, Add to library works, no pack errors
//   samples    (lane N2) My Samples sound: a pack with a generated WAV under <temp>/Samples (`samplesProbe`, names
//              with spaces and non-ASCII); controller.rescanUserSamples through window.rig (the shell's scan, the
//              manifest at RigPaths.userSamplesManifest, rig_set_paths, then reloadManifests): 1 instrument, no
//              errors, listed as user:n2-selftest-keys, and the core decodes its sample once slot 0 uses it.
//              "samples-note" (not required): C4 on it peaks > -100 dBFS and 3 dB over the floor before it
//   samples-delete  (lane DELSOUNDS) Settings › Delete sounds through the page's rig.deletableSamples /
//              rig.trashUserSamples (RigSamples → rig_hostkit sample_delete): a two-sound category pack written under
//              <temp>/Samples; one sound inside it goes (its folder and the old pack manifest to <temp>/Trash, never
//              the real Trash: RigPaths.overrideRoot), a path and an unknown id are refused; then
//              controller.rescanUserSamples lists the other sound and the N2 pack, not the deleted one
//   pads       (lane N4) My Pads: generated WAVs named by key under <temp>/Pads Ü (`RigSelfTestPads`, written before
//              the host exists, with RIG_PADS_DIR set to it: RigPads.restore's launch path), a .txt and a link out of
//              the folder beside them: getInfo().padsRoot is that folder, rig.listPads() lists the 4 pad files (not the
//              .txt, not the link) and the controller's start-up attach matched 3 (Ambience has no key), the bridge's
//              drone files say so too, and a Rescan (controller.reloadPads) gives the same. "pads-note" (not
//              required): drone files mode in C sounds on the null output (peak > -100 dBFS)
//   files      (lane N3, B2) with a recording running: rig.saveText and an <a download> blob: click both write the
//              exact bytes into <temp>/Saves (RigFiles.saveDir: no panel); a plain blob: page load is cancelled; no
//              main-frame commit, the same URL, the recording still running ("files-recording" is required only
//              when the recording started). "files-download" (not required): 30-files.js handOff's <a download>
//              (attached, data-rig-handoff, so the page's listener lets it through; E2) as a WKDownload
//   remote     (remote lane, D45) rig_remote through RigBus on loopback: the page over HTTP, pairing with the code,
//              /api/state ready (the controller's state reached rig_remote), a PANIC from the "phone" reaching the
//              page's rig.onBusCommand with via:"remote"; a Lock state refuses droneOff; stopped again, and the port
//              is closed (a request gets no answer). The setting's UserDefaults key is untouched
//   remote-v2  (full remote, REMOTE-FULL §9 step 8) "Full remote (beta)" on (RigBus.setV2ForTest, no UserDefaults):
//              the server restarts with v2, the page's remote-host starts (remote-mac.js); a fake phone on loopback
//              (URLSessionWebSocketTask, RigSelfTestSocket) pairs, says hello (welcome, then a snap the page built),
//              asks for full access (trust → check number, listed in info.requests); rig.remote.allow with a wrong
//              number is refused, with the right one the phone gets tier trusted and the page's tier map says so; a
//              trusted `op set` gets its patch and ack; Remove (rig.remote.remove) → bye "removed"; Full remote off:
//              the page's remote-host is gone. "remote-v2-lock": Make control, then RigBus.screenLockChanged(true)
//              (the notification handler, called directly): the page and the phone's ctl say screenLocked, a control
//              `cmd droneOff` is refused 'locked'; unlocked again. "remote-v2-power": the `remote` power reason held
//              through the v2 restarts, released when the remote goes off
//              "remote-v2-meters" (METER): the phone subscribes to levels; its `m` frames come at >= 8/s with the
//              window shown and >= 5/s ordered out (~15 both; 1/s without the core's ticks pacing the feed), and the
//              page said `document.hidden` at both ends of the ordered-out span (meter-skeptic-2 N3; each span's
//              page visibility and 100 ms timer ticks are in the detail). No window fails: the ordered-out half is
//              the point
//   remote-v2-d52  (D52) a second fake phone B asks for full access; the Mac allows charts only
//              (rig.remote.allowScope: "Mac: charts only", macLimited); B is made control and asks (after its 5 s
//              trust bucket) for charts & notes; phone A, full access from the Mac, gets the `requests` list (no
//              check in it) and allows B with B's check: B charts, info's lastApproval by A, B's row approvedBy A;
//              B removed. "remote-v2-live" (not required: the song must be
//              playing; D56): B's setChart on the playing song without `live` is refused need-confirm and the Mac
//              keeps its chart; sent again with `live: true` (the page's "Update it live?") it is written at once
//   update     (lane N9) the update check against a fake feed written to <temp>/update-feed.json (RigUpdate.feedURL;
//              never the network, never a browser: opensBrowser false, the cache in memory): a release list with the
//              bundle's major (<major>.999.0, the newest of its line), a newer major, a pre-release and an older
//              major. rig.checkForUpdate: state `update`, latest <major>.999.0, current = CFBundleShortVersionString,
//              downloadUrl its Worship-Rig-arm64.dmg; onUpdateStatus saw `checking`; the cache saved; openUpdate
//              ('download') answers ok and RigUpdate recorded exactly that URL; updateOpen of another host and of a
//              github.com path outside the releases is refused. "update-urls": RigUpdate.safeOpenUrl agrees with the
//              page's copy on every vector of the probe (accepts the page's href of each accepted one, refuses
//              each refused one), refuses the 5 stricter cases, and on its own vectors (no page, no WebKit)
//              refuses | ^ [ ] raw or percent-encoded (lane UPDURL: Safari 26 encodes ^). "update-off":
//              settings.updateCheck off (the Settings switch, through shell-mirror): Check now sends no request
//              (RigUpdate.fetchCount: 1 in the whole step), and an updateFetch past the
//              page is refused by Swift's own copy of the switch (`off`); then on again. "update-url-parse" (not
//              required): Foundation's URL(string:) takes every href Swift accepts
//   power      (lane N5) RigPower: the `display` reason is held from launch, the `remote` one only while the remote
//              runs (started and stopped again here), the IOPM assertions exist exactly then, and the web view's
//              inactiveSchedulingPolicy is .none. "power-os" (not required): the same names in the OS's own list
//              (IOPMCopyAssertionsByProcess, what `pmset -g assertions` prints)
//   menu       (lane N5) window.rig says menuOwnsShortcuts and keepsAwake; the quit hook is in __rigShell; the menu
//              table binds ⌘. ⌘⇧F ⌘E ⌘R ⌘,; RigMenus.perform("panic") (what Rig › Panic runs) reaches the page's onMenu
//              and the core gets the page's `play panic`. The SwiftUI menu bar itself is not built here (no app scene)
//   quit       (lane N5) RigApp.prepareQuit with a recording running: answered Cancel, the app would stay and the take
//              keeps going (Swift also saw it in the core's `rec` events); answered "Stop Recording and Quit", the page
//              stops it (the WAV is in <temp>/Recordings), the last library backup is written, the core's `rec stop`
//              is posted anyway and the core is idle before the reply. Nothing quits. Required only when the
//              recording started
//   window     (lane N5, not required) the window ordered out: the page hears rig:window-visible false and its 100 ms
//              timer keeps ticking ("window-timers", inactiveSchedulingPolicy .none); ordered in again: true
//   menubar    (lane N7) menu-bar mode on (RigMenuBar.apply; no status item or Dock change in the self-test): the
//              popover's web view on rig://app/mini.html in a transparent stand-in window, its own shell (rig.mini,
//              no core handler, bus transport 'rig'), the main page's state pushed to it (seq), a selectMode sent by
//              the popover's own bus reaching the controller and the new song coming back to the popover,
//              popoverShown in the controller's status, the status menu built from the state ("Now: …", one mode
//              checked) and its Next item reaching the controller, a forged `via` refused, the `menubar` power reason
//              (latencyCritical) held while the popover is shown
//   menubar-tray   (lane N7) RigMenuBar.trayIsHidden on fixed frames, 1.x's answers (L-30; slid-up menu bars too)
//   menubar-hidden (lane N7, n7-skeptic S3) the popover shown, the runner's own activity ended, the main window
//              CLOSED (willClose, the web view in no window; a new window takes it back after): 20 master commands
//              150 ms apart (after a warm-up) all reach the controller, matched by value; the trailing state (bus.js
//              holds it ~220 ms) arrives within 200 ms with the shell's pump and not without it (negative control).
//              Then 10 more with the window ordered out (reported). "menubar-latency" (not required): command p95
//              <= 250 ms, every command answered by a state carrying its value, answer p95 <= 300 ms. The page's
//              own 100 ms timer is reported beside it. A real SwiftUI close, hours hidden, a locked screen: MAC_CHECK
//   login-item (lane N7, not required) SMAppService.mainApp.status, read only
//   menubar-off    (lane N7) menu-bar mode off: the power reason released, the popover's page dropped (and, reported,
//              its web view released once the stand-in window lets go of it)
//   hotkeys    (lane N8) RigHotkeys: the parse cases; a Carbon register, released and registered again; through the
//              page's window.rig (60-hotkeys.js): one swap gives ok / ok / invalid (Swift) / invalid (page) / none, two
//              hot keys held, a press (RigHotkeys.deliver, what the Carbon handler calls) reaches the page's bus as
//              nextSong, a press under test reaches onHotkeyTest only, the commit check keeps this document's, pause
//              and off hold none; a second spelling of one combination is refused by the swap (n8-skeptic N3).
//              "hotkeys-exists" (not required): the same combination registered twice gives eventHotKeyExistsErr
//              (taken). "hotkeys-synth" (not required): a CGEvent key press reaches the Carbon handler, only with
//              RIG_SELFTEST_SYNTH=1 and when the process may post events (Accessibility; never asked for).
//              "hotkeys-frame" (not required): a subframe's hotkeysApply is refused (n8-skeptic S1)
//   importer   (lane N6b, RigSelfTestImporter.swift) the GarageBand / Logic importer: importer-scope and
//              importer-vectors (with RIG_EXS_DIR: tools/exs/scope-vectors.json and convert-vectors.json through the
//              Swift scope rules and converter maths), importer-escape (links planted in the home refused),
//              importer (a generated .exs + CAF + WAV library under <temp>: scan, import through window.rig and the
//              hidden importer page, the m4a pack on disk, nothing written outside <temp>, then a rescan lists
//              user:selftest-keys) and importer-cuts (the decoded m4a files frame-exact within the AAC priming)
//   plugins-*  (lane PL2, RigSelfTestPlugins.swift) the plugin host, switched on mid-run over <temp>/PluginsOn with
//              shorter supervision limits: plugins-off (2.1: the switch off, no developer tools; PLUGFOLDER: an
//              allowed unsigned folder plugin runs, Add from a folder / Update from folder answer; safe start starts
//              nothing), plugins-install (install from folder copies in; a symlink, an
//              unknown key, an id ending in a newline, "..", a never-grantable action refused), plugins-escape (~45
//              probes from a plugin page: network, file://, rig://app, another plugin, unlisted / tampered / linked
//              files, handles, globals, navigations; a loopback TCP + UDP listener sees nothing, and sees a plain web
//              view's probes: negative control), plugins-bridge (rig.act through remote-host, stamped, toast, refusals
//              in Swift and in plugin-actions.js), plugins-watchdog (no hello, no pong: dropped; a spinning process
//              killed), plugins-crashloop (3 SIGKILLs → Stopped, audio and page on), plugins-flood (suspended, main
//              thread gap < 250 ms, frames within rate x time + burst)
//   midi       (not required) the CoreMIDI client was created
//   webcontent the WebContent process did not terminate
//   console    zero console.error / uncaught errors / unhandled rejections / resource or CSP errors on the page
//   http       zero rig:// responses with status >= 400
// Hard limit: RigSelfTest.hardLimit seconds, 260 (lane PLCI: 90 for everything before the plugin rows, then 95 of
// their own (75 until WINDOW); lane PL8: 75 more for the page rows; 60 in all until MAC26FIX, 90 until PLCI, 165
// until PL8, 240 until WINDOW), then a
// `timedOut` result and exit 1.
//
// Isolation (it may also run on Ryan's Mac from check.sh): the web view uses a non-persistent data store (no
// localStorage left behind), the shell's folders (backups, recordings, My Samples) move to a temporary directory, the migration
// answer is not written to UserDefaults, Application Support is never scanned (only RIG_ELECTRON_BACKUPS), and audio
// goes to rig_apple_null_sink (no device is opened). CoreMIDI is created as in the real app (it opens no port).
import Foundation
import WebKit
#if os(macOS)
import AppKit
import CoreMIDI
#endif

/// What RigHost and its delegates report to the self-test. Every member is called on the main thread. nil members
/// and a nil hooks object (the normal app) cost nothing.
final class RigSelfTestHooks {
    var pageFinished: ((URL?) -> Void)?
    /// every main-frame commit (lane N3: an export must never cause one)
    var pageCommitted: ((URL?) -> Void)?
    var pageFailed: ((String) -> Void)?
    var contentTerminated: (() -> Void)?
    /// a message body the page posted on `webkit.messageHandlers.rig` (object or array), before it goes to the core
    var outgoing: ((Any) -> Void)?
    /// one batch of core events / replies (JSON texts) as it is handed to the page
    var incoming: (([String]) -> Void)?
    /// every rig:// response: URL string and HTTP status
    var httpStatus: ((String, Int) -> Void)?
    /// `webkit.messageHandlers.rigSelfTest` posts from `RigSelfTestScripts.pageHook`
    var pageMessage: ((Any) -> Void)?
}

final class RigSelfTestMessageHandler: NSObject, WKScriptMessageHandler {
    let hooks: RigSelfTestHooks
    init(_ hooks: RigSelfTestHooks) { self.hooks = hooks }
    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        hooks.pageMessage?(message.body)
    }
}

/// JavaScript of the self-test. Raw strings (#"""..."""#): no Swift escapes or interpolation inside, so
/// test/unit/selftest/selftest-scripts.test.mjs can lift each body out of this file and run it under node.
enum RigSelfTestScripts {
    /// Document start, before every page script (self-test only): counts what Chromium would log as an error.
    /// console.error calls, uncaught errors, failed resource loads (capture phase), unhandled rejections and CSP
    /// violations. Each is posted to `rigSelfTest` and kept in window.__rigSelfTest.errors (first 50).
    static let pageHook = #"""
    (function () {
      var w = window;
      var h = w.webkit && w.webkit.messageHandlers && w.webkit.messageHandlers.rigSelfTest;
      if (!h || w.__rigSelfTest) return;
      var st = w.__rigSelfTest = { errors: [], count: 0 };
      function text(args) {
        try {
          return Array.prototype.map.call(args, function (x) {
            if (x instanceof Error) return String(x.stack || x);
            if (x && typeof x === 'object') { try { return JSON.stringify(x); } catch (e) { return String(x); } }
            return String(x);
          }).join(' ').slice(0, 400);
        } catch (e) { return '(unprintable)'; }
      }
      function report(kind, msg) {
        st.count += 1;
        if (st.errors.length < 50) st.errors.push(kind + ': ' + msg);
        try { h.postMessage({ kind: kind, text: String(msg).slice(0, 400) }); } catch (e) { /* page unloading */ }
      }
      var orig = w.console && w.console.error;
      if (orig) {
        w.console.error = function () {
          report('console.error', text(arguments));
          return orig.apply(w.console, arguments);
        };
      }
      w.addEventListener('error', function (ev) {
        var t = ev && ev.target;
        if (t && t !== w && (t.src || t.href)) report('resource', String(t.src || t.href));
        else report('error', String((ev && ev.message) || 'error') + ' @ ' + ((ev && ev.filename) || '?') + ':' +
                    ((ev && ev.lineno) || 0));
      }, true);
      w.addEventListener('unhandledrejection', function (ev) {
        var r = ev && ev.reason;
        report('unhandledrejection', String((r && (r.stack || r.message)) || r));
      });
      w.addEventListener('securitypolicyviolation', function (ev) {
        report('csp', String(ev.violatedDirective) + ' ' + String(ev.blockedURI));
      });
    })();
    """#

    /// SHARE (D110): the dialog of a setlist file handed to RigLibrary.handleOpen, as Finder / Mail / AirDrop does it.
    static let setlistProbe = #"""
    const end = Date.now() + timeoutMs;
    const at = (id) => document.querySelector('[data-testid="' + id + '"]');
    while (!at('v6-receive') && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    const names = [...document.querySelectorAll('[data-testid="v6-receive-songs"] b')].map((b) => b.textContent);
    const share = typeof (window.rig && window.rig.shareText) === 'function';
    const open = !!at('v6-receive');
    if (open) at('v6-receive-cancel').click();
    return JSON.stringify({ open, names, share, gone: !at('v6-receive') });
    """#

    /// D109, D111, D112 on the real core: the Tone knob reaches it and comes back to the last digit; "Ready for Sunday?" reads
    /// the Mac, agrees with the lamps and opens; a song is measured without a change to it.
    static let sundayProbe = #"""
    const { store, controller, engine, ctx } = window.__rig;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const at = (id) => document.querySelector('[data-testid="' + id + '"]');
    const until = async (cond, ms) => {
      const end = Date.now() + ms;
      while (!cond() && Date.now() < end) await sleep(50);
      return !!cond();
    };
    const out = {};
    const part = async (name, fn) => {
      const t = Date.now();
      try { out[name] = await fn(); } catch (e) { out[name] = { ok: false, error: String((e && e.message) || e) }; }
      out[name].ms = Date.now() - t;
    };
    await part('knob', async () => {
      const song = store.currentSong();
      const i = song.patch.slots.findIndex((s) => s);
      const path = 'slots.' + i + '.';
      const read = async () => (await engine._req('get', { what: 'param', path: path + 'width' })).value; // a step before this one leaves every level at 0
      const was = await read();
      store.set(path + 'knob', 1);
      await sleep(300);
      const turned = await read();
      store.set(path + 'knob', 0);
      await sleep(300);
      const back = await read();
      return { ok: Number.isFinite(was) && turned !== was && back === was && !('knob' in store.currentSong().patch.slots[i])
        && !!at('v6-knob-' + i), was, turned, back };
    });
    await part('ready', async () => {
      const mac = await window.rig.readiness();
      const r = await controller.readyCheck();
      const lamps = ['midi-led', 'audio-led', 'ready-led'].map((id) => document.getElementById(id).classList.contains('ok'));
      ctx.check.open();
      const shown = await until(() => at('v6-check-list') && !(at('v6-check-list').hidden && at('v6-check-ok').hidden), 8000);
      const green = shown && !at('v6-check-ok').hidden;
      if (at('v6-check-done')) at('v6-check-done').click();
      return { ok: typeof mac.lowPower === 'boolean' && mac.freeBytes > 0 && r.songs > 0 && r.ok === !r.list.length
        && (!r.ok || lamps.every(Boolean)) && shown && green === r.ok && !at('v6-check'), found: r.list.map((x) => x.id).join(' '), lamps: lamps.join(' ') };
    });
    await part('even', async () => {
      const songs = store.songsInOrder();
      const song = songs.find((s) => s.patch.slots.some(Boolean) && s.patch.slots.every((x) => !x || x.instrument.type !== 'sampler')) || songs[0];
      const before = JSON.stringify(song);
      const r = await Promise.race([controller.songLoudness(song.id), sleep(timeoutMs).then(() => ({ error: 'timeout' }))]);
      controller.stopLoudness();
      return { ok: ctx.levels.can() && r && r.lufs > -70 && r.lufs < 0 && Number.isFinite(r.peak) && JSON.stringify(store.getSong(song.id)) === before,
        lufs: r && r.lufs, peak: r && r.peak, error: r && r.error };
    });
    return JSON.stringify(out);
    """#

    /// callAsyncJavaScript body, argument `timeoutMs` (lane N3, B2): starts a recording, then saves through every
    /// path an export can take: a plain page load of a blob: URL (cancelled; first since E2, so no later navigation
    /// can stop the download's), rig.saveText (the download() helpers), an <a download> blob: click (the page's
    /// listener in native-shell 30-files.js) and handOff's marked <a download> (the listener lets it through:
    /// RigNavigation's `.download`, a WKDownload). The page must still be this page and the recording still running
    /// afterwards (n0-skeptic O1). Returns a JSON string.
    static let filesProbe = #"""
    const out = {};
    try {
      const rig = window.__rig || {};
      const shell = window.__rigShell || {};
      const recording = () => !!(typeof shell.recording === 'function' && shell.recording());
      const until = async (cond, ms) => {
        const end = Date.now() + ms;
        while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
        return cond();
      };
      out.href0 = String(window.location.href);
      window.__n3Marker = 'still this page';
      if (rig.controller && typeof rig.controller.record === 'function') {
        try { await rig.controller.record(); } catch (e) { out.recError = String((e && e.message) || e); }
      }
      out.recStarted = await until(recording, Math.min(4000, timeoutMs));
      // n3-skeptic F4: the listener's read / save warnings (a failed blob: fetch is handed to a WKDownload, which
      // would still write "N3 click.json": these say which way it went)
      const con = window.console;
      const warn0 = con.warn;
      out.fileWarns = [];
      con.warn = function (...a) {
        if (/^\[rig\] could not/.test(String(a[0]))) out.fileWarns.push(String(a[0]).slice(0, 200));
        return warn0.apply(this, a);
      };
      out.text = 'N3 self-test \u00e9 \u00fc \u2014 \ud83d\udca1\n{"schema":2}\n';
      const save = window.rig && typeof window.rig.saveText === 'function'
        ? await window.rig.saveText('N3 self-test \u00e9.json', out.text) : { error: 'no rig.saveText' };
      out.save = save;
      // E2: the cancelled blob: page load runs first. It ran after the WKDownload click before, and a second main-frame
      // navigation can stop the download's own one while its policy is still being decided ("N3 download.json"
      // missing in 3 of 4 CI runs)
      const page = window.URL.createObjectURL(new window.Blob(['<p>replaced</p>'], { type: 'text/html' }));
      window.location.href = page;
      await new Promise((r) => setTimeout(r, 1000));
      out.href1 = String(window.location.href);
      out.samePage = window.__n3Marker === 'still this page';
      const anchor = (name, handoff) => {
        const url = window.URL.createObjectURL(new window.Blob([out.text], { type: 'application/json' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        // E2: as 30-files.js handOff (the app's only WKDownload of a blob:): attached, hidden, marked so the page's
        // listener lets WebKit take it
        if (handoff) {
          a.setAttribute('data-rig-handoff', '');
          a.style.display = 'none';
        }
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => window.URL.revokeObjectURL(url), 10000); // as the app's download() helpers
      };
      anchor('N3 click.json', false);
      anchor('N3 download.json', true);
      // e2-skeptic S1: a quiet second (no navigation) before the after-reads, as the page load's second gave the
      // anchors before E2's reorder: a click that turned into a main-frame load would commit (and stop the recording)
      // after a same-tick read, so samePageAfter / stillRecording checked nothing
      await new Promise((r) => setTimeout(r, 1000));
      out.samePageAfter = window.__n3Marker === 'still this page';
      out.stillRecording = recording();
      con.warn = warn0;
      if (out.recStarted) {
        try { await rig.controller.record(); } catch (e) { out.recStopError = String((e && e.message) || e); }
      }
    } catch (err) {
      out.probeError = String((err && err.message) || err);
    }
    return JSON.stringify(out);
    """#

    /// callAsyncJavaScript body, arguments `phase`, `timeoutMs` (lane N1). phase 'export': the pack files to write
    /// (relative path -> text), built from the current song's export so they are valid songs by construction.
    /// phase 'check': health's flags, a Rescan, the Song bank and one Add to library. Returns a JSON string.
    static let packsProbe = #"""
    const rig = window.__rig || {};
    const { controller, store } = rig;
    if (!controller || !store || typeof controller.rescanPatchPacks !== 'function') {
      return JSON.stringify({ error: 'no __rig.controller / store' });
    }
    if (phase === 'export') {
      const base = JSON.parse(store.exportSong(store.get().settings.currentSongId, { pretty: false }));
      const one = (name, bank) => JSON.stringify({ app: 'worship-rig', kind: 'song', schema: base.schema,
        song: { ...base.song, id: undefined, name }, ...(bank ? { bank } : {}) });
      return JSON.stringify({ files: {
        'N1 Auto \u00c4/songs/auto song.json': one('N1 self-test auto'),
        'N1 Bank/pack.json': JSON.stringify({ mode: 'bank', name: 'N1 self-test bank' }),
        'N1 Bank/songs/bank 1.json': one('N1 bank one', { title: 'N1 bank one', originalKey: 'G', bpm: 72 }),
        'N1 Bank/songs/bank 2.json': one('N1 bank two', { title: 'N1 bank two', artist: 'Self-test' }),
      } });
    }
    const t0 = Date.now();
    const res = await window.fetch('./api/health', { cache: 'no-store' });
    const h = res.ok ? await res.json() : {};
    const r = await Promise.race([controller.rescanPatchPacks(),
      new Promise((ok) => setTimeout(() => ok(null), timeoutMs))]);
    const p = controller.patchPacks();
    const st = store.get();
    const names = st.songOrder.map((id) => st.songs[id] && st.songs[id].name);
    const item = (p.bank || []).find((b) => b.title === 'N1 bank one');
    const add = item ? controller.addFromBank(item.packId) : { ok: false, error: 'not in the bank' };
    const after = store.get();
    return JSON.stringify({
      userPatches: h.userPatches === true, features: h.features || [], rescanned: !!r,
      added: r ? r.added.length : null, songs: p.songs, packs: p.packs, bankSongs: p.bankSongs,
      bank: (p.bank || []).map((b) => b.title), errors: p.errors || [], skipped: r ? r.skipped : null,
      autoInLibrary: names.includes('N1 self-test auto'), addOk: !!add.ok, addError: add.error || null,
      addedName: add.ok && after.songs[add.id] ? after.songs[add.id].name : null, ms: Date.now() - t0,
    });
    """#

    /// callAsyncJavaScript body, arguments `phase`, `timeoutMs` (lane N2). phase 'export': a My Samples pack to write
    /// (relative path -> base64): a manifest and a generated sine WAV (no sample audio is ever committed). phase
    /// 'check': controller.rescanUserSamples (the shell's scan, manifest and rig_set_paths, then reloadManifests), the
    /// picker list, then slot 0 of the current song on the new sampler (the other slots at gain 0) until the core has
    /// decoded its sample. Returns a JSON string.
    static let samplesProbe = #"""
    const ID = 'user:n2-selftest-keys';
    const rig = window.__rig || {};
    const { controller, store, engine } = rig;
    if (!controller || !store || !engine || typeof controller.rescanUserSamples !== 'function') {
      return JSON.stringify({ error: 'no __rig.controller / store / engine' });
    }
    if (phase === 'export') {
      const rate = 48000;
      const n = Math.round(rate * 0.8);
      const b = new Uint8Array(44 + n * 2);
      const v = new DataView(b.buffer);
      const tag = (at, s) => { for (let i = 0; i < 4; i++) b[at + i] = s.charCodeAt(i); };
      tag(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); tag(8, 'WAVE'); tag(12, 'fmt ');
      v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
      v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); tag(36, 'data');
      v.setUint32(40, n * 2, true);
      const w = 2 * Math.PI * 261.63 / rate;
      for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(16000 * Math.sin(w * i)), true);
      let bin = '';
      for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
      const manifest = JSON.stringify({ instruments: [{ id: 'n2-selftest-keys', name: 'N2 self-test keys Ü',
        ext: 'wav', layers: [{ dir: 'c 4', notes: ['C4'] }] }] });
      return JSON.stringify({ files: {
        'N2 Keys Ü/manifest.json': window.btoa(unescape(encodeURIComponent(manifest))),
        'N2 Keys Ü/c 4/C4.wav': window.btoa(bin),
      } });
    }
    const t0 = Date.now();
    const deadline = t0 + timeoutMs;
    const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
    const info = await Promise.race([controller.rescanUserSamples(), sleep(timeoutMs).then(() => null)]);
    const list = typeof engine.listInstruments === 'function' ? engine.listInstruments() : [];
    const entry = (list || []).find((x) => x && x.ref && x.ref.id === ID) || null;
    const song = store.currentSong();
    const out = {
      rescanned: !!info, count: info ? info.count : null, reloaded: info ? info.reloaded : null,
      errors: (info && info.errors) || [], listed: !!entry, group: entry ? entry.group : null, decoded: false,
      failed: false,
    };
    if (!entry || !song) return JSON.stringify({ ...out, ms: Date.now() - t0 });
    const base = `songs.${song.id}.patch.slots`;
    store.set(`${base}.0.instrument`, { type: 'sampler', id: ID });
    store.set(`${base}.0.gain`, 1);
    store.set(`${base}.0.lowNote`, 0);
    store.set(`${base}.0.highNote`, 127);
    song.patch.slots.forEach((sl, i) => { if (i > 0 && sl) store.set(`${base}.${i}.gain`, 0); });
    const cache = engine.cache;
    const def = engine.registry && engine.registry.samplers && engine.registry.samplers.get(ID);
    const url = def && def.layers && def.layers[0] && def.layers[0].samples[0] && def.layers[0].samples[0].url;
    while (Date.now() < deadline) {
      const st = controller.status || {};
      out.decoded = !!(url && cache && cache.has(url));
      out.failed = !!(url && cache && cache.failed && cache.failed.has(url));
      if (!st.loading && (out.decoded || out.failed)) break;
      await sleep(50);
    }
    out.slot0 = store.currentSong().patch.slots[0].instrument.id;
    out.ms = Date.now() - t0;
    return JSON.stringify(out);
    """#

    /// callAsyncJavaScript body, argument `timeoutMs` (lane DELSOUNDS): the delete list, a delete of one sound plus two
    /// that must be refused, the Rescan settings.js runs after it, and the list again. Returns a JSON string.
    static let samplesDeleteProbe = #"""
    const rig = window.rig || {};
    const { controller } = window.__rig || {};
    if (typeof rig.deletableSamples !== 'function' || typeof rig.trashUserSamples !== 'function' || !controller) {
      return JSON.stringify({ error: 'no rig.deletableSamples / trashUserSamples / controller' });
    }
    const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
    const t0 = Date.now();
    const before = await rig.deletableSamples();
    const r = await rig.trashUserSamples(['user:ds-a', '../N2 Keys Ü', '/etc']);
    const info = await Promise.race([controller.rescanUserSamples(), sleep(timeoutMs).then(() => null)]);
    const after = await rig.deletableSamples();
    const ids = (x) => (x && Array.isArray(x.instruments) ? x.instruments.map((i) => `${i.id}:${i.alone}`) : x);
    return JSON.stringify({ before: ids(before), result: r, rescanned: !!info, reloaded: info ? info.reloaded : null,
      after: ids(after), ms: Date.now() - t0 });
    """#

    /// callAsyncJavaScript body, arguments `phase`, `timeoutMs` (lane N4). phase 'check': getInfo().padsRoot,
    /// rig.listPads(), the controller's last 'pads' info (the start-up attach), the bridge's drone files, then a Rescan
    /// (controller.reloadPads). phase 'play': the current song's drone in files mode, key C, every slot at gain 0;
    /// 'stop': its drone off again (the later steps measure their own sound).
    /// Returns a JSON string.
    static let padsProbe = #"""
    const rig = window.__rig || {};
    const { controller, store, engine } = rig;
    const shell = window.rig;
    if (!controller || !store || !engine || !shell || typeof shell.listPads !== 'function') {
      return JSON.stringify({ error: 'no __rig.controller / store / engine, or no rig.listPads' });
    }
    if (phase === 'play' || phase === 'stop') {
      const song = store.currentSong();
      if (phase === 'play') {
        song.patch.slots.forEach((sl, i) => { if (sl) store.set(`songs.${song.id}.patch.slots.${i}.gain`, 0); });
        store.set(`songs.${song.id}.hearIn`, 0);
        store.set(`songs.${song.id}.minor`, false);
        store.set(`songs.${song.id}.drone.fade`, 1); // n4-skeptic: the shortest key fade (default 4 s), as devhost
      }
      store.set(`songs.${song.id}.drone.mode`, phase === 'play' ? 'files' : 'off');
      return JSON.stringify({ mode: store.currentSong().drone.mode });
    }
    const t0 = Date.now();
    const info = await shell.getInfo();
    const list = await shell.listPads();
    const files = () => [...((engine.drone && engine.drone.files) || new Map()).values()].map((f) => f.name).sort();
    const atStart = files();
    const r = await Promise.race([controller.reloadPads(),
      new Promise((ok) => setTimeout(() => ok(null), timeoutMs))]);
    return JSON.stringify({
      padsRoot: info && info.padsRoot, listed: Array.isArray(list) ? list.map((x) => x.path) : list,
      atStart, rescan: r, afterRescan: files(), ms: Date.now() - t0,
    });
    """#

    /// callAsyncJavaScript body, argument `timeoutMs`: waits for main.js's `__rig.ready` (controller.start: audio
    /// start + the current song), then describes the library and the engine. Returns a JSON string.
    static let bootProbe = #"""
    const t0 = Date.now();
    const deadline = t0 + timeoutMs;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    while (!(window.__rig && window.__rig.ready)) {
      if (Date.now() > deadline) return JSON.stringify({ phase: 'no-__rig', ms: Date.now() - t0 });
      await sleep(100);
    }
    let readyError = null;
    const phase = await Promise.race([
      Promise.resolve(window.__rig.ready).then(() => 'ok', (e) => {
        readyError = String((e && e.message) || e);
        return 'rejected';
      }),
      sleep(Math.max(0, deadline - Date.now())).then(() => 'timeout'),
    ]);
    const out = { phase, readyError, ms: Date.now() - t0 };
    try {
      const s = window.__rig.store;
      const st = s && typeof s.get === 'function' ? s.get() : null;
      out.store = !!st;
      out.schema = st ? st.schema : null;
      out.songs = st && Array.isArray(st.songOrder) ? st.songOrder.length : null;
      out.pristine = s ? s.pristine : null;
      out.loadStatus = s && s.loadInfo ? s.loadInfo.status : null;
      out.currentSongId = st && st.settings ? st.settings.currentSongId || null : null;
      const e = window.__rig.engine;
      out.engineKind = e && e.constructor ? e.constructor.name : null;
      out.visibility = typeof document !== 'undefined' ? document.visibilityState : null;
      out.userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : null;
    } catch (err) {
      out.probeError = String((err && err.message) || err);
    }
    return JSON.stringify(out);
    """#

    /// callAsyncJavaScript body (lane N0), no arguments: the native shell's window.rig and __rigShell after boot.
    /// Returns a JSON string.
    static let shellProbe = #"""
    const out = {};
    try {
      const r = window.rig || null;
      out.shell = r ? r.shell || null : null;
      out.isElectron = r ? r.isElectron : null;
      out.platform = r ? r.platform || null : null;
      out.menuOwnsShortcuts = r ? r.menuOwnsShortcuts : null;
      const s = window.__rigShell || null;
      out.menu = !!(s && typeof s.menu === 'function');
      out.menuReady = !!(s && typeof s.menuReady === 'function' && s.menuReady());
      out.merged = !!(s && typeof s.recording === 'function' && typeof s.library === 'function');
      const info = r && typeof r.getInfo === 'function' ? await r.getInfo() : null;
      out.version = info && !info.error ? info.version || null : null;
      out.infoError = info ? info.error || null : 'no getInfo';
    } catch (err) {
      out.probeError = String((err && err.message) || err);
    }
    return JSON.stringify(out);
    """#

    /// callAsyncJavaScript body (remote lane, D45), argument `phase`: 'listen' counts the commands the shell relays
    /// through rig.onBusCommand (and checks rig.busPublish / rig.remote exist); 'read' returns what arrived.
    static let remoteProbe = #"""
    const out = {};
    try {
      const r = window.rig || null;
      if (phase === 'listen') {
        window.__rigRemoteSeen = [];
        out.busPublish = !!(r && typeof r.busPublish === 'function');
        out.remote = !!(r && r.remote && typeof r.remote.setEnabled === 'function');
        out.listening = !!(r && typeof r.onBusCommand === 'function'
          && r.onBusCommand((j) => window.__rigRemoteSeen.push(j)));
      } else {
        out.seen = window.__rigRemoteSeen || [];
      }
    } catch (err) {
      out.probeError = String((err && err.message) || err);
    }
    return JSON.stringify(out);
    """#

    /// callAsyncJavaScript body (full remote, step 8), arguments `phase`, `device`, `check`, `want`: 'host' waits up
    /// to 3 s for the page's remote-host (remote-mac.js) to be there (`want` true) or gone; 'tier' reads
    /// rig.remote.tier(device), the screen lock and settings.monoOutput; 'locked' waits up to 1 s for
    /// rig.remote.screenLocked() === want; 'allow' / 'control' / 'remove' are Settings' calls (rig.remote.allow(device,
    /// check), setControl, remove) and return {ok, error, tier}; 'meterwatch' / 'meterread' (meter-skeptic-2 N3)
    /// read `document.visibilityState` / `hidden` and start / count-and-stop a 100 ms page timer (ticks, spanMs).
    static let remoteV2Probe = #"""
    const out = { phase };
    try {
      const rm = window.rig && window.rig.remote;
      const mac = () => (window.__rig && window.__rig.remoteMac) || null;
      const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
      if (phase === 'host') {
        for (let i = 0; i < 60 && !!(mac() && mac().host) !== want; i++) await sleep(50);
        out.mac = !!mac();
        out.host = !!(mac() && mac().host);
        out.on = !!(mac() && mac().on);
        const names = ['setFullRemote', 'allow', 'deny', 'setControl', 'remove', 'removePairing', 'onRemote',
          'remotePublish', 'remoteReply', 'tier', 'screenLocked'];
        out.members = !!rm && names.every((k) => typeof rm[k] === 'function');
      } else if (phase === 'tier') {
        out.tier = rm ? rm.tier(device) : null;
        out.screenLocked = rm ? rm.screenLocked() : null;
        const st = window.__rig && window.__rig.store ? window.__rig.store.get() : null;
        out.mono = st ? !!st.settings.monoOutput : null;
      } else if (phase === 'locked') {
        for (let i = 0; i < 20 && rm && rm.screenLocked() !== want; i++) await sleep(50);
        out.screenLocked = rm ? rm.screenLocked() : null;
      } else if (phase === 'playing') {
        const c = window.__rig.controller;
        const cur = window.__rig.store.get().settings.currentSongId;
        const st = () => { try { return c.songState(cur).state; } catch (e) { return null; } };
        for (let i = 0; i < 60 && st() !== 'playing'; i++) await sleep(50);
        out.songId = cur;
        out.state = st();
      } else if (phase === 'chart') {
        const cur = window.__rig.store.get().settings.currentSongId;
        const ch = window.__rig.store.get().songs[cur].chart;
        out.text = ch && typeof ch.text === 'string' ? ch.text : null;
      } else if (phase === 'allow' || phase === 'allowCharts' || phase === 'control' || phase === 'remove') {
        let res = null;
        if (phase === 'allow') res = await rm.allow(device, check);
        else if (phase === 'allowCharts') res = await rm.allowScope(device, check, 'charts');
        else if (phase === 'control') res = await rm.setControl(device);
        else res = await rm.remove(device);
        out.ok = !!(res && res.ok === true);
        out.error = res && res.error ? String(res.error) : null;
        out.tier = rm.tier(device);
      } else if (phase === 'meterwatch' || phase === 'meterread') {
        // meter-skeptic-2 N3: was the page really hidden, and its timers throttled, while the meters were counted?
        clearInterval(window.__meterN3Timer);
        if (phase === 'meterwatch') {
          window.__meterN3 = { t0: Date.now(), ticks: 0 };
          window.__meterN3Timer = setInterval(() => { window.__meterN3.ticks++; }, 100);
        } else {
          const w = window.__meterN3 || { t0: Date.now(), ticks: -1 };
          out.ticks = w.ticks;
          out.spanMs = Date.now() - w.t0;
        }
        out.visibility = document.visibilityState;
        out.hidden = document.hidden;
      }
    } catch (err) {
      out.probeError = String((err && err.message) || err);
    }
    return JSON.stringify(out);
    """#

    /// callAsyncJavaScript body (lane N5), argument `phase` ('flags' | 'menu' | 'record' | 'recording' | 'watch' |
    /// 'read' | 'stop'), plus `timeoutMs` for 'record' and `since` for 'read'. Returns a JSON string.
    static let appProbe = #"""
    const out = { phase };
    try {
      const r = window.rig || null;
      const s = window.__rigShell || null;
      const recording = () => !!(s && typeof s.recording === 'function' && s.recording());
      if (phase === 'flags') {
        out.menuOwnsShortcuts = r ? r.menuOwnsShortcuts : null;
        out.keepsAwake = r ? r.keepsAwake : null;
        out.quitQuery = !!(s && typeof s.quitQuery === 'function');
        out.quitStop = !!(s && typeof s.quitStop === 'function');
        out.windowVisible = !!(s && typeof s.windowVisible === 'function');
        out.stopRecording = !!(s && typeof s.stopRecording === 'function');
        window.__n5Menu = [];
        out.listening = !!(r && typeof r.onMenu === 'function' && r.onMenu((id) => window.__n5Menu.push(id)));
      } else if (phase === 'menu') {
        out.seen = window.__n5Menu || [];
      } else if (phase === 'record') {
        const c = window.__rig && window.__rig.controller;
        if (!recording() && c && typeof c.record === 'function') {
          try { await c.record(); } catch (e) { out.recError = String((e && e.message) || e); }
        }
        const end = Date.now() + timeoutMs;
        while (!recording() && Date.now() < end) await new Promise((res) => setTimeout(res, 50));
        out.recording = recording();
      } else if (phase === 'recording') {
        out.recording = recording();
      } else if (phase === 'watch') {
        window.__n5Vis = [];
        window.__n5Ticks = [];
        window.addEventListener('rig:window-visible', (e) => {
          window.__n5Vis.push({ visible: e.detail ? e.detail.visible : null, t: Date.now() });
        });
        window.__n5Timer = setInterval(() => window.__n5Ticks.push(Date.now()), 100);
        out.visibility = document.visibilityState;
        out.t = Date.now();
      } else if (phase === 'read') {
        out.events = window.__n5Vis || [];
        out.ticks = (window.__n5Ticks || []).filter((t) => t >= since).length;
        out.visibility = document.visibilityState;
        out.t = Date.now();
      } else if (phase === 'stop') {
        clearInterval(window.__n5Timer);
        out.stopped = true;
      }
    } catch (err) {
      out.probeError = String((err && err.message) || err);
    }
    return JSON.stringify(out);
    """#

    /// callAsyncJavaScript body (lane N7, the main page), arguments `phase` ('listen' | 'read' | 'timer' |
    /// 'ticks' | 'pubwatch' | 'flush' | 'pubs') and `since` (epoch ms). 'listen' records every bus command the
    /// controller ran (its 'bus-command' event, with the page's Date.now()); 'read' returns those since `since` and the
    /// controller's view; 'timer' starts a 100 ms page timer, 'ticks' counts its ticks since `since` and stops it;
    /// 'pubwatch' logs every rig.busPublish (page time, master), 'pubs' returns those since `since`; 'flush' runs
    /// __rigShell.busPump once. Returns a JSON string.
    static let menubarProbe = #"""
    const out = { phase };
    try {
      const r = window.rig || null;
      const s = window.__rigShell || null;
      const rr = window.__rig || {};
      const c = rr.controller;
      const st = rr.store;
      if (phase === 'listen') {
        window.__n7Cmds = []; // a second 'listen' starts a new list on the same listener
        out.listening = !!(c && typeof c.addEventListener === 'function');
        if (out.listening && !window.__n7Listening) {
          window.__n7Listening = true;
          c.addEventListener('bus-command', (e) => {
            const d = e && e.detail;
            window.__n7Cmds.push({ type: d && d.type, value: d && d.value, t: Date.now() });
          });
        }
        out.setMenuBarMode = !!(r && typeof r.setMenuBarMode === 'function');
        out.busPump = !!(s && typeof s.busPump === 'function');
      } else if (phase === 'read') {
        out.cmds = (window.__n7Cmds || []).filter((x) => x.t >= since);
        out.current = st ? st.get().settings.currentSongId : null;
        const status = c ? c.status || {} : {};
        out.popoverOpen = status.popoverOpen === true;
        out.lowResource = status.lowResource === true;
        out.windowVisible = status.windowVisible;
      } else if (phase === 'timer') {
        window.__n7Ticks = [];
        clearInterval(window.__n7Timer);
        window.__n7Timer = setInterval(() => window.__n7Ticks.push(Date.now()), 100);
        out.t = Date.now();
      } else if (phase === 'ticks') {
        clearInterval(window.__n7Timer);
        out.ticks = (window.__n7Ticks || []).filter((t) => t >= since).length;
        out.t = Date.now();
        out.visibility = document.visibilityState;
      } else if (phase === 'pubwatch') {
        // every rig.busPublish (bus.js's sends) on the page's clock, with its master (N7 CI follow-up: the
        // trailing measure is A's send to B's, not Swift's arrival times); one wrapper, a new list each time
        window.__n7Pubs = [];
        if (r && typeof r.busPublish === 'function' && !window.__n7PubWrapped) {
          window.__n7PubWrapped = true;
          const orig = r.busPublish;
          r.busPublish = function (json) {
            let master = null;
            try {
              const v = JSON.parse(typeof json === 'string' ? json : JSON.stringify(json)).master;
              master = typeof v === 'number' ? v : null;
            } catch (e) { /* the shell answers a bad state itself */ }
            window.__n7Pubs.push({ t: Date.now(), master });
            return orig.apply(this, arguments);
          };
        }
        out.watching = !!window.__n7PubWrapped;
      } else if (phase === 'flush') {
        // one explicit pump, also with RigMenuBar.pumpEnabled false: no bus.js timer or held state after it
        out.flushed = !!(s && typeof s.busPump === 'function' && s.busPump());
        out.t = Date.now();
      } else if (phase === 'pubs') {
        out.pubs = (window.__n7Pubs || []).filter((x) => x.t >= since);
      }
    } catch (err) {
      out.probeError = String((err && err.message) || err);
    }
    return JSON.stringify(out);
    """#

    /// callAsyncJavaScript body (lane N9), no arguments: Check now through window.rig (70-update.js) against the fake
    /// feed, waits out a launch check already running (state `checking`, at most 5 s), then openUpdate('download') and
    /// 'page', two updateOpen calls Swift must refuse, and the URL vectors with the page's safeOpenUrl verdict on
    /// each (`js`: its href, or null); then settings.updateCheck off, Check now (must send nothing), on again.
    /// Returns a JSON string.
    static let updateProbe = #"""
    const out = {};
    try {
      const r = window.rig || null;
      const s = window.__rigShell || null;
      const core = s && s.updateCore;
      if (!r || typeof r.checkForUpdate !== 'function' || !core) {
        out.error = 'no update members';
        return JSON.stringify(out);
      }
      const states = [];
      const off = r.onUpdateStatus((x) => states.push(x.state));
      out.before = await r.getUpdateStatus();
      let st = await r.checkForUpdate();
      const deadline = Date.now() + 5000;
      while (st.state === 'checking' && Date.now() < deadline) {
        await new Promise((res) => setTimeout(res, 100));
        st = await r.getUpdateStatus();
      }
      off();
      out.status = st;
      out.states = states;
      out.download = await r.openUpdate('download');
      out.page = await r.openUpdate('page');
      out.evil = await s.call('updateOpen', { url: 'https://evil.example/ryanmye/worship-rig/releases/x.dmg' });
      out.otherPath = await s.call('updateOpen', { url: 'https://github.com/ryanmye/worship-rig/archive/main.zip' });
      const R = core.RELEASES_PAGE;
      const vectors = [R, R + '/', R + '/tag/v2.0.1', R + '/download/v2.0.1/Worship-Rig-arm64.dmg', R + '/latest',
        R + '/tag/v2.0.1+build.5', R + '/tag/caf\u00e9',
        R + '/../../../evil/x', R + '/%2e%2e/%2e%2e/%2e%2e/evil/download', R + '/%2E%2E/x', R + '/.%2e/x',
        R + '/./x', R + '/%2e/x', R + '\\..\\evil', R + '/%5c..%5cevil', R + '/..%2f..%2fevil', R + '/%00',
        R + '/%zz', R + '/%ff', R + 'x', R + '/tag/v1?x=1', R + '/tag/v1#x', R + '/tag/v1 x', R + '/tag/v1"x',
        R + '/tag/v1\nx', R + '/tag/v1\u00a0x', 'https://user:pw@github.com/ryanmye/worship-rig/releases/tag/v1',
        'https://github.com@evil.example/ryanmye/worship-rig/releases/tag/v1',
        'https://github.com:443/ryanmye/worship-rig/releases/tag/v1',
        'http://github.com/ryanmye/worship-rig/releases/tag/v1',
        'https://github.com.evil.example/ryanmye/worship-rig/releases/tag/v1',
        'https://GITHUB.com/ryanmye/worship-rig/releases/tag/v1', 'https://github.com/evil/worship-rig/releases/tag/v1',
        'https://github.com/ryanmye/worship-rig-evil/releases/tag/v1',
        'https://github.com/ryanmye/worship-rig/archive/main.zip', 'https://github.com//ryanmye/worship-rig/releases',
        'file:///etc/passwd', 'javascript:alert(1)', R + '/' + 'a'.repeat(3000), ''];
      out.urls = vectors.map((u) => ({ u, js: core.safeOpenUrl(u) }));
      // n9-skeptic N4: the page accepts these, Swift's stricter copy must refuse them (an empty query or fragment,
      // characters outside RFC 3986's path set)
      const stricter = [R + '/tag/v1?', R + '/tag/v1#', R + '/a|b', R + '/a^b', R + '/[x]'];
      out.stricter = stricter.map((u) => ({ u, js: core.safeOpenUrl(u) }));
      // the off switch (Settings › Mac › Updates, settings.updateCheck): shell-mirror turns the checker off, and
      // Check now then sends no request (Swift counts them); switched on again afterwards
      const store = window.__rig && window.__rig.store;
      const setOn = async (on) => {
        if (store) store.set('settings.updateCheck', on);
        else await r.setUpdateCheck(on);
        const until = Date.now() + 3000;
        while ((await r.getUpdateStatus()).enabled !== on && Date.now() < until) {
          await new Promise((res) => setTimeout(res, 50));
        }
      };
      out.offVia = store ? 'store' : 'rig';
      await setOn(false);
      out.off = await r.checkForUpdate();
      out.offDirect = await s.call('updateFetch'); // past the page: Swift's own copy of the switch refuses
      await setOn(true);
      out.onAgain = (await r.getUpdateStatus()).enabled;
    } catch (err) {
      out.probeError = String((err && err.message) || err);
    }
    return JSON.stringify(out);
    """#

    /// callAsyncJavaScript body (lane N7, the popover's page: app/mini.html with app/js/native-mini), arguments
    /// `phase` ('wait' | 'select' | 'forge'), `timeoutMs` and `id`. 'wait': until views/mini.js shows a state;
    /// 'select': selectMode `id` through the page's own bus (shared/bus.js → rig.miniCommand), until the state it
    /// shows has that song; 'forge': a command carrying `via` (the relay must refuse it). Returns a JSON string.
    static let miniProbe = #"""
    const out = { phase };
    try {
      const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
      const until = async (cond, ms) => {
        const end = Date.now() + ms;
        while (!cond() && Date.now() < end) await sleep(20);
        return cond();
      };
      const m = () => window.__mini || null;
      const cur = () => (m() && m().state && m().state.current ? m().state.current.id : null);
      const t0 = Date.now();
      if (phase === 'wait') {
        out.state = await until(() => !!(m() && m().state), timeoutMs);
        const st = out.state ? m().state : null;
        out.current = cur();
        out.modes = st ? st.modes.map((x) => x.id) : [];
        out.transport = m() && m().bus ? m().bus.transport : null;
        out.rigMini = !!(window.rig && window.rig.mini === true);
        out.noCore = !(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.rig);
        out.noPublish = !(window.rig && window.rig.busPublish);
      } else if (phase === 'select') {
        out.sent = !!(m() && m().bus && m().bus.command({ type: 'selectMode', id }));
        out.arrived = await until(() => cur() === id, timeoutMs);
        out.current = cur();
      } else if (phase === 'forge') {
        const r = window.rig && typeof window.rig.miniCommand === 'function'
          ? await window.rig.miniCommand('{"v":1,"type":"panic","via":"remote"}') : null;
        out.reply = r;
      }
      out.lastSeq = window.__rigShell ? window.__rigShell.lastSeq || 0 : 0;
      out.ms = Date.now() - t0;
    } catch (err) {
      out.probeError = String((err && err.message) || err);
    }
    return JSON.stringify(out);
    """#

    /// callAsyncJavaScript body, arguments `marker` and `timeoutMs`: waits until a song named `marker` is in the
    /// library (the migration probe's import landed). Returns a JSON string.
    static let importProbe = #"""
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const s = window.__rig && window.__rig.store;
      const st = s ? s.get() : null;
      const hit = !!st && st.songOrder.some((id) => st.songs[id] && st.songs[id].name === marker);
      if (hit || Date.now() > deadline) {
        return JSON.stringify({
          hit, schema: st ? st.schema : null, songs: st ? st.songOrder.length : null,
          pristine: s ? s.pristine : null, generation: s ? s.generation : null,
          currentSongName: st && st.songs[st.settings.currentSongId] ? st.songs[st.settings.currentSongId].name : null,
        });
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    """#

    /// callAsyncJavaScript body (lane N8, the main page), arguments `phase` ('listen' | 'set' | 'pause' | 'test' |
    /// 'read' | 'frame'), `cfg` (settings.hotkeys for 'set'), `on` ('pause'), `id` and `acc` ('test', 'frame').
    /// 'frame': a hidden about:blank subframe posts hotkeysApply through its own handler. 'listen' logs the bus
    /// commands the page's bus takes, the hotkey statuses pushed and the press-to-test events, and names the
    /// window.rig members that are missing; 'set' / 'pause' / 'test' call window.rig; 'read' returns the logs.
    /// Statuses come back as {id: state}. Returns a JSON string.
    static let hotkeysProbe = #"""
    const out = { phase };
    try {
      const r = window.rig || null;
      const s = window.__rigShell || null;
      const states = (x) => (x && x.keys
        ? Object.fromEntries(Object.entries(x.keys).map(([k, v]) => [k, v.state])) : x);
      // n8-skeptic N5: a Swift Bool might arrive as 1; window.rig checks `=== true` / typeof 'boolean'
      const flag = (v) => v === true || v === 1;
      if (phase === 'listen') {
        const log = window.__n8Hk = { bus: [], statuses: 0, tests: [] };
        out.missing = ['setHotkeys', 'pauseHotkeys', 'getHotkeyStatus', 'onHotkeyStatus', 'testHotkey',
          'cancelHotkeyTest', 'onHotkeyTest', 'onBusCommand'].filter((m) => !(r && typeof r[m] === 'function'));
        out.press = !!(s && typeof s.hotkey === 'function');
        out.doc = s && typeof s.hotkeysDoc === 'string' ? s.hotkeysDoc : null;
        if (!out.missing.length) {
          r.onBusCommand((j) => {
            try { log.bus.push(JSON.parse(j).type); } catch (e) { log.bus.push('?'); }
          });
          r.onHotkeyStatus(() => { log.statuses += 1; });
          r.onHotkeyTest((e) => log.tests.push(e));
        }
      } else if (phase === 'set') {
        const c = cfg && typeof cfg === 'object' ? Object.assign({}, cfg, { on: flag(cfg.on) }) : cfg;
        out.status = states(await r.setHotkeys(c));
      } else if (phase === 'pause') {
        out.status = states(await r.pauseHotkeys(flag(on)));
      } else if (phase === 'frame') {
        // n8-skeptic S1: a subframe's own rigShell handler (same origin, not the main frame) must be refused
        const f = document.createElement('iframe');
        f.style.display = 'none';
        document.body.appendChild(f);
        try {
          const fw = f.contentWindow;
          const h = fw && fw.webkit && fw.webkit.messageHandlers && fw.webkit.messageHandlers.rigShell;
          out.handler = !!(h && typeof h.postMessage === 'function');
          if (out.handler) {
            try {
              out.reply = await h.postMessage({ m: 'hotkeysApply', accs: [acc], doc: 'frame' });
              out.refused = false;
            } catch (e) {
              out.refused = true;
              out.error = String((e && e.message) || e);
            }
          }
        } finally {
          f.remove();
        }
      } else if (phase === 'test') {
        out.result = await r.testHotkey(id, acc);
      } else if (phase === 'read') {
        const log = window.__n8Hk || { bus: [], statuses: 0, tests: [] };
        out.bus = log.bus;
        out.statuses = log.statuses;
        out.tests = log.tests;
      }
    } catch (err) {
      out.probeError = String((err && err.message) || err);
    }
    return JSON.stringify(out);
    """#
}

#if os(macOS)
enum RigSelfTest {
    /// Hard limit for the whole run. AWAY_WEEK_PLAN Lane E 4 set 60 s; MAC26FIX: 90 s. Measured on GitHub's 3-core
    /// virtual M1 (mac-check): 55.46 s on macOS 15 (run 47005573897), and on macOS 26 (run 47007279280) the watchdog
    /// fired at 60.15 s with importer-cuts and the end checks left (about 3.3 s on 15, a little more on 26), so
    /// about 64 s there. 90 s is that worst case plus 40 % for a slower runner; Ryan's M4 runs it in about 37 s.
    /// Lane PLCI: this is now the budget of every check before the plugin rows (a `budget` failure when they use it
    /// up); the plugin rows have their own, `pluginBudget`, and the watchdog fires at `hardLimit`.
    /// AUHOST (D90): + 20 s for the audio-units row.
    static let budget: TimeInterval = 110
    /// Lane PLCI: the plugin rows' own budget. They were given what was left of the 90 s, which was enough on the
    /// mini (about 25 s of rows after about 37 s) but not on GitHub's 3-core VM: on macos-26 (run 47082754809) the
    /// rows began at 67.2 s and five of them were "not run" for lack of budget; on macos-15 (run 47080291330) they
    /// began at 55.7 s. Measured on the mini (lane-plci, forced diagnostics): plugin rows 30.1 s in all (escape
    /// 5.8, reload 5.2, watchdog 4.0); the 26 run's escape took 7.8 s against 6.2 here. 75 s is about twice the
    /// mini's rows plus the diagnostics' worst case (layer probe and crash reports, about 20 s). WINDOW (2.3): 95 s.
    /// The rows since (setflow 15.5 s, play 9.2 s) left 12 s of the 75 for plugins-window, which needs 16.
    /// SOUNDS (2.3): 111 s, for plugins-sounds (14; 4.6 s measured). 2.5: 131 s, for plugins-songs (SONGMAKE, 10) and
    /// plugins-surround (SURROUND, 10). 2.6: 141 s, for plugins-update (PLUGAUTO, 10). 2.8: 155 s, for plugins-packs (14). 2.9: 157 s (16).
    static let pluginBudget: TimeInterval = 157
    /// Lane PL8: the page rows after the plugin rows (RigSelfTestPageTasks: T8, T1, T2, T5, T7, T9), 37 s on the
    /// mini (from the gate row at 85.3 s to the last page row at 122.5 s; 53 s with the reported-only reload-release
    /// row phase 2c dropped): the floods 2 x 6 s, a page reload, the release window (up to 25 s, 6 to 11 s measured).
    static let pageBudget: TimeInterval = 75
    /// The watchdog: no result by then is `timedOut`. check.sh's outer timeout (341 s) stays above it.
    static var hardLimit: TimeInterval { budget + pluginBudget + pageBudget }
    /// The bridge minor the UI in app/js is written against (ENGINE_CONTRACT 6.2: 5 = CORE2B `get param`).
    static let requiredMinor = 5
    /// The fixture's marker song (native/apple/selftest/electron-backups); RIG_SELFTEST_IMPORT_MARKER overrides.
    static let defaultMarker = "E4 self-test import"

    static var requested: Bool {
        CommandLine.arguments.contains("--self-test") || ProcessInfo.processInfo.environment["RIG_SELFTEST"] == "1"
    }

    private static var delegate: RigSelfTestDelegate?

    /// Runs the self-test instead of the SwiftUI app. Never returns: the runner exits the process.
    /// @MainActor like its caller (RigEntry.main): NSApplication and its delegate protocol are main-actor APIs, so
    /// this keeps the call legal under any concurrency checking level (E4 review E3).
    @MainActor
    static func run() -> Never {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory) // no Dock icon, no menu bar; windows still work
        let d = RigSelfTestDelegate()
        delegate = d
        app.delegate = d
        app.run()
        exit(1) // not reached: the runner calls exit
    }
}

final class RigSelfTestDelegate: NSObject, NSApplicationDelegate {
    private var runner: RigSelfTestRunner?
    func applicationDidFinishLaunching(_ notification: Notification) {
        let r = RigSelfTestRunner()
        runner = r
        r.start()
    }
}

/// The result, shared with the watchdog thread (hence the lock). Printed exactly once.
final class RigSelfTestReport {
    private let lock = NSLock()
    private var checks: [[String: Any]] = []
    private var sections: [String: Any] = [:]
    private var printed = false
    private let started = Date()
    private var lastAt = 0.01
    /// When the last check was reported (s since the start), for RigSelfTestHang.
    var lastCheckAt: TimeInterval { lock.lock(); defer { lock.unlock() }; return lastAt }

    /// Lane PL8 (skeptic S1): the environment the CI policy reads (RigSelfTestCI).
    private let env = ProcessInfo.processInfo.environment

    func check(_ name: String, _ ok: Bool, required asked: Bool = true, notRun: Bool = false, ms: Double? = nil,
               _ detail: String) {
        let (required, ciReported) = RigSelfTestCI.policy(name, required: asked, notRun: notRun, env: env)
        var c: [String: Any] = ["name": name, "ok": ok, "required": required, "detail": detail]
        if ciReported { c["marker"] = RigSelfTestCI.marker }
        if let ms { c["ms"] = (ms * 10).rounded() / 10 }
        // MAC26FIX: when it was reported (s since start): a timed-out run shows where its budget went (most phases
        // report no `ms`, and run 47007279280's 60 s had to be pieced together from NSLog timestamps)
        c["at"] = (elapsed * 100).rounded() / 100
        lock.lock(); checks.append(c); lastAt = elapsed; lock.unlock()
        let tag = ok ? "ok  " : (required ? "FAIL" : (ciReported ? "warn (\(RigSelfTestCI.marker))" : "warn"))
        FileHandle.standardError.write(Data("selftest: \(tag) \(name): \(detail)\n".utf8))
    }

    func set(_ key: String, _ value: Any) {
        lock.lock(); sections[key] = value; lock.unlock()
    }

    var elapsed: TimeInterval { Date().timeIntervalSince(started) }

    /// Prints the JSON line (once) and returns the exit code: 0 when every required check passed and none timed out.
    @discardableResult
    func finish(timedOut: Bool) -> Int32 {
        lock.lock()
        defer { lock.unlock() }
        if printed { return 1 }
        printed = true
        let failed = checks.filter { ($0["required"] as? Bool) == true && ($0["ok"] as? Bool) != true }
            .map { "\($0["name"] ?? "?"): \($0["detail"] ?? "")" }
        let pass = !timedOut && failed.isEmpty && !checks.isEmpty
        var out = sections
        out["tool"] = "worship-rig-selftest"
        out["schema"] = 1
        out["pass"] = pass
        out["timedOut"] = timedOut
        out["seconds"] = (elapsed * 100).rounded() / 100
        out["checks"] = checks
        out["failed"] = timedOut ? failed + ["timeout: no result within \(Int(RigSelfTest.hardLimit)) s"] : failed
        let opts: JSONSerialization.WritingOptions = [.sortedKeys]
        let data = (try? JSONSerialization.data(withJSONObject: out, options: opts))
            ?? Data(#"{"pass":false,"tool":"worship-rig-selftest","failed":["report: not serialisable"]}"#.utf8)
        FileHandle.standardOutput.write(data + Data("\n".utf8))
        FileHandle.standardError.write(Data("selftest: \(pass ? "PASS" : "FAIL") in \(out["seconds"] ?? 0) s\n".utf8))
        return pass ? 0 : 1
    }
}

/// Full remote (step 8): the self-test's fake phone, a bus v2 WebSocket client on loopback. Every text frame it gets is
/// kept in `texts` (main thread); `closed` once the server closed it (a bye, a 4001).
final class RigSelfTestSocket {
    private(set) var texts: [String] = []
    private(set) var closed = false
    private let session: URLSession
    private var task: URLSessionWebSocketTask?

    /// `origin`: the server's Origin check (an absent Origin passes too; this one matches the Host).
    init(url: URL, origin: String) {
        session = URLSession(configuration: .ephemeral)
        var req = URLRequest(url: url, timeoutInterval: 5)
        req.setValue(origin, forHTTPHeaderField: "Origin")
        let t = session.webSocketTask(with: req)
        t.maximumMessageSize = 8 << 20 // remote-mac-skeptic N8: a snapshot of a bigger library still arrives
        task = t
        t.resume()
        receiveNext()
    }

    private func receiveNext() {
        guard let t = task else { return }
        t.receive { [weak self] result in
            DispatchQueue.main.async { self?.received(result) }
        }
    }

    private func received(_ result: Result<URLSessionWebSocketTask.Message, Error>) {
        switch result {
        case .success(let message):
            take(message)
            receiveNext()
        case .failure:
            closed = true
        }
    }

    private func take(_ message: URLSessionWebSocketTask.Message) {
        switch message {
        case .string(let text):
            texts.append(text)
        case .data(let data):
            texts.append(String(decoding: data, as: UTF8.self))
        @unknown default:
            break
        }
    }

    func send(_ text: String) {
        task?.send(.string(text)) { _ in }
    }

    /// The first frame (from index `start` on) that contains every one of `parts`, or nil.
    func find(_ parts: [String], from start: Int = 0) -> String? {
        guard start < texts.count else { return nil }
        for text in texts[start...] {
            var all = true
            for p in parts where !text.contains(p) {
                all = false
                break
            }
            if all { return text }
        }
        return nil
    }

    func close() {
        task?.cancel(with: .goingAway, reason: nil)
        task = nil
        session.invalidateAndCancel()
    }

    /// A frame as a dictionary ([:] when it isn't one).
    static func object(_ text: String?) -> [String: Any] {
        guard let text, let d = text.data(using: .utf8),
              let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { return [:] }
        return o
    }
}

/// Full remote (step 8): what the remote-v2 step found so far (its parts run one after another on the main thread).
final class RigSelfTestV2Run {
    var t = Date()
    var port = 0
    var token = ""
    var device = ""
    var check = 0
    var ws: RigSelfTestSocket?
    var parts: [String] = []
    var ok = true
    var lockParts: [String] = []
    var lockOK = true
    var powerCounts: [Int] = []
    /// METER: the meter feed's rate shown and ordered out (nil: the part did not run)
    var meterOK: Bool?
    var meterDetail = ""

    /// One finding: `name` ok or not, into the detail line.
    func note(_ name: String, _ good: Bool) {
        parts.append("\(name) \(good)")
        if !good { ok = false }
    }

    func lockNote(_ name: String, _ good: Bool) {
        lockParts.append("\(name) \(good)")
        if !good { lockOK = false }
    }

    var staticParts: [String] = []
    var staticOK = true
    // D52: the second phone and the approval; D56: the live chart edit
    var wsB: RigSelfTestSocket?
    var deviceB = ""
    var checkB = 0
    var d52Parts: [String] = []
    var d52OK = true
    var liveParts: [String] = []
    var liveOK = false

    func d52Note(_ name: String, _ good: Bool) {
        d52Parts.append("\(name) \(good)")
        if !good { d52OK = false }
    }

    func staticNote(_ name: String, _ good: Bool) {
        staticParts.append("\(name) \(good)")
        if !good { staticOK = false }
    }
}

/// Lane N8: what the hotkeys step found so far (its parts run one after another on the main thread).
final class RigSelfTestHotkeysRun {
    var t = Date()
    var parts: [String] = []
    var ok = true

    /// One finding: `name` ok or not, into the detail line.
    func note(_ name: String, _ good: Bool, _ extra: String = "") {
        parts.append(extra.isEmpty ? "\(name) \(good)" : "\(name) \(good) (\(extra))")
        if !good { ok = false }
    }
}

/// The steps, chained with callbacks on the main thread. Deliberately no async/await or @MainActor here: RigHost
/// uses none either, so the file compiles under the same (minimal) concurrency checking as the rest of the shell.
final class RigSelfTestRunner {
    private let report = RigSelfTestReport()
    private let hooks = RigSelfTestHooks()
    private var host: RigHost!
    private var window: NSWindow?
    private var pageTasksStep: RigSelfTestPageTasks? // lane PL8: kept while it runs
    private var tempRoot: URL?
    /// Keeps App Nap off for the run: an .accessory app with no visible window is a prime App Nap candidate, which
    /// coalesces timers (the polls below, the null output's nanosleep pacing). E4 review E4.
    private var activity: NSObjectProtocol?

    // page and bridge observations (main thread)
    private var finishedURL: URL?
    private var loadError: String?
    private var terminated = 0
    private var expectedKills = 0 // lane PL8: page-hidden-reload kills the main page's WebContent once, on purpose
    private var helloIds = Set<Int>()
    private var helloReply: [String: Any]?
    private var helloSentAt: Double?
    private var stateEvents: [[String: Any]] = []
    private var pageErrors: [String] = []
    private var pageErrorCount = 0
    private var httpErrors: [String] = []
    private var httpCount = 0
    private var commits = 0 // main-frame commits (lane N3)
    private var lastCommitURL: URL?
    private var patchRequests = 0 // rig://app/api/user-patches responses (lane N1: none while there is no pack)
    private var panicsOut = 0 // `play panic` messages the page posted (lane N5: the menu's Panic reached the core)
    private var importerStep: RigSelfTestImporter? // lane N6b, while it runs
    #if os(macOS)
    private var audioUnitsStep: RigSelfTestAudioUnits? // AUHOST (D90), while it runs
    #endif
    private var pluginsStep: RigSelfTestPlugins? // lane PL2, while it runs
    private var pluginRequests: [String] = [] // rig:// requests naming a plugin script (lane PL2: none while off)
    private var startedAt = Date() // set again in start(): the importer steps' deadline (n6b-skeptic T1)
    private let env = ProcessInfo.processInfo.environment

    private func ms(since t: Date) -> Double { Date().timeIntervalSince(t) * 1000 }

    func start() {
        startedAt = Date()
        let budget = Int(RigSelfTest.budget), plugins = Int(RigSelfTest.pluginBudget)
        FileHandle.standardError.write(Data(
            "selftest: start (pid \(getpid()), budget \(budget) s, then \(plugins) s for the plugin rows)\n".utf8))
        let report = self.report
        RigSelfTestHang.watch(report)
        Thread.detachNewThread {
            Thread.sleep(forTimeInterval: RigSelfTest.hardLimit)
            let code = report.finish(timedOut: true)
            _exit(code == 0 ? 1 : code) // a hung main thread must not keep the process alive
        }
        activity = ProcessInfo.processInfo.beginActivity(
            options: [.userInitiatedAllowingIdleSystemSleep, .latencyCritical], reason: "Worship Rig self-test")

        let tmp = FileManager.default.temporaryDirectory
            .appendingPathComponent("worship-rig-selftest-\(getpid())", isDirectory: true)
        tempRoot = tmp
        RigPaths.overrideRoot = tmp
        RigBackups.scanApplicationSupport = false

        hooks.pageFinished = { [weak self] url in if self?.finishedURL == nil { self?.finishedURL = url } }
        hooks.pageFailed = { [weak self] err in if self?.loadError == nil { self?.loadError = err } }
        hooks.pageCommitted = { [weak self] url in
            self?.commits += 1
            self?.lastCommitURL = url
        }
        hooks.contentTerminated = { [weak self] in self?.terminated += 1 }
        hooks.outgoing = { [weak self] body in self?.sawOutgoing(body) }
        hooks.incoming = { [weak self] batch in self?.sawIncoming(batch) }
        hooks.httpStatus = { [weak self] url, status in
            guard let self else { return }
            self.httpCount += 1
            if url.contains("/api/user-patches") { self.patchRequests += 1 }
            if url.contains("plugin"), self.pluginRequests.count < 50 { self.pluginRequests.append(url) }
            if status >= 400, self.httpErrors.count < 50 { self.httpErrors.append("\(status) \(url)") }
        }
        hooks.pageMessage = { [weak self] body in
            guard let self else { return }
            self.pageErrorCount += 1
            let d = body as? [String: Any]
            let line = "\(d?["kind"] ?? "?"): \(d?["text"] ?? body)"
            if self.pageErrors.count < 50 { self.pageErrors.append(line) }
            FileHandle.standardError.write(Data("selftest: page \(line)\n".utf8))
        }

        // lane N4: the pad folder exists before the host does, and RIG_PADS_DIR points at it (RigPads.restore at
        // launch, as 1.x main.js read it); never Ryan's saved folder (RigPads.persist is false here)
        if let pads = RigSelfTestPads.write(under: tmp) { setenv("RIG_PADS_DIR", pads.path, 1) }

        let t = Date()
        host = RigHost(selfTest: hooks) // creates the engine and starts loading rig://app/index.html
        report.check("engine", host.engine != nil, ms: ms(since: t),
                     host.engine != nil ? String(cString: rig_version_string()) : "rig_create failed (see stderr)")
        report.set("host", hostInfo())
        guard host.engine != nil else { return finish() }
        // lane N9: before the page's first updateInfo (after boot), so the checker it makes sees the fake feed
        host.update.feedURL = writeUpdateFeed(tmp)
        host.files.saveDir = tmp.appendingPathComponent("Saves", isDirectory: true) // lane N3: never a panel here

        // WKWebView needs a window to run like a visible page (timers, rAF); this one is transparent and ignores the
        // mouse unless RIG_SELFTEST_SHOW=1. On-screen rather than off-screen: an off-screen window counts as occluded,
        // and WebKit throttles occluded pages.
        window = makeHostWindow()
        stepLoad()
    }

    /// The window holding the main web view (also after `menubar-hidden` closed it: a new one takes the web view, as
    /// SwiftUI's openWindow does in the app).
    private func makeHostWindow() -> NSWindow {
        let show = env["RIG_SELFTEST_SHOW"] == "1"
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 800), styleMask: [.borderless],
                         backing: .buffered, defer: false)
        w.isReleasedWhenClosed = false
        w.isRestorable = false // nothing of this window in the app's saved state (Ryan's Mac shares the bundle id)
        w.contentView = host.webView
        w.alphaValue = show ? 1 : 0
        w.ignoresMouseEvents = !show
        if let screen = NSScreen.main { w.setFrameOrigin(screen.visibleFrame.origin) }
        w.orderFrontRegardless()
        return w
    }

    // MARK: observations

    private func sawOutgoing(_ body: Any) {
        let list = (body as? [Any]) ?? [body]
        for m in list {
            if let d = m as? [String: Any], (d["op"] as? String) == "play", (d["e"] as? String) == "panic" {
                panicsOut += 1
            }
            guard let d = m as? [String: Any], (d["op"] as? String) == "hello" else { continue }
            if let id = (d["id"] as? NSNumber)?.intValue { helloIds.insert(id) }
            if helloSentAt == nil { helloSentAt = report.elapsed * 1000 }
        }
    }

    private func sawIncoming(_ batch: [String]) {
        for text in batch {
            guard let obj = try? JSONSerialization.jsonObject(with: Data(text.utf8)) else { continue }
            visit(obj)
        }
    }

    private func visit(_ obj: Any) {
        if let a = obj as? [Any] { return a.forEach { visit($0) } }
        guard let d = obj as? [String: Any] else { return }
        if let re = (d["re"] as? NSNumber)?.intValue, helloIds.contains(re), helloReply == nil { helloReply = d }
        if (d["ev"] as? String) == "state", stateEvents.count < 20 { stateEvents.append(d) }
    }

    // MARK: steps

    /// Polls `cond` on the main thread every `every` s until it holds or `timeout` s pass.
    private func poll(_ timeout: TimeInterval, every: TimeInterval = 0.05, _ cond: @escaping () -> Bool,
                      _ done: @escaping (Bool) -> Void) {
        let deadline = Date().addingTimeInterval(timeout)
        func tick() {
            if cond() { return done(true) }
            if Date() >= deadline { return done(false) }
            DispatchQueue.main.asyncAfter(deadline: .now() + every) { tick() }
        }
        tick()
    }

    private func js(_ body: String, _ args: [String: Any], _ done: @escaping ([String: Any]?, String?) -> Void) {
        runJS(host.webView, body, args, done)
    }

    /// Lane N7: the same in the popover's web view.
    private func miniJS(_ body: String, _ args: [String: Any], _ done: @escaping ([String: Any]?, String?) -> Void) {
        guard let wv = host.menuBar.miniView else { return done(nil, "no popover web view") }
        runJS(wv, body, args, done)
    }

    private func runJS(_ wv: WKWebView, _ body: String, _ args: [String: Any],
                       _ done: @escaping ([String: Any]?, String?) -> Void) {
        wv.callAsyncJavaScript(body, arguments: args, in: nil, in: .page) { r in
            switch r {
            case .success(let v):
                guard let s = v as? String, let o = try? JSONSerialization.jsonObject(with: Data(s.utf8)),
                      let d = o as? [String: Any] else { return done(nil, "probe returned \(v)") }
                done(d, nil)
            case .failure(let e):
                done(nil, "\(e.localizedDescription) \((e as NSError).userInfo["WKJavaScriptExceptionMessage"] ?? "")")
            }
        }
    }

    private func stepLoad() {
        let t = Date()
        poll(20, { [self] in finishedURL != nil || loadError != nil || terminated > 0 }) { [self] _ in
            var ok = false
            var detail = "no didFinish within 20 s"
            if let url = finishedURL {
                ok = url.scheme == RigSchemeHandler.scheme
                detail = "\(url.absoluteString) loaded"
            } else if let err = loadError {
                detail = "navigation failed: \(err)"
            } else if terminated > 0 {
                detail = "web content process terminated"
            }
            report.check("load", ok, ms: ms(since: t), detail)
            if ok { stepHello() } else { finish() }
        }
    }

    private func stepHello() {
        let t = Date()
        poll(15, { [self] in helloReply != nil }) { [self] _ in
            guard let r = helloReply else {
                report.check("hello", false, ms: ms(since: t),
                             helloIds.isEmpty ? "the page never sent hello (is the engine a BridgeEngine?)"
                                              : "no reply to hello id \(helloIds.sorted())")
                return stepBoot()
            }
            let res = r["result"] as? [String: Any] ?? [:]
            let proto = (res["protocol"] as? NSNumber)?.intValue ?? -1
            let minor = (res["minor"] as? NSNumber)?.intValue ?? -1
            let need = RigSelfTest.requiredMinor
            let ok = (r["ok"] as? Bool) == true && proto == Int(RIG_BRIDGE_PROTOCOL) && minor >= need
            report.set("hello", res.isEmpty ? r : res)
            report.check("hello", ok, ms: ms(since: t),
                         "ok \(r["ok"] ?? "?"), protocol \(proto), minor \(minor) (need >= \(need)), "
                         + "engine \(res["engine"] ?? "?"), sampleRate \(res["sampleRate"] ?? "?")")
            stepBoot()
        }
    }

    private func stepBoot() {
        let t = Date()
        js(RigSelfTestScripts.bootProbe, ["timeoutMs": 25000]) { [self] d, err in
            guard let d else {
                report.check("boot", false, ms: ms(since: t), "probe failed: \(err ?? "?")")
                report.check("store", false, "not probed")
                return stepShell()
            }
            report.set("boot", d)
            let phase = d["phase"] as? String ?? "?"
            let kind = d["engineKind"] as? String ?? "?"
            let why = (d["readyError"] as? String).map { " (\($0))" } ?? ""
            report.check("boot", phase == "ok" && kind == "BridgeEngine", ms: ms(since: t),
                         "__rig.ready \(phase)\(why), engine \(kind), visibility \(d["visibility"] ?? "?")")
            let schema = (d["schema"] as? NSNumber)?.intValue ?? -1
            let songs = (d["songs"] as? NSNumber)?.intValue ?? 0
            let status = d["loadStatus"] as? String ?? "?"
            report.check("store", (d["store"] as? Bool) == true && schema == 2 && songs > 0
                         && (status == "ok" || status == "fresh"),
                         "__rig.store \((d["store"] as? Bool) == true ? "present" : "missing"), schema \(schema), "
                         + "\(songs) songs, load \(status), pristine \(d["pristine"] ?? "?")")
            stepShell()
        }
    }

    /// Lane N0: window.rig is the injected native shell, getInfo answers, __rigShell was merged (not replaced).
    private func stepShell() {
        js(RigSelfTestScripts.shellProbe, [:]) { [self] d, err in
            guard let d else {
                report.check("shell", false, "probe failed: \(err ?? "?")")
                return stepAudio()
            }
            report.set("shell", d)
            let want = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "?"
            let version = d["version"] as? String ?? "?"
            // separate lets: one long chain of optional comparisons can hit the type checker's time limit
            let isNative: Bool = (d["shell"] as? String) == "native"
            let notElectron: Bool = (d["isElectron"] as? Bool) == false
            let menuOK: Bool = (d["menu"] as? Bool) == true && (d["menuReady"] as? Bool) == true
            let merged: Bool = (d["merged"] as? Bool) == true
            let ok = isNative && notElectron && menuOK && merged && version == want
            report.check("shell", ok, "rig.shell \(d["shell"] ?? "?"), getInfo version \(version) (bundle \(want)), "
                         + "menu \(d["menu"] ?? "?"), menuReady \(d["menuReady"] ?? "?"), merged \(d["merged"] ?? "?")")
            stepAudio()
        }
    }

    private func stepAudio() {
        let t = Date()
        // at least 0.25 s of audio at 48 kHz
        poll(5, { [self] in host.nullSinkStats().frames >= 12000 }) { [self] _ in
            let s = host.nullSinkStats()
            let running = stateEvents.contains { ($0["state"] as? String) == "running" }
            let et = host.engine.map { rig_engine_time($0) } ?? 0
            let audio: [String: Any] = ["frames": s.frames, "renderErrors": s.errors, "lateBlocks": s.late,
                                        "sinkStarts": s.starts, "engineTime": et, "stateRunning": running,
                                        "states": stateEvents.compactMap { $0["state"] as? String }]
            report.set("audio", audio)
            let ets = String(format: "%.3f", et)
            report.check("audio", s.frames > 0 && s.errors == 0 && running, ms: ms(since: t),
                         "\(s.frames) frames on the null output (\(s.starts) start(s), \(s.errors) render errors, "
                         + "\(s.late) late blocks), engine time \(ets) s, state running: \(running)")
            if s.frames > 0 { stepNote() } else { stepMigration() }
        }
    }

    private func stepNote() {
        _ = host.nullSinkPeak(reset: true)
        // `input` first: it wakes a sleeping engine as a key press would (lowres2)
        host.post(Data(#"[{"v":1,"op":"play","e":"input"},{"v":1,"op":"play","e":"on","n":60,"vel":100}]"#.utf8))
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [self] in
            let peak = host.nullSinkPeak(reset: false)
            host.post(Data(#"{"v":1,"op":"play","e":"off","n":60}"#.utf8))
            // a non-finite peak (a blown-up render) must not make the whole report unserialisable: JSONSerialization
            // rejects inf/NaN, and the fallback line drops every check (E4 review E6)
            let finite = peak.isFinite
            let db = !finite ? 999 : peak > 0 ? 20 * log10(Double(peak)) : -200
            let note: [String: Any] = ["peak": finite ? Double(peak) : -1, "peakDb": (db * 10).rounded() / 10,
                                       "finite": finite]
            report.set("note", note)
            report.check("note", finite && db > -100, required: false, ms: 600,
                         finite ? "note 60 vel 100 on the current song: peak \(String(format: "%.1f", db)) dBFS"
                                : "note 60 vel 100: the output peak is not finite")
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [self] in stepMigration() }
        }
    }

    /// AUHOST (D90): RigSelfTestAudioUnits.swift. RIG_SELFTEST_AU=<n>: n song switches, then the end of the run.
    /// After the migration step: its two songs are edits, and the first-launch offer needs an untouched library.
    private func stepAudioUnits() {
        #if os(macOS)
        let soak = env["RIG_SELFTEST_AU"].flatMap(Int.init)
        let step = RigSelfTestAudioUnits(host: host, report: report, switches: min(200, soak ?? 4))
        audioUnitsStep = step
        step.run { [self] in
            audioUnitsStep = nil
            soak == nil ? stepPacks() : finish()
        }
        #else
        stepPacks()
        #endif
    }

    private func stepMigration() {
        guard let dir = env["RIG_ELECTRON_BACKUPS"], !dir.isEmpty else {
            report.set("migration", NSNull())
            return stepAudioUnits()
        }
        let t = Date()
        let marker = env["RIG_SELFTEST_IMPORT_MARKER"].flatMap { $0.isEmpty ? nil : $0 } ?? RigSelfTest.defaultMarker
        host.library.autoAnswer = true
        host.library.offerFirstLaunchImport { [self] outcome in
            guard outcome == "staged" else {
                let m: [String: Any] = ["dir": dir, "outcome": outcome]
                report.set("migration", m)
                report.check("migration", false, ms: ms(since: t), "first-launch offer from \(dir): \(outcome)")
                return stepAudioUnits()
            }
            js(RigSelfTestScripts.importProbe, ["marker": marker, "timeoutMs": 10000]) { [self] d, err in
                let hit = (d?["hit"] as? Bool) == true
                let schema = (d?["schema"] as? NSNumber)?.intValue ?? -1
                let probe: [String: Any] = d ?? ["error": err ?? "?"]
                let m: [String: Any] = ["dir": dir, "outcome": outcome, "probe": probe]
                report.set("migration", m)
                let songs = d?["songs"] ?? "?"
                let why = err ?? "probe \(probe)"
                report.check("migration", hit && schema == 2, ms: ms(since: t),
                             hit ? "imported '\(marker)' from \(dir): \(songs) songs, schema \(schema)"
                                 : "'\(marker)' not in the library after the import (\(why))")
                stepAudioUnits()
            }
        }
    }

    /// Lane N1: patch packs. RigPaths.userSampleRoots is <temp>/Samples here (missing until this step writes it).
    private func stepPacks() {
        let t = Date()
        let before = patchRequests
        // n4-skeptic: a packs failure goes on to pads (not files): pads needs no packs root
        guard let root = RigPaths.userSampleRoots.first else { return stepPads() }
        js(RigSelfTestScripts.packsProbe, ["phase": "export", "timeoutMs": 10000]) { [self] d, err in
            guard let files = d?["files"] as? [String: String] else {
                let why = err ?? String(describing: d ?? [:])
                report.check("packs", false, ms: ms(since: t), "export probe failed: \(why)")
                return stepPads()
            }
            do {
                for (rel, text) in files {
                    let url = root.appendingPathComponent(rel)
                    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(),
                                                            withIntermediateDirectories: true)
                    try Data(text.utf8).write(to: url)
                }
            } catch {
                report.check("packs", false, ms: ms(since: t),
                             "could not write the packs under \(root.path): \(error.localizedDescription)")
                return stepPads()
            }
            js(RigSelfTestScripts.packsProbe, ["phase": "check", "timeoutMs": 10000]) { [self] d, err in
                let probe: [String: Any] = d ?? ["error": err ?? "?"]
                report.set("packs", ["root": root.path, "requestsBeforePacks": before, "probe": probe] as [String: Any])
                let bank = (d?["bankSongs"] as? NSNumber)?.intValue ?? -1
                let errs = d?["errors"] as? [Any] ?? ["?"]
                let first = errs.first.map { ": \($0)" } ?? ""
                // n1-skeptic: one Bool per term (a long chain of Optional == literal terms is slow to type-check)
                let flagged = (d?["userPatches"] as? Bool) ?? false
                let inLibrary = (d?["autoInLibrary"] as? Bool) ?? false
                let added = (d?["addOk"] as? Bool) ?? false
                let ok: Bool = before == 0 && flagged && bank == 2 && inLibrary && added && errs.isEmpty
                report.check("packs", ok, ms: ms(since: t),
                             "\(before) pack request(s) before any pack; then userPatches \(d?["userPatches"] ?? "?"), "
                             + "\(d?["songs"] ?? "?") pack songs, \(bank) in the Song bank, auto song in library "
                             + "\(d?["autoInLibrary"] ?? "?"), Add to library \(d?["addOk"] ?? "?"), "
                             + "\(errs.count) error(s)\(first)")
                stepSamples()
            }
        }
    }

    /// Lane N2: My Samples sound. A generated WAV pack under <temp>/Samples; Rescan through window.rig (the shell's
    /// scan, manifest and rig_set_paths), the picker lists it, the core decodes it, and a note on it sounds.
    private func stepSamples() {
        let t = Date()
        guard let root = RigPaths.userSampleRoots.first else { return stepSamplesDelete() }
        js(RigSelfTestScripts.samplesProbe, ["phase": "export", "timeoutMs": 10000]) { [self] d, err in
            guard let files = d?["files"] as? [String: String] else {
                let why = err ?? String(describing: d ?? [:])
                report.check("samples", false, ms: ms(since: t), "export probe failed: \(why)")
                return stepSamplesDelete()
            }
            do {
                for (rel, b64) in files {
                    let url = root.appendingPathComponent(rel)
                    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(),
                                                            withIntermediateDirectories: true)
                    try (Data(base64Encoded: b64) ?? Data()).write(to: url)
                }
            } catch {
                report.check("samples", false, ms: ms(since: t),
                             "could not write the pack under \(root.path): \(error.localizedDescription)")
                return stepSamplesDelete()
            }
            js(RigSelfTestScripts.samplesProbe, ["phase": "check", "timeoutMs": 15000]) { [self] d, err in
                let probe: [String: Any] = d ?? ["error": err ?? "?"]
                let manifest = RigPaths.userSamplesManifest
                let written = FileManager.default.fileExists(atPath: manifest.path)
                report.set("samples", ["root": root.path, "manifest": manifest.path, "probe": probe] as [String: Any])
                let count = (d?["count"] as? NSNumber)?.intValue ?? -1
                let listed = (d?["listed"] as? Bool) ?? false
                let decoded = (d?["decoded"] as? Bool) ?? false
                let reloaded = (d?["reloaded"] as? Bool) ?? false
                let errs = d?["errors"] as? [Any] ?? ["?"]
                let group = (d?["group"] as? String) ?? "?"
                let ok: Bool = count == 1 && listed && decoded && reloaded && written && errs.isEmpty
                report.check("samples", ok, ms: ms(since: t),
                             "rescan: \(count) instrument(s), reloaded \(reloaded), \(errs.count) error(s); listed "
                             + "\(listed) (group \(group)), decoded by the core \(decoded), "
                             + "manifest written \(written)")
                guard decoded else { return stepSamplesDelete() }
                // the note: a baseline first (the song's drone or a tail may sound), then C4 on the new sampler
                _ = host.nullSinkPeak(reset: true)
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [self] in
                    let quiet = host.nullSinkPeak(reset: true)
                    let on = #"[{"v":1,"op":"play","e":"input"},{"v":1,"op":"play","e":"on","n":60,"vel":110}]"#
                    host.post(Data(on.utf8))
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [self] in
                        let peak = host.nullSinkPeak(reset: false)
                        host.post(Data(#"{"v":1,"op":"play","e":"off","n":60}"#.utf8))
                        let finite: Bool = peak.isFinite && quiet.isFinite
                        let db: Double = finite && peak > 0 ? 20 * log10(Double(peak)) : -200
                        let floorDb: Double = finite && quiet > 0 ? 20 * log10(Double(quiet)) : -200
                        let louder: Bool = finite && db > -100 && db > floorDb + 3
                        let note: [String: Any] = ["peakDb": (db * 10).rounded() / 10,
                                                   "floorDb": (floorDb * 10).rounded() / 10]
                        report.set("samplesNote", note)
                        report.check("samples-note", louder, required: false, ms: 1000,
                                     "C4 on user:n2-selftest-keys: peak \(String(format: "%.1f", db)) dBFS over a "
                                     + "\(String(format: "%.1f", floorDb)) dBFS floor")
                        stepSamplesDelete()
                    }
                }
            }
        }
    }

    /// Lane DELSOUNDS: delete one sound inside a category pack through the page (RigSamples → rig_hostkit), into
    /// <temp>/Trash; refusals for a path and an unknown id; the Rescan lists what is left.
    private func stepSamplesDelete() {
        let t = Date()
        guard let root = RigPaths.userSampleRoots.first, let temp = RigPaths.overrideRoot else { return stepPads() }
        let pack = root.appendingPathComponent("DS Cat \u{00DC}", isDirectory: true)
        let trash = temp.appendingPathComponent("Trash", isDirectory: true)
        let inst = { (id: String) -> String in
            #"{"id":"\#(id)","name":"\#(id) \u00dc","ext":"wav","layers":[{"dir":"\#(id)/v","notes":["C4"]}]}"#
        }
        do {
            for id in ["ds-a", "ds-b"] {
                let dir = pack.appendingPathComponent(id).appendingPathComponent("v")
                try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                try Data("not audio".utf8).write(to: dir.appendingPathComponent("C4.wav"))
                try Data(#"{"slug":"\#(id)"}"#.utf8).write(to: pack.appendingPathComponent(id)
                    .appendingPathComponent(".done.json"))
            }
            let list = #"{"note":"self-test","instruments":["# + inst("ds-a") + "," + inst("ds-b") + "]}"
            try Data(list.utf8).write(to: pack.appendingPathComponent("manifest.json"))
        } catch {
            report.check("samples-delete", false, ms: ms(since: t), "could not write the pack: \(error)")
            return stepPads()
        }
        js(RigSelfTestScripts.samplesDeleteProbe, ["timeoutMs": 15000]) { [self] d, err in
            let probe: [String: Any] = d ?? ["error": err ?? "?"]
            report.set("samplesDelete", probe)
            let fm = FileManager.default
            let result = d?["result"] as? [String: Any] ?? [:]
            let trashed = (result["trashed"] as? [[String: Any]] ?? []).compactMap { $0["id"] as? String }
            let refused = (result["refused"] as? [[String: Any]] ?? []).count
            let before = d?["before"] as? [String] ?? []
            let after = d?["after"] as? [String] ?? []
            let binned = (try? fm.contentsOfDirectory(atPath: trash.path)) ?? []
            var left: [String] = []
            if let data = try? Data(contentsOf: pack.appendingPathComponent("manifest.json")),
               let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let l = o["instruments"] as? [[String: Any]] {
                left = l.compactMap { $0["id"] as? String }
            }
            let folderGone = !fm.fileExists(atPath: pack.appendingPathComponent("ds-a").path)
            let otherKept = fm.fileExists(atPath: pack.appendingPathComponent("ds-b/v/C4.wav").path)
            let n2Kept = fm.fileExists(atPath: root.appendingPathComponent("N2 Keys \u{00DC}/manifest.json").path)
            let ok: Bool = before.contains("user:ds-a:true") && trashed == ["user:ds-a"] && refused == 2
                && folderGone && otherKept && n2Kept && left == ["ds-b"]
                && binned.contains { $0.hasSuffix(" ds-a") } && binned.contains { $0.hasSuffix(" manifest.json") }
                && !after.contains("user:ds-a:true") && after.contains("user:ds-b:true")
                && after.contains("user:n2-selftest-keys:true") && (d?["reloaded"] as? Bool) == true
            report.check("samples-delete", ok, ms: ms(since: t),
                         "trashed \(trashed), \(refused) refused, folder gone \(folderGone), mate kept \(otherKept), "
                         + "N2 pack kept \(n2Kept), pack list \(left), temp Trash \(binned.count) item(s), "
                         + "after \(after)")
            stepPads()
        }
    }

    /// Lane N4: My Pads. The folder RigSelfTestPads wrote and handed over through RIG_PADS_DIR (RigPads.restore):
    /// getInfo, listPads, the start-up attach and a Rescan; then (not required) the C pad in files mode sounds.
    private func stepPads() {
        let t = Date()
        guard let dir = RigSelfTestPads.dir else {
            report.check("pads", false, ms: 0, "the generated pad folder could not be written")
            return stepFiles()
        }
        js(RigSelfTestScripts.padsProbe, ["phase": "check", "timeoutMs": 8000]) { [self] d, err in
            let probe: [String: Any] = d ?? ["error": err ?? "?"]
            report.set("pads", ["dir": dir.path, "probe": probe] as [String: Any])
            let listed = d?["listed"] as? [String] ?? []
            let atStart = d?["atStart"] as? [String] ?? []
            let after = d?["afterRescan"] as? [String] ?? []
            let rescan = d?["rescan"] as? [String: Any]
            let count = (rescan?["count"] as? NSNumber)?.intValue ?? -1
            let total = (rescan?["total"] as? NSNumber)?.intValue ?? -1
            let root = d?["padsRoot"] as? String ?? "?"
            let rootOk: Bool = root == dir.path
            let listOk: Bool = listed == RigSelfTestPads.listed
            let attachOk: Bool = atStart == RigSelfTestPads.matched && after == RigSelfTestPads.matched
            let ok: Bool = rootOk && listOk && attachOk && count == 3 && total == 4
            report.check("pads", ok, ms: ms(since: t),
                         "padsRoot \(rootOk ? "is the folder" : root); listPads \(listed.count) file(s) "
                         + "\(listOk ? "as expected" : listed.joined(separator: ", ")); attached at start "
                         + "\(atStart.count), after Rescan \(after.count) (\(count) of \(total) matched)")
            guard ok else { return stepFiles() }
            js(RigSelfTestScripts.padsProbe, ["phase": "play", "timeoutMs": 2000]) { [self] _, _ in
                _ = host.nullSinkPeak(reset: true)
                // the play phase set the key fade to 1 s (the song default is 4 s, n4-skeptic): read after it
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.6) { [self] in
                    _ = host.nullSinkPeak(reset: true)
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [self] in
                        let peak = host.nullSinkPeak(reset: false)
                        let db: Double = peak.isFinite && peak > 0 ? 20 * log10(Double(peak)) : -200
                        report.set("padsNote", ["peakDb": (db * 10).rounded() / 10] as [String: Any])
                        report.check("pads-note", db > -100, required: false, ms: 2100,
                                     "drone files mode in C (C pad.wav): peak \(String(format: "%.1f", db)) dBFS")
                        js(RigSelfTestScripts.padsProbe, ["phase": "stop", "timeoutMs": 2000]) { [self] _, _ in
                            stepFiles()
                        }
                    }
                }
            }
        }
    }

    /// Lane N3 (B2, n0-skeptic O1): exports during a recording never load a page; the saved bytes are exact.
    private func stepFiles() {
        let t = Date()
        guard let dir = host.files.saveDir else { return stepRemote() }
        let commits0 = commits
        let url0 = host.webView.url
        js(RigSelfTestScripts.filesProbe, ["timeoutMs": 8000]) { [self] d, err in
            // the WKDownload lands asynchronously: wait for it (E2: up to 5 s, polled, was a fixed 1.5 s)
            waitForFile(dir.appendingPathComponent("N3 download.json"), within: 5.0) { [self] in
                let probe: [String: Any] = d ?? ["error": err ?? "?"]
                let text = d?["text"] as? String ?? ""
                let want = Data(text.utf8)
                let saved = (try? Data(contentsOf: dir.appendingPathComponent("N3 self-test \u{e9}.json"))) ?? Data()
                let clicked = (try? Data(contentsOf: dir.appendingPathComponent("N3 click.json"))) ?? Data()
                let downloaded = (try? Data(contentsOf: dir.appendingPathComponent("N3 download.json"))) ?? Data()
                let names = ((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []).sorted()
                let sameURL: Bool = host.webView.url == url0
                let noCommit: Bool = commits == commits0
                let samePage: Bool = (d?["samePage"] as? Bool) == true && (d?["samePageAfter"] as? Bool) != false
                let saveOK: Bool = !want.isEmpty && saved == want
                let clickOK: Bool = !want.isEmpty && clicked == want
                let ok = saveOK && clickOK && sameURL && noCommit && samePage
                let n = commits - commits0
                let urlNow: String = host.webView.url?.absoluteString ?? "nil"
                let info: [String: Any] = ["dir": dir.path, "files": names, "commits": n, "url": urlNow,
                                           "lastCommit": lastCommitURL?.absoluteString ?? "nil", "probe": probe]
                report.set("files", info)
                // one interpolation per literal: long chains of optional / ternary terms are slow to type-check
                let saveWord: String = saveOK ? "exact bytes" : "missing or different"
                let clickWord: String = clickOK ? "exact bytes" : "missing or different"
                let urlWord: String = sameURL ? "unchanged" : "changed to \(urlNow)"
                var detail = "saveText \(saveWord), <a download> click \(clickWord), \(n) commit(s)"
                detail += ", URL \(urlWord), same page \(samePage), files \(names)"
                let fileWarns: Int = (d?["fileWarns"] as? [Any])?.count ?? 0
                detail += ", \(fileWarns) listener warning(s) (see files.probe.fileWarns)"
                report.check("files", ok, ms: ms(since: t), detail)
                let started: Bool = (d?["recStarted"] as? Bool) == true
                let still: Bool = (d?["stillRecording"] as? Bool) == true
                let recErr: String = (d?["recError"] as? String) ?? "no error"
                let stillWord: String = still ? "kept running" : "STOPPED"
                let recDetail: String = started ? "the recording \(stillWord) through the exports"
                                                : "no recording started (\(recErr)): not checked"
                report.check("files-recording", started && still, required: started, recDetail)
                report.check("files-download", !want.isEmpty && downloaded == want, required: false,
                             "handOff's <a download> as a WKDownload: \(downloaded.count) of \(want.count) bytes")
                stepSetlistFile(dir)
            }
        }
    }

    /// SHARE (D110): a .rigset opened from outside shows what is in it; nothing is added.
    private func stepSetlistFile(_ dir: URL) {
        let t = Date()
        let url = dir.appendingPathComponent("Self-test.rigset")
        let text = #"{"app":"worship-rig","kind":"setlist","schema":1000,"songs":{},"shared":{"schema":2,"songs":{"s1":"#
            + #"{"name":"Self-test song","patch":{"slots":[null]}}},"songOrder":["s1"],"setlists":{"set1":{"name":"Self-test","songIds":["s1"]}},"#
            + #""setlistOrder":["set1"],"sounds":{}}}"#
        try? Data(text.utf8).write(to: url)
        host.library.handleOpen(url)
        js(RigSelfTestScripts.setlistProbe, ["timeoutMs": 8000]) { [self] d, err in
            let names = d?["names"] as? [String] ?? []
            let ok = (d?["open"] as? Bool) == true && (d?["gone"] as? Bool) == true && (d?["share"] as? Bool) == true
                && names == ["Self-test song"]
            let open = (d?["open"] as? Bool) == true
            report.check("setlist-file", ok, ms: ms(since: t),
                         "dialog \(open), songs \(names.joined(separator: ", ")) \(err ?? "")")
            stepSunday()
        }
    }

    /// 2.13: the Tone knob, "Ready for Sunday?" and "Even out this set" (with setlist-file: the release's four features).
    private func stepSunday() {
        js(RigSelfTestScripts.sundayProbe, ["timeoutMs": 15000]) { [self] d, err in
            for (part, row) in [("knob", "tone-knob"), ("ready", "ready-for-sunday"), ("even", "even-out")] {
                let r = d?[part] as? [String: Any] ?? [:]
                let said = r.filter { $0.key != "ok" && $0.key != "ms" }.sorted { $0.key < $1.key }.map { "\($0.key) \($0.value)" }
                report.check(row, (r["ok"] as? Bool) == true, ms: (r["ms"] as? NSNumber)?.doubleValue ?? 0,
                             said.joined(separator: ", ") + (err.map { " \($0)" } ?? ""))
            }
            stepRemote()
        }
    }

    /// E2: calls `done` on main once `url` exists with some bytes, or after `within` seconds (polled every 100 ms).
    private func waitForFile(_ url: URL, within: TimeInterval, _ done: @escaping () -> Void) {
        let end = Date().addingTimeInterval(within)
        func poll() {
            let size = ((try? FileManager.default.attributesOfItem(atPath: url.path))?[.size] as? NSNumber)?.intValue
            if (size ?? 0) > 0 || Date() >= end { return done() }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { poll() }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { poll() }
    }

    /// Remote lane (D45): rig_remote on loopback through RigBus (the same calls Settings › Remote makes, without its
    /// UserDefaults key): the page over HTTP, pairing with the code, a PANIC from the "phone" reaching the page's
    /// rig.onBusCommand with via:"remote", and Lock-free state from the controller; then (UI skeptic N9) a Lock state
    /// refuses a command, and once stopped the port is closed (a request gets no HTTP answer at all).
    private func stepRemote() {
        let t = Date()
        js(RigSelfTestScripts.remoteProbe, ["phase": "listen"]) { [self] d, err in
            let ready: Bool = (d?["listening"] as? Bool) == true && (d?["remote"] as? Bool) == true
            guard ready, let port = host.bus.startForTest() else {
                report.check("remote", false, "not ready: probe \(d ?? [:]) \(err ?? ""), or rig_remote did not start")
                return stepRemoteV2()
            }
            let info = host.bus.info() as? [String: Any] ?? [:]
            let code = info["code"] as? String ?? ""
            let call = remoteCall("http://127.0.0.1:\(port)")
            call("/", nil, nil) { [self] pageStatus, page in
                call("/api/pair", "{\"code\":\"\(code)\"}", nil) { [self] pairStatus, pairBody in
                    let tok = (try? JSONSerialization.jsonObject(with: Data(pairBody.utf8)) as? [String: Any])?["token"]
                        as? String ?? ""
                    call("/api/state", nil, tok) { [self] stateStatus, stateBody in
                        call("/api/cmd", "{\"cmd\":\"panic\",\"id\":\"selftest1\"}", tok) { [self] cmdStatus, cmdBody in
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [self] in
                                js(RigSelfTestScripts.remoteProbe, ["phase": "read"]) { [self] r, _ in
                                    let seen = r?["seen"] as? [String] ?? []
                                    let gotPanic: Bool = seen.contains {
                                        $0.contains("\"panic\"") && $0.contains("\"remote\"")
                                    }
                                    let pageOK: Bool = pageStatus == 200 && page.contains("Worship Rig Remote")
                                    let paired: Bool = pairStatus == 200 && tok.count == 32
                                    let stateOK: Bool = stateStatus == 200 && stateBody.contains("\"ready\":true")
                                    let cmdOK: Bool = cmdStatus == 200 && cmdBody.contains("\"ok\":true")
                                    var detail = "port \(port): page \(pageStatus), pair \(pairStatus), "
                                    detail += "state \(stateStatus) (ready \(stateOK)), cmd \(cmdStatus), "
                                    detail += "page got PANIC via remote \(gotPanic)"
                                    let firstOK = pageOK && paired && stateOK && cmdOK && gotPanic
                                    report.set("remote", ["port": port, "seen": seen, "state": stateBody,
                                                          "addresses": info["addresses"] ?? []])
                                    stepRemoteLockAndStop(call, tok, firstOK, detail, t)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    /// The remote step's HTTP client: (path, POST body or nil, token or nil) → (status, 0 = no answer; body), main.
    private typealias RemoteCall = (String, String?, String?, @escaping (Int, String) -> Void) -> Void

    private func remoteCall(_ base: String) -> RemoteCall {
        return { path, body, token, done in
            var req = URLRequest(url: URL(string: base + path)!, timeoutInterval: 5)
            if let body {
                req.httpMethod = "POST"
                req.httpBody = Data(body.utf8)
                req.setValue("application/json", forHTTPHeaderField: "Content-Type") // JSON only (415 otherwise)
            }
            if let token { req.setValue(token, forHTTPHeaderField: "X-Rig-Token") }
            URLSession.shared.dataTask(with: req) { data, resp, _ in
                let st = (resp as? HTTPURLResponse)?.statusCode ?? 0
                let text = data.map { String(decoding: $0, as: UTF8.self) } ?? ""
                DispatchQueue.main.async { done(st, text) }
            }.resume()
        }
    }

    /// The remote step's end (UI skeptic N9): a state with locked:true (RigBus.publishLockedForTest, the path the
    /// page's own state takes) makes the server refuse nextSong with 'locked'; then stop, and the port is closed.
    private func stepRemoteLockAndStop(_ call: @escaping RemoteCall, _ tok: String, _ firstOK: Bool, _ detail0: String,
                                       _ t: Date) {
        // R11: the page's controller may publish (unlocked) between our locked state and the request, so up to 3
        // tries, each right after publishing the locked state again. droneOff: harmless if it does run (idempotent).
        func lockDone(_ lockOK: Bool, _ lockDetail: String) {
            host.bus.setEnabled(false)
            let off: Bool = (host.bus.info() as? [String: Any])?["on"] as? Bool == false
            call("/api/state", nil, tok) { [self] afterStatus, _ in
                let closed: Bool = afterStatus == 0
                var detail = detail0
                detail += ", Lock refuses \(lockOK) (\(lockDetail)), stopped \(off), port closed \(closed)"
                report.check("remote", firstOK && lockOK && off && closed, ms: ms(since: t), detail)
                stepRemoteV2()
            }
        }
        func attempt(_ n: Int) {
            let published = host.bus.publishLockedForTest()
            call("/api/cmd", "{\"cmd\":\"droneOff\",\"id\":\"selftest-lock\(n)\"}", tok) { st, body in
                let locked: Bool = published && st == 200 && body.contains("\"error\":\"locked\"")
                if !locked && n < 3 { return attempt(n + 1) }
                lockDone(locked, "\(st) \(body), try \(n)")
            }
        }
        attempt(1)
    }

    // MARK: full remote (step 8)

    /// The remote-v2 probe with every argument it reads (callAsyncJavaScript makes each a local; a missing one
    /// would be a ReferenceError).
    private func v2js(_ phase: String, _ device: String = "", check: Int = 0, want: Bool = false,
                      done: @escaping ([String: Any]) -> Void) {
        let args: [String: Any] = ["phase": phase, "device": device, "check": check, "want": want]
        js(RigSelfTestScripts.remoteV2Probe, args) { d, err in
            done(d ?? ["probeError": err ?? "no answer"])
        }
    }

    /// Polls the fake phone until a frame from `start` on has every one of `parts` (nil after `timeout` s).
    private func waitFrame(_ ws: RigSelfTestSocket, _ parts: [String], from start: Int = 0, timeout: TimeInterval = 3,
                           done: @escaping (String?) -> Void) {
        poll(timeout, { ws.find(parts, from: start) != nil }) { _ in done(ws.find(parts, from: start)) }
    }

    /// Full remote (REMOTE-FULL §9 step 8): Full remote on, the page's remote-host up, a fake phone pairs and says
    /// hello; then the trust, lock and remove parts below; Full remote off and the remote off at the end.
    private func stepRemoteV2() {
        let run = RigSelfTestV2Run()
        let bus = host.bus
        // remote-mac-skeptic S2: what the session dictionary said at launch (reported); then a known start: unlocked
        // (the .accessory runner may never become active, and an unreadable session counts as locked)
        let reading: Bool? = bus.sessionReading
        let readingText: String = reading.map { $0 ? "locked" : "unlocked" } ?? "unreadable (assumed locked)"
        report.check("remote-session-lock", reading != nil, required: false,
                     "CGSSessionScreenIsLocked at launch: \(readingText); screenLocked was \(bus.screenLocked)")
        bus.screenLockChanged(false)
        let err = bus.setV2ForTest(true) // the remote is off here (stepRemote stopped it): only the setting
        guard err == nil, let port = bus.startForTest() else {
            run.note("started (\(err ?? "rig_remote_start failed"))", false)
            return finishRemoteV2(run)
        }
        run.port = port
        run.powerCounts.append(RigPower.shared.count(.remote))
        let info = bus.info() as? [String: Any] ?? [:]
        run.note("v2 on", (info["v2"] as? Bool) == true && (info["fullRemote"] as? Bool) == true)
        let code = info["code"] as? String ?? ""
        v2js("host", want: true, done: { [self] h in
            run.note("page remote-host", (h["host"] as? Bool) == true && (h["members"] as? Bool) == true)
            let call = remoteCall("http://127.0.0.1:\(port)")
            remoteV2Static(run, call) { [self] in remoteV2Pair(run, call, code) }
        })
    }

    /// The static route with v2 on (REMOTE-FULL §4.12, step 4): `/` is the detector (not the basic page), `/full/`
    /// the full page with its build put in, and one `/v/<build>/…` file comes back 200.
    private func remoteV2Static(_ run: RigSelfTestV2Run, _ call: @escaping RemoteCall, _ next: @escaping () -> Void) {
        let build: String = RigBus.staticBuild
        call("/", nil, nil) { st1, root in
            let detector: Bool = st1 == 200 && root.contains("/full/") && !root.contains("Worship Rig Remote")
            run.staticNote("/ is the detector", detector)
            call("/full/", nil, nil) { st2, full in
                run.staticNote("/full/ with /v/\(build)/", st2 == 200 && full.contains("/v/\(build)/"))
                call("/v/\(build)/remote/full/remote.css", nil, nil) { st3, _ in
                    run.staticNote("/v/\(build)/remote/full/remote.css \(st3)", st3 == 200)
                    next()
                }
            }
        }
    }

    /// Pair over HTTP, then the fake phone's WebSocket: auth, hello → welcome, a snap the page built.
    private func remoteV2Pair(_ run: RigSelfTestV2Run, _ call: @escaping RemoteCall, _ code: String) {
        let port = run.port
        call("/api/pair", "{\"code\":\"\(code)\"}", nil) { [self] st, body in
            let tok = RigSelfTestSocket.object(body)["token"] as? String ?? ""
            run.note("paired", st == 200 && tok.count == 32)
            guard let url = URL(string: "ws://127.0.0.1:\(port)/ws"), !tok.isEmpty else {
                return finishRemoteV2(run)
            }
            run.token = tok
            let ws = RigSelfTestSocket(url: url, origin: "http://127.0.0.1:\(port)")
            run.ws = ws
            ws.send("{\"auth\":\"\(tok)\"}")
            waitFrame(ws, ["{"], done: { [self] first in
                run.note("authed", first != nil)
                ws.send("{\"t\":\"hello\",\"v\":2,\"name\":\"Self-test phone\"}")
                waitFrame(ws, ["\"t\":\"welcome\""], done: { [self] welcome in
                    let w = RigSelfTestSocket.object(welcome)
                    run.device = w["device"] as? String ?? ""
                    run.note("welcome control", !run.device.isEmpty && (w["tier"] as? String) == "control")
                    waitFrame(ws, ["\"t\":\"snap\""], done: { [self] snap in
                        run.note("snap from the page", snap != nil)
                        remoteV2Trust(run, ws)
                    })
                })
            })
        }
    }

    /// trust → pending with a check number (in info.requests too); a wrong number refused, the right one through
    /// rig.remote.allow (40-bus.js → RigBus.settingsAction → rig_remote_allow); tier trusted on the phone and in the
    /// page's map; then a trusted op and its patch and ack.
    private func remoteV2Trust(_ run: RigSelfTestV2Run, _ ws: RigSelfTestSocket) {
        guard !run.device.isEmpty else { return finishRemoteV2(run) }
        ws.send("{\"t\":\"trust\",\"want\":true}")
        waitFrame(ws, ["\"t\":\"trust\"", "\"pending\":true"], done: { [self] trust in
            run.check = (RigSelfTestSocket.object(trust)["check"] as? NSNumber)?.intValue ?? 0
            run.note("request with a check number", run.check >= 10)
            let info = host.bus.info() as? [String: Any] ?? [:]
            let reqs = info["requests"] as? [[String: Any]] ?? []
            var listed = false
            for r in reqs {
                let dev: String = (r["device"] as? String) ?? ""
                let n: Int = (r["check"] as? NSNumber)?.intValue ?? -1
                if dev == run.device && n == run.check { listed = true }
            }
            run.note("in info.requests", listed)
            let wrong = run.check == 99 ? 10 : run.check + 1
            v2js("allow", run.device, check: wrong, done: { [self] bad in
                run.note("a wrong number refused", (bad["ok"] as? Bool) == false)
                let mark = ws.texts.count
                v2js("allow", run.device, check: run.check, done: { [self] good in
                    run.note("Allow ok", (good["ok"] as? Bool) == true)
                    run.note("page map trusted", (good["tier"] as? String) == "trusted")
                    waitFrame(ws, ["\"t\":\"tier\"", "\"trusted\""], from: mark, done: { [self] tier in
                        run.note("phone told trusted", tier != nil)
                        remoteV2Op(run, ws)
                    })
                })
            })
        })
    }

    /// A trusted `op set` (settings.monoOutput flipped, then back): its patch and its ack reach the phone.
    private func remoteV2Op(_ run: RigSelfTestV2Run, _ ws: RigSelfTestSocket) {
        v2js("tier", run.device, done: { [self] t in
            let mono: Bool = (t["mono"] as? Bool) ?? false
            let flip = mono ? "false" : "true"
            let back = mono ? "true" : "false"
            let mark = ws.texts.count
            ws.send(Self.monoOp("st-op1", flip))
            waitFrame(ws, ["\"t\":\"ack\"", "\"st-op1\""], from: mark, done: { [self] ack in
                let a = RigSelfTestSocket.object(ack)
                run.note("op acked ok", (a["ok"] as? Bool) == true)
                let patch = ws.find(["\"t\":\"patch\"", "settings.monoOutput"], from: mark)
                run.note("its patch", patch != nil)
                ws.send(Self.monoOp("st-op2", back))
                waitFrame(ws, ["\"st-op2\""], from: mark, done: { [self] _ in remoteV2D52(run, ws) })
            })
        })
    }

    /// D52: a second fake phone B. It asks for full access and the Mac allows charts only (rig.remote.allowScope);
    /// as charts it writes the playing song's chart (D56: refused need-confirm without `live`, written at once with
    /// it); then it asks for full access again and phone A (full access, allowed at the Mac) approves it with the
    /// check from the `requests` list it got. B is removed at the end.
    private func remoteV2D52(_ run: RigSelfTestV2Run, _ wsA: RigSelfTestSocket) {
        let port = run.port
        let call = remoteCall("http://127.0.0.1:\(port)")
        let code: String = (host.bus.info() as? [String: Any])?["code"] as? String ?? ""
        call("/api/pair", "{\"code\":\"\(code)\"}", nil) { [self] st, body in
            let tok = RigSelfTestSocket.object(body)["token"] as? String ?? ""
            guard st == 200, !tok.isEmpty, let url = URL(string: "ws://127.0.0.1:\(port)/ws") else {
                run.d52Note("B paired", false)
                return remoteV2Lock(run, wsA)
            }
            let wsB = RigSelfTestSocket(url: url, origin: "http://127.0.0.1:\(port)")
            run.wsB = wsB
            wsB.send("{\"auth\":\"\(tok)\"}")
            waitFrame(wsB, ["{"], done: { [self] _ in
                wsB.send("{\"t\":\"hello\",\"v\":2,\"name\":\"Self-test guest\"}")
                waitFrame(wsB, ["\"t\":\"welcome\""], done: { [self] welcome in
                    run.deviceB = RigSelfTestSocket.object(welcome)["device"] as? String ?? ""
                    run.d52Note("B welcome", !run.deviceB.isEmpty)
                    wsB.send("{\"t\":\"trust\",\"want\":true,\"scope\":\"full\"}")
                    waitFrame(wsB, ["\"t\":\"trust\"", "\"pending\":true"], done: { [self] trust in
                        run.checkB = (RigSelfTestSocket.object(trust)["check"] as? NSNumber)?.intValue ?? 0
                        // CI 02e1e5c: A's Allow (remote-v2) was well under 1 s before, so the server answered
                        // TooSoon (decisionGapMs, busv2-review S2) and every D52 part after it failed
                        DispatchQueue.main.asyncAfter(deadline: .now() + Self.decisionGapWait) { [self] in
                            remoteV2AllowCharts(run, wsA, wsB)
                        }
                    })
                })
            })
        }
    }

    /// The server refuses a second Allow within decisionGapMs (1 s, remote_v2.h; busv2-review S2) of the last
    /// decision: the D52 part waits this long after remote-v2's own Allow before the Mac's allowScope.
    static let decisionGapWait: TimeInterval = 1.1

    /// D52: the Mac allows B's full request as charts only (rig.remote.allowScope); B hears its tier.
    private func remoteV2AllowCharts(_ run: RigSelfTestV2Run, _ wsA: RigSelfTestSocket, _ wsB: RigSelfTestSocket) {
        let markB = wsB.texts.count
        v2js("allowCharts", run.deviceB, check: run.checkB, done: { [self] r in
            let allowed: Bool = (r["ok"] as? Bool) == true
            let charts: Bool = (r["tier"] as? String) == "charts"
            let why: String = (r["error"] as? String).map { " (\($0))" } ?? ""
            run.d52Note("Mac allowed charts only" + (allowed ? "" : why), allowed && charts)
            waitFrame(wsB, ["\"t\":\"tier\"", "\"charts\""], from: markB, done: { [self] t in
                run.d52Note("B told charts", t != nil)
                remoteV2Live(run, wsA, wsB)
            })
        })
    }

    /// D56: B's chart write for the song on the Mac's screen needs `live` (the page's "Update it live?"): without it
    /// the Mac answers need-confirm and keeps its chart; with it the chart is written at once (not required: it needs
    /// the song to be playing here).
    private func remoteV2Live(_ run: RigSelfTestV2Run, _ wsA: RigSelfTestSocket, _ wsB: RigSelfTestSocket) {
        v2js("playing", done: { [self] p in
            let songId: String = p["songId"] as? String ?? ""
            let playing: Bool = (p["state"] as? String) == "playing"
            let mark = wsB.texts.count
            let text = "[C]Self-test [G]chart"
            let args: String = "[\"" + songId + "\",{\"text\":\"" + text + "\"}]"
            wsB.send("{\"t\":\"op\",\"id\":\"st-ch1\",\"op\":\"setChart\",\"args\":" + args + "}")
            waitFrame(wsB, ["\"t\":\"ack\"", "\"st-ch1\""], from: mark, done: { [self] ack in
                let asked: Bool = ack?.contains("\"need-confirm\"") == true
                v2js("chart", done: { [self] h in
                    let kept: Bool = (h["text"] as? String) != text
                    let mark2 = wsB.texts.count
                    wsB.send("{\"t\":\"op\",\"id\":\"st-ch2\",\"op\":\"setChart\",\"args\":" + args
                        + ",\"live\":true}")
                    // MAC26FIX: the ack frame, not the first one naming st-ch2: a written chart's patch goes out
                    // first, tagged `cause: "st-ch2"` (remote-host.js receive: "the changes they make go out tagged
                    // with this device, before the ack"), so matching the id alone read the patch as the ack
                    waitFrame(wsB, ["\"t\":\"ack\"", "\"st-ch2\""], from: mark2, done: { [self] ack2 in
                        let acked: Bool = ack2?.contains("\"ok\":true") == true
                        v2js("chart", done: { [self] a in
                            let written: Bool = (a["text"] as? String) == text
                            run.liveParts = ["playing \(playing)", "asked first \(asked)", "Mac chart kept \(kept)",
                                             "live acked \(acked)", "written live \(written)"]
                            run.liveOK = playing && asked && kept && acked && written
                            // B's next `trust` waits out its 1-per-5-s bucket (B2.4), which also covers the 1 s
                            // decision gap (busv2-review S2) before the phone's approval
                            DispatchQueue.main.asyncAfter(deadline: .now() + 5.3) { [self] in
                                remoteV2Approve(run, wsA, wsB)
                            }
                        })
                    })
                })
            })
        })
    }

    /// D52: B (made control; the Mac's cap stays) asks for charts & notes; A gets the `requests` list (picks, never
    /// which is the check) and allows B with the check; B is charts, info's lastApproval names A, B's row says
    /// approvedBy A. Then B is removed.
    private func remoteV2Approve(_ run: RigSelfTestV2Run, _ wsA: RigSelfTestSocket, _ wsB: RigSelfTestSocket) {
        // REVIEW-7 N7-2: the Mac's charts grant capped B ("Mac: charts only": no phone may raise it to full), so B is
        // made control here and asks a phone for charts & notes (within the cap)
        v2js("control", run.deviceB, done: { [self] c in
            let capped: Bool = Self.macLimited(host, run.deviceB)
            run.d52Note("B made control (Mac cap shown)", (c["ok"] as? Bool) == true && capped)
            remoteV2PhoneAllow(run, wsA, wsB)
        })
    }

    /// The `macLimited` flag of a device row in info (REVIEW-7 N7-2).
    private static func macLimited(_ host: RigHost, _ device: String) -> Bool {
        let info = host.bus.info() as? [String: Any] ?? [:]
        let devices: [[String: Any]] = (info["devices"] as? [[String: Any]]) ?? []
        for dev in devices where (dev["id"] as? String) == device { return (dev["macLimited"] as? Bool) == true }
        return false
    }

    private func remoteV2PhoneAllow(_ run: RigSelfTestV2Run, _ wsA: RigSelfTestSocket, _ wsB: RigSelfTestSocket) {
        let markA = wsA.texts.count
        let markB = wsB.texts.count
        wsB.send("{\"t\":\"trust\",\"want\":true,\"scope\":\"charts\"}")
        let needle: String = "\"device\":\"" + run.deviceB + "\""
        waitFrame(wsA, ["\"t\":\"requests\"", needle], from: markA, done: { [self] list in
            run.d52Note("A got the request list", list != nil)
            let noCheck: Bool = list.map { !$0.contains("\"check\"") } ?? false
            run.d52Note("the list names no check", noCheck)
            let allow: String = "{\"t\":\"allow\",\"id\":\"st-ap1\",\"device\":\"" + run.deviceB
                + "\",\"check\":" + String(run.checkB) + "}"
            wsA.send(allow)
            waitFrame(wsA, ["\"st-ap1\""], from: markA, done: { [self] ack in
                run.d52Note("A's Allow acked ok", ack?.contains("\"ok\":true") == true)
                waitFrame(wsB, ["\"t\":\"tier\"", "\"charts\""], from: markB, done: { [self] t in
                    run.d52Note("B told charts", t != nil)
                    let info = host.bus.info() as? [String: Any] ?? [:]
                    let la = info["lastApproval"] as? [String: Any] ?? [:]
                    run.d52Note("lastApproval by A", (la["by"] as? String) == run.device)
                    var approvedBy = ""
                    let devices: [[String: Any]] = (info["devices"] as? [[String: Any]]) ?? []
                    for dev in devices where (dev["id"] as? String) == run.deviceB {
                        approvedBy = (dev["approvedBy"] as? String) ?? ""
                    }
                    run.d52Note("B approvedBy A", approvedBy == run.device)
                    v2js("remove", run.deviceB, done: { [self] _ in
                        wsB.close()
                        remoteV2Lock(run, wsA)
                    })
                })
            })
        })
    }

    /// A trusted `op set` of settings.monoOutput (on remote-ops' settings allowlist; harmless on the null output).
    private static func monoOp(_ id: String, _ value: String) -> String {
        return "{\"t\":\"op\",\"id\":\"" + id + "\",\"op\":\"set\",\"path\":\"settings.monoOutput\",\"value\":"
            + value + "}"
    }

    /// Make control, then the screen lock through RigBus's own handler: the page hears it, the phone's ctl says so,
    /// and a control command is refused 'locked' (R12); unlocked again.
    private func remoteV2Lock(_ run: RigSelfTestV2Run, _ ws: RigSelfTestSocket) {
        let mark = ws.texts.count
        v2js("control", run.device, done: { [self] c in
            run.lockNote("Make control", (c["ok"] as? Bool) == true && (c["tier"] as? String) == "control")
            waitFrame(ws, ["\"t\":\"tier\"", "\"control\""], from: mark, done: { [self] tier in
                run.lockNote("phone told control", tier != nil)
                let lockMark = ws.texts.count
                host.bus.screenLockChanged(true)
                v2js("locked", want: true, done: { [self] l in
                    run.lockNote("page screenLocked", (l["screenLocked"] as? Bool) == true)
                    let ctlParts: [String] = ["\"t\":\"ctl\"", "\"screenLocked\":true"]
                    waitFrame(ws, ctlParts, from: lockMark, done: { [self] ctl in
                        run.lockNote("ctl screenLocked", ctl != nil)
                        ws.send("{\"t\":\"cmd\",\"id\":\"st-lk\",\"cmd\":\"droneOff\"}")
                        waitFrame(ws, ["\"st-lk\""], from: lockMark, done: { [self] ack in
                            let a = RigSelfTestSocket.object(ack)
                            let refused: Bool = (a["ok"] as? Bool) == false && (a["error"] as? String) == "locked"
                            run.lockNote("control refused under the screen lock", refused)
                            host.bus.screenLockChanged(false)
                            v2js("locked", want: false, done: { [self] u in
                                run.lockNote("unlocked", (u["screenLocked"] as? Bool) == false)
                                remoteV2Meters(run, ws)
                            })
                        })
                    })
                })
            })
        })
    }

    /// METER (CONTRACT_CHANGES "METER: hidden-window meters"): the fake phone (control: levels only) subscribes to the
    /// output and slot 0; its `m` frames are counted for 2 s with the window shown, then for 2 s with it ordered out
    /// (WebKit throttles the hidden page's timers; the core's ticks pace the feed then). Unsubscribed after.
    /// meter-skeptic-2 N3: the ordered-out half counts only if the page said `document.hidden` at its start and its
    /// end; a 100 ms page timer over each span records whether the timers were throttled (if they were not ordered
    /// out, the rate there doesn't isolate the pulse, and the detail says so). No window: fail, not a shown-only pass.
    private func remoteV2Meters(_ run: RigSelfTestV2Run, _ ws: RigSelfTestSocket) {
        let frames: () -> Int = { ws.texts.reduce(0) { $0 + ($1.hasPrefix("{\"t\":\"m\"") ? 1 : 0) } }
        let span: TimeInterval = 2.0
        ws.send("{\"t\":\"sub\",\"meters\":{\"out\":true,\"slots\":[0]}}")
        // warm-up: the union reaches the page, its first read puts the bridge's meters at 30 Hz
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [self] in
            meterSpan(frames, span) { [self] shown, shownAt in
                guard let w = window else {
                    // meter-skeptic-2 N3: the shown rate alone proves nothing about the hidden window: fail
                    run.meterDetail = String(format: "shown %.1f/s; no window, ordered out not measured", shown)
                    run.meterOK = false
                    ws.send("{\"t\":\"sub\",\"meters\":null}")
                    return remoteV2Remove(run, ws)
                }
                w.orderOut(nil)
                // settle: rig:window-visible and the page's visibility follow the occlusion change
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [self] in
                    meterSpan(frames, span) { [self] hidden, hiddenAt in
                        w.orderFrontRegardless()
                        ws.send("{\"t\":\"sub\",\"meters\":null}")
                        remoteV2MetersJudge(run, shown: shown, shownAt: shownAt, hidden: hidden, hiddenAt: hiddenAt)
                        // meter-skeptic N4: let the window settle shown again, as stepWindow does
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [self] in remoteV2Remove(run, ws) }
                    }
                }
            }
        }
    }

    /// meter-skeptic-2 N3: one counted span of `remote-v2-meters`: the page's visibility and a 100 ms page timer
    /// started (remoteV2Probe 'meterwatch'), `m` frames counted for `span` s, then the page read again and its timer
    /// counted and stopped ('meterread'). `done(frames a second, [watch, read])`.
    private func meterSpan(_ frames: @escaping () -> Int, _ span: TimeInterval,
                           done: @escaping (Double, [[String: Any]]) -> Void) {
        v2js("meterwatch", done: { [self] watch in
            let n0 = frames()
            let t0 = Date()
            DispatchQueue.main.asyncAfter(deadline: .now() + span) { [self] in
                let rate: Double = Double(frames() - n0) / Date().timeIntervalSince(t0)
                v2js("meterread", done: { read in done(rate, [watch, read]) })
            }
        })
    }

    /// `remote-v2-meters`' verdict. ~15/s either way (METER_MS 66); the page timer alone gave 1.0/s ordered out.
    /// Margins for a slow runner's tick jitter (meter-skeptic S2): shown >= 8, ordered out >= 5. meter-skeptic-2 N3:
    /// and the page was hidden (`document.hidden`, visibilityState) when the ordered-out count started and ended. The
    /// shown span's page state is reported, not required: with the screen locked (or the display asleep) the "shown"
    /// window is hidden too, and its rate is then a second hidden measurement.
    private func remoteV2MetersJudge(_ run: RigSelfTestV2Run, shown: Double, shownAt: [[String: Any]],
                                     hidden: Double, hiddenAt: [[String: Any]]) {
        let isHidden: ([String: Any]) -> Bool = {
            ($0["hidden"] as? Bool) == true && ($0["visibility"] as? String) == "hidden"
        }
        let wasHidden: Bool = hiddenAt.count == 2 && hiddenAt.allSatisfy(isHidden)
        /// "page hidden/hidden, 100 ms timer 7 of 20 ticks in 2098 ms (throttled)" for one span, and whether throttled
        let page: ([[String: Any]]) -> (text: String, throttled: Bool) = { at in
            let ends: String = at.map { "\($0["visibility"] ?? "?")" }.joined(separator: "/")
            let read: [String: Any] = at.last ?? [:]
            let ticks: Int = (read["ticks"] as? NSNumber)?.intValue ?? -1
            let spanMs: Double = (read["spanMs"] as? NSNumber)?.doubleValue ?? 0
            let expected: Int = max(1, Int(spanMs / 100))
            // the same 70 % line as window-timers: fewer ticks than that means WebKit throttled the page's timers
            let throttled: Bool = ticks >= 0 && ticks * 10 < expected * 7
            var text = "page \(ends), 100 ms timer \(ticks) of \(expected) ticks in \(Int(spanMs)) ms "
            text += throttled ? "(throttled)" : "(not throttled)"
            if let e = at.compactMap({ $0["probeError"] }).first { text += ", probe: \(e)" }
            return (text, throttled)
        }
        run.meterOK = shown >= 8 && hidden >= 5 && wasHidden
        var detail = String(format: "m frames: shown %.1f/s (want >= 8), ordered out %.1f/s (want >= 5, ", shown,
                            hidden)
        detail += "and the page hidden at both ends: \(wasHidden)). Shown: \(page(shownAt).text). Ordered out: "
        detail += page(hiddenAt).text
        if wasHidden && !page(hiddenAt).throttled {
            detail += "; its timers were not throttled, so this run does not isolate the core's ticks"
        }
        run.meterDetail = detail
    }

    /// Remove (rig.remote.remove) → the phone gets bye "removed"; then Full remote off: the page's remote-host goes.
    private func remoteV2Remove(_ run: RigSelfTestV2Run, _ ws: RigSelfTestSocket) {
        let mark = ws.texts.count
        v2js("remove", run.device, done: { [self] r in
            run.note("Remove ok", (r["ok"] as? Bool) == true && r["tier"] is NSNull)
            waitFrame(ws, ["\"t\":\"bye\"", "\"removed\""], from: mark, done: { [self] bye in
                run.note("bye removed", bye != nil)
                run.powerCounts.append(RigPower.shared.count(.remote))
                let err = host.bus.setV2ForTest(false) // restarts the running server without v2
                let after = host.bus.info() as? [String: Any] ?? [:]
                let v2Gone: Bool = after["v2"] == nil
                run.note("v2 off", err == nil && v2Gone)
                v2js("host", want: false, done: { [self] h in
                    run.note("page remote-host gone", (h["host"] as? Bool) == false)
                    run.powerCounts.append(RigPower.shared.count(.remote))
                    let now: [String: Any] = (host.bus.info() as? [String: Any]) ?? [:]
                    let port: Int = (now["port"] as? Int) ?? run.port
                    let call = remoteCall("http://127.0.0.1:\(port)")
                    call("/", nil, nil) { [self] st, page in
                        run.staticNote("v2 off: / is the basic page", st == 200 && page.contains("Worship Rig Remote"))
                        finishRemoteV2(run)
                    }
                })
            })
        })
    }

    private func finishRemoteV2(_ run: RigSelfTestV2Run) {
        run.ws?.close()
        run.wsB?.close()
        host.bus.setEnabled(false)
        _ = host.bus.setV2ForTest(false)
        run.powerCounts.append(RigPower.shared.count(.remote))
        let started = !run.parts.isEmpty
        report.check("remote-v2", started && run.ok, ms: ms(since: run.t),
                     "port \(run.port), device \(run.device), check \(run.check): " + run.parts.joined(separator: ", "))
        report.check("remote-v2-lock", !run.lockParts.isEmpty && run.lockOK, run.lockParts.joined(separator: ", "))
        report.check("remote-v2-meters", run.meterOK == true, run.meterDetail.isEmpty ? "did not run" : run.meterDetail)
        report.check("remote-v2-d52", !run.d52Parts.isEmpty && run.d52OK,
                     "device \(run.deviceB), check \(run.checkB): " + run.d52Parts.joined(separator: ", "))
        report.check("remote-v2-live", run.liveOK, required: false, run.liveParts.joined(separator: ", "))
        report.check("remote-v2-static", run.staticParts.count == 4 && run.staticOK,
                     "build \(RigBus.staticBuild): " + run.staticParts.joined(separator: ", "))
        // held through both v2 restarts, released with the remote (counts: on, after bye, after v2 off, after off)
        let held: Bool = run.powerCounts.count == 4 && run.powerCounts.dropLast().allSatisfy { $0 == 1 }
        let released: Bool = run.powerCounts.last == 0
        report.check("remote-v2-power", held && released, "remote reason counts \(run.powerCounts)")
        stepUpdate()
    }

    // MARK: lane N9: the update check

    /// The bundle's major version (CFBundleShortVersionString "2.0.0" → 2; 0 when it doesn't read).
    private static var bundleMajor: Int {
        let v: String = RigUpdate.currentVersion
        let first: String = v.split(separator: ".").first.map { String($0) } ?? "0"
        return Int(first) ?? 0
    }

    /// The newest release of the bundle's line in the fake feed.
    private static var updateFeedLatest: String { "\(bundleMajor).999.0" }

    /// One release of the fake feed (the API's fields the page reads), with N10's two asset names.
    private static func feedRelease(_ tag: String, prerelease: Bool) -> [String: Any] {
        let base: String = RigUpdate.releasesPage
        let names: [String] = ["Worship-Rig-arm64.dmg", "Worship-Rig-arm64.zip",
                               "Worship-Rig-x64.dmg", "Worship-Rig-x64.zip"]
        let assets: [[String: Any]] = names.map { (name: String) -> [String: Any] in
            ["name": name, "browser_download_url": "\(base)/download/\(tag)/\(name)"]
        }
        return ["tag_name": tag, "draft": false, "prerelease": prerelease, "html_url": "\(base)/tag/\(tag)",
                "assets": assets]
    }

    /// <temp>/update-feed.json: a release list as the API orders it (newest first). Only `<major>.999.0` may count:
    /// the next major and the older one are other lines, the higher `<major>.1000.0` is a pre-release.
    private func writeUpdateFeed(_ dir: URL) -> URL? {
        let major: Int = Self.bundleMajor
        let list: [[String: Any]] = [
            Self.feedRelease("v\(major + 1).0.0", prerelease: false),
            Self.feedRelease("v\(major).1000.0", prerelease: true),
            Self.feedRelease("v\(major).999.0", prerelease: false),
            Self.feedRelease("v\(max(major - 1, 0)).999.0", prerelease: false),
        ]
        let url = dir.appendingPathComponent("update-feed.json")
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let data = try JSONSerialization.data(withJSONObject: list, options: [.sortedKeys])
            try data.write(to: url, options: .atomic)
        } catch {
            FileHandle.standardError.write(Data("selftest: update feed not written: \(error)\n".utf8))
            return nil
        }
        return url
    }

    /// Check now against the fake feed (see the header); then RigUpdate.safeOpenUrl against the page's verdicts.
    private func stepUpdate() {
        let t = Date()
        let fetches0: Int = host.update.fetchCount
        js(RigSelfTestScripts.updateProbe, [:]) { [self] d, err in
            guard let d else {
                report.check("update", false, "probe failed: \(err ?? "?")")
                return stepPower()
            }
            report.set("update", d)
            let latest: String = Self.updateFeedLatest
            let dmg: String = RigUpdate.releasesPage + "/download/v" + latest + "/Worship-Rig-\(RigUpdate.arch).dmg"
            let st: [String: Any] = (d["status"] as? [String: Any]) ?? [:]
            let state: String = (st["state"] as? String) ?? "?"
            let stateOK: Bool = state == "update"
            let latestOK: Bool = (st["latest"] as? String) == latest
            let currentOK: Bool = (st["current"] as? String) == RigUpdate.currentVersion
            let downloadOK: Bool = (st["downloadUrl"] as? String) == dmg
            let states: [String] = (d["states"] as? [String]) ?? []
            let sawChecking: Bool = states.contains("checking")
            let cacheOK: Bool = host.update.cachedLatest() == latest
            let dl: [String: Any] = (d["download"] as? [String: Any]) ?? [:]
            let opened: [String] = host.update.opened
            let downloadOpened: Bool = (dl["ok"] as? Bool) == true && opened.first == dmg
            let evil: [String: Any] = (d["evil"] as? [String: Any]) ?? [:]
            let other: [String: Any] = (d["otherPath"] as? [String: Any]) ?? [:]
            let refused: Bool = evil["error"] != nil && other["error"] != nil
            let onlyReleases: Bool = !opened.isEmpty && opened.allSatisfy { RigUpdate.safeOpenUrl($0) == $0 }
            let ok: Bool = stateOK && latestOK && currentOK && downloadOK && sawChecking && cacheOK && downloadOpened
                && refused && onlyReleases
            var detail = "state \(state), latest \(st["latest"] ?? "?") (want \(latest)), "
            detail += "current \(st["current"] ?? "?"), "
            detail += "download \(downloadOK), states \(states), cache \(cacheOK), opened \(opened.count) "
            detail += "(download first \(downloadOpened)), other host / path refused \(refused)"
            if let pe = d["probeError"] ?? d["error"] { detail += ", probe: \(pe)" }
            report.check("update", ok, ms: ms(since: t), detail)

            var mismatches: [String] = []
            let urls: [[String: Any]] = (d["urls"] as? [[String: Any]]) ?? []
            var accepted = 0
            for v in urls {
                let u: String = (v["u"] as? String) ?? ""
                if let href = v["js"] as? String {
                    accepted += 1
                    // the page hands Swift its normalised href: Swift must accept exactly that
                    if RigUpdate.safeOpenUrl(href) != href { mismatches.append("refused the page's \(href)") }
                } else if RigUpdate.safeOpenUrl(u) != nil {
                    mismatches.append("accepted \(u.prefix(120))")
                }
            }
            // reported only: Foundation's URL(string:) takes every href Swift accepts (updateOpen needs it to open)
            let parseFails: [String] = urls.compactMap { v -> String? in
                guard let href = v["js"] as? String, RigUpdate.safeOpenUrl(href) != nil else { return nil }
                return URL(string: href) == nil ? href : nil
            }
            report.check("update-url-parse", parseFails.isEmpty, required: false,
                         "URL(string:) on \(accepted) accepted hrefs: \(parseFails.count) nil \(parseFails.prefix(3))")
            // the page accepts these; Swift must refuse each (stricter by design)
            let stricter: [[String: Any]] = (d["stricter"] as? [[String: Any]]) ?? []
            for v in stricter {
                let u: String = (v["u"] as? String) ?? ""
                guard let href = v["js"] as? String else {
                    mismatches.append("the page refused \(u) (expected to accept it)")
                    continue
                }
                if RigUpdate.safeOpenUrl(href) != nil { mismatches.append("accepted the stricter case \(href)") }
            }
            // lane UPDURL: Swift's own vectors, independent of the page and of WebKit. Safari 26's WebKit
            // percent-encodes ^ in a path (WebKit bug 289083), so the stricter case's href can arrive raw or encoded;
            // both forms (either hex case) of each of | ^ [ ] must be refused, and plain hrefs still pass unchanged.
            let rel: String = RigUpdate.githubOrigin + RigUpdate.releasesPath
            let swiftRefuse: [String] = ["/a^b", "/a%5Eb", "/a%5eb", "/a|b", "/a%7Cb", "/a%7cb", "/[x]", "/a%5Bb",
                                         "/a%5Db", "/tag/v1%5E", "/download/%5B1%5D/x.dmg"].map { rel + $0 }
            let swiftAccept: [String] = [rel, rel + "/", rel + "/tag/v2.0.1", rel + "/tag/caf%C3%A9",
                                         rel + "/tag/v2.0.1+build.5", rel + "/download/v2.0.1/Worship-Rig-arm64.dmg"]
            for u in swiftRefuse where RigUpdate.safeOpenUrl(u) != nil { mismatches.append("Swift accepted \(u)") }
            for u in swiftAccept where RigUpdate.safeOpenUrl(u) != u { mismatches.append("Swift refused \(u)") }
            // the page's hrefs for the stricter cases and the host WebKit, so the next WebKit change shows in the log
            let stricterJS: [String] = stricter.map { v -> String in
                let href: String = (v["js"] as? String) ?? "null"
                return href.hasPrefix(rel) ? "…" + String(href.dropFirst(rel.count)) : href
            }
            let webkit = Bundle(identifier: "com.apple.WebKit")?.infoDictionary?["CFBundleVersion"] ?? "?"
            let first: String = mismatches.first ?? ""
            let urlsOK: Bool = urls.count >= 40 && accepted >= 7 && stricter.count == 5 && mismatches.isEmpty
            var urlsDetail = "\(urls.count) vectors, \(accepted) accepted by the page, "
            urlsDetail += "\(swiftRefuse.count + swiftAccept.count) Swift-only, \(mismatches.count) disagree"
            urlsDetail += mismatches.isEmpty ? "" : " (first: \(first))"
            urlsDetail += "; page hrefs of the stricter cases \(stricterJS) (WebKit \(webkit))"
            report.check("update-urls", urlsOK, urlsDetail)

            // the off switch: one request in the whole step (the Check now while on), none after switching off
            let fetches: Int = host.update.fetchCount - fetches0
            let off: [String: Any] = (d["off"] as? [String: Any]) ?? [:]
            let offDisabled: Bool = (off["enabled"] as? Bool) == false
            let onAgain: Bool = (d["onAgain"] as? Bool) == true
            let direct: [String: Any] = (d["offDirect"] as? [String: Any]) ?? [:]
            let swiftOff: Bool = (direct["error"] as? String) == "off"
            let offOK: Bool = fetches == 1 && offDisabled && swiftOff && onAgain && host.update.enabled
            var offDetail = "requests in the step \(fetches) (want 1: Check now while on, none while off), off via "
            offDetail += "\(d["offVia"] ?? "?"): enabled \(off["enabled"] ?? "?"), updateFetch past the page "
            offDetail += "\(direct["error"] ?? "answered") (want off), on again \(onAgain) "
            offDetail += "(Swift \(host.update.enabled))"
            report.check("update-off", offOK, offDetail)
            stepPower()
        }
    }

    // MARK: lane N5: power, menu, quit, window

    /// RigPower's reasons and the IOPM assertions: `display` since launch, `remote` exactly while the remote runs.
    private func stepPower() {
        let power = RigPower.shared
        let os0 = RigPower.osAssertionNames()
        let snap0 = power.snapshot()
        let port = host.bus.startForTest()
        let snapOn = power.snapshot()
        let osOn = RigPower.osAssertionNames()
        let remoteCountOn = power.count(.remote)
        host.bus.setEnabled(false)
        let snapOff = power.snapshot()
        let osOff = RigPower.osAssertionNames()
        let remoteCountOff = power.count(.remote)
        let policy = host.webView.configuration.preferences.inactiveSchedulingPolicy
        let policyOK: Bool = policy == WKPreferences.InactiveSchedulingPolicy.none
        let displayOK: Bool = power.count(.display) >= 1 && (snap0["displayAssertion"] as? Bool) == true
            && (snapOff["displayAssertion"] as? Bool) == true
        let remoteOK: Bool = port != nil && remoteCountOn == 1 && (snapOn["systemAssertion"] as? Bool) == true
            && remoteCountOff == 0 && (snapOff["systemAssertion"] as? Bool) == false
        let powerInfo: [String: Any] = ["before": snap0, "on": snapOn, "off": snapOff, "osBefore": os0, "osOn": osOn,
                                        "osOff": osOff, "port": port ?? -1]
        report.set("power", powerInfo)
        var detail = "display held \(displayOK), remote held only while on \(remoteOK) (port \(port ?? -1), "
        detail += "count on \(remoteCountOn) / off \(remoteCountOff)), inactiveSchedulingPolicy .none \(policyOK)"
        report.check("power", displayOK && remoteOK && policyOK, detail)
        let osDisplay: Bool = os0.contains(RigPower.displayName) && osOff.contains(RigPower.displayName)
        let osRemote: Bool = osOn.contains(RigPower.remoteName) && !osOff.contains(RigPower.remoteName)
        report.check("power-os", osDisplay && osRemote, required: false,
                     "IOPMCopyAssertionsByProcess: before \(os0), remote on \(osOn), off \(osOff)")
        stepMenu()
    }

    /// The page's N5 flags and the menu path: RigMenus.perform("panic") → __rigShell.menu → controller → core.
    private func stepMenu() {
        let t = Date()
        js(RigSelfTestScripts.appProbe, ["phase": "flags"]) { [self] d, err in
            let flags: [String: Any] = d ?? ["error": err ?? "?"]
            let owns: Bool = (d?["menuOwnsShortcuts"] as? Bool) == true
            let awake: Bool = (d?["keepsAwake"] as? Bool) == true
            let hooks: Bool = (d?["quitQuery"] as? Bool) == true && (d?["quitStop"] as? Bool) == true
                && (d?["windowVisible"] as? Bool) == true && (d?["stopRecording"] as? Bool) == true
            let listening: Bool = (d?["listening"] as? Bool) == true
            // the compiled table: the five 1.x shortcuts are bound on the Mac, ⌘←/⌘→ are not
            let want: [String: String] = ["panic": ".", "fadeOutAll": "f", "toggleView": "e", "record": "r",
                                          "openSettings": ","]
            var bound: [String: String] = [:]
            for item in RigMenus.all where RigMenus.shortcut(item) != nil {
                bound[item.id] = item.key.map { String($0) }
            }
            let tableOK: Bool = want.allSatisfy { bound[$0.key] == $0.value } && bound["nextSong"] == nil
                && Set(RigMenus.all.map { $0.id }).count == RigMenus.all.count
            let panics0 = panicsOut
            RigMenus.perform("panic", host: host)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [self] in
                js(RigSelfTestScripts.appProbe, ["phase": "menu"]) { [self] r, _ in
                    let seen = r?["seen"] as? [String] ?? []
                    let reached: Bool = seen == ["panic"]
                    let toCore: Bool = panicsOut > panics0
                    let menuInfo: [String: Any] = ["flags": flags, "seen": seen, "bound": bound]
                    report.set("menu", menuInfo)
                    var detail = "menuOwnsShortcuts \(owns), keepsAwake \(awake), quit hooks \(hooks), "
                    detail += "table \(tableOK) (\(bound.count) bound), Rig › Panic reached onMenu \(reached) "
                    detail += "(seen \(seen)), page sent play panic \(toCore)"
                    report.check("menu", owns && awake && hooks && listening && tableOK && reached && toCore,
                                 ms: ms(since: t), detail)
                    stepQuit()
                }
            }
        }
    }

    /// RigApp.prepareQuit twice with a recording running: Cancel keeps it; "Stop Recording and Quit" stops it, the WAV
    /// is written, the last backup too. The app does not quit (that is the delegate's reply, not called here).
    private func stepQuit() {
        let t = Date()
        let recDir = RigPaths.recordingsDir
        let wavs0 = Set(((try? FileManager.default.contentsOfDirectory(atPath: recDir.path)) ?? [])
            .filter { $0.lowercased().hasSuffix(".wav") })
        js(RigSelfTestScripts.appProbe, ["phase": "record", "timeoutMs": 4000]) { [self] d, err in
            let started: Bool = (d?["recording"] as? Bool) == true
            guard started else {
                let why: String = (d?["recError"] as? String) ?? err ?? "?"
                report.check("quit", false, required: false, "no recording started (\(why)): not checked")
                return stepWindow()
            }
            // CI 5d6994c: a 44-byte WAV (no frames). The take lasted only the Cancel / Quit round trips (WAVs of 44 to
            // 20524 bytes across runs), and the null output's late blocks can leave it empty. Quit once the new WAV
            // holds audio: the core's writer has drained frames to disk (its header refresh flushes within 1 s)
            let newWavBytes: () -> Int = {
                let fm = FileManager.default
                let names: [String] = ((try? fm.contentsOfDirectory(atPath: recDir.path)) ?? [])
                    .filter { $0.lowercased().hasSuffix(".wav") && !wavs0.contains($0) }
                let sizes: [Int] = names.compactMap {
                    (try? fm.attributesOfItem(atPath: recDir.appendingPathComponent($0).path))?[.size] as? Int
                }
                return sizes.max() ?? 0
            }
            poll(3, every: 0.05, { newWavBytes() > 44 }) { [self] audio in quitWhileRecording(t, recDir, wavs0, audio) }
        }
    }

    /// stepQuit's two quits (Cancel, then Stop Recording and Quit) on a take that already holds audio (`audio`:
    /// the WAV had frames within 3 s; reported).
    private func quitWhileRecording(_ t: Date, _ recDir: URL, _ wavs0: Set<String>, _ audio: Bool) {
        host.app.autoAnswer = false
        host.app.prepareQuit { [self] cancel in
            js(RigSelfTestScripts.appProbe, ["phase": "recording"]) { [self] still, _ in
                let kept: Bool = (still?["recording"] as? Bool) == true
                host.app.autoAnswer = true
                host.app.prepareQuit { [self] quit in
                    host.app.autoAnswer = nil
                    js(RigSelfTestScripts.appProbe, ["phase": "recording"]) { [self] after, _ in
                        let stoppedNow: Bool = (after?["recording"] as? Bool) == false
                        let fm = FileManager.default
                        let wavs = ((try? fm.contentsOfDirectory(atPath: recDir.path)) ?? [])
                            .filter { $0.lowercased().hasSuffix(".wav") && !wavs0.contains($0) }
                        let size: Int = wavs.compactMap {
                            (try? fm.attributesOfItem(atPath: recDir.appendingPathComponent($0).path))?[.size]
                                as? Int
                        }.max() ?? 0
                        let backup = quit.backupPath ?? ""
                        let backupOK: Bool = !backup.isEmpty && fm.fileExists(atPath: backup)
                        // n5-skeptic S4: Swift knew of the take from the core's own `rec` events too; S1: the
                        // core's `rec stop` went out anyway, and the core said stopped before the reply
                        let cancelOK: Bool = !cancel.proceed && cancel.asked && cancel.recording && kept
                            && cancel.coreRecording
                        let quitOK: Bool = quit.proceed && quit.asked && quit.stopped == true && stoppedNow
                            && size > 44 && quit.coreStopPosted && !quit.coreRecordingAtExit
                        let quitInfo: [String: Any] = ["cancel": cancel.dict, "quit": quit.dict, "wavs": wavs,
                                                       "wavBytes": size]
                        report.set("quit", quitInfo)
                        let stoppedWord: String = quit.stopped.map { $0 ? "true" : "false" } ?? "no answer"
                        let backupWord: String = backupOK ? backup : "missing"
                        var detail = "Cancel: stays \(!cancel.proceed), asked \(cancel.asked), still recording "
                        detail += "\(kept); Stop Recording and Quit: proceeds \(quit.proceed), stopped "
                        detail += "\(stoppedWord), page idle \(stoppedNow), "
                        detail += "new WAV \(size) bytes, last backup \(backupWord); core: recording seen "
                        detail += "\(cancel.coreRecording), rec stop posted \(quit.coreStopPosted), still "
                        detail += "recording at the reply \(quit.coreRecordingAtExit); audio in the take before "
                        detail += "quitting \(audio)"
                        report.check("quit", cancelOK && quitOK && backupOK, ms: ms(since: t), detail)
                        stepWindow()
                    }
                }
            }
        }
    }

    /// The window ordered out and in again: rig:window-visible both ways, and the hidden page's timer cadence.
    private func stepWindow() {
        guard let w = window else { return stepMenuBar() }
        js(RigSelfTestScripts.appProbe, ["phase": "watch"]) { [self] d, _ in
            let since = (d?["t"] as? NSNumber)?.doubleValue ?? 0
            w.orderOut(nil)
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) { [self] in
                js(RigSelfTestScripts.appProbe, ["phase": "read", "since": since]) { [self] hidden, _ in
                    let swiftHidden = host.app.visible
                    w.orderFrontRegardless()
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [self] in
                        js(RigSelfTestScripts.appProbe, ["phase": "read", "since": since]) { [self] shown, _ in
                            js(RigSelfTestScripts.appProbe, ["phase": "stop"]) { [self] _, _ in
                                let evH = hidden?["events"] as? [[String: Any]] ?? []
                                let evS = shown?["events"] as? [[String: Any]] ?? []
                                let wentHidden: Bool = evH.contains { ($0["visible"] as? Bool) == false }
                                let cameBack: Bool = (evS.last?["visible"] as? Bool) == true
                                let ticks = (hidden?["ticks"] as? NSNumber)?.intValue ?? 0
                                let spanMs = ((hidden?["t"] as? NSNumber)?.doubleValue ?? since) - since
                                let expected = max(1, Int(spanMs / 100))
                                let windowInfo: [String: Any] = ["hidden": hidden ?? [:], "shown": shown ?? [:],
                                                                 "swiftVisibleWhileHidden": swiftHidden]
                                report.set("window", windowInfo)
                                var detail = "ordered out: rig:window-visible false \(wentHidden) (Swift "
                                detail += "visible \(swiftHidden), document \(hidden?["visibility"] ?? "?")); "
                                detail += "ordered in: true \(cameBack)"
                                report.check("window-visible", wentHidden && cameBack, required: false, detail)
                                report.check("window-timers", ticks * 10 >= expected * 7, required: false,
                                             "100 ms timer while hidden: \(ticks) ticks of \(expected) in "
                                             + "\(Int(spanMs)) ms")
                                stepMenuBar()
                            }
                        }
                    }
                }
            }
        }
    }

    // MARK: lane N7: menu-bar mode, the popover, the hidden page, the login item

    /// `menubar-hidden`: commands with the window closed (required) and ordered out (reported), 150 ms apart.
    static let hiddenSendsClosed = 20
    static let hiddenSendsOrderedOut = 10
    static let hiddenSpacing: TimeInterval = 0.15
    /// The trailing-state deadline, from A's send to B's on the page's clock: under bus.js's own hold of a state that
    /// follows another within 250 ms (B goes out at A's send + 250 ms at the earliest), so only the shell's pump can
    /// meet it (n7-skeptic S3 b).
    static let trailingDeadlineMs: Double = 200
    /// Before A: no publish for this long (after an explicit flush), so A is a leading send (N7 CI follow-up).
    static let trailingQuietMs: Double = 300
    /// A trailing run whose quiet or A's send does not come is tried again, this many times in all.
    static let trailingAttempts = 3
    private var miniWindow: NSWindow?
    private var miniLoaded: URL?
    private weak var miniWeak: WKWebView?
    /// Every accepted publish during `menubar-hidden` (wall-clock ms, JSON text), from RigBus.onPublishForTest.
    private var published: [(Double, String)] = []
    private var masterBefore: Double?

    private static func nowMs() -> Double { Date().timeIntervalSince1970 * 1000 }

    /// A bus command as the popover sends it (RigBus.localCommand), master `value`.
    private func sendMaster(_ value: Double) {
        _ = host.bus.localCommand("{\"v\":1,\"type\":\"master\",\"value\":\(value)}")
    }

    /// The state RigBus holds now, parsed (nil before any).
    private func busStateNow() -> [String: Any]? {
        guard let text: String = host.bus.lastState else { return nil }
        let obj: Any? = try? JSONSerialization.jsonObject(with: Data(text.utf8))
        return obj as? [String: Any]
    }

    /// RigMenuBar with menu-bar mode on (no status item or Dock change here: managesApp is false): the popover's web
    /// view on mini.html in a transparent stand-in window, the state from the main page (seq), a selectMode from the
    /// popover's own bus reaching the controller and coming back, the status menu from the state and one of its items.
    private func stepMenuBar() {
        let t = Date()
        let bar = host.menuBar
        bar.onMiniFinished = { [weak self] url in if self?.miniLoaded == nil { self?.miniLoaded = url } }
        bar.apply(true)
        guard let wv = bar.ensureMiniView() else {
            report.check("menubar", false, "RigMenuBar.ensureMiniView gave no web view")
            return stepMenuBarTray()
        }
        miniWeak = wv
        // WebKit throttles a windowless view: an on-screen, transparent window stands in for the NSPopover's
        let show = env["RIG_SELFTEST_SHOW"] == "1"
        let mw = NSWindow(contentRect: NSRect(origin: .zero, size: RigMenuBar.popoverSize), styleMask: [.borderless],
                          backing: .buffered, defer: false)
        mw.isReleasedWhenClosed = false
        mw.isRestorable = false
        mw.contentView = wv
        mw.alphaValue = show ? 1 : 0
        mw.ignoresMouseEvents = !show
        if let screen = NSScreen.main {
            let vf = screen.visibleFrame
            mw.setFrameOrigin(NSPoint(x: vf.maxX - RigMenuBar.popoverSize.width, y: vf.minY))
        }
        mw.orderFrontRegardless()
        miniWindow = mw
        js(RigSelfTestScripts.menubarProbe, ["phase": "listen", "since": 0]) { [self] listen, _ in
            poll(10, { [self] in miniLoaded != nil }) { [self] _ in
                bar.miniBecameVisible(true) // what NSPopover's popoverDidShow calls
                let powerShown: [String: Any] = RigPower.shared.snapshot()
                let wait: [String: Any] = ["phase": "wait", "timeoutMs": 5000, "id": ""]
                miniJS(RigSelfTestScripts.miniProbe, wait) { [self] first, e in
                    let detail0: String = first == nil ? "popover probe failed: \(e ?? "?"); " : ""
                    stepMenuBarSelect(t, listen ?? [:], first ?? [:], powerShown, detail0)
                }
            }
        }
    }

    private func stepMenuBarSelect(_ t: Date, _ listen: [String: Any], _ first: [String: Any],
                                   _ powerShown: [String: Any], _ detail0: String) {
        let bar = host.menuBar
        let modes: [String] = first["modes"] as? [String] ?? []
        let cur: String = first["current"] as? String ?? ""
        let target: String = modes.first { $0 != cur } ?? cur
        let since: Double = Self.nowMs()
        let select: [String: Any] = ["phase": "select", "timeoutMs": 4000, "id": target]
        miniJS(RigSelfTestScripts.miniProbe, select) { [self] sel, _ in
            js(RigSelfTestScripts.menubarProbe, ["phase": "read", "since": since]) { [self] main, _ in
                // the status menu, built from the same state: "Now: …", the modes, then one item clicked
                let titles: [String] = bar.menu.items.map { $0.title }
                let checked: [String] = bar.menu.items.filter { $0.state == .on }.map { $0.title }
                let nextIndex: Int = bar.menu.indexOfItem(withTitle: "Next")
                let since2: Double = Self.nowMs()
                if nextIndex >= 0 { bar.menu.performActionForItem(at: nextIndex) }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [self] in
                    js(RigSelfTestScripts.menubarProbe, ["phase": "read", "since": since2]) { [self] after, _ in
                        let forge: [String: Any] = ["phase": "forge", "timeoutMs": 0, "id": ""]
                        miniJS(RigSelfTestScripts.miniProbe, forge) { [self] f, _ in
                            let r = MenuBarRead(first: first, listen: listen, select: sel ?? [:], main: main ?? [:],
                                                after: after ?? [:], forge: f ?? [:], titles: titles,
                                                checked: checked, nextIndex: nextIndex, cur: cur, target: target,
                                                powerShown: powerShown)
                            reportMenuBar(t, r, detail0)
                            stepMenuBarTray()
                        }
                    }
                }
            }
        }
    }

    /// What stepMenuBar saw (a struct, so the verdict below is short typed statements: n7-skeptic compile risk 3).
    private struct MenuBarRead {
        let first: [String: Any]
        let listen: [String: Any]
        let select: [String: Any]
        let main: [String: Any]
        let after: [String: Any]
        let forge: [String: Any]
        let titles: [String]
        let checked: [String]
        let nextIndex: Int
        let cur: String
        let target: String
        let powerShown: [String: Any]
    }

    private static func types(_ d: [String: Any]) -> [String] {
        let list: [[String: Any]] = d["cmds"] as? [[String: Any]] ?? []
        return list.compactMap { $0["type"] as? String }
    }

    private static func flag(_ d: [String: Any], _ k: String) -> Bool { (d[k] as? Bool) == true }

    private func reportMenuBar(_ t: Date, _ r: MenuBarRead, _ detail0: String) {
        let bar = host.menuBar
        let cmds: [String] = Self.types(r.main)
        let cmds2: [String] = Self.types(r.after)
        let forged: String = ((r.forge["reply"] as? [String: Any])?["error"] as? String) ?? ""
        let tr: [String: Any] = r.first["transport"] as? [String: Any] ?? [:]
        let loaded: Bool = miniLoaded?.path == RigMenuBar.miniPath
        let pageMembers: Bool = Self.flag(r.listen, "setMenuBarMode") && Self.flag(r.listen, "busPump")
        let pageOK: Bool = pageMembers && Self.flag(r.listen, "listening")
        let miniShell: Bool = Self.flag(r.first, "state") && Self.flag(r.first, "rigMini")
        let miniIsolated: Bool = Self.flag(r.first, "noCore") && Self.flag(r.first, "noPublish")
        let subRig: Bool = (tr["subscribe"] as? String) == "rig"
        let cmdRig: Bool = (tr["command"] as? String) == "rig"
        let miniOK: Bool = miniShell && miniIsolated && subRig && cmdRig
        let seq0: Int = (r.first["lastSeq"] as? NSNumber)?.intValue ?? 0
        let reached: Bool = cmds.contains("selectMode")
        let mainSwitched: Bool = (r.main["current"] as? String) == r.target
        let switched: Bool = mainSwitched && Self.flag(r.select, "arrived")
        let popoverOpen: Bool = Self.flag(r.main, "popoverOpen")
        let modeChecks: [String] = r.checked.filter { $0 != "Low-resource mode" }
        let nowLine: Bool = r.titles.first?.hasPrefix("Now: ") == true
        let menuItems: Bool = r.titles.contains("Quit Worship Rig") && r.titles.contains("Panic (all notes off)")
        let nextWorks: Bool = r.nextIndex >= 0 && cmds2.contains("nextMode")
        // Ryan 2026-11-29: no memory line in the native status menu
        let noMemory: Bool = !r.titles.contains { $0.hasPrefix("Memory: ") }
        let menuOK: Bool = nowLine && noMemory && modeChecks.count == 1 && menuItems && nextWorks
        let forgedOK: Bool = forged.contains("via")
        let lcShown: Bool = Self.flag(r.powerShown, "latencyCritical")
        let menubarCount: Int = (r.powerShown["menubar"] as? NSNumber)?.intValue ?? 0
        let lc: Bool = lcShown && menubarCount == 1
        let info: [String: Any] = ["listen": r.listen, "first": r.first, "select": r.select, "main": r.main,
                                   "menu": r.titles, "checked": r.checked, "after": cmds2, "forged": forged,
                                   "busSeq": host.bus.seq, "pushes": bar.pushes, "powerShown": r.powerShown]
        report.set("menubar", info)
        let firstTitle: String = r.titles.first ?? "?"
        let d1: String = "mini.html loaded \(loaded), page members \(pageOK), popover shell \(miniOK) "
            + "(seq \(seq0), bus seq \(host.bus.seq)); "
        let d2: String = "selectMode reached the controller \(reached), switched and back in the popover "
            + "\(switched) (\(r.cur) → \(r.target)); popoverShown \(popoverOpen); "
        let d3: String = "menu \(menuOK) (\(firstTitle), Next → \(cmds2)); forged via refused \(forgedOK); "
            + "menubar power while shown \(lc)"
        let pageSide: Bool = loaded && pageOK && miniOK && seq0 > 0
        let flow: Bool = reached && switched && popoverOpen
        let rest: Bool = menuOK && forgedOK && lc
        report.check("menubar", pageSide && flow && rest, ms: ms(since: t), detail0 + d1 + d2 + d3)
    }

    /// RigMenuBar.trayIsHidden (L-30) on fixed frames: pure, so required. The expectations are 1.x
    /// tray-visibility.js's answers on the same frames (test/unit/native-shell/menubar.test.mjs checks that).
    private func stepMenuBarTray() {
        let screen = NSRect(x: 0, y: 0, width: 1512, height: 982)
        let second = NSRect(x: 1512, y: 0, width: 1920, height: 1080)
        let cases: [(NSRect?, Bool, String)] = [
            (nil, true, "no frame"),
            (NSRect(x: 1200, y: 958, width: 0, height: 24), true, "empty"),
            (NSRect(x: 0, y: 960, width: 38, height: 22), true, "parked at the origin"),
            (NSRect(x: 600, y: -40, width: 38, height: 24), true, "below every screen"),
            (NSRect(x: 1300, y: 958, width: 38, height: 24), false, "in the menu bar"),
            (NSRect(x: 3000, y: 1056, width: 38, height: 24), false, "in the second screen's menu bar"),
            (NSRect(x: 1300, y: 982, width: 38, height: 24), false, "menu bar slid up (auto-hide, full screen)"),
            (NSRect(x: 3000, y: 1080, width: 38, height: 24), false, "second screen's menu bar slid up"),
            (NSRect(x: 600, y: 400, width: 38, height: 24), false, "mid-screen (1.x: not hidden)"),
        ]
        var wrong: [String] = []
        for (frame, hidden, name) in cases {
            let got: Bool = RigMenuBar.trayIsHidden(frame, screens: [screen, second])
            if got != hidden { wrong.append(name) }
        }
        let detail: String = wrong.isEmpty ? "trayIsHidden: \(cases.count) frames as 1.x" : "wrong: \(wrong)"
        report.check("menubar-tray", wrong.isEmpty, detail)
        stepMenuBarHidden()
    }

    /// The finding-9 measurement (n7-skeptic S3). The popover shown, the main window CLOSED as menu-bar mode closes it
    /// (willClose, then the web view leaves every window, as SwiftUI's teardown; a new window takes it back after),
    /// then ordered out (a second, reported case). The runner's own .latencyCritical activity is ended for the step,
    /// so what holds is the app's own (RigPower: display, and `menubar` while the popover is shown).
    /// - commands: master values, each one distinct, 150 ms apart from this process's clock; an arrival at the
    ///   controller and an answer (a published state carrying that value) are matched by value, after a warm-up;
    /// - the trailing state: A, then B 30 ms after A's publish (bus.js holds B until A's send + 250 ms): with the
    ///   pump off (negative control) B must take longer than the deadline, with it on arrive within it (trailing()).
    /// What only Ryan's Mac shows (a real SwiftUI close, hours hidden, the screen locked) is MAC_CHECK item 22's.
    private func stepMenuBarHidden() {
        guard let w = window else { return stepLoginItem() }
        let bar = host.menuBar
        bar.miniBecameVisible(true)
        if let a = activity { ProcessInfo.processInfo.endActivity(a) }
        activity = nil
        published = []
        masterBefore = (busStateNow()?["master"] as? NSNumber)?.doubleValue
        host.bus.onPublishForTest = { [weak self] json in self?.published.append((Self.nowMs(), json)) }
        let power: [String: Any] = RigPower.shared.snapshot()
        let close: () -> Void = {
            w.close() // RigApp: willClose → hidden, closedWindow
            w.contentView = nil // the web view is in no window now
        }
        hiddenRun("closed", count: Self.hiddenSendsClosed, base: 41, prepare: close) { [self] closed in
            trailing { [self] off, on in
                let w2 = makeHostWindow()
                window = w2
                hiddenRun("orderedOut", count: Self.hiddenSendsOrderedOut, base: 71, prepare: { w2.orderOut(nil) }) {
                    [self] ordered in
                    w2.orderFrontRegardless()
                    finishHidden(closed, ordered, off, on, power)
                }
            }
        }
    }

    /// One run: `prepare`, 0.5 s, the page's timer, a warm-up command, then `count` commands. `base`: the first value
    /// in hundredths (values base / 100, (base + 1) / 100, …; none equal to another run's).
    private func hiddenRun(_ name: String, count: Int, base: Int, prepare: () -> Void,
                           _ done: @escaping ([String: Any]) -> Void) {
        prepare()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [self] in
            js(RigSelfTestScripts.menubarProbe, ["phase": "listen", "since": 0]) { [self] _, _ in
                js(RigSelfTestScripts.menubarProbe, ["phase": "timer", "since": 0]) { [self] tm, _ in
                    let since: Double = (tm?["t"] as? NSNumber)?.doubleValue ?? Self.nowMs()
                    // warm-up (S3 e): the first round trip after a change of state may be slow; it is not counted
                    let warm: Double = Double(base - 1) / 100
                    sendMaster(warm)
                    poll(1.5, every: 0.01, { [self] in host.bus.lastState?.contains("\"master\":\(warm)") == true }) {
                        [self] _ in
                        var sends: [(Double, Double)] = [] // (value, send time)
                        // explicit self in the local function: it lives inside an escaping closure
                        func send(_ i: Int) {
                            if i == count {
                                return DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [self] in
                                    self.collectRun(name, since, sends, done)
                                }
                            }
                            let v: Double = Double(base + i) / 100
                            sends.append((v, Self.nowMs()))
                            self.sendMaster(v)
                            DispatchQueue.main.asyncAfter(deadline: .now() + Self.hiddenSpacing) { send(i + 1) }
                        }
                        send(0)
                    }
                }
            }
        }
    }

    private func collectRun(_ name: String, _ since: Double, _ sends: [(Double, Double)],
                            _ done: @escaping ([String: Any]) -> Void) {
        js(RigSelfTestScripts.menubarProbe, ["phase": "ticks", "since": since]) { [self] tk, _ in
            js(RigSelfTestScripts.menubarProbe, ["phase": "read", "since": since]) { [self] rd, _ in
                let cmds: [[String: Any]] = rd?["cmds"] as? [[String: Any]] ?? []
                var arrivedMs: [Double] = []
                var answerMs: [Double] = []
                for (v, t) in sends {
                    // arrival: the controller ran a master command with exactly this value (by value, not by order)
                    let hit: [String: Any]? = cmds.first {
                        ($0["type"] as? String) == "master" && ($0["value"] as? NSNumber)?.doubleValue == v
                    }
                    if let at = (hit?["t"] as? NSNumber)?.doubleValue { arrivedMs.append(max(0, at - t)) }
                    // answer: the first published state that carries this value (not any publish in a window)
                    let needle = "\"master\":\(v)"
                    if let p = published.first(where: { $0.0 >= t && $0.1.contains(needle) }) {
                        answerMs.append(p.0 - t)
                    }
                }
                let ticks: Int = (tk?["ticks"] as? NSNumber)?.intValue ?? 0
                let spanMs: Double = ((tk?["t"] as? NSNumber)?.doubleValue ?? since) - since
                let result: [String: Any] = [
                    "name": name, "sends": sends.count, "arrived": arrivedMs.count, "answered": answerMs.count,
                    "commandMs": Self.stats(arrivedMs), "answerMs": Self.stats(answerMs),
                    "pageTimer": ["ticks": ticks, "expected": max(1, Int(spanMs / 100)), "spanMs": Int(spanMs)],
                    "visibility": tk?["visibility"] ?? "?", "lowResource": rd?["lowResource"] ?? NSNull(),
                    "windowVisible": rd?["windowVisible"] ?? NSNull(),
                ]
                done(result)
            }
        }
    }

    /// The trailing state, pump off (the negative control) then on (N7 CI follow-up, a09c7b2: the old control waited
    /// a fixed 350 ms that was not quiet, so bus.js's window had opened before A and B came 176 ms after its send).
    /// Each run: the pump set (off: RigMenuBar posts nothing and its 250 ms timer stops), one explicit flush (no
    /// bus.js timer or held state left), a real quiet period (no publish for trailingQuietMs), A, then B 30 ms after
    /// A's publish was seen here (so bus.js's window is A's own). The measure is B's send minus A's on the page's
    /// clock (rig.busPublish, menubarProbe 'pubwatch'): bus.js cannot send B before A's send + 250 ms (timers only
    /// fire late), so the control holds by bus.js's rule, not by a margin of this machine's timing. Calls back with
    /// each run's info: "ms" (-1: B never came in 1.5 s; -2: no run got its quiet and A's send), "attempts",
    /// "aLagMs" (A's send after the command), "why" (a failed attempt's reason).
    private func trailing(_ done: @escaping ([String: Any], [String: Any]) -> Void) {
        let bar = host.menuBar
        js(RigSelfTestScripts.menubarProbe, ["phase": "pubwatch", "since": 0]) { [self] _, _ in
            trailingRun(base: 21, pump: false, attempt: 1) { [self] off in
                trailingRun(base: 23, pump: true, attempt: 1) { on in
                    bar.pumpEnabled = true
                    done(off, on)
                }
            }
        }
    }

    /// One trailing run (trailing()). Values in hundredths: A = base + 4 × (attempt − 1), B = A + 1 (off 21/22,
    /// 25/26, 29/30; on 23/24, 27/28, 31/32: none equal to another's or to hiddenRun's).
    private func trailingRun(base: Int, pump: Bool, attempt: Int, _ done: @escaping ([String: Any]) -> Void) {
        let hundredths: Int = base + 4 * (attempt - 1)
        let a: Double = Double(hundredths) / 100
        let b: Double = Double(hundredths + 1) / 100
        let retry: (String) -> Void = { [self] why in
            if attempt < Self.trailingAttempts {
                return trailingRun(base: base, pump: pump, attempt: attempt + 1, done)
            }
            done(["ms": -2.0, "attempts": attempt, "why": why])
        }
        host.menuBar.pumpEnabled = pump
        js(RigSelfTestScripts.menubarProbe, ["phase": "flush", "since": 0]) { [self] fl, _ in
            let flushedAt: Double = (fl?["t"] as? NSNumber)?.doubleValue ?? Self.nowMs()
            let quiet: () -> Bool = { [self] in
                let lastPub: Double = published.last?.0 ?? 0
                let since: Double = Self.nowMs() - max(lastPub, flushedAt)
                return since >= Self.trailingQuietMs
            }
            poll(3, every: 0.01, quiet) { [self] gotQuiet in
                guard gotQuiet else { return retry("no \(Int(Self.trailingQuietMs)) ms without a publish in 3 s") }
                let aSent: Double = Self.nowMs()
                sendMaster(a)
                let needleA = "\"master\":\(a)"
                let seenA: () -> Bool = { [self] in published.contains { $0.0 >= aSent && $0.1.contains(needleA) } }
                poll(1, every: 0.002, seenA) { [self] gotA in
                    guard gotA else { return retry("A's publish not seen in 1 s") }
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) { [self] in
                        let bSent: Double = Self.nowMs()
                        sendMaster(b)
                        let needleB = "\"master\":\(b)"
                        let seenB: () -> Bool = { [self] in
                            published.contains { $0.0 >= bSent && $0.1.contains(needleB) }
                        }
                        poll(1.5, every: 0.005, seenB) { [self] gotB in
                            trailingRead(a: a, b: b, aSent: aSent, gotB: gotB, attempt: attempt, retry, done)
                        }
                    }
                }
            }
        }
    }

    /// The page's own send times of A and B (menubarProbe 'pubs'), as trailingRun's result.
    private func trailingRead(a: Double, b: Double, aSent: Double, gotB: Bool, attempt: Int,
                              _ retry: @escaping (String) -> Void, _ done: @escaping ([String: Any]) -> Void) {
        js(RigSelfTestScripts.menubarProbe, ["phase": "pubs", "since": aSent - 50]) { pb, _ in
            let pubs: [[String: Any]] = pb?["pubs"] as? [[String: Any]] ?? []
            let time: (Double) -> Double? = { v in
                let hit: [String: Any]? = pubs.first { ($0["master"] as? NSNumber)?.doubleValue == v }
                return (hit?["t"] as? NSNumber)?.doubleValue
            }
            guard let tA = time(a) else { return retry("A's send not in the page's rig.busPublish log") }
            let lag: Double = (max(0, tA - aSent) * 10).rounded() / 10
            guard gotB else { return done(["ms": -1.0, "attempts": attempt, "aLagMs": lag]) }
            guard let tB = time(b) else { return retry("B seen here but not in the page's rig.busPublish log") }
            let ms: Double = ((tB - tA) * 10).rounded() / 10
            done(["ms": ms, "attempts": attempt, "aLagMs": lag])
        }
    }

    /// p50 / p95 / max (nearest rank, 0.1 ms), or -1s when empty.
    private static func stats(_ xs: [Double]) -> [String: Double] {
        ["p50": percentile(xs, 0.5), "p95": percentile(xs, 0.95), "max": percentile(xs, 1)]
    }

    /// p-th percentile (0...1) of `xs`, nearest rank; -1 when empty.
    private static func percentile(_ xs: [Double], _ p: Double) -> Double {
        guard !xs.isEmpty else { return -1 }
        let s = xs.sorted()
        let i = min(s.count - 1, max(0, Int((p * Double(s.count)).rounded(.up)) - 1))
        return (s[i] * 10).rounded() / 10
    }

    private func finishHidden(_ closed: [String: Any], _ ordered: [String: Any], _ offRun: [String: Any],
                              _ onRun: [String: Any], _ power: [String: Any]) {
        host.bus.onPublishForTest = nil
        // the runner's own activity back for the rest of the run
        activity = ProcessInfo.processInfo.beginActivity(
            options: [.userInitiatedAllowingIdleSystemSleep, .latencyCritical], reason: "Worship Rig self-test")
        host.menuBar.miniBecameVisible(false)
        if let m0 = masterBefore { sendMaster(m0) } // the song as it was
        let deadline: Double = Self.trailingDeadlineMs
        let off: Double = (offRun["ms"] as? Double) ?? -2
        let on: Double = (onRun["ms"] as? Double) ?? -2
        let trailingInfo: [String: Any] = ["pumpOffMs": off, "pumpOnMs": on, "deadlineMs": deadline,
                                           "quietMs": Self.trailingQuietMs, "clock": "page (rig.busPublish)",
                                           "pumpOff": offRun, "pumpOn": onRun]
        let info: [String: Any] = ["closed": closed, "orderedOut": ordered, "trailing": trailingInfo,
                                   "runnerLatencyCritical": false, "power": power]
        report.set("menubarHidden", info)
        let n: Int = (closed["sends"] as? Int) ?? 0
        let arrived: Int = (closed["arrived"] as? Int) ?? 0
        let answered: Int = (closed["answered"] as? Int) ?? 0
        let allArrived: Bool = n == Self.hiddenSendsClosed && arrived == n
        let pumpOn: Bool = on >= 0 && on <= deadline
        // without the pump bus.js sends B at A's send + 250 ms at the earliest, or never (-1); -2: no valid run
        let offNever: Bool = off == -1
        let control: Bool = offNever || off > deadline
        let offAttempts: Int = (offRun["attempts"] as? Int) ?? 0
        let onAttempts: Int = (onRun["attempts"] as? Int) ?? 0
        let offText: String = offNever ? "never (1.5 s)" : off == -2 ? "no valid run" : "\(off) ms"
        let onText: String = on == -1 ? "never (1.5 s)" : on == -2 ? "no valid run" : "\(on) ms"
        let oN: Int = (ordered["sends"] as? Int) ?? 0
        let oArrived: Int = (ordered["arrived"] as? Int) ?? 0
        let d1: String = "window closed: \(arrived)/\(n) commands reached the controller (matched by value), "
            + "\(answered)/\(n) answered with their value; "
        let tries: String = "attempts on \(onAttempts), off \(offAttempts)"
        let d2: String = "trailing state, A's send to B's on the page's clock: with the pump \(onText) "
            + "(deadline \(Int(deadline))), without \(offText) (must be over it; \(tries)); "
            + "ordered out: \(oArrived)/\(oN) arrived"
        let trailingOk: Bool = pumpOn && control
        report.check("menubar-hidden", allArrived && trailingOk, d1 + d2)
        let cmd: [String: Double] = closed["commandMs"] as? [String: Double] ?? [:]
        let ans: [String: Double] = closed["answerMs"] as? [String: Double] ?? [:]
        let cmdP95: Double = cmd["p95"] ?? -1
        let ansP95: Double = ans["p95"] ?? -1
        let fastCmd: Bool = cmdP95 >= 0 && cmdP95 <= 250
        let fastAns: Bool = answered == n && ansP95 >= 0 && ansP95 <= 300
        let l1: String = "closed: command p95 \(cmdP95) ms (max \(cmd["max"] ?? -1)), answer p95 \(ansP95) ms "
        let l2: String = "(max \(ans["max"] ?? -1)), budget 250 / 300; ordered out: \(ordered["commandMs"] ?? "?")"
        report.check("menubar-latency", allArrived && fastCmd && fastAns, required: false, l1 + l2)
        stepLoginItem()
    }

    /// Open at login, read only (nothing is registered here), then menu-bar mode off again: the `menubar` power
    /// reason released once the pumps due have run, the popover's page dropped.
    private func stepLoginItem() {
        let status: String = RigLoginItem.statusName()
        let known: Bool = ["enabled", "requiresApproval", "notRegistered", "notFound"].contains(status)
        let launched: Any = RigLoginItem.launchedAtLogin.map { $0 as Any } ?? NSNull()
        let loginInfo: [String: Any] = ["status": status, "isOn": RigLoginItem.isOn, "launchedAtLogin": launched,
                                        "hiddenFlag": RigLoginItem.hiddenFlag]
        report.set("loginItem", loginInfo)
        report.check("login-item", known, required: false,
                     "SMAppService.mainApp.status \(status) (read only: nothing registered or unregistered)")
        host.menuBar.apply(false)
        miniWindow?.contentView = nil // n7-skeptic N11: the stand-in window no longer keeps the page alive
        miniWindow?.orderOut(nil)
        miniWindow = nil
        poll(1.5, { [self] in RigPower.shared.count(.menubar) == 0 && miniWeak == nil }) { [self] _ in
            let off: [String: Any] = RigPower.shared.snapshot()
            let reasonOff: Bool = ((off["menubar"] as? NSNumber)?.intValue ?? -1) == 0
            let lcOff: Bool = (off["latencyCritical"] as? Bool) == false
            let activityOn: Bool = (off["activity"] as? Bool) == true
            let dropped: Bool = host.menuBar.miniView == nil
            let released: Bool = miniWeak == nil
            let d1: String = "menu-bar mode off: menubar reason \(off["menubar"] ?? "?"), latencyCritical "
                + "\(off["latencyCritical"] ?? "?"), activity \(off["activity"] ?? "?"); "
            let d2: String = "popover page dropped \(dropped), web view released \(released)"
            report.check("menubar-off", reasonOff && lcOff && activityOn && dropped, d1 + d2)
            stepHotkeys()
        }
    }

    // MARK: lane N8: global shortcuts

    /// The test combinations: ⌃⌥⇧F9 / F10 (1.x's self-test used ⌃⌥⇧F9–F12: nothing on a stock Mac uses them).
    static let hkNext = "Control+Alt+Shift+F9"
    static let hkPrev = "Control+Alt+Shift+F10"

    private func hkJS(_ phase: String, cfg: [String: Any] = [:], on: Bool = false, id: String = "", acc: String = "",
                      _ done: @escaping ([String: Any]?, String?) -> Void) {
        let args: [String: Any] = ["phase": phase, "cfg": cfg, "on": on, "id": id, "acc": acc]
        js(RigSelfTestScripts.hotkeysProbe, args, done)
    }

    private static func hkStates(_ d: [String: Any]?) -> [String: String] {
        let raw: [String: Any] = (d?["status"] as? [String: Any]) ?? [:]
        var out: [String: String] = [:]
        for (k, v) in raw { out[k] = v as? String }
        return out
    }

    /// RigHotkeys alone, then through the page: the parse cases; a register, the same combination again (Carbon's
    /// eventHotKeyExistsErr → taken: `hotkeys-exists`, reported), released and registered again; then the page's
    /// window.rig: a swap gives ok / ok / invalid (Swift refuses `Banana`) / invalid (the page refuses `A`) / none,
    /// two hot keys held, a press (deliver: the function the Carbon handler calls) reaches the page's bus as
    /// nextSong, a press under test reaches onHotkeyTest and not the bus, pause and off hold none, a commit-time
    /// check keeps this document's. `hotkeys-synth` (not required): a real key press posted with CGEvent, only when
    /// this process may post events (Accessibility); never asked for.
    private func stepHotkeys() {
        let run = RigSelfTestHotkeysRun()
        let hk: RigHotkeys = host.hotkeys
        let parseBad: [String] = RigHotkeys.parseFailures()
        run.note("parse", parseBad.isEmpty, parseBad.isEmpty ? "" : "failed: \(parseBad)")
        // the same combination under a second spelling: the swap itself refuses it (n8-skeptic N3), Carbon not asked
        let dup = hk.apply([Self.hkNext, "Shift+Alt+Control+F9"], doc: nil)
        let heldDup: Int = hk.heldCount
        let dupStates: [String] = dup.states
        let first: String = dupStates.first ?? "?"
        let second: String = dupStates.count == 2 ? dupStates[1] : "?"
        let swapOK: Bool = dup.error == nil && first == "ok" && heldDup == 1
        let firstCode: Int = dup.codes.first ?? 0
        let swapError: String = dup.error ?? ""
        run.note("register", swapOK, "\(first) \(firstCode) \(swapError)")
        run.note("dedupe", second == "invalid", second)
        // Carbon's own answer to a repeat (hotkeys-exists, reported): past the swap's check
        let raw: (state: String, status: Int)? = hk.registerRawForTest(Self.hkNext)
        let heldRaw: Int = hk.heldCount
        hk.releaseAll()
        let heldReleased: Int = hk.heldCount
        let again = hk.apply([Self.hkNext], doc: nil)
        hk.releaseAll()
        run.note("release", heldReleased == 0 && again.states == ["ok"] && hk.heldCount == 0)
        let rawState: String = raw?.state ?? "?"
        let rawCode: Int = raw?.status ?? 0
        report.check("hotkeys-exists", rawState == "taken", required: false,
                     "the same combination registered twice in one process: second \(rawState) (OSStatus \(rawCode); "
                        + "eventHotKeyExistsErr is -9878), held \(heldRaw)")
        hkJS("listen") { [self] l, err in
            let missing: [String] = (l?["missing"] as? [String]) ?? ["probe: \(err ?? "?")"]
            let press: Bool = (l?["press"] as? Bool) == true
            run.note("members", missing.isEmpty && press, missing.isEmpty ? "" : "missing \(missing)")
            let keys: [String: Any] = ["nextSong": Self.hkNext, "prevSong": Self.hkPrev,
                                       "panic": "Control+Alt+Shift+Banana", "masterUp": "A", "masterDown": "",
                                       "nextScene": "", "prevScene": ""]
            let cfg: [String: Any] = ["on": true, "keys": keys]
            hkJS("set", cfg: cfg) { [self] d, _ in
                let st: [String: String] = Self.hkStates(d)
                let want: [String: String] = ["nextSong": "ok", "prevSong": "ok", "panic": "invalid",
                                              "masterUp": "invalid", "masterDown": "none", "nextScene": "none",
                                              "prevScene": "none"]
                run.note("states", st == want, "\(st)")
                run.note("held", hk.heldCount == 2, "\(hk.heldCount)")
                stepHotkeysPress(run, cfg)
            }
        }
    }

    private func stepHotkeysPress(_ run: RigSelfTestHotkeysRun, _ cfg: [String: Any]) {
        let hk: RigHotkeys = host.hotkeys
        var answers: [String: String] = [:]
        hk.onDeliveredForTest = { acc, type in answers[acc] = type ?? "null" }
        hk.deliver(Self.hkNext)
        hkJS("test", id: "prevSong", acc: Self.hkPrev) { [self] tr, _ in
            let result: [String: Any] = (tr?["result"] as? [String: Any]) ?? [:]
            run.note("test-armed", (result["ok"] as? Bool) == true, "\(result)")
            hk.deliver(Self.hkPrev)
            poll(1.5, { answers.count >= 2 }) { [self] _ in
                hkJS("read") { [self] rd, _ in
                    let bus: [String] = (rd?["bus"] as? [String]) ?? []
                    let tests: [[String: Any]] = (rd?["tests"] as? [[String: Any]]) ?? []
                    let fired: Bool = tests.count == 1 && (tests[0]["fired"] as? Bool) == true
                        && (tests[0]["id"] as? String) == "prevSong"
                    let ours: [String] = bus.filter { $0 == "nextSong" || $0 == "prevSong" }
                    run.note("press", ours == ["nextSong"] && answers[Self.hkNext] == "nextSong", "bus \(bus)")
                    run.note("press-test", fired && answers[Self.hkPrev] == "null", "\(tests.count) test event(s)")
                    stepHotkeysCommit(run, cfg)
                }
            }
        }
    }

    /// pageCommitted asks the page for its token: this document made them, so they stay.
    private func stepHotkeysCommit(_ run: RigSelfTestHotkeysRun, _ cfg: [String: Any]) {
        let hk: RigHotkeys = host.hotkeys
        hk.pageCommitted()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [self] in
            run.note("commit-keeps-own", hk.heldCount == 2 && hk.owner != nil, "held \(hk.heldCount)")
            stepHotkeysSynth(run, cfg)
        }
    }

    private func stepHotkeysSynth(_ run: RigSelfTestHotkeysRun, _ cfg: [String: Any]) {
        let hk: RigHotkeys = host.hotkeys
        let carbon0: Int = hk.carbonPresses
        // n8-skeptic N6: a real key press only on request (CI never sets it): on a Mac whose Terminal has
        // Accessibility, a missed registration would land ⌃⌥⇧F9 in the frontmost app
        guard env["RIG_SELFTEST_SYNTH"] == "1" else {
            report.check("hotkeys-synth", true, required: false,
                         "skipped: RIG_SELFTEST_SYNTH=1 posts a real ⌃⌥⇧F9 (needs Accessibility)")
            return stepHotkeysOff(run, cfg)
        }
        guard let posted = hk.synthesizeForTest(Self.hkNext) else {
            report.check("hotkeys-synth", true, required: false,
                         "skipped: this process may not post events (Accessibility); registration is checked above")
            return stepHotkeysOff(run, cfg)
        }
        poll(1.5, { hk.carbonPresses > carbon0 }) { [self] got in
            report.check("hotkeys-synth", posted && got, required: false,
                         "CGEvent ⌃⌥⇧F9 posted \(posted), the Carbon handler saw it \(got)")
            stepHotkeysOff(run, cfg)
        }
    }

    private func stepHotkeysOff(_ run: RigSelfTestHotkeysRun, _ cfg: [String: Any]) {
        let hk: RigHotkeys = host.hotkeys
        hkJS("pause", on: true) { [self] p, _ in
            let paused: [String: String] = Self.hkStates(p)
            run.note("pause", hk.heldCount == 0 && paused["nextSong"] == "paused", "held \(hk.heldCount)")
            hkJS("pause", on: false) { [self] _, _ in
                let back: Int = hk.heldCount
                var off: [String: Any] = cfg
                off["on"] = false
                hkJS("set", cfg: off) { [self] d, _ in
                    let st: [String: String] = Self.hkStates(d)
                    let allOff: Bool = !st.isEmpty && st.values.allSatisfy { $0 == "off" }
                    run.note("unpause", back == 2, "held \(back)")
                    run.note("off", allOff && hk.heldCount == 0, "held \(hk.heldCount)")
                    hk.onDeliveredForTest = nil
                    stepHotkeysFrame(run)
                }
            }
        }
    }

    /// n8-skeptic S1 (reported, not required: whether WebKit gives a same-origin about:blank subframe its own
    /// handler is [U]): a subframe's hotkeysApply is refused by RigShellRouter.allowed and registers nothing.
    private func stepHotkeysFrame(_ run: RigSelfTestHotkeysRun) {
        let hk: RigHotkeys = host.hotkeys
        hkJS("frame", acc: Self.hkNext) { [self] d, err in
            let handler: Bool = (d?["handler"] as? Bool) == true
            let refused: Bool = (d?["refused"] as? Bool) == true
            let heldAfter: Int = hk.heldCount
            hk.releaseAll()
            let why: String = (d?["error"] as? String) ?? (d?["probeError"] as? String) ?? err ?? ""
            let detail: String = handler ? "subframe refused \(refused) (\(why)), held after \(heldAfter)"
                : "the subframe has no rigShell handler (\(why)); held after \(heldAfter)"
            report.check("hotkeys-frame", (!handler || refused) && heldAfter == 0, required: false, detail)
            let info: [String: Any] = ["parts": run.parts, "presses": hk.presses, "carbonPresses": hk.carbonPresses]
            report.set("hotkeys", info)
            report.check("hotkeys", run.ok, ms: ms(since: run.t), run.parts.joined(separator: ", "))
            stepImporter()
        }
    }

    /// Lane N6b: the importer steps (RigSelfTestImporter.swift), then the end.
    private func stepImporter() {
        guard let tmp = tempRoot else { return stepEnd() }
        // leave 5 s of the budget for the end checks and the report (n6b-skeptic T1)
        let step = RigSelfTestImporter(host: host, report: report, tempRoot: tmp,
                                       deadline: startedAt.addingTimeInterval(RigSelfTest.budget - 5))
        importerStep = step
        step.run { [self] in
            importerStep = nil
            stepPlugins()
        }
    }

    /// Lane PL8: the hidden main page's tasks and the lag governor (RigSelfTestPageTasks.swift), then the end. After
    /// the plugin rows: its acts load plugin-actions.js, which plugins-off checks the page never asked for before them;
    /// and its "released" check then also shows no plugin runner was left holding the page.
    private func stepPageTasks() {
        let left = startedAt.addingTimeInterval(RigSelfTest.hardLimit).timeIntervalSinceNow
        guard left > RigSelfTest.pageBudget - 5 else {
            for r in [RigSelfTestPageTasks.holdRow, RigSelfTestPageTasks.row, RigSelfTestPageTasks.govRow,
                      RigSelfTestPageTasks.floodRow, RigSelfTestPageTasks.reloadRow] {
                // PL8B (skeptic R1-3): notRun, so on CI the hold row is reported here like the timed rows (a slow
                // VM), not a required failure; on a Mac all five stay required
                report.check(r, false, notRun: true, "not run: \(Int(left)) s left before the hard limit, needs "
                             + "\(Int(RigSelfTest.pageBudget - 5))")
            }
            return stepEnd()
        }
        let step = RigSelfTestPageTasks(host: host, report: report, window: { [weak self] in self?.window },
                                        reopen: { [weak self] in
                                            guard let self else { return }
                                            self.window = self.makeHostWindow()
                                        }, killed: { [weak self] in self?.expectedKills += 1 })
        pageTasksStep = step
        step.run { [self] in
            pageTasksStep = nil
            stepEnd()
        }
    }

    /// Lane PL2: the plugin host rows (RigSelfTestPlugins.swift), then the end. Lane PLCI: the rows have their own
    /// budget (RigSelfTest.pluginBudget, less 5 s for the end checks); the checks before them must have kept to
    /// theirs, or `budget` fails (the 90 s guard the watchdog used to be for them).
    private func stepPlugins() {
        let core = Date().timeIntervalSince(startedAt)
        if core > RigSelfTest.budget {
            report.check("budget", false, "the checks before the plugin rows took \(Int(core)) s, over their "
                         + "\(Int(RigSelfTest.budget)) s budget")
        }
        guard let tmp = tempRoot else { return stepEnd() }
        let end = min(Date().addingTimeInterval(RigSelfTest.pluginBudget),
                      startedAt.addingTimeInterval(RigSelfTest.hardLimit))
        let step = RigSelfTestPlugins(host: host, report: report, tempRoot: tmp,
                                      deadline: end.addingTimeInterval(-5),
                                      appRequests: { [weak self] in self?.pluginRequests ?? [] })
        pluginsStep = step
        step.run { [self] in
            pluginsStep = nil
            stepPageTasks()
        }
    }

    private func stepEnd() {
        // let late errors (a failed fetch after boot, a rejected promise) arrive before counting
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [self] in
            let st = host.midi.clientStatus
            let srcs = MIDIGetNumberOfSources(), dsts = MIDIGetNumberOfDestinations()
            report.check("midi", st == 0, required: false,
                         "CoreMIDI client OSStatus \(st), \(srcs) sources, \(dsts) destinations")
            report.check("webcontent", terminated == expectedKills, "\(terminated) WebContent termination(s), "
                         + "\(expectedKills) of them on purpose (page-hidden-reload)")
            let page: [String: Any] = ["errors": pageErrors, "errorCount": pageErrorCount, "http": httpErrors,
                                       "httpResponses": httpCount]
            report.set("page", page)
            let first = pageErrors.first ?? "?"
            report.check("console", pageErrorCount == 0,
                         pageErrorCount == 0 ? "no page errors" : "\(pageErrorCount) page error(s); first: \(first)")
            report.check("http", httpErrors.isEmpty, httpErrors.isEmpty ? "\(httpCount) rig:// responses, none >= 400"
                         : "\(httpErrors.count) of \(httpCount) responses >= 400; first: \(httpErrors[0])")
            finish()
        }
    }

    private func finish() {
        host?.stopNullSink(closing: true) // no rig_render after this: exit() below runs the C++ static destructors
        let code = report.finish(timedOut: false)
        if let tmp = tempRoot { try? FileManager.default.removeItem(at: tmp) }
        exit(code) // the path NSApp.terminate takes too: a crash at quit shows as a non-zero status (check.sh)
    }

    private func hostInfo() -> [String: Any] {
        let v = ProcessInfo.processInfo.operatingSystemVersion
        let b = Bundle.main.infoDictionary ?? [:]
        let webkit = Bundle(identifier: "com.apple.WebKit")?.infoDictionary?["CFBundleVersion"] ?? "?"
        return ["os": "macOS \(v.majorVersion).\(v.minorVersion).\(v.patchVersion)",
                "app": "\(b["CFBundleShortVersionString"] ?? "?") (\(b["CFBundleVersion"] ?? "?"))",
                "webkit": webkit, "core": String(cString: rig_version_string()),
                "apiVersion": rig_api_version(), "tempRoot": tempRoot?.path ?? ""]
    }
}
#endif

/// Lane N4: the self-test's pad folder: generated 16-bit WAVs named by key (no audio is ever committed), with a space
/// and a non-ASCII letter in the folder names, beside a .txt and a link that leaves the folder (neither is listed).
enum RigSelfTestPads {
    /// The folder, once `write` succeeded (main thread).
    static private(set) var dir: URL?
    /// What rig.listPads must answer (`path`s, server.js walkPads order) and the names the controller attaches.
    static let listed = ["Ambience.wav", "C pad.wav", "F# warm.wav", "Minor Ü/Am pad Ü.wav"]
    static let matched = ["Am pad Ü.wav", "C pad.wav", "F# warm.wav"]

    static func write(under root: URL) -> URL? {
        let fm = FileManager.default
        let d = root.appendingPathComponent("Pads Ü", isDirectory: true)
        let outside = root.appendingPathComponent("Not pads", isDirectory: true)
        do {
            try fm.createDirectory(at: d.appendingPathComponent("Minor Ü", isDirectory: true),
                                   withIntermediateDirectories: true)
            try fm.createDirectory(at: outside, withIntermediateDirectories: true)
            try sine(261.63).write(to: d.appendingPathComponent("C pad.wav"))
            try sine(185.0).write(to: d.appendingPathComponent("F# warm.wav"))
            try sine(220.0).write(to: d.appendingPathComponent("Minor Ü/Am pad Ü.wav"))
            try sine(110.0).write(to: d.appendingPathComponent("Ambience.wav")) // no key in the name
            try Data("not a pad".utf8).write(to: d.appendingPathComponent("notes.txt"))
            let far = outside.appendingPathComponent("G pad.wav")
            try sine(196.0).write(to: far)
            try fm.createSymbolicLink(at: d.appendingPathComponent("G pad.wav"), withDestinationURL: far)
        } catch {
            FileHandle.standardError.write(Data("selftest: could not write the pad folder: \(error)\n".utf8))
            return nil
        }
        dir = d
        return d
    }

    /// 1.5 s of a 16-bit mono 48 kHz sine at half scale, as a WAV file.
    static func sine(_ hz: Double) -> Data {
        let rate = 48000
        let n = rate * 3 / 2
        var d = Data()
        func u32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        func u16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        d.append(contentsOf: Array("RIFF".utf8)); u32(UInt32(36 + n * 2))
        d.append(contentsOf: Array("WAVEfmt ".utf8)); u32(16); u16(1); u16(1); u32(UInt32(rate)); u32(UInt32(rate * 2))
        u16(2); u16(16)
        d.append(contentsOf: Array("data".utf8)); u32(UInt32(n * 2))
        let w = 2 * Double.pi * hz / Double(rate)
        for i in 0..<n {
            let x = Int16((16000 * sin(w * Double(i))).rounded())
            u16(UInt16(bitPattern: x))
        }
        return d
    }
}
