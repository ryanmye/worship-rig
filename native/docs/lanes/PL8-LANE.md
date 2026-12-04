# Lane PL8: the SetFlow integration plugin (Rig 2.1 draft)

Branch `lane-pl8`, from `lane-pl7` 7d7d5f18, rebased (fast-forward) onto lane-pl7 aca96e0a. Spec: PL1's
`spec/api.md` (worship-rig-plugins 5f49d30: §9.4 integrations, §10.1 events, §12 limits), `permissions.md`, the
example manifest `test/unit/plugins/lib/examples/setflow.json`, PLUGINS-PROPOSAL row PL8 (the SetFlow design case),
D39 and BACKLOG "2.1: SetFlow follower (D39)" with Ryan's 2026-11-28 additions, PL7-LANE.md for the host side.

**Status:** the follower and the controller are done and work end to end: against the SDK's fake host (unit tests),
against real SetFlow 741b972 (an interop harness), and in the real app (the `plugins-setflow` self-test row).
**The 50 ms p95 gate is measured and not met** with the window hidden: p50 is about 6 ms, but about 1 change in 8
is 100 to 300 ms late or never arrives, and the measurements put that delay on the hidden main page, not in the
plugin (see "The gate"). Setlist import is out of scope; its design note is below.

Commits: 615ebc1f (the plugin, its tests, the interop harness), 320075ea (the self-test rows, check.sh), and the
commit adding this file.

**SetFlow version tested against:** github.com/andteklin/setflow **741b9722ddaa180f5e1e5b6f9550fd07ad352d59**
(2026-11-25, "Merge pull request #25 … controller-stage-view"), the same commit D39 read. SetFlow has no licence:
it was cloned to `/Users/pengye/Documents/projects/setflow-ref/` (outside every repo), read for the protocol and run
locally for the interop harness, then deleted. None of its code, text or assets is in this repo; the fake SetFlow
servers (node and Swift) are our own models of its documented messages.

## Where the plugin lives (a conflict, noted)

The brief puts the plugin in the app repo under `plugins/setflow/`. PLUGINS-PROPOSAL §6, D60 Q4 and spec §17 put
official plugins in the plugins repo (`worship-rig-plugins/plugins/setflow/`, PolyForm LICENSE). Committing in that
repo is forbidden for this lane, so the plugin is built at the same relative path in the app repo: `plugins/setflow/`
with its own PolyForm Noncommercial LICENSE, and the SDK copy (`rig-plugin.js`, MIT, byte-exact copy of
worship-rig-plugins 5f49d30 `sdk/js/rig-plugin.js`) with a LICENSES.md "Third-party code" row. Moving it is a
`git mv` of the folder plus its tests; nothing in it depends on the app repo except the tests' imports. It is not
packaged into the app (electron-builder `files` and the Mac app's resources don't include `plugins/`).

## Design as built

`plugins/setflow/`:

| File | What |
|---|---|
| `manifest.json` | `com.ryanmye.setflow` 1.0.0, kind `integration`, minRig 2.1.0, PolyForm-Noncommercial-1.0.0 |
| `main.js` | `createPlugin` + `run(rig)` only inside Rig's page |
| `lib/plugin.js` | puts it together: handlers before `start()`, the client id, subscribe, the status line |
| `lib/setflow.js` | the tolerant protocol reader (status, sections, inputs; paths) |
| `lib/follower.js` | SetFlow state → `rig.act` intents, one lane each, paced under Rig's buckets |
| `lib/link.js` | the WebSocket through PL7's broker, backoff, spaced HTTP |
| `lib/conductor.js` | Rig as a SetFlow controller (exports → commands) |
| `lib/music.js` | key names and title matching |
| `rig-plugin.js` | the SDK, exact copy (MIT) |
| `LICENSE` | PolyForm Noncommercial 1.0.0 |

Permissions: `read` song, snapshot, setlist, library.index; `actions` selectSong, cueSong, scenes.go, transposeBy,
swell, fadeOutAll (all already in `PLUGIN_GRANTABLE`; the allowlist is not widened; no `panic`); `net` ws + http to
`$setting:host` port 5280, scope lan; 8 exports; `integration.keepPlayingOnDisconnect: true`.

Settings: `host` (lan-host, required), `followSong`, `songLinks` (map: SetFlow title → Rig song id or name),
`followKey`, `sectionMap` (map: section type or label → snapshot 1-based; default verse 1, chorus 2, bridge 3),
`vamp` (hold | swell), `endFade` (seconds, or off), `cueNext`, `control` (off | clicker | conductor, default off).

### The protocol (SetFlow 741b972, read for interop only)

- WebSocket `ws://<host>:5280/ws`. On connect SetFlow sends `{type: 'status', status: LiveStatus}` and
  `{type: 'inputs'}`; the client says `{type: 'hello', clientId, role: 'musician'}`.
- `LiveStatus` = `{state: PerformanceState | null, controllerId, title, recovery, service: {setlistId, name, index,
  items: [{itemId, title, arrangementName, performanceKey}]}}`. `PerformanceState` has `sessionId`, `revision`,
  `songId`, `status` (ready | active | ended), `performanceKey`, `sequence: [{id, sectionId, …}]`,
  `currentOccurrenceId`, `vamping`, `nextOccurrenceId`, and more the plugin ignores.
- Section *types* are not in the status: `GET /api/session/content` (`{sessionId, sections: [{id, type, sourceLabel,
  …}]}`) has them, fetched once per session (so a section change needs no request), `GET /api/songs/:id` as the
  fallback (e.g. when the content is over Rig's 64 KiB body cap).
- Commands: `{type: 'command', envelope: {commandId, sessionId, expectedRevision, source, controllerId, command}}`,
  answered by `{type: 'ack', ack: {commandId, accepted, state}}`; `POST /api/session/control {controllerId}` takes
  control (no auth). Approved inputs: `POST /api/inputs/request {clientId, label}`, the MD approves in SetFlow, then
  `{type: 'input', command: {type: 'NEXT' | 'PREVIOUS'}}`, answered by `{type: 'inputResult'}`.
- Unknown fields and message types are ignored; a broken shape reads as "nothing playing", never as a wrong section.

### The follower (D39's order)

- **Song**: `songLinks` first (Rig id or name), then the exact normalised title, then a loose one (brackets and a
  leading "the" dropped). Two Rig songs with the title count as no match, and the status says why. `selectSong`, not
  `go()` (with nothing cued, go steps to the next song). A library change re-matches only a song that had no match.
- **Key**: `performanceKey` against the heard key Rig reports; `transposeBy` the shorter way (-5..+6), once the song
  is current; a mid-song key change transposes again. The drone follows through Rig's own behaviour.
- **Section → snapshot**: the section's type (or its label without a trailing number) through `sectionMap`; 1-based in
  the setting, `scenes.go(n - 1)`. A section that arrives while the song still loads waits for Rig's snapshot topic to
  name the song (scenes.go would answer false). Unmapped sections change nothing.
- **Vamp**: `hold` sends nothing; `swell` sends `swell(true)` on the vamp and `swell(false)` when the band moves on,
  the song ends, or a new session starts.
- **End**: `fadeOutAll(endFade)` when an *active* song ends (not END from Ready), never PANIC; the swell is let go.
- **Next song**: the service's next item is cued (`cueSong`); when SetFlow moves on, the follower selects it.
- **Never fights the keys player**: each lane acts only when SetFlow changes; a song or snapshot picked by hand stays.
- **Disconnect** (`keepPlayingOnDisconnect`): nothing is sent to Rig; the status says "SetFlow lost (…); still
  playing. Retrying in N s"; backoff 1, 2, 5, 10 s; `system.wake` retries at once. After a reconnect, the first
  status is taken as the current state: no swell, fade or snapshot is fired for what happened while away.
- **Pacing**: one intent per lane (scene, fade, swell, song, key, cue), newest wins; a token bucket of 10/s for all
  acts and 4 burst / 2 per s for selectSong and cueSong (Rig's heavy bucket); `rate-limited`, `busy` and `timeout`
  answers retry after 300 ms. A burst of 30 section changes ends on the last one.

### The controller

- Exports: next, previous, repeat, vamp, end, jump.verse, jump.chorus, jump.bridge (`action.invoke` has no args, so
  a jump target has to be its own export).
- `control: off` (default): every press is refused (`failed`), nothing reaches SetFlow.
- `clicker`: asks once to be an approved input (`POST /api/inputs/request`, label "Worship Rig (keys)"); until the MD
  approves, presses are refused and the status says "Clicker: waiting for the MD"; then NEXT / PREVIOUS only, as
  inputs (SetFlow's MD stays the conductor). Other exports answer "needs the full conductor setting".
- `conductor`: opt-in; the status line starts "FULL CONTROL of SetFlow · " the whole time it is on (SetFlow has no
  auth). Control is taken only on a press (`POST /api/session/control`), then every command with the newest revision
  (presses go one at a time, at most 4 waiting, 4 s for an ack). JUMP picks the next visit of that section type, else
  the first section of the type.

## Setlist import: design note (out of scope, not built)

D39's second part (SetFlow setlist → Rig songs + setlist, with key and tempo; charts later) needs a host action the
plugin API doesn't have: integrations can read the library (`library.index`) but not write it, and nothing in
`PLUGIN_GRANTABLE` creates songs or setlists (correctly: the allowlist is for live actions). Proposed shape, for its
own reviewed lane:

- A host method `library.import {songs: [{title, key, tempo, timeSig?, chart?: {text, format: 'chordpro'}}],
  setlist?: {name, songIds|indices}}`, granted by a new `permissions.write: ["library.import"]` entry, shown in the
  approval sheet as "may add songs and setlists".
- Rig, not the plugin, decides: every import goes through a confirmation sheet listing what will be added; existing
  songs matched by the same title rules are linked, not duplicated; new songs start from a chosen template patch;
  nothing is deleted or overwritten; the result is one undo step. Rate: 1 per 10 s, at most 100 songs, 64 KiB.
- The plugin side is then small: read `GET /api/setlists/:id` (or the status's `service`) and the songs' details,
  map keys with `music.js`, call `library.import`, and store the SetFlow id → Rig id pairs in `songLinks`.
- Charts (ChordPro) wait for D7's chart import path.

## Evidence

### Node tests (`node --test test/unit/plugins/setflow-*.test.mjs`): 31 pass, 0 fail

Against the SDK's fake host (`test/unit/plugins/lib/setflow/fake-host.mjs`, a copy of worship-rig-plugins 5f49d30
`test/lib/fake-host.mjs`, MIT, with a LICENSES.md row), a fake Rig (`fake-rig.mjs`, modelled on controller.js: a song
loads before its snapshots start, scenes.go answers false meanwhile or for a missing snapshot) and a fake SetFlow
(`fake-setflow.mjs`, our model of the protocol above).

- `setflow-follower.test.mjs` (20): song/key/cue; section → snapshot; a section during a load waits; vamp hold and
  swell; the end fades (never PANIC) and lets the swell go; the setlist moves on; a mid-song key change; never fights
  the keys player; song links and ambiguous titles; unknown fields and garbage; a drop keeps playing and catches up;
  a reconnect into a vamp or an ended song starts no swell or fade; sections for another session / too-large
  fallback; a 30-change burst within Rig's rate; settings changes; no host → bad-config; the swell after the fade's
  answer (the interop finding); Rig's state arriving after the act's answer (the app row's finding); a retry not held
  back by a longer wait; a late snapshot topic (the app row's finding).
- `setflow-conductor.test.mjs` (5): the export list; off; clicker (approval, NEXT / PREVIOUS only, never control);
  conductor (takes control on the first press, revisions in order, JUMP by occurrence, END fades, NEXT after the end
  loads the next song); refused, disconnected, and more than 4 waiting (`busy`).
- `setflow-units.test.mjs` (6): keys and titles; the protocol reader; the granted port; the manifest against the
  app's 1.0 schema and the host's lists (actions ⊂ PLUGIN_GRANTABLE, no panic, topics ⊂ plugin-topics); the package
  (exact file list, api.md path rule, SDK hash and equal to the plugins repo's copy when it sits beside, SPDX headers,
  lines ≤ 120, the LICENSES.md row).

Each fix has a test that fails without it (checked by hand on a scratch copy: restore the old line, the named test
fails, the rest pass):

| Fix | Test |
|---|---|
| a fade on END from Ready | "the end fades out …" |
| a reconnect started a swell or a fade (the `away` flag) | "a reconnect into a vamp or an ended song …" |
| a library change re-applied the key over a manual transpose | "never fights the keys player …" |
| the conductor used the old session after NEXT past the end (`newestState`) | "a refused command … more than 4" |
| `answered('fade')` cleared `swellOn`, so the swell lane never let go | "the end lets a swell go … (interop)" |
| `state.song` still old after `selectSong` answered: the transpose dropped (app row) | "Rig's state comes after …" |
| a wake already set (a 2 s settle) held back a sooner one (a 300 ms retry) | "a retry is not held back …" |
| a late `state.snapshot` made the second verse "already playing" (app row) | "a late snapshot topic …" |

The two app-row findings: in the app, Rig's state events come after the act's answer (the node fakes had sent them
before it; the fake Rig now has `topicMs` to model the delay). After a switch the key lane read the old song as "the
keys player moved on"; after a few quick snapshots it read the first verse's snapshot as still playing.

### Real SetFlow (`node tools/plugins/setflow-interop.mjs --setflow <clone> --changes 40`): 18 / 18

SetFlow 741b972's own server (`packages/server`, `node --import tsx src/main.ts`, a temp `SETFLOW_DATA`, a free port),
seeded through its REST API with our own ChordPro charts and a setlist; the plugin on the fake host with a real broker
(Node WebSocket and fetch) and the fake Rig. Checks: song by title, key E → F, next song cued; sections from
`/api/session/content`; 40 section changes (250 ms apart) reach `scenes.go`; vamp → swell; end → `fadeOutAll(5)` and
the swell let go, no PANIC; the setlist's next song selected and transposed; SetFlow killed → status "still playing",
nothing sent to Rig, reconnected, follows the restarted session; clicker listed as pending, approved through SetFlow's
API, NEXT accepted, the MD still conductor, END refused by the plugin; conductor took control, JUMP to the bridge and
REPEAT accepted, Rig follows its own jump; every plugin message valid against the 1.0 schema, never over Rig's bucket.

Latency there (node only, not the gate: the MD's REST POST → the fake Rig's `scenes.go`): p50 3 ms, p95 4 ms, max
9 to 11 ms over three runs, the last on the final code (18 / 18 again). At 60 ms spacing it was ~35 ms: the plugin's
own 10/s `rig.act` pacing, by design (Rig's limit).

Note: SetFlow's server listens on every interface, so during each run it was reachable on the LAN for about 20 s.

### The app: the gate (`tools/mac/check.sh --stage apple-mac,selftest --jobs 3`)

Two rows, after `plugins-integration` (RigSelfTestSetFlow.swift; a fake SetFlow server in Swift, our own code):

- **`plugins-setflow`** (required when `RIG_SETFLOW_DIR` is set, as check.sh does; "not run" and not required
  without it): the plugin copied from `plugins/setflow` (its manifest's port pointed at the fake server, minRig
  2.1.0 → the app's 2.0.0 in the copy only), approved, `host = setflow.local` (fake DNS → 127.0.0.1, loopback as
  LAN, as plugins-integration), `control = conductor`. SetFlow plays song A (a library song with a name of its own, not
  playing) a semitone above its key, with B next: the main page plays A, hears it +1, cues B; the status line starts
  "FULL CONTROL of SetFlow"; a dropped socket keeps Rig where it was (no scene event), the status says "still
  playing", and the plugin reconnects; a `next` press through `integ.invoke` reaches SetFlow as a NEXT command after
  `POST /api/session/control`. **Passes** (4 runs).
- **`plugins-setflow-gate`** (not required, so it shows as a `warn`): 15 section changes with the window on screen
  (the control), then the window ordered out (`document.hidden` true at both ends) and 40 changes, 200 ms apart,
  verse / chorus / bridge in turn → snapshots 1 / 2 / 3. Each is timed from the fake server's send (Swift, wall
  clock) to the main page controller's `scene` event for the right snapshot of the right song (`Date.now()`, same
  clock). A change that never reached its snapshot counts as slower than any. The page also records when each
  `scenes.go` reached it (a wrapper on `__rigShell.pluginAct`, put back after) and how long that act's task held the
  page (a MessageChannel post, as remote-host's lag governor reads it).

**The gate is not met.** Measured on the mini (M4, macOS 27, nothing else heavy running), 3 runs of the app built from
this tree (Debug, as check.sh builds it):

| Run | Hidden p50 | Hidden p95 | Of those that arrived: p95 / max | Never arrived | Visible p50 / p95 (15) |
|---|---|---|---|---|---|
| 1 | 6.4 ms | never | 109.8 / 191.3 ms | 4 of 40 | 6.2 / 11.6 ms |
| 2 | 6.6 ms | never | 118.5 / 145.1 ms | 5 of 40 | 47.4 ms / never (5 of 15) |
| 3 | 6.5 ms | never | 127.0 / 178.1 ms | 5 of 40 | 6.4 / 11.0 ms |
| 4 (check.sh) | 6.3 ms | never | 173.0 / 309.1 ms | 5 of 40 | 6.1 / 12.2 ms |

Runs 1 to 3 launched the app check.sh had built from this tree (`--src`) with the same environment; run 4 is
`tools/mac/check.sh --rev lane-pl8 --stage apple-mac,selftest --jobs 3` on 320075ea: apple-mac PASS, selftest PASS
(80 checks, every required one passed, 85.1 s; not required and not passed: `window-timers`, as before this lane, and
`plugins-setflow-gate`). Run 4's 309 ms is a change whose first act was refused and whose retry, 300 ms later, landed
before the next change.

What the numbers say (measured), and what I think causes it (a guess, marked):

- **Most changes are fast**: p50 6.5 ms hidden, about 3 ms of it before the act reaches the main page and at most 4 ms
  from there to the `scene` event (`inPage`, every run). The plugin's side is quick: in a debug run (a scratch copy
  of the plugin logging each status's arrival) every SetFlow status reached the plugin on time, 200 ms apart, and its
  `scenes.go` went at once.
- **The slow and missing ones are the main page's.** In each hidden span, 6 to 14 of the acts' tasks held the page 45
  to 185 ms after the scene listeners had finished in 3 ms (`pageActs`: the MessageChannel post waited that long),
  and acts reached the page up to 190 ms after SetFlow sent them (`toAct`). remote-host's lag governor (round 4
  S4-2: a reading over 50 ms refuses a trusted device's next act for 250 ms, answered `rate-limited`) then refused
  4 to 8 acts a run; the plugin retries after 300 ms, by which time the next change (200 ms apart here) has replaced
  it. So "never" here means "refused, then superseded"; with real songs (sections seconds apart) the retry would land,
  about 300 to 450 ms late.
- **Guess:** WebKit throttles the hidden main page's WebContent process even with `inactiveSchedulingPolicy = .none`
  (the self-test's existing `window-timers` row warns the same way on this macOS: a 100 ms timer ticks 6 times in
  2.1 s while hidden). Run 2's visible misses came in its first second, 1.5 s after the song switch (the row waits
  that long): another guess, the switch's own work (the song's samples, the cued song warming) still running.
- **Not the plugin to fix.** The plugin can't make the main page run sooner, and retrying a lag refusal sooner would
  be refused again (the reading stays fresh 250 ms) and count toward suspension (100 rate-limited in a minute). Host
  options, each for its own review: keep the main page's process unthrottled while plugins run (or while the window is
  merely ordered out), or let remote-host's governor tell a stale scheduling delay from real main-thread load. The
  gate row is not required so it doesn't fail every self-test until then; flip `required` when it passes.

The row takes about 15.5 s; the plugin rows now take about 48 s of their 75 s budget (33 s before). The whole
self-test passed in 84 to 85 s each run.

## Host changes (each for its own review)

None in the host's behaviour (Swift or JS); PL7's net policy is untouched. Test and tooling changes only:

1. `native/apple/Sources/Shared/RigSelfTestSetFlow.swift` (new): the `plugins-setflow` and `plugins-setflow-gate`
   self-test rows and a fake SetFlow server (NWListener on 127.0.0.1, our code). It uses the self-test's
   `selfTestNet` hooks exactly as `plugins-integration` does (loopback as LAN, a fake DNS for `setflow.local`), and
   ends them with the row. During the gate it wraps the page's `__rigShell.pluginAct` (timing only; put back after)
   and saves three snapshots on the song it uses (put back after, with its key).
2. `RigSelfTestPlugins.swift`: runs the row after `plugins-integration` (one call, one property, the header line).
3. `tools/mac/check.sh`: exports `plugins/setflow` and passes `RIG_SETFLOW_DIR` to the self-test. Without the env
   the row is "not run" and not required.
4. `plugins/package.json`: `{"type": "module"}` so node runs the plugin's ES modules in tests; never part of a
   plugin package.

## Gaps found (not widened)

- **`scenes.go` can't reach a song's own levels.** `goScene(null)` means "the song's own levels", but the host's
  arg check (`checkArgs` 'int?') turns `null` into `undefined`, and `goScene(undefined)` answers false. So
  `sectionMap: 0` ("own levels for this section") can't work; the plugin reports it as "Rig can't do that yet" and
  sends nothing. A host fix (pass `null` through for `int?`) is a one-line change for its own review.
- **minRig 2.1.0 vs app 2.0.x.** The app reports 2.0.0 and refuses minRig 2.1.0 (`api-version`). The self-test row
  patches minRig in its temp copy only; the manifest stays 2.1.0.
- **The port is fixed.** The net grant names port 5280; a SetFlow on another port can't be reached (a manifest can't
  take its port from a setting).
- **The Local Network prompt** (PL7's gap) was not seen: every run here is loopback.

## Unverified (said plainly)

- **A real LAN and a real SetFlow host on another machine.** Interop ran SetFlow on this Mac, the plugin on the fake
  host with Node's WebSocket; the app row used our fake SetFlow. Real SetFlow was never driven through the app's
  broker.
- **Audible behaviour.** The fade, the swell and the snapshot glides were checked as actions reaching the controller,
  not listened to (the self-test has no audio device).
- **Dead connections.** The plugin relies on the broker and TCP to notice a dead SetFlow; a host that vanishes
  without a FIN is noticed only when the OS gives up. SetFlow sends no heartbeat the plugin could watch.
- **SetFlow's later versions.** The protocol is a prototype's; anything after 741b972 is untested.
- **Clicker approval UI.** Approved through SetFlow's REST API in the harness, not by a person in its Control View.
- **The gate on GitHub's VM.** Measured on the mini only.
- **In the app, only part of the follower ran.** The app row covers the song, key, cue, sections, a drop and a
  conductor press. Vamp, the end fade, the setlist's next song and the clicker path ran against real SetFlow with the
  fake Rig (interop) and in the node tests, not in the app.
- **Why the hidden page is slow** is a guess (WebKit throttling the hidden page's process); what is measured is
  where the time goes (see "The gate").
- **The self-test's "visible" window** is the self-test's transparent window, ordered in; not a window a person sees.
- **Two new waits are judged, not tuned:** 2 s for Rig's song topic to show a switch, 1.5 s for its snapshot topic to
  catch up with the plugin's own `scenes.go`. The app's delays seen here were under 0.4 s.
- **Mutation checks** were by hand; no script is kept.

## Spec questions for PL1

- **`action.invoke` args.** A press has no args, so "jump to a section" needs one export per section type. Could an
  export carry fixed args in the manifest (`{name, label, args}`)?
- **`scenes.go(null)`** (above): should api.md say `null` = the song's own levels for integrations?
- **Pacing guidance.** An integration that mirrors a fast external source must pace itself under §12 (10/s, heavy
  2/s). Should the SDK offer a paced `rig.act` helper, or the spec say how to coalesce?
- **A port from a setting** (`$setting:port`), for devices whose port the user chooses.
- **`net.ws.closed` data**: Rig sends `{sock, code, reason}` (PL7's question); the plugin shows the code.
- **Snapshot numbers in settings** are 1-based (as Perform shows them) and `scenes.go` 0-based; should the spec fix
  one convention for user-facing numbers?
- **Library writes** (`library.import`, above) for setlist import.
- **Official plugin location** (above): the proposal's plugins repo vs this lane's `plugins/` in the app repo.

For the host (not the spec), from the gate:

- **A hidden main page is slow to run plugin acts.** With the window ordered out, the main page's tasks wait up to
  ~190 ms at times, and remote-host's lag governor then refuses a trusted plugin's next act for 250 ms. Should
  plugins (or D49's trusted devices) keep the main page's WebContent process unthrottled while the window is merely
  ordered out? Should the governor tell a scheduling delay from main-thread load? Until then the gate can't be met
  from the plugin side.
