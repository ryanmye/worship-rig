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
- The plugin is installed disabled.
- The manifest is re-validated on every discovery.

Other storage:
- `data.json` (`storage.get` / `storage.set`) is capped at 256 KB.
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
   page, the popover, the importer or another plugin, and fails closed otherwise. The data store is non-persistent.
2. **Scheme handler.** It serves only this view's own id: the files in `installed.json`, hash-checked on every
   request. `/~f/<handle>` is PL3's seam and answers 404 today. Only GET is allowed; anything else gets 404.
3. **Content rule list.** Block everything, then ignore-previous for `^rig-plugin://<id>/`.
4. **CSP, as a header and as a meta tag:** `default-src 'self'; connect-src 'self'; frame-src 'none'; object-src
   'none'; base-uri 'none'; form-action 'none'; worker-src 'self'`.
5. **Navigation delegate.** It allows one main-frame load of the page and nothing else. It refuses downloads, new
   windows, file panels and dialogs, and denies media capture.
6. **WKPreferences SPI (`RigPluginSandbox.harden`)** turns these features off:
   - PeerConnection, WebTransport;
   - MediaStream, MediaDevices, ScreenCapture, SpeechRecognition;
   - LinkPreconnect, LinkPreconnectEarlyHints, LinkPrefetch, SpeculationRulesPrefetch;
   - DNS prefetching.

   Fail closed works two ways:
   - channel.js's first `up` frame reports whether `RTCPeerConnection`, `WebTransport` and `navigator.mediaDevices`
     exist. The session refuses the run unless all three are undefined.
   - The page can't observe LinkPreconnect, so `harden` returns the required switches it could not find, and the
     runner refuses to start if any are missing.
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
- `progress`: ≤ 100 items.
- `migrate`: ≤ 32 values.
- Settings: each value must fit its field. Over 16 KiB in total, or a failed migration, falls back to the defaults.

Rate limits and supervision (§3.4, §4.5):
- Per-method buckets: act 10/s, panic 5/s, heavy 2/s, progress 10/s, log 20/s.
- 100 rate-limited messages suspend the plugin for the session.
- 20 permission denials in a minute stop it as probing.
- Watchdogs: hello within 10 s; a ping every 5 s; a pong within 15 s, or the plugin is dropped and its process killed.
- Crashes: restart backoff of 1 s, 5 s, then 30 s. 3 failures in 10 minutes stop the plugin.
- Audio and the main page carry on throughout.

### Bridge (`plugin-actions.js`, `shared/plugin-ops.js`)

`rig.act` runs only names that are both granted and in `PLUGIN_GRANTABLE`:
- That list is ACTIONS ∪ PAGE_COMMANDS minus the library, song, disk and audio-restart edits (N9).
- MAC_ONLY / R9 names and HELPERS are never grantable, and remote-host refuses them again.

How it runs:
- The action goes through `remote-host.js receive()` at the trusted tier, with device `plugin:<id>`.
- The device is stamped by Swift from the installed plugin, never taken from the message. `tierOf` answers `trusted`
  only for devices stamped this session.
- The patch's `by` is `plugin:<id>`, and the toast reads "Changed by <name>".
- No new privileged path exists: the plugin reaches exactly what a trusted phone reaches, minus the exclusions.

## Files

| File | What |
|---|---|
| `native/apple/Sources/Shared/RigPlugins.swift` | the host: switch, launch, rigShell methods (PL4 seam), act/notify, rule lists, reaping |
| `native/apple/Sources/Shared/RigPluginRunner.swift` | one plugin's view, sandbox switches, scheme handler, navigation delegate, supervision |
| `native/apple/Sources/Shared/RigPluginPolicy.swift` | limits, buckets, windows, crash policy, switch decision, session (pure) |
| `native/apple/Sources/Shared/RigPluginManifest.swift` | manifest parser and validator, the grantable list (pure) |
| `native/apple/Sources/Shared/RigPluginFiles.swift` | folder listing, O_NOFOLLOW copy and verified read (pure) |
| `native/apple/Sources/Shared/RigPluginStore.swift` | the folders, installed.json, enabled and settings, data.json, Keychain |
| `native/apple/Sources/Shared/RigSelfTestPlugins.swift` | the `plugins-*` self-test rows, loopback listener, control scheme |
| `native/apple/Sources/Shared/RigSelfTest.swift`, `RigHost.swift`, `RigPaths.swift` | wiring (all `#if os(macOS)`) |
| `app/js/native-plugin/channel.js`, `page.js` | the channel (isolated world) and PL1's transport (page world) |
| `app/js/plugin-actions.js`, `app/js/shared/plugin-ops.js`, `app/js/main.js` | the bridge onto remote-host (`shared/` stays pure) |
| `native/apple/tests/plugins/main.swift`, `manifest-vectors.json` | Swift unit tests (517 checks) and 142 manifest vectors |
| `tools/plugins/swift-unit.sh`, `tools/plugins/schema-lite.mjs` | swiftc-only unit build; PL1's schema checker (copy) |
| `test/unit/plugins/*.test.mjs` | channel, plugin-ops, manifest schema (PL1 rule cases through the Swift parser), actions mirror, swift-unit |
| `native/docs/plugin-api/*.schema.json`, `test/unit/plugins/lib/*` | PL1 copies (below) |

`app/js/engine` is untouched, and so is `LICENSES.md`. The only new code is the PL1 copies, which are Ryan's own MIT
code (proposal §6).

### PL1 copies (worship-rig-plugins 44cbddd)

These are copied byte-for-byte. `test/unit/plugins/manifest-schema.test.mjs` pins their SHA-256:
- `native/docs/plugin-api/manifest.schema.json` (44cbddd)
- `native/docs/plugin-api/messages.schema.json` (44cbddd)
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

7 plugins are installed, disabled, and listed in `pluginList`. These are refused:
- a symlink;
- an unknown key;
- an id ending in a newline;
- an entry with `..`;
- a never-grantable action.

### plugins-escape

This row runs about 48 probes, then 10 navigations, from a real plugin page:
- **Network:** fetch, no-cors, POST and localhost fetches; XHR; img, script, stylesheet and CSS images; WebSocket,
  EventSource and beacon; `import()`.
- **Workers:** worker, shared and blob workers fetching out.
- **Prefetching:** preconnect, prefetch.
- **Media and frames:** video, audio, iframe.
- **WebRTC and friends:** RTCPeerConnection to the UDP port, in the page and in a frame; WebTransport; mediaDevices.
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

### Flood

With a direct page-world handler (no channel.js), a flood backed the app's main thread up for more than 4 s. Through
the channel, the shim measured 57416 messages with a main-thread gap of 7 ms.

Gate run (eb0322b7 and LANE.md):
- 297652 messages were dropped in the plugin's process.
- 304 frames crossed (cap 360).
- The plugin was suspended after 1.19 s.
- The main thread's largest gap was 20 ms (6 ms before).
- The null output stayed on.

### Mutation runs (Swift unit tests; each mutant must fail them)

The runner (a scratch script, not committed) copies the pure Swift files and applies one source edit per mutant. It
then builds the unit tests with swiftc and runs them. All 30 mutants were killed on the final code. The number is how
many of the 517 checks failed.

| Mutant | Failed |
|---|---|
| N3 anchors | 10 |
| N9 allowlist | 22 |
| S3 result ids | 2 |
| strict top level | 2 |
| crash stop | 2 |
| S3 direction | 5 |
| N6 redact | 2 |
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
| R1 log schema | 1 |
| R1 result shape | 2 |
| R1 relPath segment | 1 |
| R2 invisible (U+2060–2064, FEFF, FFF9–FFFB, tags) | 19 |
| R2 combining (> 4 marks) | 2 |
| R2 display marks | 1 |

Two fixes are in WebKit-facing code that the unit build doesn't compile: the preconnect switch and the timer pile-up.
For those, the failing-first evidence is the self-test runs above.

## Gates

| Gate | Result |
|---|---|
| `bash tools/mac/check.sh --rev lane-pl2 --stage apple-mac,selftest --jobs 3` | apple-mac PASS; selftest PASS (63 checks, every required one passed, about 52 s); not required and not passing: window-visible, window-timers (headless, as on the base) |
| Swift unit (`bash tools/plugins/swift-unit.sh`) | ok 517 |
| node (`node --test test/unit/plugins/*.test.mjs`) | 40 pass, 0 fail |
| `SETTINGS_MODES=mac node test/phase2/settings/run.mjs` | 27/27 passed (the base's known failures, the Bluetooth hint and TOUCH3 [v6], did not show) |
| `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` | empty |
| core C++ | unchanged, so no ctest |

The one compiler warning is in `RigApp.swift:423`, which this lane does not touch. The rows above are from the final
commit's run.

## Seams

- **PL3 (importer kind).**
  - Methods and answers:
    - `extraMethods`: `fs.*`, `out.*` and `convert` are answered by PL3's handlers. The session already checks kind
      and permission, and answers unknown-method until a handler is registered.
    - `hostResult` / `session.call`: the importer.scan, import and cancel calls the host makes, checked against each
      call's value schema.
  - Status and files:
    - `progress`: already validated (≤ 100 items).
    - `handleFile`: the `rig-plugin://<id>/~f/<h>` stream URLs, which answer 404 today.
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
  - The permission sheet enables an installed plugin; install leaves it disabled.
- **PL6 (signing, 2.1).** `RigPluginStore.reservedIdPolicy`. Ruling (k): today any id installs under the switch, and
  `installed.json` records `signed: false`. The signature should cover the same `files` map.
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
12. **Self-test budget.** The whole self-test takes about 52 s of the 90 s budget; the plugin rows take about 13 s.
13. **Flood thresholds** (main-thread gap < 250 ms, frame cap = rate × time + burst + slack) were picked from
    measurements on this Mac mini. They are not derived from a spec.
