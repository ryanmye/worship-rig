# PL7 security review, midway (commit ce11e470 on 792277a8)

Reviewer: a separate security pass on lane PL7 (the integration kind: `rig.get` / `rig.subscribe`, `rig.act`, the
net broker). Scope: `git diff 792277a8..ce11e470`. I read the code before the lane file, then checked the lane file's
claims against it.

Threat: a hostile integration (its page's JS), and a hostile LAN server or DNS answer talking to Rig through the
broker's hand-written HTTP/1.1 and WebSocket parsers.

Method: I read the code. Probes ran on a scratch copy of the Swift sources, built with `swiftc` at `-Onone` and at
`-O` (the app ships optimized). The harness is
`/private/tmp/claude-501/s/382803371892/scratchpad/pl7-review/{main.swift,flood.swift}`. Nothing in the worktree was
built or changed, apart from this file. I did not run the app self-test or check.sh.

**Verdict: stop here until S1–S3 are fixed.** S1 and S2 let a hostile LAN server crash Rig with a few bytes. S3 lets
it grow Rig's memory at link speed until the Mac kills the app. Each fix is small, and each needs a regression test in
`tests/plugins/net.swift`. After those three, steps 4–5 can go ahead. S4 is a spec decision for PL1. It should be
settled before integrations ship, but it doesn't block steps 4–5.

## Findings

### S1 (blocker): a negative chunk size crashes Rig. **Reproduced.**

`native/apple/Sources/Shared/RigPluginNetPolicy.swift:771`
(`let n = Int(t, radix: 16)`), crashing at `:779` → `take(n)` `:700-701` (`buf.prefix(n)`).

Swift's `Int(_:radix:)` accepts a sign. A LAN server (or any host a plugin's `net.http` reaches) answers:

```
HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n-1\r\n…
```

Then `n == -1`. It passes `n == 0` and `body.count + n <= bodyMaxBytes`, so `mode = .chunkData(-1)` and
`buf.count >= -1` holds. `take(-1)` then calls `Data.prefix(-1)`, which hits
`Fatal error: Can't take a prefix of negative length`. This runs on the broker's queue, so the whole app process traps.
That is Rig gone in the middle of a service.

Reproduced: `review chunkneg` gives exit 133 (SIGTRAP), both at `-Onone` and at `-O`. "+5" also parses, which is
harmless but non-standard.

**Fix:**
- Accept only 1–8 hex digits (`t.allSatisfy(\.isHexDigit)`) before `Int(t, radix: 16)`.
- Defensively, `precondition`-free `take`: clamp `n` to `0...buf.count`, or `guard n >= 0` in `.chunkData` and
  `.length`.
- Add `-1`, `+1` and `-0` to the HTTP response-failure vectors.

### S2 (blocker): fragmented WebSocket messages recurse once per frame, and the stack overflows. **Reproduced.**

`RigPluginNetPolicy.swift:547` and `:556` (`return next()` after a non-FIN text frame or a non-FIN continuation).

Every non-final fragment recurses into `next()` instead of looping. Empty continuation frames (`00 00`, 2 bytes each)
never grow `message`, so the 64 KiB `maxPayload` check never trips. A server sends `01 00`, then N × `00 00`, all in one
TCP read (`readFrames` asks for up to 64 KiB). The recursion is N deep, on a GCD worker thread with a 512 KiB stack.

Reproduced (`review wsrecurse N` on a serial `DispatchQueue`, as the broker runs it):

| Build | Survived | Crashed (SIGBUS) |
|---|---|---|
| `-Onone` | N = 200 | N = 300 (600 bytes) |
| `-O` | N = 1000 | N = 5000 (10 KB) |

**Fix:**
- Make `next()` iterative: on a non-FIN data frame, store it and `continue` the decode loop rather than recursing.
- Cap the fragments per message too (for example 128), and fail with 1009 past it, so empty fragments can't spin
  forever.
- Add a test: 100 000 empty continuations, fed at once, on a background queue.

### S3 (major): control frames are unmetered, and each ping queues a pong without limit. **Reproduced.**

`RigPluginNet.swift:354-355` (`case .ping(let p): c.send(...pong...)`), with
`RigPluginNetPolicy.swift:535-536`.

Only `.text` takes the per-socket `inBucket`. A ping or pong costs nothing, and every ping makes the broker queue a pong
on the `NWConnection`. `NWConnection.send` has no back-pressure, so the queue grows without bound.

The attack: a hostile server completes the handshake, then streams 125-byte pings and never reads. Its TCP window
fills, and every pong after that piles up in Rig's process. Reproduced with `review pingflood 12` (a fake server on
loopback, through the real `RigPluginNet.wsOpen`, `loopbackAsLan`):

| Time | Rig's RSS | Pings the server sent |
|---|---|---|
| start | 9 MB | 0 |
| 2 s | 247 MB | 65 MB |
| 12 s | 1438 MB | 389 MB |

That is about 120 MB/s and still climbing. On the 16 GB Mac mini, Rig would be jetsammed in a couple of minutes on
gigabit LAN. Over Wi-Fi it takes longer, but it still gets there. Empty pongs (no reply) also pin the per-plugin queue's
core: about 2 MB/s of 2-byte frames per core, and there is no timeout on an open socket.

**Fix:**
- Put control frames through a bucket of their own (for example 10 pings a second; past it, close with 1008).
- Keep at most one pong outstanding: if the previous pong's `.contentProcessed` hasn't fired, drop the new one
  (RFC 6455 allows answering only the latest ping).
- Count Rig's own queued bytes (pongs, closes) against `sendQueueMax` as well. Today only `wsSend` counts them.
- Add a unit test like `pingflood` with an RSS bound, or a count of pongs queued.

### S4 (major, spec/design)

A `lan` entry's target is not pinned, so the plugin's owner can steer it to any LAN host on that port. **Reasoning
only.**

`RigPluginNet.swift:108-137`, `RigPluginNetPolicy.swift:379-397`; `permissions.md` `net`; `api.md` §5.3.

The guard checks the scope of each address, not which device it is. Two ways to retarget an approved entry with no new
install sheet:

1. **A DNS name in a `lan` entry**, for example `{"proto":"http","host":"mixer.example.com","port":80,"scope":"lan"}`.
   The plugin's author controls `example.com`'s DNS. On any day it can answer `192.168.1.1` (the church router's admin
   page), a printer or a camera. Each answer is private and passes the guard, and each connection goes to it. The user
   approved "mixer.example.com", and in effect granted "any LAN host on port 80".
   - Only the `Host` header still says `mixer.example.com`, and embedded devices usually ignore it.
   - The plugin picks the method (GET/POST/PUT/DELETE), path, body and headers, `Authorization` included. With a
     `$setting:` it already knows, it can try default credentials.
2. **`settings.migrate`** (api.md §5.3). An update that bumps `settingsVersion` returns any well-formed `lan-host`
   value.
   The update asks for no new permission, so it installs quietly (§13). The plugin now talks to a LAN host the user
   never typed.

**Fix (needs PL1):**
- For `scope: "lan"`, a literal host must be an address, a `.local` name or a single-label name, or else come from a
  `$setting:`. `rigp validate` and RigPluginManifest refuse public DNS names under `lan`.
- `settings.migrate` may not change a `lan-host` (or `$setting:`-referenced `text`) value: Rig keeps the stored value,
  or asks the user.
- Optionally, show the address the broker last connected to in Settings › Plugins (step 5).

### S5 (minor)

`stop` doesn't stop an in-flight `net.http`, and a resolve that finishes during `stopping` still connects. **Reasoning
only.**

`RigPluginNet.swift:497-509` and `:590-598`.

- `closeAll()` cancels WebSocket sockets only. HTTP exchanges aren't tracked, so a request already connected runs for up
  to 15 s after `stop`, `remove` or `disable`.
- The `hop` resolve callback checks `answered` but not `closed`. If getaddrinfo answers after `stopping` (while the
  broker is still alive), it opens a new connection and sends the request. That breaks api.md §6 ("nothing new runs
  after stop") and the lane's own claim.

**Fix:** keep the HTTP connections in a set that `closeAll()` cancels, and add `!self.closed` to the guard at `:498`.

### S6 (minor): an uncancellable getaddrinfo can tie up GCD's worker pool. **Reasoning only.**

`RigPluginNet.swift:125-135` (`DispatchQueue.global(qos: .utility).async { getaddrinfo }`), and the 5 s
`resolveTimeout` that frees the slot.

When the resolve times out, the socket or HTTP slot is freed (the open answers `failed` and the socket is dropped). The
worker thread, though, stays blocked in getaddrinfo until the resolver gives up, which can take tens of seconds.

The attack: a plugin whose name (in the manifest, or a `text` setting) points at a DNS server that never answers. Every
5 s it gets 4 WebSocket opens, plus HTTP calls within its 30 a minute. That is about 1.3 new blocked threads a second,
so roughly 40 or more blocked threads at once, near GCD's 64-thread limit for blocking work. That starves every
`.global()` user in the app.

**Fix:**
- Cap in-flight resolutions per broker (for example 2), and count them until getaddrinfo really returns, not until the
  timeout.
- Or resolve with `DNSServiceGetAddrInfo` / `nw_resolver`, which can be cancelled.

### S7 (minor)

A half surrogate in a topic value makes Swift drop the event, or never answer `rig.get`. **Partly reproduced.**

`app/js/shared/plugin-topics.js:34` (`v.slice(0, max)` cuts UTF-16 units), with `RigPluginRunner.swift:340-341`.

`str(name)` cuts at 200 UTF-16 units. A song name with an emoji across unit 199/200 leaves a lone high surrogate. Song
names are user data, but any `rig.act` that renames could place it. WebKit passes it to Swift as an NSString, and
`JSONSerialization.data` then **throws** (reproduced: `Code=3852 "failed to convert to UTF8"`). `deliver` swallows the
error with `try?` and returns:

- a `state.song` / `state.setlist` / `state.library.index` event is silently dropped;
- a `rig.get` result is **never sent**, so the call stays pending until the plugin times out, and it counts toward the
  256 pending calls.

The chart path already trims surrogates; `str()` doesn't.

**Fix:**
- In `str()`, drop a trailing high surrogate after the slice, as the chart cut does.
- In `deliver`, answer a `result` that fails to serialize with `failed` instead of returning silently.

### S8 (minor): the 64 KiB budget is measured in JS, but Swift escapes `/`. **Reproduced (the size).**

`plugin-topics.js:30,53` (`VALUE_MAX_BYTES` from `JSON.stringify`) against `RigPluginRunner.swift:341`
(`JSONSerialization` escapes `/` as `\/` by default).

40 KiB of `/` becomes 81 983 bytes of JSON in Swift. Chord charts are full of slashes (`G/B`, `D/F#`), so a chart near
the budget is dropped as an event ("a host message over 64 KiB was not sent"), and a `rig.get` answers `too-large`. The
`net.http` result has the same problem: a body under 64 KiB of `/` or `<`/`>`-heavy HTML is answered `too-large`.
WebSocket inbound already measures on Swift's own serialization, so it is consistent.

This is not exploitable, but it is a correctness hole in a limit.

**Fix:** pass `.withoutEscapingSlashes` in `deliver` (and in the inbound size check, so the two agree), or leave a
margin in `VALUE_MAX_BYTES`.

### S9 (minor, spec): cloud metadata is reachable under `lan`. **Reasoning only.**

`RigPluginNetPolicy.swift:96` and `:137`.

The `lan` scope allows 169.254/16 and ULA, and with them `169.254.169.254`, `169.254.170.2` and `fd00:ec2::254` (the
AWS IPv4/IPv6 IMDS and the ECS credentials endpoint). Rig on a cloud Mac (EC2 Mac, hosted Mac minis) would let a `lan`
plugin, or a lan-host setting, read instance credentials. A church Mac mini has no such service, so the impact today is
small.

**Fix:** refuse those addresses explicitly under both scopes, as the never-target list does for loopback, and say so in
`permissions.md`.

## Nits

- **N1.** `wsClose` (`RigPluginNet.swift:423-428`) queues the close frame and then `drop()` cancels the connection
  straight away (`:386`), so the close frame is usually never written. The server sees a reset or 1006. Let the
  send's completion cancel it (it already does), and don't cancel in `drop` while `state == .closing`.
- **N2.** After a `.close` event the decoder isn't marked done (`RigPluginNetPolicy.swift:498`). Bytes after the close
  frame, in the same read or in later ones until `gone` is set, still decode. Their events are dropped later by the
  `state == .open` guard, but set `failed` (or a `closed` flag) on close.
- **N3.** The HTTP parser lets a server burn the broker queue for the full 15 s:
  - Trailer lines are unlimited (`:785-790`; only one line's length is capped).
  - Interim 1xx responses are unlimited (`:729`).
  - Measured: 1.3 MB of `a\r\n` trailers takes 0.64 s of CPU.

  Cap trailer lines at `headMaxLines` and interim responses at, say, 5.
- **N4.** `topicsFor('patch')` returns every topic. While `library.index` or `library.charts` is watched, each store
  patch rebuilds and stringifies up to 63 KB of JSON on the main page's thread, two or three times
  (`capped` / `bytesOf` / `lastSent`). Map patch paths to topics, or cache `library.index` per `songOrder`/`songs`
  change.
- **N5.** Refusal messages show the plugin each resolved address (`"x.x.x.x (public) is not on the local network"`).
  That is a small DNS oracle for names it is allowed. It's harmless, but the plugin doesn't need the address.
- **N6.** `RigPluginIntegrations.run(r)` (`:101-115`) makes a fresh `Run` with an open broker for any call whose run
  was ended. Today the session refuses calls after it ends. A guard on `r.state == .running` here would make that
  independent of the session.
- **N7.** `RigNetURL.parse` takes `+` and leading zeros in a port (`080`). That's harmless (Int 80), but other parsers
  refuse it.
- **N8.** The lane file says `prohibitedInterfaceTypes` and the own-address path are "never exercised". They are now
  (see below). Worth a unit test that connects to `RigNetAddr.own()`'s first non-loopback IPv4 with the guard bypassed,
  and expects `.waiting`/`.failed`.

## Checked and fine

- **Own addresses (IPv6 too).** On this macOS, `getifaddrs` reports link-local addresses with the zone in
  `sin6_scope_id` and **without** the KAME scope embedded in bytes 2–3. So `own()` matches `fe80::<iid>`, the Mac's ULA
  `fd29:…` and `192.168.0.252` exactly, and the guard refuses all three (`review own`).
- **The second layer for own addresses.** With the guard bypassed, `RigPluginNet.connection()` to the Mac's own LAN
  IPv4 and its own ULA, with a listener on `0.0.0.0` / `::`, ends in `waiting(Network is down)`. Traffic to the Mac's
  own address routes over lo0, and `prohibitedInterfaceTypes = [.loopback]` refuses it (`review connectown`). Rig's
  remote server on 8437/8438 is therefore unreachable twice over.
- **DNS rebinding and TOCTOU:**
  - one resolution per connect;
  - every address is checked, and a mixed answer is refused whole;
  - the connection goes to a checked IP literal, never the name;
  - `remoteIs` is checked after `.ready`;
  - a redirect resolves and checks again.
- **IPv6 tricks.** Refused:
  - v4-mapped, v4-compatible, NAT64 (both prefixes), 6to4, Teredo, site-local, documentation and multicast addresses;
  - zones (`%`);
  - a bare `:` host without brackets.
- **`$setting:` injection.** `RigNetHost.parse` is strict:
  - it refuses ports, userinfo, paths, `#`/`?`, octal, hex and short IPv4, a numeric last label, `localhost`,
    non-ASCII and trailing dots;
  - a failed value drops its entry;
  - the manifest only lets `$setting:` name `lan-host`/`text` fields, never a secret.
- **URL parsing:**
  - printable ASCII only;
  - no `\`, no `@`, no `%` in the authority;
  - the fragment is dropped;
  - the scheme is checked per method;
  - `Host` comes from the parsed host;
  - the request target can't hold SP/CR/LF, so no request splitting.
- **HTTP request headers:**
  - names are RFC 9110 tokens;
  - values can't hold CR/LF/NUL or anything outside ASCII;
  - `Host`, `Content-Length`, `Transfer-Encoding`, `Connection`, `Upgrade`, `TE`, `Proxy-*` and the like are refused;
  - at most 32 headers, 4 KiB each;
  - the broker sets `Connection: close` and the length itself.
- **HTTP response framing:**
  - TE together with CL is refused;
  - conflicting CLs are refused;
  - CL must be digits only;
  - only `chunked` is accepted;
  - head ≤ 16 KiB and 100 lines;
  - obs-fold and spaces before the colon are refused;
  - the body is capped in every mode;
  - one response per connection, and bytes after it are ignored;
  - the body is decoded lossily into text.
- **WebSocket framing (apart from S2/S3):**
  - frames are length-checked at their header, before they are buffered;
  - the 64-bit length and its top bit are checked;
  - a masked server frame, RSV bits, a control frame over 125 bytes or fragmented, a binary message, an unknown
    opcode, or a continuation without a start each fail the socket;
  - the whole message is checked as UTF-8 after reassembly;
  - no extension or subprotocol is ever accepted, so there is no permessage-deflate and no decompression bomb;
  - `Sec-WebSocket-Accept` is checked;
  - the handshake head is bounded, and leftover bytes go to the decoder in order.
- **Slowloris:**
  - HTTP has a 15 s total per call, redirects included, and is cancelled on timeout;
  - `net.ws.open` has 10 s for resolve, connect and handshake;
  - after the open, a partial frame holds at most 64 KiB plus 14 bytes.
- **Resource limits** (apart from S3/S6):
  - 4 sockets, the connecting ones included;
  - 4 HTTP calls at once and 30 a minute;
  - session buckets for `rig.get`, `rig.subscribe`, `net.ws.*` and `net.http`;
  - 50 inbound messages a second per socket, then a close;
  - the inbound size is measured on the escaped envelope;
  - a 1 MiB send queue for the plugin's own sends;
  - main-thread hops carry whole messages only.
- **State topics:**
  - checked in the session against the manifest's `read`, both for `rig.get` and for every topic of `rig.subscribe`;
  - `from.read` is Swift's stamp, checked again on the page;
  - the watch union comes only from granted topics;
  - `pluginStateEvent` is accepted only for watched topics, and only from the main page;
  - each topic is a field allowlist (notes, device-local settings and ctl extras never appear);
  - `setIn`/`delIn` refuse `__proto__`/`constructor`/`prototype`;
  - a gap re-snaps without recursing.
- **`rig.act`.** It is unchanged:
  - `manifest.actions ∩ RigPluginActions.grantable` in Swift;
  - the pattern-checked name;
  - PANIC, heavy and normal buckets;
  - the device stamp in `plugin-actions.js`.

  The new `publish: feed` doesn't widen what an act can do. `askSnapshot` uses `device: null`, which only Rig's own
  code can pass.
- **Refusals count toward §4.5.** A broker's `no-permission`/`rate-limited` refusal counts toward probing and
  suspension, for integrations only. While `stopping`, extra methods answer `stopped`.
- **The self-test seam.** `selfTestNet` takes hooks only when `host.selfTest != nil`. `loopbackAsLan` admits exactly
  127.0.0.1.
- **The page's own network.** PL2's content rule list and CSP are unchanged by this diff, and no WebKit networking was
  added.
