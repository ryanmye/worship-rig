# Lane PL7: the integration kind (Mac app, Rig 2.1 draft)

Branch `lane-pl7`, from v2-native 792277a8. Spec: PL1's `spec/api.md` §9.4, the §10.1 events (`net.ws.message`,
`net.ws.closed`, `state.<topic>`), §12 (limits) and `permissions.md` (`read` for integrations, `actions`, `net`),
PLUGINS-PROPOSAL row PL7. Everything here is behind the developer switch: `RigHost.attachPlugins` makes a
`RigPluginIntegrations` only when `RigPlugins` exists, so with the switch off none of it exists, registers or loads
(`plugin-topics.js` is imported only by `plugin-actions.js`, which main.js loads only when Swift calls it).

**Status: DONE (steps 1 to 5), after the midway security review.** Steps 1 to 3 (state, `rig.act` checked and
unchanged, the net broker) were reviewed at the midpoint (`native/docs/reviews/pl7-security-midway.md`, verdict: fix
S1 to S3 first). Every finding the coordinator asked for is fixed with a test that fails without it (see "Review
fixes"). Step 4 (`exports` → `action.invoke` from MIDI Learn and pedals, Pause all) and step 5 (Settings › Plugins:
the connection line) followed. Commits: ce11e470 (midpoint), 801b12ae (the review fixes), and the steps 4 to 5
commit after it.

## Threat model

The attacker is a plugin's code: an installed, approved integration whose page runs hostile JavaScript, and the
devices it talks to (a hostile LAN server, or a DNS answer it controls). What it must not do:

1. **Reach the network on its own.** Its page has no network: PL2's content rule list (block everything, then allow
   only `rig-plugin://<id>/`) and its CSP (`connect-src 'self'`, `frame-src 'none'`) are unchanged, and are the same
   for every kind. PL7 adds no WebKit networking; every byte goes through `RigPluginNet` in Swift.
2. **Reach a host or port its manifest doesn't list**, including by a `$setting:` value that holds more than a host
   (`192.168.1.20:80`, `user@host`, `host/path`, a zone, octal or hex forms, `localhost`). A setting's value must
   parse as exactly one host (`RigNetHost.parse`, strict) or its entry is dropped; the URL's own parse refuses
   userinfo, `%` in the authority, a backslash, non-ASCII and control characters.
3. **Steer a listed name somewhere else**: DNS rebinding (public then private, or the other way), a mixed answer, a
   v4-mapped or NAT64 / 6to4 / Teredo form of a private or loopback address, the Mac's own addresses, loopback.
   Each connect resolves the name once, checks **every** address it got (`RigNetGuard.check`), and connects
   `NWConnection` to the checked **IP**, never the name, so there is no second resolution to race. After `.ready`,
   `currentPath.remoteEndpoint` must be that address. Loopback is refused twice: by class, and by
   `prohibitedInterfaceTypes = [.loopback]`. Proxies are refused (`preferNoProxies`).
4. **Leave its allowed set by redirect.** `net.http` follows at most 3 redirects, each only to the **same host** and
   only to a URL that matches an entry again, and resolves and checks it again. Anything else is `scope`.
5. **Smuggle or inject over HTTP/WS.** The broker writes its own HTTP/1.1 and RFC 6455 framing (no
   `NWProtocolWebSocket`, no `URLSession`), so the request line, `Host` and the headers are ours: reserved headers
   (`Host`, `Content-Length`, `Transfer-Encoding`, `Connection`, `Upgrade`, `TE`, `Proxy-*`, …) and CR / LF / NUL in
   names or values are refused; a response with both `Transfer-Encoding` and `Content-Length`, two lengths, a
   folded line, a non-chunked transfer coding or an HTTP/2 status line fails.
6. **Exhaust the Mac.** §12's limits, each its own check: 4 sockets; 50 calls a second on `net.ws.*` (the session's
   bucket) and 50 messages a second in (per socket: over it closes that socket, 1008 `rate-limited`); 64 KiB per
   message both ways, counted on the event's JSON after escaping (over it closes, 1009 / `too-large`); a send queue
   of 1 MiB (`busy`); `net.http` 1 a second (the session), 30 a minute and 4 at once (the broker), 15 s each,
   head ≤ 16 KiB, body ≤ 64 KiB (`too-large`); `rig.get` 2 a second; `rig.subscribe` 2 a second, burst 4 (a host
   choice: the spec has no row); `state.*` at most 20 a second per topic (coalesced: the latest value wins).
   A broker refusal counts like the session's own (§4.5): `no-permission` toward probing (20 a minute: stopped),
   `rate-limited` toward suspension (100 a minute).
7. **Read more than its `read` topics.** `rig.get` / `rig.subscribe` are checked in the session against the manifest's
   `read` strings, and again on the page (`from.read` is Swift's stamp). Each topic is a fixed allowlist of fields
   built from remote-host's own feed (what a trusted phone sees: `mirrorState` already leaves out device-local
   settings), never the store.
8. **Act beyond its `actions`.** `rig.act` is PL2's path, unchanged: manifest `actions` ∩ `RigPluginActions.grantable`
   in Swift, the same allowlist again in `plugin-ops.js`, PANIC on its own 5 a second bucket. The allowlist is not
   widened.
9. **Be fired beyond its `exports`, or keep running when paused.** A learned button can only make Rig send
   `action.invoke {name}` for a name the manifest's `exports` lists, to a running integration, never while Pause all is
   on (RigInvokeGate). A press is the user's, so the plugin gets nothing it couldn't already ask for; the gate only
   bounds how often (5 a second, 4 unanswered) so a stuck key can't flood it.

Out of scope: a compromised WebKit process (PL2's model: its sandbox is WebKit's), TLS interception (the system's trust
store decides), and what a hostile LAN device does with the data the user let the plugin send it.

## Design as built

### State (`rig.get` / `rig.subscribe` → `state.<topic>`)

- One path: `plugin-actions.js`'s remote-host instance (PL2's, the one `rig.act` uses) now gets a `publish` that keeps
  a mirror of its feed (`snap`, then `patch` and `ctl`, as a phone keeps one; a patch out of order asks for a new
  snap). `shared/plugin-topics.js` builds each topic from the mirror. No second state path.
- Topics (`permissions.md`): `song` {id, name, key, playKey, tempo, timeSig, index, cued}; `setlist` {id, name,
  index, songs [{id, name, key, tempo}], more}; `snapshot` {songId, n, count}; `transport` {click {on, counting,
  available}, tempo, timeSig}; `lock` {locked}; `library.index` {songs [{id, name, key, tempo}], more};
  `library.charts` the current song's chart {id, name, chart {text, format?, key?}, truncated}. Each fits one 64 KiB
  event (lists stop with `more: true`; a chart is cut on whole characters, `truncated: true`).
- Swift (`RigPluginIntegrations`) keeps one `Run` per plugin view (its `runSession`): its topics, its broker, its
  coalescer. The union of every run's topics is the page's watch set (`{op: 'watch'}`); the page pushes a watched
  topic's new value (only when its JSON changed) through rigShell `pluginStateEvent`; Swift fans it out. A new
  subscription gets each new topic's current value once, from the watch answer (a duplicate push was found and fixed
  here; see Evidence). A run that ends (stopped, failed, suspended, restarting) drops its topics and closes its
  sockets; `stopping` closes the sockets at once (§6: nothing new runs after `stop`).
- welcome's `grants` for an integration: `read` = its topics, the other permission keys as the manifest asks.

### `rig.act`

PL2 built it for every kind; PL7 checked it against §9.4 and changed nothing. The session test "PANIC has its own 5/s"
(main.swift) and PL2's `plugins-bridge` row cover it.

### The broker (`RigPluginNet`, `RigPluginNetPolicy`)

- `net.ws.open {url}` → `{sock}` (`s1`, `s2`, … per run); `net.ws.send {sock, text}`, `net.ws.close {sock}` → null.
  Events `net.ws.message {sock, text}` and `net.ws.closed {sock, code, reason}` (the server's close, a failure, or a
  limit; not after the plugin's own close).
- `net.http {url, method?, headers?, body?}` → `{status, headers (lowercased, repeats joined), body (text)}`.
- Error codes: a URL that matches no entry → `no-permission` (counted as probing); a bad URL or argument →
  `invalid`; a refusal after DNS, a refused redirect, or a socket that isn't open → `scope`; the socket cap and the
  broker's own rates → `rate-limited`; a body or message over 64 KiB → `too-large`; the send queue → `busy`;
  15 s → `timeout`; anything else → `failed`.
- Text only: a binary message closes the socket (1003). TLS: SNI = the name, TLS 1.2 minimum, the system's trust.
- The self-test seam `RigNetHooks {resolve, loopbackAsLan}`: a fake DNS, and 127.0.0.1 (exactly; not 127.0.0.2,
  not ::1) counted as a LAN address that isn't the Mac's own. `RigPluginIntegrations.selfTestNet` takes it only when
  `host.selfTest != nil`; the app never sets it.

### Exports → `action.invoke` (step 4)

- A plugin export is a MIDI Learn button with the id `plugin:<plugin id>:<export name>` (`shared/learn.js`
  `PLUGIN_CONTROL_RE`: the manifest's id and export-name patterns, so no other id can pass). The store keeps it like the
  fixed button rows (a note or a CC; CC 64 stays the sustain pedal); `controller.learn` learns it as a button
  (conflicts clear as for any button); `triggerButton` on a press (not a release; a CC footswitch's retrigger rule as
  for any learned CC button) calls `window.rig.plugins.invoke(id, name)` if it exists. "Pedal" means a footswitch
  learned this way: the sustain pedal is never remapped.
- Under Perform Lock it still fires: learned buttons work under the lock, and DECISIONS Q3 (a) is "a plugin's declared
  actions keep working, as does Pause all".
- `rig.plugins.invoke` → rigShell `pluginInvoke` → `RigPluginIntegrations.invoke`: Pause all off, a running
  integration, then `RigInvokeGate` (the name is in `exports`; at most 4 unanswered; 5 a second, burst 5) → the
  session's host call `action.invoke {name}`. The answer only frees the gate (an unanswered press frees itself after
  the act timeout, 10 s). No `args`: a press has none.
- A mapping counts only while it can fire (pl7-skeptic S1): `rig.plugins.hasExport(id)` is true for an enabled,
  approved integration that exports the name (Rig pushes the list, `__rigShell.pluginExports`, and the page fetches it
  once at load: rigShell `pluginExports`). Otherwise `learnedAll` leaves the mapping out, so the note or CC plays as
  it would unmapped (the switch off, the plugin disabled, removed or not yet approved). A stale press warns once.
- Learning happens in Settings › Plugins (each enabled, approved integration's exports, Learn / Clear). It never takes
  the PANIC control (passed through, as `learnCapture` does) and says what it replaced. Leaving the view or closing
  Settings cancels it. Every plugin mapping is also listed, with Clear, in Settings › MIDI's Learn table and the v6
  learned list ("Plugin <id>: <name>"), even when its plugin is gone. Nothing in `app/js/engine` was needed.

### Pause all

`RigPlugins.pauseAll(on)` (rigShell `pluginPauseAll`, Settings › Plugins' "Pause all plugins" / "Resume plugins"):
on stops every integration's runner (reason `user`; a pending crash restart is voided by the stop), and while on a
start of an integration (Run, a stop-then-start, a restart) is refused ("Pause all plugins is on") and no export fires.
Off restarts nothing. Kept for this launch only. Importers are not paused (an import the user started finishes or is
cancelled from its own sheet). It is a rigShell call from the main page, so Perform Lock (a page setting) doesn't touch
it. The proposal puts it in "the popover"; it is in Settings › Plugins only.

### Settings › Plugins (step 5)

The status line was already PL4's (the plugin's own `ui.status`, shown while it runs). PL7 adds, for a running
integration, `list()`'s `net` {open, connecting, lastAddress, lastError} as one line: "Connections: 1 open · 1
connecting · last reached 192.168.1.20 · last refused: …" (cleaned like every plugin text). The last address is the
checked IP the broker connected to (the review's S4 suggestion: the user sees where a `$setting:` or `.local` name
led). Plus the Pause all button and line, and the exports' Learn / Clear rows. The broker's changes (a socket
added, opened or dropped, a connection, a refusal) call `RigPlugins.changed()`, which is throttled to one push every
0.3 s and only while the view is watching (pl7-skeptic S5). The last address is the last of up to 16 kept (S6).

### Files

Shared = `native/apple/Sources/Shared/`.

- `Shared/RigPluginNetPolicy.swift`: pure: limits, addresses and their classes, hosts, URLs, `$setting` entries, the
  guard, WebSocket framing, HTTP request / parser / redirects, the coalescer, RigInvokeGate.
- `Shared/RigPluginNet.swift`: the broker (Network.framework; no WebKit).
- `Shared/RigPluginIntegrations.swift`: the kind: handlers, runs, topics, `pluginStateEvent`, `pluginInvoke`.
- `Shared/RigPluginPolicy.swift`: the session's integration gate (topics, buckets), `handlerRefused`,
  `forgetHostCall`; `RigPluginCallError` moved here.
- `Shared/RigPluginRunner.swift`, `Shared/RigHost.swift`, `Shared/RigPlugins.swift`: the seams (a handler's refusal
  counted; the feature registered; the error type moved); Pause all, `liveExports`.
- `app/js/shared/plugin-topics.js`, `app/js/plugin-actions.js`, `app/js/main.js`: the topics; the feed mirror and
  `state()`; `__rigShell.pluginState`.
- `Shared/RigSelfTestIntegrations.swift`: the `plugins-integration` row and its fake LAN server.
- `native/apple/tests/plugins/net.swift`, `test/unit/plugins/topics.test.mjs`: the unit tests.
- `app/js/shared/learn.js`, `app/js/store.js`, `app/js/controller.js`: step 4: `plugin:` control ids, stored,
  learned, fired.
- `app/js/plugin-host/rig-plugins.js`, `app/js/views/settings-plugins.js`, `app/js/views/settings.js`,
  `app/styles-settings.css`: `invoke`, `pauseAll`, `hasExport`; the Settings › Plugins rows; the Learn table's
  plugin rows.
- `test/unit/plugins/exports.test.mjs`, `test/unit/plugins/settings-ui.test.mjs`,
  `test/phase2/settings/plugins.mjs`: the step 4 / 5 tests.

## Evidence

### Unit tests (`tools/plugins/swift-unit.sh`, `native/apple/tests/plugins/net.swift`)

`ok 1461` (1096 before this lane), 11.4 s. `net escapes: 43 of 43 refused as expected`. Pure vectors: 37
address classes, 37 refused host strings, 23 refused URLs, 8 `$setting` injections, the guard's 19 cases, 13 WebSocket
decoder failures, 14 HTTP request injections, 11 HTTP response failures, 5 redirect locations, the coalescer at 200
offers a second. The session gate: topics, the `rig.get` / `rig.subscribe` / `net.http` / `net.ws.*` buckets, a
handler's refusals toward probing (20) and suspension (100), integrations only.

The broker runs end to end against a fake HTTP / WebSocket server on 127.0.0.1 (`FakeNetServer`: our own code, no
SetFlow code), with a fake DNS and `loopbackAsLan`. The escape table (each must be refused with this code):

| Attempt | Code |
|---|---|
| send on a closed socket; on a socket that never was | scope |
| `$setting` host with a port (`lan.test:<port>`, `127.0.0.1:<port>`) | scope (no entry; refused after DNS) |
| `$setting` host `user@lan.test`, `localhost` | invalid |
| `$setting` host `lan.test/x`, `public.test#` | no-permission (no entry made) |
| another port; another host | no-permission |
| userinfo in the URL; an http URL to `net.ws.open` | invalid |
| a public address under `lan` | scope |
| DNS rebinding, public then private: the 1st connect (ws and http) | scope (the 2nd, private, is allowed) |
| DNS rebinding, private then public: the 2nd connect (ws and http) | scope (the 1st was allowed) |
| a mixed answer (private + public) | scope |
| `::ffff:127.0.0.1`, `::1`, `127.0.0.2` | scope |
| the Mac's own LAN address (from `getifaddrs`) | scope |
| loopback under `internet` | scope |
| the server refuses the upgrade (403) | failed |
| an inbound flood (300 messages at once) | the socket closes, 1008 `rate-limited`, ≤ 50 delivered |
| a 70 KB message | the socket closes, 1009 |
| a message under 64 KiB that is over it once JSON-escaped (20 000 control bytes) | the socket closes, `too-large` |
| a 5th socket | rate-limited (4 open) |
| an http redirect to another host (public), to a public address, to another port, by network path (`//host`) | scope |
| an http redirect to **another allowed LAN host** | scope (only the same-host rule refuses it) |
| a redirect with userinfo | invalid |
| a redirect loop (4 hops) | failed |
| a body over 64 KiB | too-large |
| a header with CRLF; a `Host` header; `PATCH` | invalid |
| a response that never comes (15 s; 3 s in the test) | timeout |
| `net.http` over 30 a minute | rate-limited (≥ 10 of 40) |

Also checked there: one resolution per connect; `connectedTo` is the checked address only; the server saw exactly the
broker's connections; a same-host redirect is followed; a binary message (1003), a masked server frame (1002) and the
server's close (1000) each close the socket with `net.ws.closed`; pings are answered; after `closeAll` nothing new runs.

**Each guard reverted** (a copy of the tree in the scratchpad, one change at a time, the unit build run on it; the
script is not in the repo). Every one fails at least one test:

| Guard reverted | Failing tests |
|---|---|
| the scope check in `RigNetGuard.check` | 31 |
| only the first address of an answer checked | 14 (the mixed answer passes) |
| the Mac's own addresses not refused | 3 |
| a ':' host parsed as a name when it isn't IPv6 | 7 (`192.168.1.20:80` …) |
| a `$setting` value not checked as a host | 7 |
| the same-host rule for redirects | 1 (a redirect to another allowed LAN host: added when this first passed) |
| the inbound bucket | 6 |
| the socket cap | 2 |
| the 30-a-minute window | 1 |
| the escaped-size check on inbound messages | 4 |
| the body cap on read-to-close bodies | 2 |
| the session's integration gate | 10 |
| `handlerRefused` for integrations only | 1 |

### Node tests (`test/unit/plugins/topics.test.mjs`)

6 tests: the topic list; each topic's fields (an allowlist: a song's notes and a ctl's extra keys never appear);
patches, gaps and `__proto__` / `constructor` paths; every topic within one 64 KiB event (3000 songs, a 160 KB chart,
no half surrogate at the cut); `state()` against the real store, controller and remote-host (Swift's stamp checked,
`library.index` items exactly {id, name, key, tempo}); watched topics push once per change, never unwatched ones;
the instance is kept while watched and disposed when idle and unwatched.

**Found and fixed here:** `state({op: 'watch'})` set the new topics before it asked remote-host for a snap, so the
snap's feed pushed each new topic once and the watch answer gave it again; Swift would deliver the first `state.<topic>`
twice. The test "watched topics push their changes once each" failed (2 song events, want 1) before the fix and passes
after it.

### The app (`tools/mac/check.sh --src <wt-pl7> --stage apple-mac,selftest --jobs 3`)

Run twice on this tree (uncommitted, `--src`; the commit has the same files). The second, with every fix:
apple-mac PASS (25 s, 0 warnings); selftest PASS, 78 checks, every required one passed, 71.1 s in all (budget 90 s,
then 75 s for the plugin rows). The plugin rows took 33.4 s of their 75 s; `plugins-integration` 1.27 s. Not
required and not passing, as on the base: `window-visible`, `window-timers`.

`plugins-integration`: welcome's grants `read: ["song","lock"]` and the three net entries; `rig.get song` = the main
page's current song; `rig.get setlist` → `no-permission`; `rig.subscribe` → `state.lock` and `state.song` once each,
then `state.lock {locked: true}` and `{locked: false}` as the main page locked and unlocked; `net.ws.open` /
`net.ws.send` to `lan.local` → the echo as `net.ws.message`; `net.http` → 200 `ok`; `public.local` → `scope`; another
port → `no-permission`. The page's own probes: `fetch` to 127.0.0.1 and to `localhost` → TypeError, `WebSocket` →
SecurityError, `sendBeacon` → queued (the page can't tell), an iframe, a top-level navigation. The server saw exactly
two connections, `GET /b/ws` and `GET /b/ok` (the broker's), and the page logged `still here` after its navigation.
After the stop, the server saw the WebSocket close and the run's broker was gone.

The first run failed the row on two checks of my own: the echo's JSON key order (a Swift dictionary) and
`sendBeacon`'s `true` (it queues before the rule list blocks it). Both checks were fixed; the server-side count is the
check for the beacon and the iframe.

`node --test` of `test/unit/plugins/*` (except `swift-unit.test.mjs`, which runs the Swift build above), and of
`test/unit/native-shell`, `test/unit/selftest`, `test/unit/remote`, `test/unit/shared`: 57 + 319 + 327 tests, all
pass (`full-page` / `full-views` need `acorn`: run with `node_modules` linked from the main checkout, then unlinked).
The native core is not touched, so no ctest. Fixtures: `git status` shows only this lane's files.

## Review fixes and steps 4 to 5 (after the midpoint)

Each fix below has a test that fails without it. Every probe the reviewer reproduced (main.swift, flood.swift in the
review's scratchpad) is now a test in `net.swift` (`testReviewPure`, `testMigratePinned`, `testReviewBroker`), run
against `FakeNetServer` (our code). **Mutation run** on the final tree: a scratch copy per mutation, the unit build
run on it (`run2.py`, scratchpad, not in the repo). The baseline passes; every mutation fails:

| Finding | Mutation | Result |
|---|---|---|
| S1 | chunk size: any `Int(radix: 16)` (signs allowed) | 1 failing ("-0" accepted) |
| S1 | that, and `take` unclamped (the reviewer's trap) | the binary traps: a prefix of negative length |
| S2 | no fragment cap | 3 failing (100 000 empty continuations, 130 fragments, the broker path) |
| S2 | no cap, and recursion again | the binary dies (bus error: the stack) |
| S3 | no control-frame bucket | 2 (ping flood, pong flood) |
| S3 | more than one pong outstanding | 2 |
| S3 | Rig's own frames not counted in `sendQueueMax` | 1 |
| S4 | the manifest's lan-host rule | 3 vectors (`mixer.example.com`, `mixer.lan`, `localhost` accepted) |
| S4 | migrate may move a pinned host | 3 |
| S5 | stop doesn't cancel an http in flight | 1 ("no answer") |
| S5 | that, and no `closed` check after the resolve | 2 (a late resolve connected after the stop) |
| S6 | no resolution cap | 4 |
| S7 | `wire` drops what it can't encode (both paths); JS `str()` cut anywhere | 2; topics.test 1 |
| S8 | default (escaping) encoding in `wire`; in the inbound size check | 1; 1 |
| S9 | no metadata class | 6 |
| N1 | `drop` cancels a closing socket at once | 1 (the server never gets the close frame) |
| N2 | the decoder not marked closed | 2 |
| N3 | no trailer cap; no interim cap | 2; 2 |
| N5 | the refusal names the address again | 2 |
| N7 | a leading-zero port | 2 |
| step 4 | each RigInvokeGate check (paused, exports, running, 4 pending, 5/s) | 3, 3, 3, 2, 1 |

JavaScript, by hand (revert one line, run the test, restore): the store refusing `plugin:` ids fails 3 of
`exports.test.mjs`; `learn()` refusing them 1; `isButtonControl` without them 2; `triggerButton` not invoking 2.

Not shown by a failing test (said plainly):
- **S1's `take` clamp alone and S5's resolve guard alone** are defence in depth. With the hex check (or the stop's
  cancel) in place, no input reaches them, so only the combined mutations above fail.
- **N6** (calls answer `stopped` unless the view is running): the session already refuses calls once `stop` is
  sent, so removing the guard changes no observable answer.
- **N1's test** needs a backlog. With an empty send queue, loopback wrote the close frame even when the connection
  was cancelled at once, so the original test passed with the mutation; it now sends 240 KiB first, with the server's
  echo off (240 KiB of echoes that Rig no longer reads stalled the writes past the 2 s grace). If the backlog drains
  before the close, the run prints a note.
- **N4** (optional): not done.

**S3, measured.** The reviewer's ping flood (their probe, `-O`, against the fixed sources): RSS went from 9 to 10 MB
over 12 s, and the socket closed with 1008 `rate-limited`. The reviewer saw 1438 MB. With the control bucket off
(the 1-pong rule and the queue accounting still on), RSS stayed at 11 MB while the server sent 7.4 GB of pings. The
unit test (`-Onone`) prints `S3 ping flood, control bucket off, 4 s: RSS 64 → 64 MB (peak)` and fails over 100 MB.

**N8**: the claim was that the broker can't reach the Mac's own LAN address. Checked: an `NWConnection` to the own
IPv4 (192.168.0.252 here) with `prohibitedInterfaceTypes = [.loopback]` stays `waiting`, while the same connection
without it is `ready`. The guard refuses own addresses before connecting anyway (`scope` in the escape table).

### Counts (final tree)

- `tools/plugins/swift-unit.sh`: `ok 1539` (1461 at the midpoint), `net escapes: 47 of 47 refused as expected`.
- `node --test test/unit/plugins/*.test.mjs`: 64 pass, including `swift-unit.test.mjs` and the new
  `exports.test.mjs` (4). Also native-shell 102, selftest 23, remote 205, shared 327, phase1/shell 510: all pass
  (`node_modules` linked from the main checkout for the run, then removed).
- `SETTINGS_MODES=mac node test/phase2/settings/run.mjs`: every test passes, including the new "Plugins (PL7): the
  connection line, an export learned to a key fires it, Pause all stops integrations" (a real `MidiInput._inject`
  learns a note and fires `rig.plugins.invoke` once per press), and 0 console errors.
- `tools/mac/check.sh --src <wt-pl7> --stage apple-mac,selftest --jobs 3`: apple-mac PASS (30 s; 1 warning, in
  RigApp.swift:423 `#ImplicitStrongCapture`, a file this lane doesn't touch: new with Swift 6.4.2). selftest PASS,
  78 checks, every required one passed, 70.9 s (budget 90 s; the plugin rows 32.8 s of their 75 s, unchanged).
  `plugins-integration` 1.30 s: as before, plus `list()`'s `net` {open 1, connecting 0, lastAddress 127.0.0.1}; an
  export learned to a note on the main page (`__rig.midi._inject`) sent `action.invoke {name: "next"}` twice and the
  plugin answered both; `panic` (not exported) → `no-permission`; Pause all stopped it and closed the socket, a start
  and a press were refused, and Resume restarted nothing. Not required and failing, as on the base: `window-visible`,
  `window-timers`.

## Skeptic review fixes (`native/docs/reviews/pl7-skeptic.md`)

Each fix has a test that fails without it, shown by a mutation run as before: Swift with `run2.py` (a scratch copy
per mutation, the unit build run on it), JavaScript by replacing one line, running the test file and restoring it.
The baseline passes in every run.

| Finding | Fix | Mutation (what is removed) | Result |
|---|---|---|---|
| S1 | `learnedAll` skips a plugin mapping that can't fire | the skip | exports.test 1 (note and CC fire nothing) |
| S1 | `hasExport` is the live list | `pluginLive` ignores `hasExport` | exports.test 1 |
| S1 | Rig pushes the list; the page fetches it at load | the push; the fetch | settings-ui.test 1; 1 |
| S1 | the Learn table lists plugin mappings | `customLearnIds` without them | exports.test 1 |
| S1 | they are named "Plugin <id>: <name>" | `learnName`'s plugin case | exports.test 1 |
| S1 | a stale press warns once | the once check | exports.test 1 (6 presses, 6 warnings) |
| S2 | the PANIC control passes through an export Learn | `pass: isPanicControl` | exports.test 1 |
| S2 | a heard PANIC message is refused (`panic-control`) | that check | exports.test 1 |
| S2 | the status says what it replaced | `(it was …)` | Settings suite (mac) 1 |
| S3 | `hidden()` and `close()` cancel the Learn | both calls | Settings suite (mac) 1 |
| S4 | DNS counted per plugin id across brokers (static) | counted per broker | 1 (a restart got 2 more) |
| S4 | the global cap answers `busy` (not counted) | `rate-limited` again | 2 |
| S5 | the broker calls `onChange` → `RigPlugins.changed()` | `onChange` a no-op | 3 |
| S6 | `connectedTo` keeps the last 16; `connections` counts | no trim | 1 |
| S7 | the test asserts 1009 as well as the reason | `fail(…, 1008, "too-large")` | 1 |
| N1 | `fail()` runs once per socket (`finished`) | the guard and the flag | 1 (two reads: `wsFailed` 2) |
| N1 | `drop` gives the 2 s grace when a close frame is queued | grace only for `.closing` | 1 |
| N2 | the gate's timeout forgets the host call | `forgetHostCall` keeps the id | 2 |
| N2 | a late answer to a forgotten call is dropped quietly | the `forgotten` check | 1 |
| N5 | export rows only for enabled, approved integrations | the check | Settings suite (mac) 1 |

- **S4's test** (the review's point: the old S6 test passed with the per-broker count): five plugin ids hold the 8
  global slots, the 9th and 10th lookups answer `busy`, a 3rd for one plugin answers `busy` (round 2), and two brokers
  for the same id (a restart) share 2. `resolvingBy` is empty once the resolvers return.
- **N1's test** feeds bytes through `receivedForTests` (an internal seam like `queued`): on a real socket the read
  that would fail a second time lands only by timing (the close frame's send completes and cancels first on
  loopback), and the earlier ping-flood version passed with the mutation. The grace test still uses the real socket.
- **Not shown by a failing test:** N3 (a comment), N4 (`learn.subscribe` compares the `midiLearn` object first; done
  because it is cheap, and the result is the same), N6 (Markdown wrapped: no added line is over 120), N7 (a spec
  question, below). S5's throttle is `changed()`'s existing 0.3 s one; the test shows the calls, not the redraw rate.

### Round 2 (the same file, "Round 2")

OK to merge, with three follow-ups, each with a test that fails without it (R2-3, `receivedForTests` in release
builds, is left as it is, by the coordinator's ruling):

| Finding | Fix | Mutation | Result |
|---|---|---|---|
| R2-1 | the per-plugin DNS cap answers `busy` (not counted toward suspension) | `rate-limited` again | 2 |
| R2-2 | any `rig.<n>` (n ≤ the counter) not pending is a late answer | a 16-id window again | 2 (14 of 30 invalid) |
| R2-2 | ids Rig never made stay `invalid` (`rig.<counter+1>`, `rig.0`, `rig.01`, …) | any `rig.` id late | 2 |
| R2-4 | without `rig.plugins`, a plugin row in the Learn table has Remove only | Learn always | Settings (mac) 1 |

R2-2 changes PL1's "S3: not twice" test (`main.swift`): a repeated answer to an answered call is now dropped
(`lateResult`) instead of counted `invalid`. It still produces no second result. Round 2 counts: `swift-unit.sh`
`ok 1562`, net escapes 47 of 47; node plugins 68, phase1/shell 510; Settings (mac) 39 of 39; `check.sh --stage
apple-mac,selftest --jobs 3`: apple-mac PASS (27 s, 0 warnings), selftest PASS, 78 checks, 70.5 s, the plugin rows
33.5 s of 75 s, `plugins-integration` 1.36 s; `window-timers` (not required) as before.

Round 1 counts: `swift-unit.sh` `ok 1554`, net escapes 47 of 47. Node: plugins 68 (was 64), native-shell 102,
selftest 23, remote 205 (of 210; 5 skipped, as before), shared 327, phase1/shell 510. `SETTINGS_MODES=mac` Settings
suite 39 of 39. `check.sh --stage apple-mac,selftest --jobs 3`: apple-mac PASS (28 s, the same 1 warning in
RigApp.swift:423); selftest PASS, 78 checks, 70.0 s of 90 s, the plugin rows 32.6 s of 75 s, `plugins-integration`
1.33 s; not required and failing as before: `window-timers`.

## Local Network permission (NSLocalNetworkUsageDescription): a gap

`project.yml` (macOS, line 99) has "Worship Rig uses your local network so phones and laptops you pair can control it
(the remote)." and a comment that the text should never show, because the remote only listens (TN3179). With PL7 an
integration makes **outgoing** LAN connections, which do trigger macOS's Local Network prompt the first time. The
text doesn't mention plugins, so the user would be asked for one reason and grant another. Not changed here (it shows
outside the switch). Proposed, for when integrations ship:

> Worship Rig uses your local network so phones and laptops you pair can control it (the remote), and so plugins you
> allow can reach the devices you name (for example a stage display or a setlist app).

The comment at line 97 should then say the prompt can show. Not verified: the prompt itself (the self-test's loopback
connections don't trigger it, and the unit tests run from Terminal).

## Unverified (said plainly)

- **TLS (`wss://`, `https://`) is not run anywhere.** The code sets SNI to the name and TLS 1.2 minimum; the system's
  trust evaluation is untouched. No test server has a certificate.
- **Link-local IPv6 needs a zone** (`fe80::1%en0`) to connect, and the broker refuses `%` in hosts and connects to the
  checked address with no interface, so a link-local IPv6 device probably can't be reached. The guard allows the
  class; the connect is unverified. IPv4 link-local (169.254/16) needs no zone.
- **No real LAN device, no real DNS.** Every broker test uses 127.0.0.1 standing in for a LAN address, and a fake
  DNS. The real resolver path (`getaddrinfo` off the main thread, 5 s) is compiled and type-checked, not run against
  a rebinding resolver. The rebinding defence does not depend on the resolver: whatever it answers is checked, and the
  connect goes to that IP.
- **`prohibitedInterfaceTypes = [.loopback]` and `preferNoProxies`** are set and never exercised (the tests turn the
  first off to reach the fake server; no proxy is configured here).
- **The Local Network prompt** (see above) was not seen.
- **The page probes' control.** The `plugins-integration` row shows the page's fetch, WebSocket, beacon, iframe and
  navigation reached nothing, and the broker reached the same server. That the same probes *would* reach a server
  without the rule list and CSP is PL2's `plugins-escape` control (17 TCP / 2 UDP), not repeated here.
- **The 20-a-second coalescing in the app** is unit-tested (the coalescer) and seen only at low rates in the row.
- **Memory under 4 busy sockets** for a long time was not measured. Each socket's buffers are capped (64 KiB message,
  1 MiB send queue, a 16 KiB head).
- **Mutation testing** was by hand on a scratch copy (above); the script is not kept in the repo.
- **A real pedal or MIDI device** was not used: MIDI is injected through `MidiInput._inject` (the parser and dispatch
  are the real ones). A press's round trip to a real integration such as SetFlow (PL8) is not run.
- **The popover's Pause all.** PLUGINS-PROPOSAL puts it in "the popover"; it is only in Settings › Plugins. Pause all
  is not kept across launches (a guess; see the questions).
- **The export list's timing.** `hasExport` is right after the page's first fetch and every push. A press between a
  change (enable, approve, remove) and its push uses the old list: the host still refuses it, and the note plays
  normally only after the push. The self-test row covers enable; a real removal is covered by the node and Settings
  tests with a fake host, not in the app.
- **The connection line** is shown only while the integration runs; after a stop, its sockets and last refusal are
  gone with the run.
- **TLS, real DNS, a real LAN device**: as above, still not run.

## Spec questions for PL1

- **`net.ws.closed` data.** §10.1 says `{sock}`; Rig sends `{sock, code, reason}` (the WebSocket close code, or
  1008 / 1009 for Rig's own limits). Additive; should the spec list them?
- **Which code for which refusal.** Rig answers `no-permission` for a URL that matches no `net` entry (counted toward
  probing), `scope` for a refusal after DNS, a refused redirect, or a socket that isn't open, and `rate-limited` for
  the 5th socket. §11 doesn't map these.
- **Redirects.** permissions.md: "a redirect to another host is refused". Rig also requires the target to match an
  entry again (so another port or scheme on the same host is refused too) and follows at most 3. Same host means the
  same name, or the same address literal.
- **Inbound floods.** §12's "50 messages a second" is applied both ways; over it inbound, Rig closes the socket (1008)
  rather than dropping messages silently. Is that the intent?
- **A message "must fit in a 64 KiB message"**: Rig counts the whole event envelope after JSON escaping, so a
  64 KiB text of control characters does not fit.
- **Binary WebSocket messages** are refused (the socket closes, 1003): the API has only `text`.
- **CGNAT (100.64/10), NAT64 (64:ff9b::/96 and /48), 6to4, Teredo, documentation and benchmark ranges** are refused
  under both scopes. permissions.md lists `lan` as RFC 1918 + link-local + ULA; these are in neither list explicitly.
- **`library.charts`** is the current song's chart only (one 64 KiB event can't hold a library of charts). Should
  `rig.get {what: 'library.charts'}` take a song id?
- **Capped lists**: `setlist.songs` and `library.index.songs` stop at the 64 KiB budget with `more: true`. No paging.
- **`rig.subscribe` rate**: the spec has no row; Rig uses 2 a second, burst 4. It answers `null` and then sends each
  new topic's current value once as `state.<topic>`. Should that first value be promised?
- **A broker refusal and §4.5**: Rig counts the broker's `no-permission` and `rate-limited` toward probing and
  suspension, as the session's own. Only for integrations: should importer handlers (PL3) count too?
- **The WebSocket `Host` header** carries the name from the URL (the connection goes to the checked IP).
- **`net.http` body** is text (UTF-8, lossy). No binary bodies, no streaming.

Added after the review (the coordinator's rulings S4 and S9, and the limits the fixes introduced):

- **The lan host rule (S4).** Under `scope: "lan"`, a manifest's literal host must be an IP literal, a `<name>.local`,
  a single-label name, or `$setting:<key>`. A name such as `mixer.example.com` can be pointed at any address by
  whoever controls its DNS, and is refused at install. Should permissions.md say so?
- **migrate can't move a host (S4).** `settings.migrate` can't change a `lan-host` field or a field a `$setting:`
  host names. Rig keeps the old value and refuses that key (`no-permission`), like the other migrate refusals. The
  user's choice of device is the user's.
- **Metadata addresses (S9).** Under `lan`, 169.254.169.254, 169.254.170.2 and fd00:ec2::254 are refused, though
  they are link-local / ULA. Should the spec list them?
- **Control frames.** Pings and pongs from the server have their own limit: 10 a second per socket, and over it the
  socket closes with 1008. Rig answers only the latest ping while a pong is still waiting (RFC 6455 §5.5.3).
- **Fragments.** At most 128 fragments a message; over it the socket closes with 1009.
- **HTTP.** At most 5 interim (1xx) responses before the final one, and 100 trailer lines; over either → `failed`.
- **DNS.** At most 2 names resolving at once per plugin (counted across its runs: a restart doesn't reset it) and 8
  in all. Over either cap → `busy`, which (like every `busy`) doesn't count toward the plugin's probing or
  suspension: other plugins or a slow DNS server caused it, not the plugin (pl7-skeptic S4, R2-1).
- **Late answers.** A result for a `rig.<n>` id Rig made (n at or below its counter) that isn't pending is dropped
  quietly (`lateResult`), whether Rig gave up on the call or it was answered already. PL1 review S3 counted a repeated
  answer as `invalid`; the coordinator's R2-2 ruling changed that. A result still answers a call only once, and an id
  Rig never made is still `invalid`. Should api.md say so?
- **`action.invoke` (step 4).** Rig sends `{name}` and no `args` (a press has none); at most 5 a second and 4
  unanswered per run, after which presses are refused until answers come (or 10 s pass). The answer is not shown to
  anyone. Should a press that finds the plugin stopped start it? Rig doesn't.
- **The SDK accepts what Rig refuses (pl7-skeptic N7).** `spec/manifest.schema.json` and `rigp validate` still
  accept any host name under `scope: "lan"`, so the SDK says OK to a manifest Rig refuses at install. The schema
  can't express "a `.local`, single-label or IP literal" without a pattern; should it gain one, or should `rigp`
  check it?
- **Pause all.** Rig pauses integrations only (not importers), stops them with reason `user` (no `paused` reason in
  §6), restarts nothing on Resume, and keeps the pause only until Rig quits. Should it persist, and should it cover
  importers?
