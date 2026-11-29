# native/devhost: `rig-devhost`, the Linux / Mac dev host (T09)

The native core (`native/core`) + miniaudio + a WebSocket relay, so the **real UI** (`app/`) runs against the
**native engine** in Chromium on Linux or macOS, without the Apple shell. It is the shell's `RigHost` in miniature:

```
Chromium: app/ (unchanged) -> BridgeEngine (engine-bridge/bridge-engine.js)
            -> websocketTransport (engine-bridge/ws-transport.js) -- ws://127.0.0.1:8440/__rig/ws --
rig-devhost: Server (poll thread) -> rig_post()            rig_render() <- miniaudio data callback (RT thread)
             on_event (core control thread) -> one text frame per payload (a message or an ordered array)
             rig_host vtable -> AudioHost (miniaudio: ALSA / PulseAudio / JACK / Core Audio / null)
```

## Build and run

```sh
cmake -S native/devhost -B native/core/build-t09 -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build native/core/build-t09 -j2
(cd native/core/build-t09 && ctest --output-on-failure)          # unit.devhost-{ws,http,audio,relay}
native/core/build-t09/rig-devhost                                 # then open http://127.0.0.1:8440/
native/core/build-t09/rig-devhost --backend null --port 0         # headless (CI, this box: no sound card)
```

`-DDEVHOST_CORE_TESTS=ON` also builds and registers the core's own `rig_tests` / golden tests in the same tree.
`-DRIG_SANITIZE="address;undefined"` or `thread` work as in the core.

| option | default | |
|---|---|---|
| `--port N` / `--bind ADDR` | 8440 / 127.0.0.1 | one port for HTTP and the WebSocket (`/__rig/ws`); 0 = any free port |
| `--backend` | auto | `null` renders on a timer thread at real-time pace (no device needed) |
| `--period N` | 128 | frames per callback for `latency: 'interactive'`; a numeric latency sets `latency·rate/2` |
| `--buffer N` | off | force N frames per callback (64, 128, 256 or 512; T00c / DECISIONS D2); without it the `audio {bufferFrames}` request sets the period (the core passes it through `rig_host.audio_start_frames`) |
| `--rate HZ` | device | otherwise the device's native rate; the core adopts it (contract 6.3) |
| `--recordings DIR` | `~/Music/Worship Rig` | `rig_config.recordings_dir` for `rec` takes (created) |
| `--log FILE` | off | every bridge payload, both directions, as JSON lines (`{ms, dir:'in'\|'out', msg}`) |
| `--no-serve` | | WebSocket only; serve the UI elsewhere and open it with `?devhost=ws://host:port/__rig/ws` |
| `--no-patch-main` | | serve `js/main.js` unchanged (then the page uses the Web Audio engine) |
| `--seed N`, `--exit-after SEC`, `--repo DIR` | | engine seed; stop after SEC (tests); repository root |
| `--user-samples DIR` | off | a My Samples folder (repeat for more roots, earlier wins a pack name): its sample packs play on the core and its patch packs fill the Song bank, like server.js and the Mac app (rig_hostkit, lanes N1 / N2) |

## What it serves

- `app/` as static files (path traversal, `..` segments and symlinks out of `app/` refused), with **`js/main.js`
  served with one line swapped**: `./engine/index.js` -> `./engine-bridge/boot-devhost.js` (the same swap
  `boot-smoke.mjs` and the Apple `RigSchemeHandler` do; no file under `app/` is edited).
- `/__bridge/engine-api.json` (the contract), `/api/health` (`userSamples:false`, `devhost:true`),
  `/api/user-samples*` (empty without `--user-samples`), `/api/pads` (empty), `/api/heartbeat` and `/favicon.ico` (204). Other `/api/*`: 404.
- With `--user-samples` (lane N1): `/api/health` says `userSamples:true` and, when a pack there has a
  `songs/*.json`, `userPatches:true` with `features: ['user-samples', 'user-patches']` (checked per request, no
  cache); `/api/user-patches` is `rig_hostkit_user_patches_checked_json` (server.js's body byte for byte, `user:`
  refs checked against the sample scan, lane N2). Without it `/api/user-patches` answers the `enabled:false` empty
  list. The Song bank end to end: `RIG_DEVHOST=<bin> node --test test/unit/hostkit/songbank-devhost.test.mjs`.
- My Samples sound (lane N2), as the Mac app does it: at start the roots are scanned (`rig_hostkit_scan_samples`)
  into a merged manifest with absolute file paths, `<tmp>/rig-devhost-<pid>/user-samples.json` (removed at exit),
  which is `rig_config.user_manifest`. `/api/user-samples` is server.js's Settings summary;
  `/api/user-samples/manifest.json` (what `controller.rescanUserSamples` requests when there is no `window.rig`)
  rescans, rewrites the file, calls `rig_set_paths` and answers the manifest; the page's following
  `get instruments {reload}` lists the new `user:` samplers. End to end: `RIG_DEVHOST=<bin> node --test
  test/unit/hostkit/samples-devhost.test.mjs`.
  A pad folder only with `--pads DIR` (lane N4: the core's `pads_dir` at launch, as `RIG_PADS_DIR` in the Mac
  app; `/__devhost/pads/list` is `rig_hostkit_list_pads(DIR)` and `/__devhost/pads/choose` what the folder panel
  answers, for a page that injects `app/js/native-shell/55-pads.js` over a fake rigShell; end to end:
  `test/unit/hostkit/pads-devhost.test.mjs`). No MIDI ports, no AAC decode (`decode_file` NULL: the core reads WAV
  and MP3 itself, so a My Samples pack in m4a plays only in the Apple app, through its host decoder): those ops
  answer `unsupported`.
- `/__rig/ws`: the BRIDGE v1 link. Upgrades from a browser page on another site are refused with 403 (any site may
  open `ws://127.0.0.1`): allowed are no `Origin` (Node, tests), loopback origins on any port, and the request's own
  `Host` when it is an IP literal (`--bind 0.0.0.0`). **The newest page wins**: a second page (reload, another tab)
  closes the older socket with code 4000; for every page that goes away after `hello`, the relay posts
  `[{play panic}, {rec stop}]`, as `RigHost.webContentDidTerminate` does (SHELL.md). The page side reports a lost
  socket as a `warn` (code `device`) + `state {state:'closed'}` and closes its link; there is no reconnect (reload).

## Threads and real-time rules

| thread | does | rules |
|---|---|---|
| main | `poll()` loop: accept, HTTP, WebSocket frames, `rig_post` | never touches audio |
| core control | `on_event` -> queue + wake pipe | only a mutex-protected `deque` push |
| core host-call | `audio_start/stop/list_devices` -> miniaudio open/close | may block (a device open) |
| miniaudio RT | `renderInterleaved`: `rig_render`, then interleave | no locks, no allocation |

The RT body is unit-tested under the core's allocation trap; `RenderScope` also sets FTZ/DAZ. `rig_host_audio_started`
is called before `ma_device_start`, so the core adopts the device rate before the first callback.

Devices: id = ALSA/PulseAudio name or Core Audio UID, else `<backend>:<index>` (`Null:0`). A 4-channel request
(aux click) opens 4 channels only when the device has them. An unexpected device stop ->
`rig_host_audio_state(INTERRUPTED)`; a reroute -> `rig_host_devices_changed`.

## `rig-probe`: the muted audio measurement (DECISIONS D2, D4)

`rig-probe` (built next to `rig-devhost`) drives the core through the same `AudioHost` on the default output device,
**output muted** (the core renders and is timed, then zeros go to the device; volume and default device untouched),
and writes one JSON report: per buffer size 64/128/256/512 the granted period, rate, latency, callbacks, late
callbacks, the core's xruns and the callback time p50/p99/max; then a load sweep at 128 frames (16 slots of
`warm-pad`, then of `upright-piano`, more held notes per step until p99 > 80 % of the quantum) with the per-voice cost,
the voices at 60 % / 80 % and `auto_voice_limit_suggestion` (ARCHITECTURE 7.1's D4 formula). About 2 minutes; on the
Mac it is the `probe` stage of `tools/mac/check.sh` (`native/docs/MAC_CHECK.md`).

```sh
native/core/build-t09/rig-probe --out probe.json                      # Core Audio / ALSA default output, muted
native/core/build-t09/rig-probe --backend null --quick --out p.json   # no device (plumbing only)
```

Options: `--buffers 64,128,256,512|none`, `--seconds S` (10), `--kinds synth,sampler|none`, `--synth ID`,
`--sampler ID`, `--notes 0,1,2,...`, `--step-seconds S` (1), `--settle S`, `--step-settle S`, `--quick`, `--quiet`,
`--repo DIR`. `AudioHost` gained two probe hooks for it: `setMuted()` and `setCallbackLog()` (a preallocated
per-callback timing log, single writer, allocation-free). The Core Audio latency query (`src/probe_apple.cpp`) is
UNTESTED: written without a Mac.

## Tests

- C++ (`ctest -L devhost`): `unit.devhost-ws` (SHA-1 FIPS vectors incl. padding boundaries, base64 RFC 4648,
  RFC 6455 accept key and frame examples, fragmentation, 16/64-bit lengths, every protocol error), `unit.devhost-http`
  (parsing, upgrade detection, traversal/symlink refusal), `unit.devhost-audio` (callback body allocation-free and
  timed; null backend open/restart/4 channels/device list), `unit.devhost-relay` (the whole host in-process),
  `probe.null` (`rig-probe` on the null backend for ~10 s; `tests/probe_check.cmake` validates the report's shape).
- JS (`test/unit/engine-bridge/`, in `run-all --only unit`): `ws-transport.test.mjs`, `native-recorder.test.mjs`
  (replays `data/rec-session.jsonl`, recorded from this host by `record-devhost-log.mjs`), `devhost.test.mjs`
  (end to end, opt-in: `RIG_DEVHOST=1`).
- `node test/unit/engine-bridge/boot-devhost.mjs` boots the real UI headless against `rig-devhost` and reports how far
  it gets (not in run-all).
- `node test/unit/engine-bridge/ui-core-devhost.mjs [--grep <regex>] [--json] [--out f]` runs the **ui-core Perform
  suite** (`test/phase2/ui-core/run.mjs`, unchanged) against `rig-devhost` (opt-in, not in run-all): a `--require`
  preload swaps `server.js`'s `createServer` for this host and falls back to the installed Chromium when Playwright's
  pinned revision is missing. It reports each test plus the bridge's error replies and warn events by op. Most
  ui-core tests read Web Audio internals (`engine.slots[i].strip.pan`, `AnalyserNode` on `engine.ctx`), so they only
  become meaningful against the shim once the core plays (T11+ instruments, T14 perform).

Licence of the vendored audio library: `third_party/miniaudio/` (public domain or MIT-0, tag 0.11.22).
