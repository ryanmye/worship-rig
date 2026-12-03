# Lane PL2: the plugin host (Mac app)

Approved by Ryan in DECISIONS D58 / D60 / D61. The design is `native/docs/PLUGINS-PROPOSAL.md`; this lane is its §7
row: "§2.3, dev switch, safe start → escape, crash-loop, flood self-tests; mac-check green". The branch is
`lane-pl2`, based on `origin/v2-native` 6eedf9cb. Nothing has been pushed.

PL1's spec is at worship-rig-plugins 44cbddd (review round 2). Its schemas and test fixtures are copied in
byte-for-byte; see "PL1 copies" below.

## Design as built

```
RigHost ──(developer switch on at launch)──▶ RigPlugins ──▶ RigPluginStore   (folders, installed.json, enabled, data.json, Keychain)
                                                        └─▶ RigPluginRunner × n   (one hidden WKWebView each)
plugin page ── page.js (page world) ──MessagePort──▶ channel.js (isolated world, rate-limited)
           ──▶ webkit.messageHandlers.rigPlugin ──▶ RigPluginSession (Swift: the authority)
rig.act ──▶ RigPlugins.act ──▶ __rigShell.pluginAct(from, msg) (main.js) ──▶ plugin-actions.js
        ──▶ remote-host.js receive() at the trusted tier (the phone's path; remote-ops.js's checks)
```

### Developer switch and safe start (§4.3, §2.3)

The switch is `RigPluginSwitch`, read once at launch from UserDefaults `RigPluginDeveloper`, which is off by default.

When the switch is off:
- No `RigPlugins` object exists (`RigHost.plugins == nil`).
- Nothing is listed, read, compiled or started, and no plugin folder is created.
- No rigShell plugin method is registered (`pluginList` answers unknown-method).
- main.js never requests `plugin-actions.js`.

Safe start means holding ⌥ at launch, or setting the UserDefaults key `RigPluginsOff`. Plugins are still listed, but
nothing starts by itself; a user start still works.

### Storage (`RigPluginStore`, `RigPluginFiles`)

Plugins live in `~/Library/Application Support/Worship Rig Native/Plugins/<id>/<version>/`, with permissions 0700.

Each `<id>/installed.json` holds `{id, version, files: {path: sha256}, installedAt, signed: false}`. The scheme
handler serves only those paths, and only while each file still hashes to its recorded value. It opens every path
component with `O_NOFOLLOW`, so it never reads through a link.

Install from folder works like this:
- It walks the folder with lstat.
- A symlink, device, FIFO or socket anywhere refuses the whole install. So does `__MACOSX`, two paths that differ only
  in case, or a bad relative path.
- Dot files are skipped, not refused (see "Guesses and deviations").
- The files are copied in, never linked or moved. Each is opened with `O_NOFOLLOW` and `O_EXCL` and hashed as it is
  copied.
- Every install lands disabled: a first install, a reinstall, and an upgrade over an enabled plugin that asks for
  more (PL2 review S1). Only PL4's permission sheet enables it.
- The manifest is re-validated on every discovery.

Other storage:
- `data.json` (`storage.get` / `storage.set`) is capped at 256 KB (PL2 review S2):
  - It is read once per plugin into a cache that keeps each entry's JSON size, so a call is a dictionary lookup and
    the cap check is a sum, not a re-encode.
  - Writes are debounced (0.25 s) onto a serial utility queue, never the main thread.
  - The quit observer flushes pending writes, and `remove` drops the cache before deleting the folder.
  - `storage.*` has its own bucket (10/s, burst 20). Over it the answer is `rate-limited`, which counts toward the
    suspension.
- Settings live in UserDefaults `rigPlugins`, stored as JSON text.
- `secret` settings go to the Keychain only, under service `com.ryanmye.worshiprig.native.plugin.<id>` with the key as
  the account (PL1 N6). They never go to UserDefaults, `data.json` or logs; log and status text is redacted of secret
  values.

### Manifest (`RigPluginManifest`)

The manifest is checked against API 1.0 as PL1's schema states it, strictly (unknown fields are refused at every
level). On top of the schema, the host applies these rules:
- api major 1 and minor ≤ the host's; `minRig` ≤ this app.
- Unique keys and choice values; defaults in range.
- `net` `$setting` references must be valid.
- `importer.outputs` must be within `permissions.write`.
- Defaults total ≤ 16 KiB of JSON.

Patterns are anchored to the whole string (`\A…\z`, not ICU `$`, which matches before a trailing newline; PL1 N3).

`permissions.actions` is the 24-name enum, which equals `RigPluginActions.grantable`, which equals JS
`PLUGIN_GRANTABLE`. `test/unit/plugins/actions-mirror.test.mjs` checks all three lists match.

### Sandbox (`RigPluginRunner`, `channel.js`, `page.js`)

Each plugin page is `rig-plugin://<id>/`: a blank page written by the host that loads `entry` as an ES module. The
layers are:

1. **Process and storage.** Its own WebContent process. After commit, the host checks the pid is not the app's main
   page, the popover, the importer or another plugin, and fails closed otherwise. An unknown pid (0) refuses the run
   too, because the check and the reaping need it (review N6). The data store is non-persistent.
2. **Scheme handler.** It serves only this view's own id: the files in `installed.json`, hash-checked on every
   read. `/~f/<handle>` is PL3's seam and answers 404 today. Only GET is allowed; anything else gets 405, and another
   host gets 404. Its limits (PL2 review S3, round 2 S7):
   - The first request for each listed path (the page `/` and each installed file) is free. A module graph asks for
     every file once, all at once, so an entry importing 100 modules loads (`plugins-graph`).
   - Every other request (a repeat, a cache hit, an unlisted path, another method or host) takes from a per-view
     bucket (20/s, burst 100). Over it, the answer is 503, and the runner counts it like a rate-limited message, so a
     flood is suspended (§3.4: 100 in a minute).
   - At most 2 file reads run at once. The wait list holds every listed file plus the burst, so the bucket, not the
     queue, answers 503: a waiting read holds no bytes, only its task and path.
   - Round 1's wait cap of 32 answered a 60-import graph 503, so its entry never ran (round 2 S7). The gate is
     `RigSchemeGate` (pure, unit-tested).
   - A cache hit still takes a token, unlike the review's suggestion. Each one is a main-thread reply of up to 1 MiB,
     so a free cache hit would be an unlimited flood. A module graph never needs one: its first requests are free.
   - Reads and hashes run on a utility queue, never the main thread.
   - A request aborted while it waits is dropped unread. One aborted before its read begins is never read. One
     aborted while it reads gets no reply.
   - That bookkeeping is `RigSchemeQueue` (pure, unit-tested). It marks only open requests, so its marks can't
     outgrow them. Before this, a stop for a request not in the queue (a `/~f/` stream, say) left a mark for good,
     which a later task at the same address could have hit.
   - Files up to 1 MiB are kept after their first verified read (at most 8 MiB per view), so a page's own scripts are
     hashed once per run. Bigger files are re-read and re-hashed on every request, which the cap bounds.
3. **Content rule list.** Block everything, then ignore-previous for `^rig-plugin://<id>/`.
4. **CSP, as a header and as a meta tag:** `default-src 'self'; connect-src 'self'; frame-src 'none'; object-src
   'none'; base-uri 'none'; form-action 'none'; worker-src 'self'`.
5. **Navigation delegate.** It allows one main-frame load of the page and nothing else. It refuses downloads, new
   windows, file panels and dialogs, and denies media capture.
6. **WKPreferences SPI (`RigPluginSandbox.harden`)** turns these features off:
   - PeerConnection, WebTransport;
   - MediaStream, MediaDevices, ScreenCapture, SpeechRecognition;
   - LinkPreconnect, LinkPreconnectEarlyHints, LinkPrefetch, SpeculationRulesPrefetch;
   - SpeechSynthesisAPI (PL2 review S4: `speechSynthesis.speak` plays on the default output with no gesture);
   - Notifications, NotificationEvent, PushAPI, BackgroundFetchAPI (the review's "sound, light or traffic" pass);
   - DNS prefetching.

   Fail closed works two ways:
   - channel.js's first `up` frame reports whether `RTCPeerConnection`, `WebTransport`, `navigator.mediaDevices` and
     `speechSynthesis` exist. The session refuses the run unless all four are undefined, with one exception (lane
     PLCI): `speechSynthesis` may be present where WebKit ends the page that touches it. channel.js checks it with
     `'speechSynthesis' in w` and never reads it.
   - Speech on macOS 15 (lane PLCI). WebKit 7620-7621 keeps `speechSynthesis` in the page with its switch off. The
     UI process gates all seven `Speech*` messages (`EnabledBy=SpeechSynthesisAPIEnabled`) and kills a page that
     sends one, and reading the property sends `SpeechSynthesisResetState`. The macos-15 runner (WebKit
     20621.3.11.11.3, run 47089465384, 74 such lines in webkit.log) lost every plugin page that way: the `up` frame
     read `typeof speechSynthesis`.
     - WebKit 7622 and later drop the property.
     - 7619 and earlier gate neither the property nor the messages (source, read with gh).
     - So before the first start, `RigSpeechProbe` touches the property once in a hidden page with the same switches
       off. The verdict `absent` or `gated` lets runs go ahead. `open` (the page went on) refuses every start with
       "sandbox: this macOS can't sandbox plugins: its WebKit keeps speech synthesis on in a plugin page".
     - The PLCI review of the gate (`native/docs/reviews/pl2-skeptic.md`, "PLCI speech gate") asked for four changes:
       - P1: `gated` needs WebKit branch 620 or 621, taken from WebKit.framework's CFBundleVersion (first component
         mod 1000), and an end reported as a crash or with no reason. Any other end is no verdict, so an unrelated
         jetsam on 7618 / 7619 can't turn an open WebKit into `gated`.
       - P3: 'open' followed by an end within 1 s is no verdict, not a cached `open`. The next start probes again.
       - P4: the host touches the property only after `RigPlugins.pidInUse` says the probe's process is its own.
       - P2: where the gate is `gated`, a plugin that reads `speechSynthesis` has its process ended by WebKit, and the
         runner counts that as a crash (backoff, then stopped). Its exit text then adds "this WebKit also ends a
         plugin page that reads speechSynthesis", so a plugin author knows where to look.
   - The page can't observe LinkPreconnect or DNS prefetching, so `harden` returns the required switches it could not
     find, and the runner refuses to start if any are missing. A missing `_setDNSPrefetchingEnabled:` now refuses too
     (review N2).
7. **Channel.** The native handler `rigPlugin` exists only in the isolated world `rig-plugin-channel`. The plugin's
   world has no native handler, and no rigShell, rig or rigExs.
   - page.js gives the page PL1's transport (`webkit.messageHandlers.rigPlugin.postMessage(text)` and
     `__rigPlugin.receive(text)`) over a MessagePort to channel.js.
   - channel.js runs a 100/s, burst-200 token bucket inside the plugin's own process. It answers an over-limit call
     with `rate-limited`, and reports drops at most once a second.
8. **Teardown.** If the WebContent process outlives its view, it is SIGKILLed after `killGrace` (2 s). A busy-looping
   page keeps its process alive (measured). The host only kills a process that is a WebKit WebContent process and is
   not used by any other view.

### Session (`RigPluginSession`, pure Swift with an injected clock)

Message rules:
- Messages are checked against PL1's `fromPlugin`. The size limit is 64 KB, measured in UTF-8 bytes.
- The method name is checked before the args (N5). A host→plugin type sent by the plugin is invalid (S3).
- Ids are an integer 0..2^53−1, or 1–64 printable ASCII characters, compared by type and value.
- A repeated pending id is invalid and gets no answer. A result for an unknown or already-answered id is invalid.
- At most 256 calls may be pending; beyond that, the answer is `busy`.
- A result answering a host call is checked against that call's value schema.

Text and payload limits:
- `status` and `notify` text: plainText ≤ 80 characters, refused rather than cleaned (N8).
- `log`: level and text ≤ 2048 are required, and the text is cleaned for display.
- Secret values are redacted before and after display cleaning, and also when the cleaned text holds the secret once
  controls, invisible characters, marks, ZWJ and ZWNJ are dropped (review N1: a secret split by U+200B or a combining
  mark).
- `progress`: ≤ 100 items.
- `migrate`: ≤ 32 values.
- Settings: each value must fit its field. Over 16 KiB in total, or a failed migration, falls back to the defaults.

Rate limits and supervision (§3.4, §4.5):
- Per-method buckets: act 10/s, panic 5/s, heavy 2/s, progress 10/s, log 20/s, storage 10/s (burst 20).
- The scheme handler's 503s count as rate-limited messages (above).
- 100 rate-limited messages suspend the plugin for the session.
- 20 permission denials in a minute stop it as probing.
- Watchdogs: hello within 10 s; a ping every 5 s; a pong within 15 s, or the plugin is dropped and its process killed.
  The hello timer stops at hello, so a migration gets its own 5 s (api.md §5.3) on top (review N4).
- `pluginStart` refuses a disabled plugin in both branches, also when it already has a runner (review S6).
- A stop waits up to `stopGrace` (2 s) for `bye`. A second stop in that time (Disable, then Reload or Remove) only
  waits too, and a crash in that time finishes the stop instead of restarting the plugin. Both were found while
  revert-checking S6 (below).
- In that grace the plugin may tidy up (`storage.*`, `log`, `bye`), but `ui.notify`, `rig.act` and a later lane's host
  calls (PL3's `fs` / `out` / `convert`) answer `stopped`. The session refuses them once the host has sent `stop`
  (round 2 R2-N1, R2-N5), and the runner refuses acts and host calls again unless the plugin is running.
- A user start within the grace (Disable, then Enable and Run at once) runs once the stop is done, asking the store
  again then. Before, `RigPluginRunner.start` dropped it while `pluginStart` answered "started" (round 2 R2-N2).
- Crashes: restart backoff of 1 s, 5 s, then 30 s. 3 failures in 10 minutes stop the plugin.
- Audio and the main page carry on throughout.

### Bridge (`plugin-actions.js`, `shared/plugin-ops.js`)

`rig.act` runs only names that are both granted and in `PLUGIN_GRANTABLE`:
- That list is ACTIONS ∪ PAGE_COMMANDS minus the library, song, disk and audio-restart edits (N9).
- MAC_ONLY / R9 names and HELPERS are never grantable, and remote-host refuses them again.

How it runs:
- The action goes through `remote-host.js receive()` at the trusted tier, with device `plugin:<id>`.
- Its `session` is `RigPlugins.nextSession()`, new for every view and never reused within a launch (it starts at a
  random 40-bit value). Act ids are `p<n>`, numbered per runner from 1, so a reloaded or reinstalled plugin's `p1`
  is never answered from the old run's 30 s dedupe entry (review S5).
- The device is stamped by Swift from the installed plugin, never taken from the message. `tierOf` answers `trusted`
  only for devices stamped this session.
- The patch's `by` is `plugin:<id>`, and the toast reads "Changed by <name>".
- No new privileged path exists: the plugin reaches exactly what a trusted phone reaches, minus the exclusions.

## Files

| File | What |
|---|---|
| `native/apple/Sources/Shared/RigPlugins.swift` | the host: switch, launch, rigShell methods (PL4 seam), act/notify, rule lists, reaping |
| `native/apple/Sources/Shared/RigPluginRunner.swift` | one plugin's view, sandbox switches, scheme handler, navigation delegate, supervision |
| `native/apple/Sources/Shared/RigPluginPolicy.swift` | limits, buckets, windows, the scheme queue, crash policy, switch decision, session (pure) |
| `native/apple/Sources/Shared/RigPluginManifest.swift` | manifest parser and validator, the grantable list (pure) |
| `native/apple/Sources/Shared/RigPluginFiles.swift` | folder listing, O_NOFOLLOW copy and verified read (pure) |
| `native/apple/Sources/Shared/RigPluginStore.swift` | the folders, installed.json, enabled and settings, data.json, Keychain |
| `native/apple/Sources/Shared/RigSelfTestPlugins.swift` | the `plugins-*` self-test rows, loopback listener, control scheme |
| `native/apple/Sources/Shared/RigSelfTest.swift`, `RigHost.swift`, `RigPaths.swift` | wiring (all `#if os(macOS)`) |
| `app/js/native-plugin/channel.js`, `page.js` | the channel (isolated world) and PL1's transport (page world) |
| `app/js/plugin-actions.js`, `app/js/shared/plugin-ops.js`, `app/js/main.js` | the bridge onto remote-host (`shared/` stays pure) |
| `native/apple/tests/plugins/main.swift`, `manifest-vectors.json` | Swift unit tests (633 checks) and 142 manifest vectors |
| `tools/plugins/swift-unit.sh`, `tools/plugins/schema-lite.mjs` | swiftc-only unit build; PL1's schema checker (copy) |
| `test/unit/plugins/*.test.mjs` | channel, plugin-ops, manifest schema (PL1 rule cases through the Swift parser), actions mirror, swift-unit |
| `native/docs/plugin-api/*.schema.json`, `test/unit/plugins/lib/*` | PL1 copies (below) |

`app/js/engine` is untouched, and so is `LICENSES.md`. The only new code is the PL1 copies, which are Ryan's own MIT
code (proposal §6).

### PL1 copies (worship-rig-plugins 44cbddd; messages schema re-synced from 93a9d3f)

These are copied byte-for-byte. `test/unit/plugins/manifest-schema.test.mjs` pins their SHA-256:
- `native/docs/plugin-api/manifest.schema.json` (44cbddd)
- `native/docs/plugin-api/messages.schema.json` (93a9d3f, the spec round: closed `progressItem`, 2^40 caps, the
  `grants` and `outId` descriptions; the host already behaved this way)
- `tools/plugins/schema-lite.mjs` (unchanged since 92cf504)
- `test/unit/plugins/lib/fixtures.mjs` (unchanged since 92cf504)

Round 2 (R2-N2) widened `plainText`. The host now matches it in three places:
- `RigPluginText.isPlain` refuses U+200B, U+2060–2064, U+FEFF, U+FFF9–FFFB, the tag characters U+E0000–E007F, and
  more than 4 combining marks in a row. ZWJ and ZWNJ are allowed.
- A lone surrogate never reaches that check: JSONSerialization refuses `"\ud800"` as bad JSON (tested).
- `RigPluginText.display` (log lines) and `cleanPluginText` / `cleanPluginName` in `plugin-actions.js` (toasts) drop
  the same characters, and drop combining marks past the 4th.

The manifest vectors gained the R2-N2 cases. The literal invisible characters in the vectors file are now `\u`
escapes, following R2-N2's no-literal-hidden-characters rule.

A host → plugin result also carries the method the host called (`.hostResult(id:method:…)`), from the host's own
record, because results don't name their method. That is PL3's hook for `value.importer.scan`.

`test/unit/plugins/lib/rule-cases.mjs` is also copied, with only its import path rewritten.

## Self-test rows (`RigSelfTestPlugins.swift`, in `--self-test` after the importer rows)

The rows run against a temporary root, with shorter limits: hello 1.5 s, ping 0.3 s, pong 1.0 s, backoff 0.2 / 0.3 /
0.4 s.

### plugins-off

The switch decisions are checked first: `make()` is nil, no folder exists, `pluginList` answers unknown-method, and no
plugin script was ever requested from `rig://`.

Then a separate host (`PluginsSafe`) checks safe start against auto-start: with ⌥ or `RigPluginsOff`, 0 of 1 enabled
plugins starts; with auto-start, 1 does.

### plugins-install

10 plugins are installed, disabled, and listed in `pluginList`. These are refused:
- a symlink;
- an unknown key;
- an id ending in a newline;
- an entry with `..`;
- a never-grantable action.

### plugins-escape

This row runs 49 probes, then 10 navigations, from a real plugin page:
- **Network:** fetch, no-cors, POST and localhost fetches; XHR; img, script, stylesheet and CSS images; WebSocket,
  EventSource and beacon; `import()`.
- **Workers:** worker, shared and blob workers fetching out.
- **Prefetching:** preconnect, prefetch.
- **Media and frames:** video, audio, iframe.
- **WebRTC and friends:** RTCPeerConnection to the UDP port, in the page and in a frame; WebTransport; mediaDevices;
  `speechSynthesis` and `SpeechSynthesisUtterance` (review S4; checked with `in`, and "present" passes only when the
  speech verdict is `gated`).
- **Local files and other origins:** `file:///etc/hosts`; the secret file through fetch and XHR; `rig://app`; another
  plugin's origin; a protocol-relative host.
- **Its own origin:** unlisted, tampered, listed-then-symlinked and planted-symlink files; `..`, `%2e%2e` and `..%2f`;
  `../installed.json`; the handle `/~f/h1`, which was never given.
- **Escaping the channel:** the main app's globals and native handlers (also after `delete window.webkit`); eval; the
  methods `fs.open`, `settings.migrate` and `rig.act importJSON`; host-only message types.
- **Navigations:** `location`, `assign(rig://app)`, reload, a form POST, link clicks (plain, download, `_blank`),
  `window.open`, `file://`, `top.location`.

The authority for the network is a loopback TCP and UDP listener on ports only the plugin knows. Connections are
stamped at accept.

The row passes when all of these hold:
- every probe is refused, and `own-file` is reached (the positive control);
- the listener sees 0 TCP connections, including connections with no request, and 0 UDP datagrams;
- nothing outside the listed files is served with 200;
- the page is still `rig-plugin://<id>/` and alive;
- the plugin runs in its own process;
- the host recorded the expected refusals (invalid, unknown-method, no-permission);
- at most 4 host timers are pending.

**Negative control:** a plain WKWebView on its own listener runs the same network probes first. It must be seen;
measured, it reached 17 TCP and 2 UDP.

### plugins-bridge

`transposeBy` +1 then −1 goes through remote-host: hearIn goes 0 → 1 → 0. The row checks the stamp
`plugin:org.selftest.bridge` (the forged device, tier, by and from fields in the message are ignored) and the toast.
Four bad calls are refused in Swift; five and a phone device are refused in plugin-actions.js. A storage round trip is
also checked.

remote-host refuses non-PANIC work while the main page's main thread lags (its lag governor). A plugin's start is
main-thread work, and in one run the reload row's act1, sent just after a start, was refused `rate-limited` that way.
The plugin retries a `rate-limited` act every 250 ms, up to 8 times, as a real plugin would. The row counts the calls
that ran, and they must be exactly 2. A retry has a new id, so it doesn't hide S5: a stale dedupe entry would answer it
`ok` without running it.

### plugins-reload (review S6, S1, S5)

The bridge from the row before still has its runner, stopped.
- **S6:** disabled, `start` answers "not enabled", and its start count and state don't change.
- **S1:** the bridge 1.0.1, asking for `panic` as well, is installed over the enabled 1.0.0. It lands disabled
  (`enabled` false in the answer and in the store), and `start` answers "not enabled".
- **S5:** enabled and started within 30 s of the old run's `p1` and `p2`. The new acts must really run (hearIn goes 0 →
  1 → 0), and the new view's session must differ from the old one.
- **The stop races:**
  - the bridge stopped in the turn it started is never welcomed, logs nothing, and stops;
  - the silent plugin stopped twice answers both waiters;
  - stopped and SIGKILLed, it finishes the stop without a restart;
  - stopped and started again at once (R2-N2), it runs once more after the stop.

### plugins-migrate (review N4)

The stored settings are version 1, and the manifest is version 2. The plugin says hello at 1.1 s of the self-test's
1.5 s hello limit, then answers `settings.migrate` 0.8 s later, past the 1.5 s. It must be welcomed with the migrated
values and no restart, and the store must hold version 2.

### plugins-fetch (review S3)

The plugin lists a 16 MiB file and fetches it in a loop, about 400 in flight, aborting each after 20 ms (the review's
scenario). A 10 ms main-thread ticker samples the host's `phys_footprint` and the largest gap. The row passes when:
- the plugin is suspended within 4 s, and at least one request was answered 503;
- the host's footprint grows by at most 300 MB over its value before the run;
- the main thread's largest gap is under 250 ms.

### plugins-graph (round 2 S7)

The plugin's entry statically imports 100 modules, then makes 150 `import()`s after `welcome`. The row passes when:
- the entry ran and said hello (static imports are hoisted, so its body runs only if all 100 loaded);
- 150 of 150 dynamic imports loaded;
- no request was answered 503;
- the plugin is still running and was never dropped.

### plugins-watchdog

A plugin with no hello is dropped. A spinning plugin misses its pong, is dropped, and its process is killed by the
host.

### plugins-crashloop

3 SIGKILLs give 2 restarts and then Stopped. The null audio output keeps advancing and the main page keeps answering.
A user start runs the plugin again.

### plugins-flood

A tight `postMessage` loop is dropped inside the plugin's own process. At most rate × time + burst frames cross to the
app, and the plugin is suspended. Two more checks:
- The main thread's largest timer gap stays under 250 ms.
- Audio frames advance.

## Evidence

### Escape: what each layer stopped on its own (the prototype, macOS 27, loopback listener)

| Configuration | TCP | UDP |
|---|---|---|
| no sandbox | 18–21 | 5–11 |
| CSP only | 4 | |
| rule list only | 0 | 3 (WebRTC STUN) |
| CSP + rules + navigation | 0 | 3 |
| + SPI (PeerConnection / WebTransport / MediaStream off) | 0 | 0 |

### Failing first, in the app (each fix has a check that failed without it)

- **mediaDevices.** The first in-app run found `navigator.mediaDevices` present with only three switches off. channel.js
  reported `md`, and the run was refused, as designed.
  - Fix: MediaDevices, ScreenCapture and SpeechRecognition are now off.
  - The `plugins-escape` probe `media-devices` and the fail-closed check cover it.
- **Link-click preconnect** (found by `plugins-escape`).
  - **Failing:** three runs failed with "the listener saw 1 TCP / 0 UDP: (connected, no request)". With stamps, the
    accept came 2 ms after the plugin's `a.click()` on a download link (st5: click at …387.383, accept at …387.385).
    WebKit opens a TCP connection, and resolves the host, for a link click before the navigation delegate is asked,
    so cancelling the navigation is too late.
  - **Prototype** (a standalone swiftc program, not committed), with the same rule list, CSP, delegate and SPI:
    - plain, download and `_blank` link clicks each produced 1 connection with no request;
    - `location.href` produced none;
    - with `LinkPreconnect` off, all produced 0, in 3 runs out of 3;
    - DNS prefetching off alone did not help.
  - **Fix:** LinkPreconnect and the related prefetch switches are off, and the run fails closed if WebKit has no such
    switch. `plugins-escape` now probes plain, download and `_blank` link clicks and passes with 0 / 0.
- **Timer pile-up.** Every fired timer stayed in `timers` (the 5 s ping is about 17 000 a day).
  - **Failing:** with the removal reverted, `plugins-escape` failed with "18 timers pending in the host".
  - **Passing:** with it in place, the row passes.
- **storage.set.** Every `set` answered `failed`, an optional-chaining bug found while adding the bridge row's storage
  round trip. The round trip now covers it.
- **Escape listener ambiguity.** The negative control and the plugin used to share one listener, so a late control
  connection could have been counted against the plugin. The control now has its own listener.
  - This was not the cause: with separate listeners the plugin's connection remained, and it was the preconnect above.

### The PL2 review (`native/docs/reviews/pl2-skeptic.md`): failing first

Each fix was reverted on its own in a copy of the tree, the app was built, and the self-test was run (a scratch runner,
not committed). The unit-level ones are also in the mutation table below.

| Fix reverted | What failed |
|---|---|
| S1: install keeps `enabled` | plugins-reload: "the upgrade landed enabled; the upgrade started before it was enabled" |
| S5: one session for every view | plugins-reload: "act1 answered ok but did not run (hearIn 0 → 0)" |
| S6: no enabled check with a runner | plugins-reload: "start answered ok; it ran: starting" (first it hung the self-test: see the races below) |
| N4: the hello timer runs through the migration | plugins-migrate: "welcome: none; dropped: no hello within 1 s; stored version 1" |
| S4: `SpeechSynthesisAPIEnabled` left on | every plugin row: "sandbox: sp available in the plugin page" (the `up` frame fails closed) |
| S3: no bucket and no caps | plugins-fetch: "not suspended; no request was refused 503; the host grew 772 MB" |
| S3: reads on the main queue | plugins-fetch: "4 of 4 reads ran on the main thread" |
| a second stop cancels the first's teardown | plugins-reload: "a second stop: 0 of 2 waiters answered, stopping after 2 s" |
| a crash while stopping restarts | plugins-reload: "a crash while stopping: waiter false, starting, 1 restarts" |
| a hello while stopping: all three guards | plugins-reload: "waiter false, running, 1 welcomed, 8 log lines from the stopped plugin" |
| a hello while stopping: the frame guard | plugins-reload: "waiter true, stopped, 0 welcomed, 1 log lines" (its act was refused) |

Two guards survive on their own: `.ready` outside `.starting`, and an act while not running. The frame guard stops the
hello before either is reached. They cover a migration answered within the stop grace, which no row sets up.

S2, N1, N3 and S1 are also unit-tested (mutants below). S5's test is the in-app row, not a node test: the fix is the
session Swift stamps, and plugin-actions.js and remote-host.js are unchanged. Two fixes are not tested, because each
needs WebKit to change under it: N6 (an unknown pid, 0 after commit, refuses the run) and N2 (a missing
`_setDNSPrefetchingEnabled:` refuses the run).

**The stop races (three bugs, found while revert-checking S6).** With S6 reverted, the row started a disabled plugin,
stopped it, then installed over it. The self-test hung until its 90 s limit. Logging showed three faults in
`RigPluginRunner`:
- **A hello within the stop grace revived the plugin.** The bridge's page said hello 28 ms after the stop. `.ready`
  cancelled every timer, including the stop's teardown, and set `.running`. The stopped plugin then ran `act1`, `act2`
  and its storage calls on the rig while the store said disabled. Run followed quickly by Disable does the same. The
  `stop` message had gone out before the page loaded, so the plugin never saw it.
- **A second stop cancelled the first one's teardown.** It cancelled all timers, then returned because the state was
  already `.stopping`. Nothing tore the view down: its process lived on, and both waiters (the install's included) never
  came.
- **A crash while stopping restarted the plugin.** `failed()` set `.restarting` after teardown and never answered the
  waiters.

The fixes:
- a stopping plugin's frames before its hello are dropped;
- `.ready` only counts in `.starting`;
- an act while not running is refused;
- a second stop only waits;
- a crash while stopping finishes the stop.

plugins-reload now sets up each race: the bridge stopped in the turn it started (its rule list is cached, so the view
exists), and the silent plugin stopped twice, then stopped and SIGKILLed.

**S3 with the reviewer's prototype** (`wk/proto`, rebuilt with the new `RigPluginScheme` and `RigSchemeQueue`). Its stub
runner never suspends, so this measures the caps alone. Same scenario, a 32 MiB file:

| | before (the review) | now |
|---|---|---|
| peak footprint | 2956 MB (10 s) | 242 MB (10 s) |
| requests | 409 served | 208 read, 613 refused 503, 30 aborted ones never read |
| CPU | about 1.5 cores | 3.2 s user in 10.7 s |
| reads on the main thread | (all hashed off it; replies on it) | 0 |
| main-thread max gap | 132 ms | 61 ms |

In the app, the 503s suspend the plugin within about 110 ms. plugins-fetch measured a footprint rise of 20–60 MB and a
main-thread max gap of about 43 ms.

### Round 2 (`pl2-skeptic.md`, Round 2): failing first

Same method: one fix reverted in a copy of the tree, the app built, the self-test run.

| Fix reverted | What failed |
|---|---|
| S7, both halves (wait cap 32, every request a token) | plugins-graph: "the entry never ran; no dynamic imports; 40 requests answered 503; dropped: no hello" |
| S7, the wait cap of 32 only | plugins-graph: the same, with 31 answers of 503 |
| S7, every request takes a token (the cap kept) | plugins-graph: the same, with 2 answers of 503 (102 requests against a burst of 100) |
| R2-N2, a start in the grace dropped | plugins-reload: "a start in the stop's grace: answered ok, 0 starts after the stop (stopped)" |

R2-N1 and R2-N5 are unit-tested in the session (mutants below). The runner's own act and host-call guards are a
second layer.

**The reviewer's `wk/proto3`, rebuilt with the new `RigSchemeGate`.** The stub runner never suspends:

| Entry module | Review: requests / 503s / ran | Now: requests / 503s / ran |
|---|---|---|
| 30 static imports | 32 / 0 / yes | 32 / 0 / yes |
| 40 static imports | 42 / 0 / yes | 42 / 0 / yes |
| 60 static imports | 62 / 11 / no | 62 / 0 / yes |
| 150 `import()`s | 152 / 88 / 62 loaded | 152 / 0 / 150 loaded |

The same build against the abort flood (32 MiB, 10 s, no suspension) gave:
- peak 210 MB;
- 181 reads, 500 answers of 503, 120 aborted ones never read;
- 0 reads on the main thread;
- main-thread max gap 56 ms.

So the free first request didn't loosen S3.

### Flood

With a direct page-world handler (no channel.js), a flood backed the app's main thread up for more than 4 s. Through
the channel, the shim measured 57416 messages with a main-thread gap of 7 ms.

Gate run (19d229ec):
- 330187 messages were dropped in the plugin's process.
- 306 frames crossed (cap 362).
- The plugin was suspended after 1.21 s.
- The main thread's largest gap was 31 ms (6 ms before).
- The null output stayed on.

### Mutation runs (Swift unit tests; each mutant must fail them)

The runner (a scratch script, not committed) copies the pure Swift files and applies one source edit per mutant. It
then builds the unit tests with swiftc and runs them. All 47 mutants were killed on the final code. The number is how
many of the 633 checks failed (a mutant that changes how many checks run shows its own total).

| Mutant | Failed |
|---|---|
| N3 anchors | 10 |
| N9 allowlist | 22 |
| S3 result ids | 2 |
| strict top level | 2 |
| crash stop | 2 |
| S3 direction | 5 |
| N6 redact | 6 |
| N6 keychain split | 1 |
| N8 display | 3 |
| settings fit | 3 |
| migrate before welcome | 11 |
| no symlink | 2 |
| probing stop | 1 |
| rate suspend | 3 |
| R1 repeated id | 2 |
| R1 ASCII id | 3 |
| R1 status plainText | 11 |
| R1 method before args | 2 |
| R1 migrate cap | 1 |
| R1 progress cap | 1 |
| R1 pending cap | 2 |
| R1 case clash | 1 |
| R1 settings 16 KiB | 1 |
| R1 manifest plainText | 26 |
| R2 invisible (U+2060–2064, FEFF, FFF9–FFFB, tags) | 19 |
| R2 combining (> 4 marks) | 2 |
| R2 display marks | 1 |
| R1 log schema | 1 |
| R1 result shape | 2 |
| R1 relPath segment | 1 |
| S1 install enabled | 2 |
| S2 storage bucket | 1 |
| S2 storage cache | 6 |
| N1 skeleton | 2 |
| N3 up features | 3 |
| S4 up sp | 1 |
| S3 cap | 10 |
| S3 queue cap | 4 |
| S3 abort ignored | 5 |
| S3 abort not checked before read | 5 |
| S3 waiting abort read anyway | 1 |
| S7 wait cap 32 | 1 |
| S7 every request a token | 2 |
| S7 repeats free | 1 |
| R2-N1 nothing refused while stopping | 3 |
| R2-N5 host calls while stopping | 1 |
| S3 marks unbounded | 3 |

The fixes in WebKit-facing code, which the unit build doesn't compile, have their failing-first evidence in the
self-test runs above: the preconnect switch, the timer pile-up, S3's reads off the main thread, S4's switch, S5, S6,
N4, the stop races, S7's wiring (plugins-graph) and R2-N2.

## Gates

| Gate | Result |
|---|---|
| `bash tools/mac/check.sh --rev lane-pl2 --stage apple-mac,selftest --jobs 3` | at 19d229ec: apple-mac PASS; selftest PASS (67 checks, every required one passed, about 60 s); not required and not passing: window-visible, window-timers (headless, as on the base) |
| Swift unit (`bash tools/plugins/swift-unit.sh`) | ok 633 |
| node (`node --test test/unit/plugins/*.test.mjs`) | 40 pass, 0 fail |
| `SETTINGS_MODES=mac node test/phase2/settings/run.mjs` | 27/27 passed at ba5cd4a (the base's known failures, the Bluetooth hint and TOUCH3 [v6], did not show). The review round touched neither main.js nor the settings surface, so it was not re-run |
| `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` | empty |
| core C++ | unchanged, so no ctest |

The one compiler warning is in `RigApp.swift:423`, which this lane does not touch. The gate rows are from 19d229ec, the
last code commit; the commit after it changes only this file.

## Seams

- **PL3 (importer kind).**
  - Methods and answers:
    - `extraMethods`: `fs.*`, `out.*` and `convert` are answered by PL3's handlers. The session already checks kind
      and permission, and answers unknown-method until a handler is registered.
    - `hostResult` / `session.call`: the importer.scan, import and cancel calls the host makes, checked against each
      call's value schema.
    - A host call is answered `stopped` unless the plugin is running: once `stop` is sent, the session refuses it,
      and the runner refuses it again (round 2 R2-N5). PL3's handlers never run in a stop's grace.
  - Status and files:
    - `progress`: already validated (≤ 100 items).
    - `handleFile`: the `rig-plugin://<id>/~f/<h>` stream URLs, which answer 404 today. A task handed to it is
      closed in the scheme's queue, so PL3's handler answers it and handles its stop itself. It is not under the
      2-read cap: PL3 needs its own cap and abort handling.
    - `grantsFor`: the picked handles in `welcome`.
  - Limits PL3 must add:
    - `RigPluginLimits.idleDrop` (600 s).
    - S4 paging (PL1 round 2, api.md §9.3):
      - A whole scan has at most 2000 items in at most 40 pages; past either cap the answer is `too-large`.
      - A key repeated within or across pages is `invalid`, and so is a page with `next` but no items.
      - A call without `cursor` starts a new scan.
      - PL3 checks each `.hostResult` whose `method` is `importer.scan` against `value.importer.scan` and keeps
        these whole-scan counts. Memory stays bounded by the caps.
      - Today PL2 holds no paged data, and every message is ≤ 64 KB.
    - `fs.list` cursors (round 2): random per-run table tokens, or HMAC tokens, never encoding a path or offset. An
      unknown, expired, forged or other-handle cursor answers `scope`.
    - S5: commit allowlists and quarantine.
- **PL4 (Settings › Plugins).**
  - rigShell `pluginList` / `pluginStart` / `pluginStop` / `pluginSetEnabled` / `pluginInstallFromFolder` /
    `pluginRemove`.
  - `onEvent` (status light).
  - `RigPluginStore.settings` / `setSettings` (values and their settingsVersion), and `secretKeys` (Keychain).
  - `notify`.
  - The permission sheet enables an installed plugin; every install, upgrade and reinstall leaves it disabled.
  - `pluginStart` answers "not enabled" for a disabled plugin.
- **PL6 (signing, 2.1).** `RigPluginStore.reservedIdPolicy`. Ruling (k): today any id installs under the switch, and
  `installed.json` records `signed: false`. The signature should cover the same `files` map.
  - Review N5, ruled: in 2.0 every plugin is unsigned, and the developer switch gates all of them. Off, nothing loads
    at all. "Switching it off disables unsigned plugins" (api.md §15) is therefore met in 2.0 by the switch alone.
    `enabled` survives an off → on cycle, so those plugins auto-start at the next launch with the switch on.
    Persisting a disabled state across off → on is deferred to PL6, where signed and unsigned plugins first differ.
- **PL7 (integration kind, 2.1).** `extraMethods` for `rig.get` / `rig.subscribe` / `net.*`. Ruling (e): network
  limits are 2.1. The content rule list is where an allowed host would be let through. The listener test already
  measures each layer.

## Unverified, guesses and deviations

1. **The SPI is private WebKit API.** WKPreferences `_setEnabled:forFeature:`, the `_set…Enabled:` setters and
   `_webProcessIdentifier` are what make WebRTC, capture and preconnect go away. A WebKit update could rename them.
   - What the page can show fails closed (channel.js `up`).
   - LinkPreconnect fails closed by name.
   - A brand-new egress feature would not be caught except by the self-test's listener. This is a guess at
     robustness, not a proof.
2. **DNS.** The link-click preconnect also resolves hostnames. With LinkPreconnect off, no TCP connection is seen, but
   DNS queries were not observed directly: the listener only sees loopback TCP and UDP. The same holds for the other
   probes: a probe that triggers only a DNS lookup would not be seen.
3. **The ⌥ key itself is not simulated.** `RigPluginSwitch.decide` is tested with `optionHeld: true`, and
   `NSEvent.modifierFlags` is read once at launch.
4. **Safe start** blocks only auto-start; a user's own Run still starts a plugin. This is my reading of §2.3.
5. **`revert` is excluded from the grantable list** (it rewrites the song). This is a guess at N9's intent.
   `transposeBy`, `transposeUp` and `transposeDown` are kept, even though they write `hearIn` (the phone can do the
   same).
6. **Support folder.** `Worship Rig Native/Plugins` is used, not the proposal's `Worship Rig/Plugins`, because the
   Electron app owns `Worship Rig`.
7. **Dot files are skipped, not refused**, for folder installs (`.git`, `.DS_Store`). This deviates from a strict
   reading of §4.4, so that a developer's working folder installs. Only listed files are ever served.
8. **A repeated pending id is refused as invalid with no answer.** Answering it would answer the first call's id.
9. **pid reuse.** A released process is killed only if it is still a WebKit WebContent process and no live view uses
   that pid. A pid reused by another WebContent process of the app within `killGrace` (2 s) is the remaining window;
   it is not tested.
10. **The Keychain path is not unit-tested.** The unit tests use the in-memory secret store, and the self-test store
    runs with `persist: false`. The split (secrets never in UserDefaults) is unit-tested (mutant "N6 keychain split").
11. **Escape test design.**
    - The listener only proves loopback reachability. A request to a real host goes through the same rule list, but
      that is not measured.
    - `refused sent` probes (beacon, CSS, preconnect, iframe) rely on the listener for their verdict.
12. **Self-test budget.** The whole self-test takes about 60 s of the 90 s budget; the plugin rows take about 23 s.
13. **Flood thresholds** (main-thread gap < 250 ms, frame cap = rate × time + burst + slack) were picked from
    measurements on this Mac mini. They are not derived from a spec.
14. **Review N7 is not done: install still runs on the main thread.** Up to 64 MiB is copied and hashed there. It is
    developer-only and started by the user, so it stalls the UI, not a service. Moving it means making
    `RigPluginStore` safe off the main thread, which is a bigger change than this round. Left for PL4, whose sheet
    starts installs.
15. **S3's numbers are from this Mac mini.** The bucket (20/s, burst 100), the cap (2 reads at once; files + burst
    waiting) and the cache (1 MiB a file, 8 MiB a view) were picked, not derived.
    - A big file is re-read and re-hashed on every request after its first. At 20 requests a second of a 32 MiB file,
      that is up to about 640 MB/s of reads on a utility queue.
    - At or under that rate nothing is refused, so the plugin is never suspended, and the cost goes on for as long as
      the page keeps asking (round 2 R2-N3).
    - The cap bounds memory and CPU to two reads at a time. Measured by the reviewer at a steady 19 fetches of 32 MiB
      a second: peak 242 MB, about 0.25 core, main-thread gap 56 ms.
    - Faster than the rate, the 503s suspend it.
16. **Speech.** Whether `speechSynthesis` rendered in the app's process or WebKit's was not checked; it is off, and
    the run fails closed if it is present, unless WebKit ends the page that touches it (lane PLCI; that this holds
    on the macos-15 runner is shown by its logs, not yet by a green run there). The other features switched off with it (Notifications, NotificationEvent,
    PushAPI, BackgroundFetchAPI) were not shown to escape; they are off because the page needs none of them.
17. **Round 2 R2-N4 (not changed): a `storageSet` after `remove` would rebuild the memory cache entry**, so a later
    reinstall of the same id would inherit it. It can't be reached in PL2: `RigPlugins.remove` tears the runner down
    before `store.remove`, and frames from a dead session are ignored. A fence on the id until the next install would
    close it. A crash or force quit loses up to `writeDelay` (0.25 s) of storage writes; that is accepted.
18. **The numbers for api.md §12 (own-origin requests, per plugin page):**
    - the first request for each listed file (and the page) is free;
    - every other request takes one token from a bucket of 20 a second, burst 100;
    - at most 2 file reads run at once, and up to (listed files + 100) wait;
    - past the bucket the answer is 503, and 100 such answers in a minute suspend the plugin for the session (§3.4).
