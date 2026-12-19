# Plugins and external tools: API proposal for Worship Rig 2.0 (D58)

Status: **approved by Ryan (D60, 2026-12-02), every §8 recommendation. Not built yet.** Written 2026-12-02. Ryan (D59): building starts
only after he has tested the core and says it's done; then the API slice, plugin #1, and SetFlow (2.1), in that order.

**Inputs:** `../rig-api-research/industry.md` ("IND §n"), `../rig-api-research/rig-current.md` ("CUR §n"),
DECISIONS D39/D41/D49/D52/D53/D58 and the D58 addendum, and the conversion repo's README.

**Marks:** **[E]** is an estimate in agent-days. **[guess]** means not checked against a source or the code. Paths
are relative to `worship-rig/`.

## 0. Short version

- **Kinds:** importer, integration and content pack (no code). Audio plugins (AU/VST3/CLAP) are native code, so
  they go on a later, separate track.
- **Runtime:** each plugin is JavaScript in its own **hidden WKWebView**, which is its own WebKit process. It talks
  to Rig in JSON over a WebKit message channel, with no socket. This is the industry pattern (IND §4), generalised
  from `RigImporter.swift`. It adds 0 MB and no LICENSES rows.
- **Actions** go through `remote-ops.js` and are capped at the trusted tier. Mac-only (R9) items are never
  reachable.
- **2.0 slice (cut C, §7):** spec 1.0 and the SDK (MIT), the plugin host, the importer kind, and plugin #1, all
  behind the developer switch. The catalogue, CI signing and the Available list ship in **2.1 with SetFlow**, the
  first plugin that can be official.
- **Cost:** about 13 agent-days [E] of app work, plus reviews. The whole design in 2.0 would be about 20.

## 1. Plugin kinds

| Kind | What | Code | When |
|---|---|---|---|
| **Importer** | Reads files the user grants; writes My Samples / My Pads / patch packs via the host | JS | **2.0** |
| **Integration** | Follows or controls Rig for an outside app: SetFlow, PCO, ProPresenter, Companion | JS | **2.1** |
| **Content pack** | Manifest + files in today's My Samples, patch-pack and pad formats | none | 2.0.x |
| **Audio plugin** | AU v2/v3, VST3, CLAP instruments and effects in the engine | native | later track |

The 2.0 spec also covers integrations (marked as a draft) and content packs. The content-pack installer comes with
the CC0 sound packs.

**Plugin #1 can never be in the catalogue.** It extracts from Sunday Keys installers, which are licensed for personal
use (README, D41). The abuse rule keeps anything that extracts protected or paid content out of the catalogue. So
plugin #1 stays private behind the developer switch, and nothing official exists to sign before SetFlow. That is
what shapes the cut in §7.

**Audio plugins: a separate track.** Licences (IND §1, §7): AU comes from system frameworks; VST3 has been MIT since 3.8
(Oct 2025), but VST2 is not, so no VST2; CLAP is MIT; no JUCE (AGPLv3 or a proprietary EULA) and no Ableton Link (GPLv2+
or proprietary). Order: AU first (church keys sounds ship as AU), then VST3, then CLAP. It attaches as an `inst.au`
slot, a dynamic catalogue in place of `catalogue.cmake`, and an effect insert (CUR §6), after the 2.0 tag (D13, D41).
AUv2 runs native code in-process, so isolation needs its own decision; I'd guess out-of-process AUv3 first (IND §1d).
The "no native code" rule is about Rig plugins, not this track.

## 2. Architecture

### 2.1 The industry pattern, mapped onto Rig

**The pattern.** Stream Deck, Companion and Cantabile run one process per plugin, which sends the host JSON
(IND §4). A crash can't reach the audio, and the host restarts the plugin.

**Rig already does this once.** `RigImporter.swift` loads `exs-host.html` into a hidden WKWebView (`:657-697`) with
a non-persistent store (`:663`), no throttling (`:667`), its own handler, nothing else allowed to load, a 20 s ready
timeout and a 600 s idle drop (`:577-579`). File operations are checked against `RigImporterScope`; audio is
converted in Swift. A crash there leaves the main window and the audio alone (`:17-19`).

**Proposal: generalise it into `RigPluginHost`.**

| Need | Existing piece | Change |
|---|---|---|
| Process, sandbox | `RigImporter.swift:657-760`, `RigImporterScope` | One view per plugin, `rig-plugin://<id>/` |
| Action registry | `remote-ops.js` ACTIONS :272; `remote-host.js` :1035 | A `plugin` source + allowlist |
| Importer protocol | `importer-host.js` states; scan/import/cancel | Same states; plugin = worker |
| File scope | `tools/exs/core.mjs` `scopedAdapter` :1062 | Same checks in Swift, on handles |
| Convert | `RigAudioConvert.swift` (AAC/WAV, 48 kHz) | Reused as is (`convert`) |
| Validate, rescan | `samples/manifest.h`, `server.js:271-431` | Check staged output, then rescan |
| Network out | `RigUpdate.swift` (ephemeral, redirects :393) | Same style for the broker |
| Settings screen | RigShellRouter: 1 JS file + 1 Swift class | A `RigPlugins` feature |

Nothing touches `app/js/engine`. Plugin actions take the same path as a phone's: the controller, then the bus.
**Nothing a plugin sends reaches the audio thread directly.**

### 2.2 What runs a plugin

| Option | Adds to the app | Isolation | Native code |
|---|---|---|---|
| **A. Hidden WKWebView** | 0 MB; ~50 MB RAM while running (`:576`) | own process, CSP | none |
| B. JavaScriptCore `JSContext` | 0 MB | in Rig's process; runaway loop unstoppable [guess] | none |
| C. Node / Bun / Deno sidecar | +60–110 MB [guess] | process, but full fs/net | the runtime |
| D. QuickJS helper | +1–2 MB | process | vendored C + row |
| E. Wasmtime / Extism | +10–20 MB [guess] | in-process | Rust toolchain |

**I recommend A.** It adds nothing to an app of about 100 MB [E] (BUILD_PLAN.md:698; the budget is 500 MB). It
needs no new code or licences, runs out of process like Stream Deck, and already runs the importer.

**What A costs:** no Node APIs, so plugin #1 must be ported (§3.6); no hard memory cap, as I know of no public API for
one [guess] (§4.5); and slow base64 reads (`:372`), so big files stream instead (§3.6).

No plugins in Electron or Chrome. The iPad comes later, because its file grants differ [guess].

### 2.3 Start, supervise, stop

- **Layout:** code in `~/Library/Application Support/Worship Rig/Plugins/<id>/<version>/`; settings and a key-value
  store of up to 256 KB in `…/<id>/data.json`; grants in UserDefaults `rigPlugins`.
- **Start:** an importer starts on Run and is dropped after 600 s idle. Enabled integrations start at launch, once
  the engine is up.
- **Sandbox.** Each view gets: a non-persistent store, unthrottled; a single handler, `rigPlugin` (no `__rigShell` or
  `rigExs`); navigation to the entry page only; a WKContentRuleList that blocks everything outside `rig-plugin://<id>/`;
  the CSP `default-src 'self'; connect-src 'self'; frame-src 'none'; object-src 'none'`, with no `unsafe-eval`; a scheme
  handler that serves only the files in the signed `files.json`, checking each hash as it serves.
- **Supervision:** `hello` must arrive within 10 s. The host sends `ping` every 5 s and drops the plugin if no `pong`
  comes within 15 s. A crash (`webViewWebContentProcessDidTerminate`) triggers a restart after 1 s, then 5 s, then 30 s.
  Three crashes in 10 minutes leave the plugin Stopped until the user starts it.
- **Stop:** the host sends `stop`, allows 2 s, then releases the handlers and the view, and the process exits. Quit,
  Disable, Remove, the developer switch going off, and a revocation all stop a plugin this way.
- **Safe start:** hold ⌥ at launch, or run `defaults write com.ryanmye.worshiprig.native RigPluginsOff -bool true`.

## 3. The API

### 3.1 Manifest (`manifest.json`)

| Field | Meaning |
|---|---|
| `api` | API version written for, e.g. `"1.0"` (MAJOR.MINOR) |
| `id` | Reverse-DNS `[a-z0-9.-]{3,64}`, fixed once published; `com.ryanmye.*` reserved |
| `name`, `version`, `author`, `description` | Display text; `version` is semver |
| `kind`; `minRig` | `importer` \| `integration` \| `content`; lowest Rig version, e.g. `"2.0.0"` |
| `entry` | JS file to load (code kinds); the host wraps it in a blank page |
| `license` | SPDX id or `LicenseRef-…`; shown to the user only |
| `permissions` | §3.3; may be `{}` |
| `settings` | Typed fields `text`, `number`, `bool`, `choice`, `lan-host`, `secret`, `map`; Rig draws the form |
| `settingsVersion` | Integer; when it rises, the plugin migrates old values at start (Companion style, IND §5) |
| `importer` / `integration` / `content` | The block for the plugin's kind (§3.5, §3.7) |

**The signature lives outside the manifest**, because the manifest is itself one of the signed files. It goes in
`SIGNATURE.json`:
```json
{ "alg": "ed25519", "keyId": "rig-2026-a", "files": { "manifest.json": "<sha256>", "main.js": "<sha256>" },
  "sig": "<base64 over the canonical JSON of {id, version, files}>" }
```

**Content packs** have no `entry`. Their block, `{samples: [..], patchPacks: [..], pads: [..]}`, lists folders in
today's formats (`docs/garageband-import.md:132-163`, `docs/patch-packs.md`), so no new parser is needed.

### 3.2 Messages

Each message is one JSON object with `v: 1` and a type `t`. A message is at most 64 KB; file chunks (§3.6) are the
only exception. Readers ignore fields they don't know.

| `t` | Way | Fields |
|---|---|---|
| `hello` | plugin → host | `api`, `id`, `version`; must match the installed manifest |
| `welcome` | host → plugin | `api` (the host's), `rig`, `grants`, `settings`, `limits` |
| `call` / `result` | both | `id`, `method`, `args` / `id`, `ok`, `value` or `error {code, message}` |
| `event` | host → plugin | `name`, `data`: state, settings changed, wake/sleep, stop warning |
| `status` | plugin → host | `state` (Companion's: `ok`, `connecting`, `retrying`, `bad-config`…), `text` ≤ 80 |
| `progress` | plugin → host | `{state, items[], done, failed, total}`, ≤ 10/s (as `importer-host.js`) |
| `log` | plugin → host | `level`, `text` ≤ 2 KB, ≤ 20/s; into Rig's log under the plugin's id |
| `ping`/`pong`, `stop`/`bye` | both | `n`; `reason` |

**Methods.** Calls go plugin → host unless the row says "host →".

| Method | Kind | Needs |
|---|---|---|
| `rig.info`, `settings.get`, `storage.get` / `.set`, `status.set` | all | — |
| `ui.notify` (≤ 1 per 10 s) | all | `notify` |
| `fs.list`, `fs.stat`, `fs.open` (returns a stream URL) | importer | `read` grant |
| `out.begin` / `.write` / `.mkdir` / `.commit` / `.abort` | importer | `write` |
| `convert {src, dst, format, rate}`, `convert.cancel` | importer | `convert` |
| host → `importer.scan` / `.import` / `.cancel` | importer | — |
| `rig.get {what}`; `rig.subscribe {topics}` → `event state.*` | integration | `read` topics |
| `rig.act {name, args}` | integration | `actions` |
| `net.ws.open` / `.send` / `.close` (+ `event net.ws.*`); `net.http` | integration | `net` |
| host → `action.invoke {name, args}` (from a pedal or MIDI Learn) | integration | `exports` (2.1) |

**Errors.** These reuse `remote-ops.js` ERRORS (`invalid`, `locked`, `mac-only`, `rate-limited`, `too-large`,
`failed`) and add `no-permission`, `unknown-method`, `scope`, `busy`, `cancelled`, `timeout`, `api-version` and
`stopped`.

**Versioning.** A host supports one major and every minor up to its own; a plugin needing a newer minor is refused at
install ("Needs Worship Rig x.y"). Additions bump the minor; removals and changes bump the major, and the old major is
kept for a year [guess]. `rig.info` lists the methods the host has.

### 3.3 Permissions

At install, Rig shows the permissions the plugin declares and grants nothing more. The checks run in Swift (files,
network, size, rate) or in `remote-host.js` (actions), never inside the plugin.

| Permission | Form → what it allows |
|---|---|
| `read` (importer) | `[{pick, label, types}]`: the user picks; the plugin sees handles, never paths |
| `write` | `samples` / `pads` / `patches`: a per-run staging folder the host checks and installs |
| `convert` | `true`: host-side AAC/WAV conversion (`RigAudioConvert`) |
| `quotaGB` | Default 2, at most 60: bytes per run, with a 25 GB free-disk floor (as `pkg-stream.mjs`) |
| `read` (integration) | Topics: `song`, `setlist`, `snapshot`, `transport`, `lock`, `library.index`, `library.charts` |
| `actions` | Names from `remote-ops.js` PAGE_COMMANDS and ACTIONS only |
| `net` | `[{proto, host \| '$setting:<key>', port, scope: 'lan' \| 'internet'}]`, through the host's broker |
| `exports`; `notify` | `[{name, label}]`: actions bindable to MIDI Learn / pedals (2.1); `true`: capped toasts |

**More rules.** `library.index` holds only names, ids, keys and tempo. A `lan` address must be private, link-local or
ULA, re-checked after DNS. The install sheet words each grant plainly, e.g. "Add instruments to My Samples (up to 40
GB)".

**Never grantable** (no permission name exists): `op set` and store helpers (no library edits in v1); MAC_ONLY_HELPERS,
R9 items, `importJSON`; listening sockets and processes; the main page's DOM or store; paths outside a granted handle;
remote pairing, tokens and trust.

A PCO song import will later need a reviewed `library.import` permission (a dry run, then the user confirms).

### 3.4 Rate limits

| What | Limit |
|---|---|
| All messages from one plugin | 100/s, burst 200 [guess] |
| `rig.act` | 10/s; PANIC its own 5/s; HEAVY_OPS 2/s, burst 4 (as a phone, `remote_v2.h:38-86`) |
| `rig.get` | 2/s (as a phone) |
| `state.*` events | Sent at once, coalesced to ≤ 20/s per topic [guess] |
| `net.ws` / `net.http` | 4 sockets, 50 messages/s, 64 KB each [guess] / 1/s, 30/min, 4 MB, 15 s |
| `fs`; importer run | 1 MB chunks, 4 streams; `quotaGB`, 2000 files, the 10-minute scan timeout (CUR §8) |

Anything over a limit is refused with `rate-limited`. A plugin that collects 100 refusals in a minute is suspended
for the session.

### 3.5 Example 1: plugin #1 (importer)

```json
{ "api": "1.0", "id": "com.ryanmye.sunday-keys-import", "name": "Sunday Keys import", "version": "0.1.0",
  "kind": "importer", "minRig": "2.0.0", "entry": "main.js", "author": "Ryan", "license": "LicenseRef-Private",
  "permissions": {
    "read": [{ "pick": "file", "label": "Sunday Keys for MainStage installer", "types": [".pkg"] },
             { "pick": "folder", "label": "Or an extracted library", "types": [".exs", ".caf", ".wav"] }],
    "write": ["samples", "pads"], "convert": true, "quotaGB": 40 },
  "importer": { "outputs": ["samples", "pads"] },
  "settings": [{ "key": "padSeconds", "type": "number", "label": "Pad length (s)", "min": 10, "max": 120,
                 "default": 60 },
               { "key": "halfMemoryAboveMb", "type": "number", "label": "Half-memory storage above (MB)",
                 "min": 0, "max": 1000, "default": 150, "off": true }] }
```

**Half-memory storage is a user setting** (Ryan, 2026-12-02: "make sure this is an option for a future user using
the github plug"). Instruments whose float32 decoded size is above the threshold get the manifest field
`"storage": "int16"` (lane HALFMEM), which the native app keeps at half the memory. 0 = every instrument, off = none.
The conversion repo's shared settings (`scripts/lib/settings.mjs`, `settings --print`) are the source the plugin's
`settings` list mirrors.

The exchange below uses `→` for host to plugin and `←` for plugin to host. Arguments are trimmed.

```text
←  {t:'hello', api:'1.0', id:'com.ryanmye.sunday-keys-import', version:'0.1.0'}
→  {t:'welcome', api:'1.0', rig:'2.0.0', grants:{read:[{h:'h1', label:'Sunday Keys … .pkg'}]},
     settings:{padSeconds:60, halfMemoryAboveMb:150}, limits:{quotaGB:40, chunk:1048576}}
→  {t:'call', id:1, method:'importer.scan', args:{roots:['h1']}}
←  {t:'call', id:'a', method:'fs.open', args:{h:'h1'}}   → {url:'rig-plugin://…/~f/h1', bytes:…}
     (Range fetches read the xar table of contents; DecompressionStream('gzip') unpacks members)
←  {t:'progress', state:'scanning', done:120, total:862}
←  {t:'result', id:1, ok:true, value:{items:[{key:'k1', name:'Felt Piano', out:'samples', bytes:8.1e8},
                                               {key:'k2', name:'Warm Pad C', out:'pads', bytes:6.0e7}]}}
→  {t:'call', id:2, method:'importer.import', args:{keys:['k1'], out:'o1'}}      (the user ticked k1)
←  {t:'call', id:'b', method:'out.begin', args:{out:'o1', kind:'samples', slug:'felt-piano'}}
←  {t:'call', id:'c', method:'out.write', args:{out:'o1', path:'raw/C3.wav', b64:'…'}}
←  {t:'call', id:'d', method:'convert', args:{src:'o1:raw/C3.wav', dst:'o1:samples/C3.m4a', format:'aac'}}
←  {t:'call', id:'e', method:'out.commit', args:{out:'o1', manifest:{…My Samples manifest…}}}
→  {t:'result', id:'e', ok:true, value:{installed:'felt-piano', rescanned:true}}
←  {t:'result', id:2, ok:true, value:{imported:1, failed:0}}
```

**`out.commit`** drops `raw/`, checks the manifest by the `samples/manifest.h` and `server.js` rules (every named file
exists and came from `convert` or is a WAV that parses), renames the folder into place atomically (never over a folder
it didn't install: the EXSID rule, CUR §8), then rescans.

### 3.6 Big files, and what plugin #1 must change

- **Reads.** `fs.open` returns a URL on the plugin's own origin, served with `Range`. That lets a 12.5 GB `.pkg` stream
  through `fetch` without base64. Only granted handles resolve. Symlinks are followed only under a granted root, as in
  `RigImporterScope`.
- **Writes.** Base64 chunks of 1 MB or less, as today. Most of the bulk is produced by host-side `convert`.
- **Porting plugin #1:** `pkg-stream.mjs` (xar → gzip → cpio) and `lib/exs.mjs` move to SDK reads and
  `DecompressionStream`. Loop-extend and render stay in JS, WAV in and WAV out. WKWebView's OfflineAudioContext should
  cope with long renders [guess]. The scripts use no Python.
- **Throughput is unmeasured.** The §7 gate is one real library, end to end; the fallback is Q6.
- **Pads:** there is no default Pads folder (CUR §5, D54); see Q2.

### 3.7 Example 2: the SetFlow follower (2.1)

```json
{ "api": "1.0", "id": "com.ryanmye.setflow", "name": "SetFlow", "version": "1.0.0", "kind": "integration",
  "minRig": "2.1.0", "entry": "main.js", "author": "Ryan", "license": "PolyForm-Noncommercial-1.0.0",
  "permissions": {
    "read": ["song", "setlist", "snapshot", "library.index"],
    "actions": ["cueSong", "go", "selectSong", "scenes.go", "transposeBy", "swell", "fadeOutAll"],
    "net": [{ "proto": "ws", "host": "$setting:host", "port": 5280, "scope": "lan" }],
    "exports": [{ "name": "next", "label": "SetFlow: Next" }, { "name": "vamp", "label": "SetFlow: Vamp" }] },
  "integration": { "keepPlayingOnDisconnect": true },
  "settings": [
    { "key": "host", "type": "lan-host", "label": "SetFlow host", "required": true },
    { "key": "followKey", "type": "bool", "label": "Follow the key", "default": true },
    { "key": "sectionMap", "type": "map", "label": "Section → snapshot", "default": { "verse": 1, "chorus": 2 } }] }
```

```text
←  {t:'hello', api:'1.0', id:'com.ryanmye.setflow', version:'1.0.0'}
→  {t:'welcome', …, settings:{host:'192.168.1.20', followKey:true, sectionMap:{…}}}
←  {t:'status', state:'connecting', text:'Connecting to 192.168.1.20'}
←  {t:'call', id:1, method:'net.ws.open', args:{url:'ws://192.168.1.20:5280/<path pinned at lane start>'}}
→  {t:'result', id:1, ok:true, value:{sock:'s1'}}       (host checked: setting's host, port 5280, private IP)
←  {t:'call', id:2, method:'rig.subscribe', args:{topics:['song','snapshot']}}
→  {t:'event', name:'net.ws.message', data:{sock:'s1', text:'<SetFlow: song "Way Maker", key B>'}}
←  {t:'call', id:3, method:'rig.get', args:{what:'library.index'}}        (matches "Way Maker" to song:abc)
←  {t:'call', id:4, method:'rig.act', args:{name:'cueSong', args:['song:abc']}}
←  {t:'call', id:5, method:'rig.act', args:{name:'transposeBy', args:[-1]}}
→  {t:'event', name:'net.ws.message', data:{sock:'s1', text:'<SetFlow: section chorus>'}}
←  {t:'call', id:6, method:'rig.act', args:{name:'scenes.go', args:[2]}}
→  {t:'event', name:'net.ws.closed', data:{sock:'s1'}}
←  {t:'status', state:'retrying', text:'SetFlow lost; still playing'}  (backoff 1, 2, 5, 10 s; nothing stops)
→  {t:'call', id:9, method:'action.invoke', args:{name:'next'}}      (controller mode: Ryan's pedal via MIDI Learn)
```

SetFlow has no licence, so its message format is not copied here. The plugin speaks it at the protocol level only,
pinned to a SetFlow version when the lane starts (D39).

## 4. Security

### 4.1 Plugins, phone pairing and tiers

- **No token and no socket.** A plugin reaches Rig only through its own handler, and the host stamps
  `by: 'plugin:<id>'` on every call. Nothing in a message can claim a source or a tier. Phones are stamped the same
  way (`remote-ops.js:1-4`).
- **At most the trusted tier, and usually far less.** `actions` must be a subset of PAGE_COMMANDS and ACTIONS, and
  §3.3's never-grantable list still applies.
- **No widening of the remote's rules.** A plugin can't pair, approve or remove devices. It can't see tokens or
  requests, change Settings › Remote, or act as a D52 approver.
- **What really differs is duration.** A phone's trust lasts one service and is never saved (D49). A plugin's grant
  lasts until it is removed, because it is code the user installed. To offset that: plugins are capped to actions; each
  plugin has a "Can control Rig" switch, and the popover has "Pause all plugins"; each one gets a skeptic review; the
  Mac shows "Changed by SetFlow", as R6 does.
- **Perform Lock:** see Q3.

### 4.2 Local binding, D53 and loopback

- **No ports.** Plugins inside the app open none, in 2.0 or 2.1, so D53's threat of Wi-Fi sniffing doesn't apply to
  them.
- **Outbound traffic** goes only to `net` entries, through an ephemeral URLSession with no cookies. `lan` hosts are
  checked again after DNS, and a redirect to another host is refused.
- **SetFlow** is plain `ws://` with no auth (IND §3c), so anyone on the Wi-Fi can spoof it. That is the threat D53
  already accepts. With actions capped, a spoofer can switch songs and snapshots, but not sounds. The 2.1 mid-way
  review writes this up.
- **External tools (later):** loopback only, on their own port, off by default; a Keychain token sent in an `{auth}`
  frame within 5 s; a loopback Host header; any upgrade with an `Origin` header refused, so browser pages can't hijack
  it. A tool on another computer pairs through the existing remote (control tier, memory-only token). That adds no new
  LAN surface.

### 4.3 The developer switch

- **On:** `defaults write com.ryanmye.worshiprig.native RigPluginDeveloper -bool true`, then relaunch, like
  `RigUpdateFeedAllowed` and `RigInspectable` (`RigUpdate.swift:99`, MAC_CHECK.md:702); no UI toggle. It shows Settings
  › Plugins (otherwise hidden in cut C), Install from folder…, Unsigned badges, Reload and the Web Inspector.
- **Unsigned plugins** get the same sandbox, permission sheet and limits; the sheet adds "Not signed: nobody has
  reviewed this plugin." Switching off disables them and keeps them on disk (Q9).

### 4.4 Signing, keys and the catalogue

- **Signature check:** Ed25519 via **CryptoKit** (`Curve25519.Signing.PublicKey.isValidSignature`), a system
  framework, so no LICENSES row.
- **What gets signed:** `{id, version, files: {path: sha256}}`. The catalogue entry carries the zip's sha256.
- **Unpacking:** `/usr/bin/ditto -x -k` into a staging folder. Unlisted files, symlinks, absolute paths and `..` are
  refused. Each file's hash is checked again whenever it is served, so an edited install won't load.
- **Keys:** the app pins `rig-2026-a` and a spare, `-b`, whose private half stays offline. Rotating keys takes an
  app update. Who holds the signing key is Q5.
- **Catalogue (2.1):** a signed `index.json` with a `seq` that only goes up, plus `revoked: [{id, versions}]`. The
  app refuses an older `seq` and any downgrade, and applies revocations at the next check.
- **What "official" means:** the source is in the plugins repo, it passed its skeptic review, and Ryan's key signed
  it. It extracts no protected or paid content, and sends no data off the LAN unless it declares this and the review
  accepts it (PCO will). The signature says who shipped the plugin; the sandbox is what limits it.

### 4.5 When a plugin misbehaves

| Event | What Rig does |
|---|---|
| Over 64 KB, bad JSON, unknown `t` | Refused (`invalid` / `too-large`); 20 in a minute → stopped |
| A call it has no permission for | `no-permission`, logged; 20 in a minute → stopped (it is probing) |
| Over a rate limit | `rate-limited`; 100 in a minute → suspended for the session, with a notice |
| No `hello` in 10 s, no `pong` in 15 s | Dropped, then restarted with backoff |
| Crash | Backoff; 3 in 10 minutes → Stopped until the user restarts it |
| Importer over `quotaGB` or the disk floor | `too-large`: the run aborts, staging is deleted, nothing is installed |
| A bad `out.commit` manifest | Refused, staging deleted, the error shown in the importer sheet |
| Memory or CPU hog | No hard cap in v1 [guess]; Stop, Pause all, safe start; 2.1 review decides on a watchdog |
| Failure during a service | Audio never depends on a plugin; a follower that drops leaves Rig where it is (D39) |
| A revoked version | Stopped and disabled at the next catalogue check, with a notice |

## 5. Distribution and UI

**Settings › Plugins** (in cut C, only with the developer switch). **Installed:** name, version, kind, signed/Unsigned
badge and a status light, with Enable/Disable, Settings (a form from the schema), Permissions (read-only, with Revoke
and disable), Remove, Run (importers), and Reload/Inspect (developer). **Available (2.1):** catalogue entries with
Install; ones needing a newer Rig are greyed out. **External tools (later):** tool tokens, each with Remove.

**Flows:**
1. **Install (2.1).** Download from Releases (its asset redirect host must be allowlisted; which host is a
   [guess]). Check the sha256, the signature and the file list. Show the **permission sheet**: what the plugin reads,
   writes and connects to, and what it can do.
2. **Install from folder** (developer switch). Validate, copy, then show the same sheet with the "unsigned" line.
3. **Update (2.1).** The N9 daily check also fetches `index.json` from Pages, under the same switch and limits. An
   update that asks for the same permissions or fewer installs at a quiet moment, never mid-song. One that asks for more
   shows the sheet again first.
4. **Remove.** Stops the plugin and deletes its folder and `data.json`. **Content it installed stays**, because it is
   the user's. The confirm dialog lists that content.
5. **Offline.** An installed plugin never needs the network. Only Available and updates read the catalogue.

## 6. Licences

```text
ryanmye/worship-rig-plugins (public)
LICENSE                     MIT: spec/, sdk/, tools/, examples/ (Ryan's own code; no app code copied)
spec/                       api.md, manifest.schema.json, messages.schema.json, permissions.md
sdk/js/rig-plugin.js        zero dependencies; reimplements what it needs (D58 addendum)
tools/rigp.mjs              validate | pack | verify (signing happens only in CI)
plugins/setflow/LICENSE     PolyForm Noncommercial 1.0.0 (each official plugin carries its own)
.github/workflows/          build, sign, publish on a plugin tag (an environment that needs Ryan's approval)
```

- **Third parties** may use any licence (the SDK is MIT), may say "for Worship Rig" but not use the name or claim to be
  official, and use their own reverse-DNS id. Official plugins take only permissive third-party code. The app may copy
  the MIT spec schemas (Ryan's own code).
- **LICENSES.md needs no third-party rows.** WebKit, CryptoKit, Foundation and `ditto` ship with macOS (Q8, IND §7).
  Companion and Stream Deck modules (later) are MIT with MIT dependencies and live in the plugins repo, not the app.

## 7. The 2.0 slice and later

**Sizes:** S ≤ 2, M 3–6, L 7–12 agent-days [E].

**Reviews** follow SESSIONS.md "Reviews": pushes stay behind the switch, marked "unreviewed, part of feature X"; one
skeptic review per feature; a mid-way review too for security-sensitive code.

### Phase 1: 2.0, cut C (recommended)

| Lane | Size | Contents → gate |
|---|---|---|
| **PL1 Spec + SDK** | S–M, 3 | Schemas, SDK, `rigp validate`, example → §3 examples validate; zero deps |
| **PL2 Plugin host** | M, 5 | §2.3, dev switch, safe start → escape, crash-loop, flood self-tests; mac-check green |
| **PL3 Importer kind** | M, 5 | Grants, `fs`, `out`, `convert`, commit, sheet → scope vectors; a bad pack leaves none |
| **PL4 Settings › Plugins** | S, 2 | List, permission sheet, form, Remove, Run → hidden without the switch |
| **PL5 Plugin #1 port** | M, 4 | Private repo → **one real library end to end on Ryan's Mac** |

**Reviews per lane.** PL1–PL4 each get a skeptic review (PL1's against this proposal and the abuse rules). PL2 and PL3
together sandbox untrusted code, so they also get a **mid-way security review**; their escape tests try an off-origin
fetch, a navigation, and a path where a handle should be. PL5 is Ryan's own and never catalogue-signed.

**Honest delay.** PL1–PL4 come to about **13 agent-days [E]**, plus about 2 for fix-forwards. PL5 runs in parallel
and doesn't block the tag, but the API is unproven until it passes. The rest of 2.0 is in release prep (ORCH-STATE),
so this is the long pole. My guess is that the tag slips **2–3 weeks**.

| Cut | Adds | App build [E] | What a 2.0 user sees |
|---|---|---|---|
| **C** | PL1–PL4, all behind the switch | ~13 | Nothing |
| A | C, plus Settings › Plugins and signature checks always on | ~15 | An empty Installed list |
| B | A, plus PL6 (catalogue, CI signing, Available, N9) | ~20 | An empty Available list |

**RELEASE-CHECKLIST-2.0 rows (cut C):**
- **B, Mac checks:** With the switch off, there is no plugin UI and nothing loads. With it on, plugin #1 installs from a
  folder, imports one real library, and its instruments play. Remove keeps the imported content. A plugin that keeps
  crashing stops after three crashes, and the audio carries on. Holding ⌥ at launch starts no plugins.
- **C, release commit:** The PL1–PL4 skeptic reviews and the PL2 mid-way review have passed. The plugins repo is tagged
  `api-1.0`; making it public is **tier 1**. LICENSES.md has no new rows. The privacy text says plugins make no network
  requests in 2.0.
- **MAC_CHECK:** a new item, "Plugins (developer switch)", repeating the B checks.

### Phase 2: 2.1, with SetFlow

- **PL6 Catalogue and signing (M, 5).** CI signing in a protected environment; `index.json` with `seq` and
  revocations; Available, install and update through N9; and the privacy text. Mid-way and skeptic reviews.
- **PL7 Integration kind (L, 8).** `rig.get`, `rig.subscribe` and `rig.act` through `remote-host.js`. The net broker,
  with the LAN check after DNS. `exports` for MIDI Learn, and Pause all. A **mid-way security review** (D49/D52/D53),
  then a skeptic review.
- **PL8 SetFlow plugin (M–L, 6).** In D39's order: the follower, then setlist import (with a reviewed
  `library.import`), then the controller. It gets a skeptic review before signing, and becomes the first entry in
  the catalogue.
- **Gate:** a SetFlow section change reaches a Rig snapshot within **50 ms p95**, with the window hidden [guess].
  The view itself is unthrottled (`:667`), but the broker adds a hop, so this needs measuring.

### Phase 3: 2.x, in no fixed order

- **External tools:** loopback (M), then Companion and Stream Deck modules (S each).
- **Content packs:** the installer, with the CC0 packs (S–M). Ask Ryan before uploading any pack.
- **Integrations:** PCO (M), ProPresenter (M), OSC (S–M; tinyosc is ISC).
- **Audio plugins:** the track in §1, after the tag.

## 8. Open questions for Ryan

1. **What ships in 2.0?** C (the API and importer, behind the developer switch), A (C plus a visible screen), or B
   (everything, including the catalogue)? **I recommend C**, because nothing official can be signed before SetFlow.
2. **Where do plugin-made pads go**, given there's no default Pads folder? Options: (a) if no folder is set, offer once
   to use `~/Music/Worship Rig/Pads/`; (b) a subfolder of the current pad folder; (c) samples only in 2.0. **I recommend
   (a)**, which matches the conversion README.
3. **Do plugin actions work under Perform Lock?** Options: (a) yes, for the actions the plugin declares; (b) PANIC only,
   as for a control phone; (c) a toggle for each plugin. **I recommend (a), plus Pause all in the popover.**
4. **One repo with mixed licences, or two?** **I recommend one**: MIT root, PolyForm LICENSE per plugin folder.
5. **Who holds the signing key?** Options: a CI secret behind your approval for each run; you sign locally; CI builds
   and you sign. **I recommend the CI secret with your approval**, plus an offline spare key pinned in the app.
6. **What if plugin #1 is too slow in the sandbox?** Options: keep `pkg-stream.mjs` as a standalone extract step; add a
   host primitive that extracts `.pkg` files; make a "trusted local tool" exception. **I recommend the standalone
   step.** Never the exception: it would be native code in v1.
7. **External tools (Companion, Stream Deck): 2.1 or 2.x?** **I recommend 2.x after SetFlow**: one surface per release.
8. **Do macOS system frameworks (WebKit, JSC, CryptoKit) count as third-party code?** **I recommend no**, noted once.
9. **When the developer switch goes off, are unsigned plugins disabled or removed?** **I recommend disabled and kept.**
