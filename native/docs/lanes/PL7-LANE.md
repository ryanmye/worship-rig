# Lane PL7: the integration kind (Mac app, Rig 2.1 draft)

Branch `lane-pl7`, from v2-native 792277a8. Spec: PL1's `spec/api.md` §9.4, the §10.1 events (`net.ws.message`,
`net.ws.closed`, `state.<topic>`), §12 (limits) and `permissions.md` (`read` for integrations, `actions`, `net`),
PLUGINS-PROPOSAL row PL7. Everything here is behind the developer switch: `RigHost.attachPlugins` makes a
`RigPluginIntegrations` only when `RigPlugins` exists, so with the switch off none of it exists, registers or loads
(`plugin-topics.js` is imported only by `plugin-actions.js`, which main.js loads only when Swift calls it).

**Status: MIDPOINT.** Steps 1 to 3 are built: state, `rig.act` (checked, unchanged), and the net broker. Steps 4
(`exports` → `action.invoke`, Pause all) and 5 (Settings › Plugins status line) wait for the security review.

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

### Files

| File | What |
|---|---|
| `native/apple/Sources/Shared/RigPluginNetPolicy.swift` | pure: limits, addresses and their classes, hosts, URLs, `$setting` entries, the guard, WebSocket framing, HTTP request / parser / redirects, the coalescer |
| `native/apple/Sources/Shared/RigPluginNet.swift` | the broker (Network.framework; no WebKit) |
| `native/apple/Sources/Shared/RigPluginIntegrations.swift` | the kind: handlers, runs, topics, `pluginStateEvent` |
| `RigPluginPolicy.swift` | the session's integration gate (topics, buckets), `handlerRefused`; `RigPluginCallError` moved here |
| `RigPluginRunner.swift`, `RigHost.swift`, `RigPlugins.swift` | the seams (a handler's refusal counted; the feature registered; the error type moved) |
| `app/js/shared/plugin-topics.js`, `app/js/plugin-actions.js`, `app/js/main.js` | the topics; the feed mirror and `state()`; `__rigShell.pluginState` |
| `native/apple/Sources/Shared/RigSelfTestIntegrations.swift` | the `plugins-integration` row and its fake LAN server |
| `native/apple/tests/plugins/net.swift`, `test/unit/plugins/topics.test.mjs` | the unit tests |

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
| `$setting` host with a port (`lan.test:<port>`, `127.0.0.1:<port>`) | scope (no entry made; the literal internet-scope entry is refused after DNS) |
| `$setting` host `user@lan.test`, `localhost` | invalid |
| `$setting` host `lan.test/x`, `public.test#` | no-permission (no entry made) |
| another port; another host | no-permission |
| userinfo in the URL; an http URL to `net.ws.open` | invalid |
| a public address under `lan` | scope |
| DNS rebinding, public then private: the 1st connect (ws and http) | scope (the 2nd, private, is allowed: checked again) |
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
| the same-host rule for redirects | 1 (`a redirect to another allowed LAN host`, added after this revert first passed) |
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
`net.ws.send` to `lan.test` → the echo as `net.ws.message`; `net.http` → 200 `ok`; `public.test` → `scope`; another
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
