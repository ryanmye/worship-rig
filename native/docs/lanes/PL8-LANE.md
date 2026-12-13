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
  While following songs, a SetFlow song with no Rig song (or two) moves nothing at all: no key, no snapshot, since
  those belong to a song Rig doesn't play (review S1). With `followSong` off, key and sections apply to what Rig
  plays.
- **Key** (the rule, review round 2, R2-2, as the coordinator ruled; it replaces round 1's relative-major rule):
  - **The song's first key**: when Rig's song and SetFlow's key are both major or both minor, Rig's song is
    transposed to SetFlow's key, the shorter way (-5..+6), once the song is current. When the modes differ, nothing
    is sent and the status line warns, for example `Key: SetFlow says E, Rig's song is Em; not transposed`. That
    holds whether the tonic is the same (E against Em) or not (F#m against A). Which data set spells the mode right
    can't be told: Rig's minor flag is easy to leave unset, and SetFlow may write a minor key without its "m".
    Round 1 read a minor key as its relative major, which was right for F#m against A but moved E against Em by a
    minor third.
  - **Every later change** in the session is a step between SetFlow's own keys (F to G is +2), applied to what Rig
    plays. So a key the keys player set by hand moves by the same step.
  - **Steps are never lost** (round 3, R3-1). The plugin keeps `keyApplied`: SetFlow's key as of the last transpose
    Rig answered `true` (or the key Rig was counted as at, after a mode warning). Each key intent names only
    SetFlow's newest key, and the step is worked out from `keyApplied` when it is sent. So a step refused
    (`rate-limited`, `busy`) or answered `false`, or one in flight when a newer change came, is folded into the next
    one. A transpose that timed out is counted as done, as it almost always runs late on the stalled page (S8;
    retrying would transpose twice). If it never ran, Rig is a step off, so a timeout puts `Key: Rig didn't answer a
    transpose; check the key` on the status line for the rest of the song (round 4, R4-1).
  - **SetFlow changing mode mid-song** (Em relabelled G, or E to Em) is treated as a first-key mismatch: nothing is
    sent, Rig counts as at SetFlow's new key, and the status warns; later same-mode changes are steps again (round
    4, R4-2). Round 3 compared it with Rig's own key, which moved a relabel by a third: the same guess R2-2 removed.
  - **The mode warning** stays on the status line for the rest of the song (a step doesn't clear it; N-R3-3, and since
    R4-2 the plugin no longer re-compares with Rig's key mid-song, so it can't tell when the modes agree).
  - The drone follows through Rig's own behaviour. Following the key writes Rig's `hearIn`, as Rig's own transpose
    does, so the song opens in that key next time (the setting's label says so; review N6).
- **Section → snapshot**: the section's type (or its label without a trailing number) through `sectionMap`; 1-based in
  the setting, `scenes.go(n - 1)`. A section that arrives while the song still loads waits for Rig's snapshot topic to
  name the song (scenes.go would answer false). Unmapped sections change nothing.
- **Vamp**: `hold` sends nothing; `swell` sends `swell(true)` on the vamp and `swell(false)` when the band moves on,
  the song ends, a new session starts, or a status comes without a session. The lane is declarative (review S2):
  every status sets the swell SetFlow wants, and the lane sends whatever differs from Rig's last answer. So a vamp
  that ends while `swell(true)` is refused, waiting or in flight leaves no swell on. A swell Rig refused for good (a
  `failed` swell(false)) is tried again at SetFlow's next status (round 2, R2-4).
- **End**: `fadeOutAll(endFade)` when an *active* song ends (not END from Ready), never PANIC; the swell is let go.
  The fade belongs to its session's end (review S3): it is dropped when a new session starts, it is not sent if
  SetFlow is no longer ended in that session (PREVIOUS after END), and it is never sent again after a `timeout`.
- **A new session** is a new session id, or the same id naming another song (SetFlow's song id when both statuses
  have one, the title when neither has; one-sided missing data counts as the same song, round 4, R4-3; round 3,
  R3-2: a SetFlow that restarted may count its ids from the start again, a guess). Everything that
  waits for the old song is cleared, its key step included (N-R3-1).
- **A status without a session** (review S4, N13; round 2, R2-1): the session is remembered. What still waits for it
  (a song switch waiting for its retry, a key waiting for the switch, a section waiting for the load) is held, not
  sent during the gap, and goes on if the same session comes back; a new session replaces it. Round 1 dropped it,
  which could leave Rig on the wrong song with the status saying OK. The fade is dropped and the swell lets go. A
  returning session is not new: the keys player's own song, key and snapshot stay. The gap is treated like a
  reconnect: no swell or fade for a transition seen across it. A song switch held through the gap is dropped if the
  keys player picked another song meanwhile (N-R3-2).
- **Next song**: the service's next item is cued (`cueSong`); when SetFlow moves on, the follower selects it.
- **Never fights the keys player**: each lane acts only when SetFlow changes; a song or snapshot picked by hand stays.
- **Disconnect** (`keepPlayingOnDisconnect`): nothing is sent to Rig; the status says "SetFlow lost (…); still
  playing. Retrying in N s"; backoff 1, 2, 5, 10 s; `system.wake` retries at once. After a reconnect, the first
  status is taken as the current state: no swell, fade or snapshot is fired for what happened while away.
- **Pacing**: one intent per lane (scene, fade, swell, song, key, cue), newest wins; a token bucket of 10/s for all
  acts and 4 burst / 2 per s for selectSong and cueSong (Rig's heavy bucket). `rate-limited` and `busy` answers retry
  after 260 ms, just past the 250 ms remote-host's lag governor trusts a bad reading; a newer intent in the lane goes
  at once, without the old one's wait (review S7). `timeout` (Rig's 10 s, while the act may still run on a stalled
  page) is retried only for the absolute acts (scene, swell, cue); a transpose, a song switch or a fade is dropped and
  the status says "no answer from Worship Rig; not sent again" (review S8). A burst of 30 section changes ends on the
  last one.
- **Sections** are fetched one session at a time, always for the session SetFlow plays now (review S6): when the MD
  skips songs, the sessions passed over are never fetched, and a content answer is used for whichever session is
  current. At most 4 HTTP requests wait (more are refused `busy`). Sections that can't be read show on the status
  line (review N7).

### The controller

- Exports: next, previous, repeat, vamp, end, jump.verse, jump.chorus, jump.bridge (`action.invoke` has no args, so
  a jump target has to be its own export).
- `control: off` (default): every press is refused (`failed`), nothing reaches SetFlow.
- `clicker`: asks once to be an approved input (`POST /api/inputs/request`, label "Worship Rig (keys)"); until the MD
  approves, presses are refused and the status says "Clicker: waiting for the MD"; then NEXT / PREVIOUS only, as
  inputs (SetFlow's MD stays the conductor). Other exports answer "needs the full conductor setting".
- `conductor`: opt-in; the status line starts "FULL CONTROL of SetFlow · " the whole time it is on (SetFlow has no
  auth), or "FULL CONTROL (the MD has it) · " while SetFlow's conductor is someone else. Control is taken only on a
  press (`POST /api/session/control`), then every command with the newest revision (presses go one at a time, at most
  4 waiting, 4 s for an ack). Taking control from someone else also shows a toast in Rig ("Worship Rig took control
  of SetFlow", `ui.notify`, which integrations may use with `"notify": true`; review S9). JUMP picks the next visit
  of that section type, else the first section of the type.
- **Changing the mode** (review S5): a press runs only in the mode it was made in. Turning control off drops every
  press still waiting; a control POST still waiting its turn in the HTTP queue is cancelled when its turn comes
  (round 2, R2-3); and a press whose control POST is answered after that sends nothing. **Off doesn't hand
  control back.** SetFlow's protocol, as read at 741b972, has no release: only `POST /api/session/control` naming the
  new conductor, and the plugin can't know who that should be (the MD's Control View id is not something it should
  guess). The MD takes control back in SetFlow's Control View. This is from memory of the protocol read; the clone
  was deleted, so it was not re-checked.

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

### Node tests (`node --test test/unit/plugins/setflow-*.test.mjs`): 79 pass, 0 fail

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
- `setflow-review.test.mjs` (48): the skeptic review's findings (native/docs/reviews/pl8-skeptic.md, four rounds),
  one or more tests each; R1 to R7, Q1 to Q4, T1 to T4 and U1 to U3 are the reviewer's repros, ported. See "The review's
  fixes" below.
- `setflow-units.test.mjs` (6): keys and titles; the protocol reader; the granted port; the manifest against the
  app's 1.0 schema and the host's lists (actions ⊂ PLUGIN_GRANTABLE, no panic, topics ⊂ plugin-topics); the package
  (exact file list, api.md path rule, SDK hash and equal to the plugins repo's copy when it sits beside, SPDX headers,
  lines ≤ 120 in the .js and, since review N2, in manifest.json and plugins/package.json, the LICENSES.md row).

Each fix has a test that fails without it (checked by hand on a scratch copy: restore the old line, the named test
fails, the rest pass):

| Fix | Test |
|---|---|
| a fade on END from Ready | "the setlist moves on" (review N1: this table named the wrong test) |
| a reconnect started a swell or a fade (the `away` flag) | "a reconnect into a vamp or an ended song …" |
| a library change re-applied the key over a manual transpose | "never fights the keys player …" |
| the conductor used the old session after NEXT past the end (`newestState`) | "a refused command … more than 4" |
| `answered('fade')` cleared `swellOn`, so the swell lane never let go | "the end lets a swell go … (interop)" |
| `state.song` still old after `selectSong` answered: the transpose dropped (app row) | "Rig's state comes after …" |
| a wake already set (a 2 s settle) held back a sooner one (a 300 ms retry) | "a retry is not held back …" |
| a late `state.snapshot` made the second verse "already playing" (app row) | "a late snapshot topic …" |

### The review's fixes (native/docs/reviews/pl8-skeptic.md: fix first)

The first 20 tests were run on eb2b72e4, before any fix: 19 failed, each for the reason named, and N8 passed. Four
were added during the fixing (N7, N13, "S3: END, then PREVIOUS", "S5: a clicker press") and were checked by mutation
only. Then each fix was reverted on its own with a script on the fixed tree (one mutation at a time, the whole
`setflow-*.test.mjs` run), and the named test failed:

- **S1** a song Rig lacks (or has twice) moved Rig's current song. Fix: no key or scene intent while following an
  unmatched song (`targetKnown`). Test: "S1 (R1) …", "S1 (R1b) …".
- (found by R1b) a song link set in Settings waited for Rig's next event. Fix: `setSettings` pumps. Test:
  "S1 (R1b) …".
- **S2** swell(true) refused or in flight when the vamp ended. Fix: the lane is declarative (`swellWant` against
  `swellOn`). Test: "S2 (R2) …", "S2: … in flight …".
- **S2** a status with no state never let the swell go. Fix: `!s` sets the swell off. Test: "S2: a status with no state
  …".
- **S3** a waiting fade landed on the next song. Fix: cleared on a new session; plan checks its session is still ended.
  Test: "S3 (R3) …", "S3: END, then PREVIOUS …".
- **S3** a fade was sent again after `timeout`. Fix: `RETRY_TIMEOUT` is scene, swell, cue only. Test: "S3: a fade that
  timed out …".
- **S4** null state, then the same session, re-applied over the player. Fix: the session is held across the gap. Test:
  "S4 (R4) …".
- **S5** presses waiting when control went off still ran. Fix: the mode is checked when a press runs and before a
  command is sent. Test: "S5 (R5) …", "S5: a clicker press …".
- **S6** the current song's sections waited behind skipped sessions' fetches. Fix: one fetch at a time for the current
  session; a content answer is used for the current session; 4 requests wait at most. Test: "S6 (R6) …"
  (3177 ms → under 1500).
- **S7** a refused `scenes.go` held back the next, newer change. Fix: the retry wait belongs to its intent. Test: "S7
  (R7) …" (102 ms → under 50).
- **S7** retry after 300 ms. Fix: 260 ms. Test: "S7: … retried after about 260 ms".
- **S8** transposeBy / selectSong retried after `timeout`. Fix: dropped, the status says "no answer from Worship Rig;
  not sent again". Test: "S8: …".
- **S9** taking control was silent. Fix: `ui.notify` (`"notify": true` in the manifest). Test: "S9: …".
- **S9** the label didn't say who conducts. Fix: "FULL CONTROL (the MD has it)". Test: "S9: …", "full conductor: takes
  control …".
- **S10** keys compared by tonic only. Fix (round 1): `keyStep`, a minor key as its relative major. Replaced in
  round 2 by R2-2 (below), with its tests.
- **N5** a stale socket's close set `away`. Fix: only the current socket's close counts. Test: "N5: …".
- **N7** sections that couldn't be read were silent. Fix: the status line says so. Test: "N7: …".
- **N9** any song-topic event ended the wait after a transpose. Fix (round 1): only one that shows another key.
  Round 2's steps (R2-2) don't read Rig's key after the first, so the wait is gone. Test: "N9 (round 2 …)".
- **N10** clearing the host left the socket open. Fix: connect() on any change of the URL, none included. Test: "N10:
  …".
- **N13** old intents survived a status without a session. Fix (round 1): dropped, which caused R2-1; round 2
  holds them instead (not sent during the gap). Test: "N13: …".
- **N2** JSON lines over 120. Fix: shortened; the package test checks them. Test: "the plugin package …" (units).

Round 2 (native/docs/reviews/pl8-skeptic.md, "Round 2"; Q1 to Q4 are the reviewer's repros, ported). Each test
below failed on ce498528 for the reason named, except where it says otherwise, and fails again with its fix reverted:

- **R2-1** a state-less status dropped a song switch waiting for its retry (Rig stayed on the old song, status OK).
  Fix: hold what waits (plan: 'wait' with no session); a new session replaces it. Test: "R2-1 (Q1) …"; "R2-1: what
  waits is held …" (passed on ce498528 too, as dropping also sends nothing; it guards the hold).
- **R2-2** the relative-major rule moved E against Em by a minor third. Fix: the rule above. Tests: "R2-2 (Q3) …",
  "R2-2: another tonic and another mode …", "R2-2: with the modes agreeing …".
- **R2-3** Off didn't stop a control POST still waiting in the HTTP queue. Fix: `link.http`'s `guard`, run when the
  request's turn comes. Test: "R2-3 (Q2) …".
- **R2-4** a `failed` swell(false) was never tried again. Fix: every status re-arms the swell lane while what SetFlow
  wants differs from what Rig has. Test: "R2-4 (Q4) …".

Six parts of those fixes survived the first mutation run (no test failed with them reverted), so each got a test of
its own, which fails with it reverted: a new session drops a song switch or a cue still waiting for its retry (R2-1);
steps that wait add up; a key change while the first key waits replaces it; SetFlow's own mode changing mid-song
warns (R2-2); a swell refused during a vamp is tried again (R2-4).

Round 3 (native/docs/reviews/pl8-skeptic.md, "Round 3"; T1 to T4 are the reviewer's repros, ported). R3-1 uses the
first approach the coordinator named (`keyApplied`, advanced only on Rig's `true`), not the fold-in alternative.
Each test below failed on 24199106 for the reason named, except where it says otherwise, and fails again with its
fix reverted:

- **R3-1** a refused step in flight was lost when a newer key change had replaced it (Rig stayed a step behind for
  the song, status green). Tests: "R3-1 (T1) …", "R3-1 (T2) …", "R3-1: a step Rig answers false for …", "R3-1: a
  step that timed out counts as done …" (passed on 24199106, where steps were already counted at send; it guards the
  timeout rule).
- **R3-2** the same session id naming another song wasn't new. Tests: "R3-2 (T3) …", "R3-2: with no song id …".
- **N-R3-1** a key step from the old session could run in the new one. Test: "N-R3-1: …".
- **N-R3-2** a song switch held through a gap overrode a song the player picked meanwhile. Test: "N-R3-2: …".
- **N-R3-3** the mode warning went at the first step. Test: "N-R3-3: …".
- T4 ("R2-2 (T4) …") passed on 24199106: it guards round 2's rule. Round 2's "SetFlow's own mode changing mid-song"
  test now expects the comparison with Rig's own key.

Round 4 (native/docs/reviews/pl8-skeptic.md, "Round 4": OK to merge; the three minors fixed here; U1 to U3 are the
reviewer's repros, ported). Each test failed on 4d310769 for the reason named and fails again with its fix reverted:

- **R4-1** a timed-out transpose that was replaced, or followed by a success, left no warning. Test: "R4-1 (U3) …".
- **R4-2** a mid-song mode relabel (Em to G, Rig's song reading E) sent +3 with a green status. Test: "R4-2 (U1) …".
  Two older tests now expect the round-4 rule: "R2-2: SetFlow's own mode changing mid-song …" and "N-R3-3: …".
- **R4-3** one status without a song id counted as a new song and re-selected over the player. Test: "R4-3 (U2) …".

Not changed, with the reason:

- **N8** is not a bug: `normalize('NFKD')` already splits U+0130 into I and U+0307 before the marks are stripped, so
  "İsa" and "isa" match. The test stays as a guard.
- **S11**: the fake SetFlow's messages and reason codes are rewritten in our own words ("fake: …", `fake-…`); no
  test
  matched on them except one on /ended/, which still holds.
- **N3, N4** (the self-test row): `prepare` saves A's `hearIn` and `transposeOctave` and `restore` sets them back
  exactly; `restore` runs from `fail()` too (it does nothing before `prepare`), and an early failure reports the gate
  row as "not run". Checked by the app run, not by a node test.
- **N6**: the follow-key setting's label says Rig keeps the key. **N11** (a "last heard" line), **N12** (a LICENSE
  pointer for the SDK copy): not done; the review calls both optional.
- The S2 fix first also re-planned the swell inside `answered()`. The mutation run showed nothing needed it, and it
  could repeat `swell(true)` for as long as Rig answered false, so it was taken out.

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
  `POST /api/session/control`. **Passes** (4 runs before the review; in the review round 7 of 8 app runs, the
  other failed on a race in the row itself, fixed in afe3cd49: see below).
- **`plugins-setflow-gate`** (required since the host fix, 8ccfacb9; before it, a `warn`): 15 section changes with the
  window ordered in (meant as the control; it reads hidden too, see the host fix), then the window ordered out
  (`document.hidden` true at both ends) and 40 changes, 200 ms apart, verse / chorus / bridge in turn → snapshots 1 / 2
  / 3. Each is timed from the fake server's send (Swift, wall clock) to the main page controller's `scene` event for the
  right snapshot of the right song (`Date.now()`, same clock). A change that never reached its snapshot counts as slower
  than any. The page also records when each `scenes.go` reached it (a wrapper on `__rigShell.pluginAct`, put back after)
  and how long that act's task held the page (a MessageChannel post, as remote-host's lag governor reads it).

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
- **Was a guess, since found (phase 2b, "Host fix: as built"):** WebKit's page-visibility process suppression
  holds every task the hidden page queues for 100 to 200 ms, even with `inactiveSchedulingPolicy = .none`. Turning
  it off removes the misses. (The self-test's `window-timers` row is a separate switch, DOM timer throttling, and
  stays on.) Run 2's visible misses came in its first second, 1.5 s after the song switch (the row waits that long).
  Phase 2b found why: on the mini the screen is locked, so the "visible" span is hidden too.
- **Correction (review S7).** An earlier version of this file said a sooner retry "would count toward suspension".
  That was wrong: page refusals (the lag governor, SERIAL, the device budget) come back through
  `RigPluginSession.actResult`, which does not call `limitedHit` (RigPluginPolicy.swift). Only Swift's own `rig.act`
  bucket refusals and broker refusals count toward the 100-a-minute suspension. And part of the slow tail was the
  plugin's: a refused `scenes.go` set a 300 ms wait that the *next*, newer change also waited out. Both are fixed
  (260 ms; a newer intent goes at once); the numbers after the fix are below. Host
  options, each for its own review: keep the main page's process unthrottled while plugins run (or while the window is
  merely ordered out), or let remote-host's governor tell a stale scheduling delay from real main-thread load. The
  gate row was not required until then; it is required since the host fix passed it in three check.sh runs
  (8ccfacb9, "Host fix: as built").

The row takes about 15.5 s; the plugin rows now take about 48 s of their 75 s budget (33 s before). The whole
self-test passed in 84 to 85 s each run.

#### After the review's fixes (re-measured 2026-12-03)

The same row, the same method. Five runs of the fixed plugin, two of them `tools/mac/check.sh --rev lane-pl8 --stage
apple-mac,selftest --jobs 3` (on 59ca8b1 and afe3cd49; both PASS: 80 checks, every required one passed, 85.0 and
84.6 s; plugin rows 47.3 s of 75, the SetFlow row 15.3 s), three launching the app check.sh had built. To tell the
plugin from the day, the pre-review plugin (eb2b72e4) and a variant ran on the same 59ca8b1 app in between. "Refused"
is acts that reached the page and made no scene event; "long holds" is acts whose task held the page over 50 ms.

| Plugin | Hidden p50 | Hidden p95 | Missed | Arrived p95 | Visible p50 / p95 (missed) | Refused | Long holds |
|---|---|---|---|---|---|---|---|
| fixed, check.sh 59ca8b1 | 7.0 ms | never | 19 of 40 | 7.0 ms | 7.2 ms / never (4) | 19 | 21 |
| fixed, run | 6.4 ms | never | 14 of 40 | 7.3 ms | 6.6 ms / never (6) | 17 | 21 |
| fixed, run (row failed, see below) | 6.2 ms | never | 7 of 40 | 7.0 ms | 6.2 / 11.7 ms (0) | 8 | 9 |
| fixed, check.sh afe3cd49 | 6.4 ms | never | 10 of 40 | 7.3 ms | 6.3 / 279.8 ms (0) | 10 | 11 |
| fixed, run on afe3cd49 | 6.7 ms | never | 15 of 40 | 7.1 ms | 6.2 ms / never (3) | 17 | 23 |
| pre-review, run | 106.2 ms | never | 15 of 40 | 116.5 ms | 12.6 ms / never (5) | 15 | 22 |
| pre-review, run | 6.3 ms | never | 10 of 40 | 153.6 ms | 33.4 ms / never (5) | 12 | 20 |
| fixed, lane-wide 260 ms wait | 64.7 ms | never | 14 of 40 | 144.6 ms | 6.2 / 12.3 ms (0) | 12 | 17 |
| fixed, lane-wide 260 ms wait | 6.4 ms | never | 7 of 40 | 66.8 ms | 6.5 / 10.8 ms (0) | 6 | 7 |
| fixed, lane-wide 260 ms wait | 6.3 ms | never | 4 of 40 | 71.6 ms | 6.2 / 11.9 ms (0) | 5 | 5 |

**The gate is still not met.** What S7 changed, measured:

- **The slow tail of the changes that arrive is gone**: arrived p95 7.0 to 7.3 ms in all five fixed runs, against
  117 and 154 ms for the pre-review plugin the same day (110 to 173 ms in the four runs before the review). That tail
  was the plugin's: a newer change waiting out an older one's retry.
- **Misses did not go down.** Today the page was noisier than on the earlier runs: the pre-review plugin missed 15
  and 10 of 40 (4 or 5 before). Misses follow the long holds in every variant, 0.5 to 1.0 misses per long hold a run.
  The fixed plugin's 65 misses over 85 long holds (0.76) against the pre-review plugin's 25 over 42 (0.60) may mean
  that a newer change sent at once, inside the governor's 250 ms, is refused a little more often. A lane-wide 260 ms
  wait (25 over 29, 0.86) did no better. Five, two and three runs can't separate these; the guess is that the
  plugin's send policy moves misses little either way, and the page's long holds decide them.
- So the plugin keeps "a newer change goes at once": it removes a measured 100+ ms tail and costs no measurable
  misses. The rest is the host's, as above (correction included).

#### Round 2: one experiment (2026-12-03, the c4374c36 build)

The reviewer suggested two plugin-side levers. Each ran once on the same build as a baseline, as the coordinator
asked (one experiment, no more):

| Run | Hidden p50 | Missed | Arrived p95 | Visible p50 / p95 (missed) | Refused | Long holds |
|---|---|---|---|---|---|---|
| baseline: check.sh c4374c36 | 6.5 ms | 7 of 40 | 7.5 ms | 7.3 ms / never (4) | 10 | 11 |
| `cueNext: false` (no cue warm-up) | 1.9 ms | 14 of 40 | 2.4 ms | 1.4 / 3.6 ms (0) | 13 | 19 |
| a 250 ms hold for a newer change after a refusal | 6.1 ms | 9 of 40 | 51.9 ms | 1.9 ms / never (4) | 12 | 18 |

Neither does clearly better. `cueNext: false` had no visible misses and lower medians. But earlier fixed runs also
had 0 visible misses in 3 of 8, the hold run's visible p50 was just as low with the cue on, and its hidden misses
doubled. The hold missed about as many as the baseline and brought back a 50 ms arrived tail. So the defaults stay
(cue the next song; a newer change goes at once). The gate needs the host fix (hidden-page scheduling, or a lag
governor that tells a scheduling delay from load). In every run so far, misses follow the page's long holds. The
`cueNext: false` run failed `plugins-setflow`'s "B cued" check, as it had to; its gate ran normally.

The run marked "row failed" failed `plugins-setflow` at the drop step ("Rig moved"): the gate's last change had been
refused, its 260 ms retry landed while the drop step watched, and that read as the drop moving Rig. The plugin was
right (SetFlow's section was that snapshot); the row read its "before" too early. afe3cd49 makes the drop step wait
up to 2 s for the gate's last snapshot; both runs on afe3cd49 passed. The 279.8 ms visible p95 in the afe3cd49
check.sh run is one visible change that arrived late with none missed; not looked into further.

## Host fix design (phase 2a, for the midway review; not built)

Kept as written for the review. Where it differs, "Host fix: as built" below is what was built: the plugin hold (only
live runners), the security text (acts arrive by IPC; fail closed), T1 judged by waits, T2's order, and the tests
the review added.

The gate's two host options ("The gate" above): (a) keep the main page's process unthrottled, (b) let remote-host's
governor tell a stale scheduling delay from load. Before choosing, three scratch builds of ddc8117f (the rebased
lane) measured where the hidden page's time goes. They are diagnostics only, never committed: the gate row also posts
a `window.postMessage` to self and a `setTimeout(0)` beside its MessageChannel post. It also sends an idle probe 100
ms after each change: Swift's `evaluateJavaScript` stamps its send, the page posts the three tasks. The mini, one run
each, 2026-12-06:

| Build | Idle task wait, hidden, p50 / p95 (MC, postMessage, timeout 0) | Script late, p95 | Missed | Arrived p95 |
|---|---|---|---|---|
| as today | 103 / 180, 98 / 176, 101 / 176 ms (32 of 55 over 50) | 0.4 ms | 14 of 40 | 11.3 ms |
| suppression off at launch | 0 / 1 ms, all three | 0.4 ms | 0 of 40 (p95 7.0 ms) | 7.0 ms |
| off mid-span (change 20) | fail ×3 | 9, 7, 9 | halves: 29-54 / 196-201, then 0 / 1 ms ×3 | misses all before |

What this shows (measured):

- **The hidden page's main thread is idle, not loaded.** Script that Swift sends runs at once (p95 0.4 ms). Every
  queued task waits for the next slot about 100 to 200 ms away, whatever posted it (MessageChannel, postMessage, a
  timer), even with no act in flight. So the governor's 45 to 185 ms readings are not load. They are not
  MessageChannel's own route either: the whole event loop is throttled.
- **The switch is WebKit's page-visibility process suppression**: WKPreferences SPI
  `_pageVisibilityBasedProcessSuppressionEnabled`, true by default; `inactiveSchedulingPolicy = .none` does not cover
  it. With it off, the waits are 0 to 1 ms and nothing is missed. In the second build `plugins-setflow-gate` passed:
  hidden p50 6.0 ms, p95 7.0 ms, 0 of 40 missed; "visible" p95 13.6 ms, 0 of 15 missed. Turning it off on a live page
  works at once (third build). Turning it back on reads back true; its effect then was not measured.
- **Hidden-page DOM timer throttling is a separate switch, and it stays on**: `window-timers` read 7 of 20 ticks
  with suppression off, as before.
- **Guess, not read in WebKit's source** (phase 2a; replaced in "Host fix: as built", "What WebKit's source
  shows"): suppression lets App Nap coalesce the WebContent process's run-loop timers, which WebKit's event loop runs
  on. IPC arrives on a Mach port and is not coalesced.
- **check.sh's "visible" span is hidden too.** The self-test's window has alpha 0, and `shownAtStart` reads hidden
  in all three runs. The gate row's visible column is therefore not a control; 2b relabels it.

**Recommendation: (a), held only while the remote is on or a plugin runs.**

- RigPower gets a `.plugins` reason and a `page` hold. The hold is on while `.remote` or `.plugins` is held, on macOS
  only.
- On hold, RigHost calls `_setPageVisibilityBasedProcessSuppressionEnabled:` false on the main web view's
  preferences; on release, true. It uses the respond-check pattern of RigPluginRunner's switches.
- RigPlugins takes `.plugins` while `runners` is not empty. RigBus already takes `.remote`.
- Not touched: the menu-bar mini page (`.throttle`, by design), the plugin runner views, remote-host.js, and
  app/js/engine.
- Why not (b): from inside the page, a stale delay and real load look the same, because all three task sources wait
  the same time. The only signal that separates them is IPC timing. Using it as a load gauge relies on how WebKit
  orders IPC against queued tasks (unverified). If IPC is served between queued tasks, a backlog of many short tasks
  would read as idle, and that backlog is exactly the flood the governor exists for. (b) would also leave the hidden
  page's multi-task work (a song switch's awaits, timers) in 100 to 200 ms steps; it would remove only the refusals.

Security (the governor guards the main thread against a flooding trusted device):

- **The governor does not change**: same probe, thresholds (25 / 50 ms), 250 ms freshness, tiers and PANIC rule.
- **The fix makes round 4 S4-2's premise true again on this macOS**: a hidden page's posted task waits only for real
  work. Today every hidden reading is about 100 ms, so the governor refuses on noise and real load is lost in it.
- **Real load still delays the probe**: an unsuppressed event loop runs tasks in order and doesn't skip one running
  or queued ahead of the probe. T2 checks this with the window hidden.
- **No new reach**: the hidden page runs remote and plugin work at a visible window's pace, which the remote and
  plugin reviews already accepted.
- **Every other limit is unchanged**: the ms budgets per device and per tier, the native buckets, and the plugin rates
  (10/s, heavy 2/s, suspension after 100 refusals a minute).
- **The SPI is private WebKit API**, as RigPluginRunner's switches already are, but it is not a security control
  here. If a WebKit lacks it, Rig logs it and the self-test row says so. Behaviour then stays as today: the governor
  over-refuses, which is the safe direction.

Battery and CPU (not measured yet; 2b measures it):

- **Off the hold, nothing changes.** The hold is on only while the remote is on or a plugin runs.
- **While held and hidden**, the WebContent process is not App-Napped: work that exists runs on time instead of
  batched. Nothing renders while hidden, and the DOM timers stay throttled. The upper bound is a visible window's
  cost, which is already what a service with the window shown costs.
- **2b measures it**: the main WebContent process's CPU time and idle wakeups (`top -stats pid,cpu,idlew`) over
  60 s, hidden and idle, held against released, and during the gate's traffic. MAC_CHECK 42 asks for Activity
  Monitor's Energy Impact on a laptop.

Tests (2b):

- **T1**: a new required self-test row, `page-hidden-tasks` (macOS).
  - Setup: the remote on, the window ordered out, then closed with the web view in no window, as menu-bar mode does.
  - Each state: 20 idle probes (Swift's script posts a MessageChannel task), p95 at most 10 ms, and the SPI reads
    false.
  - Then the remote off with no plugin running: the SPI reads true again.
  - It fails today (p50 about 100 ms).
- **T2** (same row, the negative control): hidden and held, a posted page task busy for 80 ms, then a trusted act
  through plugin-actions within 250 ms: `rate-limited`. After 300 ms idle the act is `ok`. It passes today too: it
  guards that the fix doesn't blind the governor.
- **T3**: `plugins-setflow-gate` becomes required only if three check.sh runs pass p95 at most 50 ms. Otherwise it
  stays not required and the lane file says so.
- **T4**: swift-unit.sh compiles RigPower's pure part. The `page` hold is on while `.remote` or `.plugins` is held,
  off when neither is. Extra releases are ignored. `display` and `menubar` don't hold it.
- **Mutations**, one at a time:
  - no SPI call: T1 and T3 fail;
  - RigPlugins never takes `.plugins`: T3 fails (the gate runs with the remote off);
  - never released: T1's last check fails;
  - remote-host's `lagging()` always false: T2 fails.

Files:

- RigPower.swift, RigHost.swift, RigPlugins.swift;
- RigSelfTest.swift (T1, T2) and RigSelfTestSetFlow.swift (`required`, the visible label);
- tools/plugins/swift-unit.sh and native/apple/tests/plugins (T4);
- CONTRACT_CHANGES.md, MAC_CHECK.md 42, this file.

For the review:

- **Scope.** Remote or plugins (recommended); always (1.x's `backgroundThrottling: false`; simpler, costs more); or
  plugins only. "Plugins only" leaves trusted phones in menu-bar mode as today. That is probably the same cause (the
  same governor, the same hidden page) but is unmeasured for phones.
- **Unmeasured cases**: the screen lock, and a real window closed by menu-bar mode on Ryan's Mac (MAC_CHECK 42).

## Host fix: as built (phase 2b, after the midway review)

Ryan: "just fix it". Design (a), scoped to the remote or a running plugin, with every change the midway review asked
for (native/docs/reviews/pl8-hostfix-midway.md, M1 to M8). CONTRACT_CHANGES "PL8: the D39 gate's host fix" has the
interfaces.

### What was built

- **RigPower** gets a `plugins` reason and a derived `page` hold: on while `remote` or `plugins` is held, macOS only
  (compiled out of the iPad build, where the `plugins` reason is counted and does nothing). It changes on edges only
  and tells a subscriber the state the moment it subscribes, so a remote restored at launch (RigBus, before the page
  loads) turns the suppression off from the first load (T6).
- **RigHost** sets `_setPageVisibilityBasedProcessSuppressionEnabled:` on the main web view's preferences to the
  opposite of the hold. A WebKit without the selector is left as it is: the governor then over-refuses, as before
  the fix (the safe side), and the self-test's governor, flood and gate rows FAIL (phase 2c, S5). Phase 2c: it sets
  the preferences object it made the web view with (S9) and logs every call, at launch and on each edge, with
  whether the switch was set (S8). The SPI's readback is never trusted as evidence (M5): every test
  judges by measured waits.
- **RigPlugins** holds `plugins` only while a runner is `starting`, `running` or `restarting` (M2), recomputed from a
  `didSet` on `RigPluginRunner.state`, taken once (an idempotent bool, as RigBus.setPowerHeld) and let go 3 s after
  the last live runner stops (re-checked then, so a crash restart doesn't flap the hold). Stopped, disabled, failed
  and suspended runners stay listed and hold nothing. An enabled integration auto-starts, so with one enabled the
  hold is on all session (review M2's scope note).
- **remote-host.js fails closed** (M3): a probe still out past the tier's threshold counts as lag. Before, a probe
  starved by acts arriving by IPC read as "no reading" once 250 ms passed, which let a burst through on a stale
  reading. Its node test fails without the change. Four existing tests had passed only because of the fail-open:
  they passed no `o.probe`, so the host used the real MessageChannel, which node answers only on a later macrotask,
  never between the tests' awaits (corrected in phase 2c, skeptic S7: this said "fake probe"). Their setup now
  answers the probe at once, as an idle page does.
- **Not touched**: the menu-bar mini page (still throttled by design), the plugin runner views, DOM timer throttling
  (`window-timers` still warns), app/js/engine.

### Security, corrected (M3)

- Acts arrive by IPC (`evaluateJavaScript` / `callAsyncJavaScript`) and run ahead of a probe the page already queued
  (the reviewer measured 40 queued IPC calls all running before one posted task). So **a burst that has already
  arrived runs on the reading taken before it**. What bounds it is the ms budgets: per device 100 ms a second (burst
  200), the trusted pool 200 ms a second (burst 400), control 50, charts 50 (burst 100), plus SERIAL and the plugin
  rates (10 a second, heavy 2). The governor's job is the next acts after a reading shows load, and it now also
  refuses while its probe is starved (fail closed).
- **A trusted flooder does get more through while hidden than before the fix, by design**: today's refusals were
  noise that broke D49 (trusted works under the screen lock). It gets what the visible window's page already
  allowed; T5 measures that hidden (below).
- Not frozen: remote-host.js changed (the fail-closed rule and a read-only `lag()`); its thresholds, budgets, tiers
  and the PANIC rule did not.

### What WebKit's source shows (read, not tested; M1)

Read by the midway reviewer in WebKit's main branch, not this macOS's WebKit (line numbers from that checkout); I
did not read it again myself:

- With the SPI off, the page takes a near-suspended process assertion and never drops it (WebProcessProxy.cpp
  1133-1143); App Nap is turned on for the WebContent run loop (WebProcessCocoa.mm 602). So this SPI is WebKit's
  own opt-out of App Nap for the page: the fix removes the cause rather than masking it.
- The page's "suppression off" is a pool-wide `processSuppressionDisabledForPageCount` token (WebPageProxy.cpp
  4161-4162), which the pool also applies to every Network process (WebProcessPoolCocoa.mm
  `updateProcessSuppressionState`). So **while held, the Network process isn't suppressed either**. Effect on other
  WebContent processes (plugin runners, the mini page): per process in the source; not measured.
- The phase-2a guess ("App Nap coalesces the run-loop timers; IPC on a Mach port is not coalesced") matches what was
  measured (Swift's script runs at once, queued tasks wait) but its mechanism was not read line by line.

What the ProcessSuspension log showed (measured, today-1 and midback-1 below): nothing at the moments the SPI was turned
off or on, beyond the per-call lines that follow (within 250 ms either side). Each Swift `evaluateJavaScript` /
`callAsyncJavaScript` starts a foreground activity ("WebPageProxy::runJavaScript"), so three of the app's WebKit
processes flip between a background and a foreground assertion around every call (1,500 to 1,950 changes each in a run).
That would explain why script from Swift runs at once on a suppressed page (my reading of the log, not proven). The log
never showed the main page's process being suspended; the suppression itself is not in this category.

### The diagnostics, 3 runs each (M1)

Scratch builds of the fixed tree with the hold disabled and env switches (never committed;
`tier2/rigbuild/pl8/diag3-src`), launched as check.sh's selftest does, the mini, 2026-12-06. The gate row ran with
the hidden span's idle probe (Swift's script posts a MessageChannel task 100 ms after each change) and an onset series
(a probe every 50 ms for 3 s from the hide).

| Variant | Gate | Missed (of 40) | Hidden idle wait p50 / p95 | Note |
|---|---|---|---|---|
| as today (suppression on) | fail ×3 | 16, 15, 22 | 20 / 186, 20 / 161, 13 / 186 ms | |
| off at launch | **PASS ×3** | 0, 0, 0 | 0 / 1 ms ×3 | gate p95 6.8, 7.8, 6.8 ms |
| off mid-span (change 20) | fail ×3 | 9, 7, 9 | halves: 29-54 / 196-201, then 0 / 1 ms ×3 | misses all before |
| off at change 13, on at 26 | fail ×3 | 4, 7, 5 | thirds: 24-66 / 160-190, 0 / 1, 0 / 1 ms ×3 | misses all before |

- **The switch is the cause**, in 12 of 12 runs: misses only while it was on; none in the 9 spans where it was off.
- **Turning it back on while hidden had no effect within the ~2.8 s left in the span** (3 of 3). WebKit then only stops
  opting out of App Nap (the source reading above); when the OS naps the process again is up to it. This is why T9 below
  measures the release over a longer window.
- **Onset can't be measured on this mini**: the screen is locked (`CGSSessionScreenIsLocked` 1; the session is on the
  console with Screen Sharing attached), so the page reads hidden from launch, the "visible" span included (pre-hide
  idle p50 26 to 140 ms in the 9 runs with it on). In those 9 runs the first wait ≥ 50 ms came 0 to 257 ms after
  the hide: it was already napped. The reviewer's minimal page (not Rig) saw no onset in its first 26 s.
- **The screen lock (M8)** is therefore what every run here measured: under the lock, without the hold, the gate
  fails; with it, it passes. A person's screen lock on a laptop is MAC_CHECK 42's job.

### A closed-window song switch, the pedal's way (M7)

The same scratch build, 3 runs: a song switch sent as a pedal's is (a script from Swift that returns at once; the
switch's own awaits and timers run after it), timed in the page until `switchPromise()` settles. Four switches each:
the window closed with the suppression on, then off. Before the "on" switches the row waited until two idle probes
in a row waited ≥ 50 ms, so the page was napped (it was, after 10.6, 12.8 and 10.7 s).

| | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| closed, suppression on (napped) | 14, 21, 19, 17 ms | 19, 18, 17, 19 ms | 17, 28, 19, 16 ms |
| closed, suppression off | 15, 16, 15, 15 ms | 16, 18, 21, 19 ms | 14, 18, 18, 18 ms |

**No 100 to 200 ms steps**: a switch the Mac itself starts takes 14 to 28 ms either way, so menu-bar mode needs no
hold of its own and `menubar` stays out of it (T4). Why, a guess: the script from Swift takes a foreground activity
while it runs, and the switch's few later steps follow within it or just after. An earlier version of this diag
awaited the switch inside the script (14 to 27 ms on, 14 to 24 ms off), but its "on" page was not shown to be
napped, so it is not counted.

The same probes measured how long WebKit takes to nap the page again once the suppression is back on (the release):
the first wait ≥ 50 ms came 5.0, 5.0 and 9.5 s after it (probes 0.5 s apart). Hence T9's window below.

### Tests

Self-test rows (RigSelfTestPageTasks.swift, macOS, after the plugin rows, in a 75 s budget of their own) and unit
tests. Each was seen to fail first: T1 against the tree before the fix (ordered out p95 145 ms, closed 160 ms), T2's
first version on its own timing (below), the others by their mutation (next section), except T7 (it can't fail;
below).

- **T1**, `page-hidden-tasks` (required with the SPI there): remote on: 20 idle probes ordered out, 20 closed (the web
  view in no window, as menu-bar mode), p95 ≤ 10 ms; judged by the waits, the SPI's readback only reported
- **T9**, same row: then the remote off: a probe 0.5 s apart waits ≥ 50 ms within 25 s (the release takes effect)
- **T2**, `page-hidden-governor` (required): hidden and held, three shapes, a trusted plugin act each: (1) an 80 ms page
  task, act 1, then act 2 in the same turn as a > 50 ms reading seen through `__rigShell.pluginLag` → rate-limited, 0.4
  s later ok; (2) a heavy act by IPC, the next act → rate-limited (the probe is starved: fail closed), later ok; (3) 60
  ms tasks back to back for 2 s, an act every 150 ms: all after the first rate-limited (≥ 5), after it ok (phase 2c
  judged from the third act, PL8B again from the second, with the reading made stale before the load: "Phase 2c"
  and "PL8B" below)
- **T5**, `page-hidden-flood` (required): a trusted plugin floods heavy acts (20 ms each, 20 a second, 6 s), hidden and
  held, then with the window on screen: main-thread share ≤ 16 % (the device budget plus burst) and hidden ≤ on screen +
  10 %, the Mac's own input (script from Swift) and a page task p95 ≤ 50 ms
- **T7**, `page-hidden-reload` (required): closed and held, the main WebContent killed: after RigHost's reload, idle
  probes p95 ≤ 10 ms. **It can't tell the fix from no fix**: a freshly started WebContent process is not napped for
  its first 20 s or more here (the no-SPI mutation passes it too), so it shows only that the page comes back and
  works while held. Proving the hold survives a reload would need a wait past the first nap (the reviewer's page: none
  in its first 26 s, some by 61 s), longer than the row's budget.
- `page-hidden-reload-release` was a reported row (after T7, the remote off: is the reloaded process napped within
  15 s?). It never passed, with the fix or without it (a new process isn't napped that soon), and cost 15 s of every
  run; phase 2c dropped it (skeptic S7). Known: nothing checks that a reloaded page naps again once let go, or that
  the hold reaches it after its first 20 s; MAC_CHECK 42's reload step covers the second by hand (S4).
- **T8**, `page-hold-plugins` (required): after the plugin rows (12 runners kept: stopped and suspended): `plugins` 0
  and the hold off within 3 + 2 s, ≤ 30 hold changes since launch, the remote 0
- **T3**, `plugins-setflow-gate`: the D39 gate, p95 ≤ 50 ms hidden (required only after three passing check.sh runs)
- **T4, T6**, swift-unit (power.swift): the hold's rule (remote or plugins; display and menubar don't; counted; extra
  releases ignored; edges only); a hold taken before RigHost subscribes is applied on subscribe (a remote restored at
  launch)
- **M3**, node (remote-host.test.mjs): a probe starved past the threshold reads as lag, control at 25 ms, trusted at 50,
  past 250 ms too; PANIC passes; `lag()`
- **T10**, check.sh `apple-sim`: the iPad target compiles (RigPower is shared; the hold is macOS only)

T2's first version (one shape, an act 250 ms after the busy task) passed or failed on timing, as the review said
(M4): remote-host's own tick could probe just before, so act 1 asked for no new reading. The row now waits until
the governor's reading is over 100 ms old before the busy task, and acts in the same turn as the reading it saw.

### Mutations (one at a time, each built and self-tested by check.sh `--src` from a copy; scratch, not committed)

The tree unmutated passed every row first (below). Then:

| Mutation | Caught by |
|---|---|
| RigHost never calls the SPI | T1 (ordered out p95 158, closed 197 ms), T5 (page task p95 183), the gate (14 missed) |
| RigPlugins never takes `plugins` | the gate (18 missed: the remote is off then); page rows pass (the remote holds) |
| `plugins` never let go | T8 (`plugins` 1, the hold on after 5 s), T9 (no wait ≥ 50 ms in 25 s) |
| the hold reads `!runners.isEmpty` (review M2) | T8 (the same), T9 (the same) |
| remote-host `lagging()` always false | T2, all three shapes (the acts ok; 0 of 10 refused under load) |
| the fail-closed rule removed (M3) | the node test; T2 shape 2 (the act after a heavy IPC act ok) |
| RigPower doesn't tell a new subscriber the state (T6) | swift-unit: 3 failures in power.swift |
| the ms budgets off (`spend` charges 0) | T5 (main-thread share 32.4 %, 109 of 117 acts ran) |

Not caught by any row: T7 (the reload) passes with no SPI call at all, as "Tests" says.

### Not verified (said plainly)

- **macOS 14.5** (the deployment target): not checked that WebKit there has the selector (no 14.x SDK or Mac here).
  Without it RigHost changes nothing (and logs that it couldn't at launch and on each edge): the behaviour before the
  fix, and the self-test's governor, flood and gate rows FAIL loudly (the accepted fail-safe, S5), while
  `page-hidden-tasks` and `page-hidden-reload` become warnings.
- **A person's screen lock, a visible window, a laptop on battery**: the mini's screen was locked through every run
  (a Screen Sharing session), so the self-test's "on screen" flood was compared only when its alpha-1 window read
  visible (some runs) and nothing ran unlocked. MAC_CHECK 42.
- **Other WebContent processes** (plugin runners, the menu-bar mini page): the source says the SPI is per page and
  its token pool-wide for the Network process only; their napping was not measured.
- **The hold surviving a WebContent reload**: T7 can't show it (above). A reloaded process was never napped within
  15 to 20 s of letting go, with the fix or without it; past that, not measured.
- **WebKit's mechanism**: read in its main branch by the reviewer, not this macOS's WebKit; the ProcessSuspension
  log doesn't show the suppression itself.
- **A Mac App Store build** would have to drop or replace the SPI (D37: none is planned).

### The gate and the rows, measured (check.sh, the mini, screen locked)

Every run below passed every required row unless it says otherwise. "Re-nap" is T9: the first idle wait ≥ 50 ms
after the remote went off.

| Run | Gate p50 / p95 / max (missed) | T1 ordered out / closed p95 | T9 re-nap | T5 hidden share, page task p95 |
|---|---|---|---|---|
| `--rev` 21cba7c6 #1 | 6.4 / 7.1 / 7.3 ms (0) | 0 / 1 ms | 6.0 s | 12.5 %, 20 ms |
| `--rev` 21cba7c6 #2 | 2.1 / 4.5 / 8.3 ms (0) | 1 / 1 ms | 6.4 s | 12.3 %, 20 ms |
| `--rev` 21cba7c6 #3 | 1.8 / 2.8 / 4.5 ms (0) | 1 / 1 ms | 5.9 s | 12.2 %, 20 ms |
| `--rev` d2664c85 #1 | 2.1 / 11.4 / 46.9 ms (0) | 0 / 1 ms | 6.4 s | 12.2 %, 20 ms |
| `--rev` d2664c85 #2 | 6.4 / 7.0 / 7.4 ms (0) | 1 / 1 ms | 6.0 s | 12.5 %, 21 ms |
| `--rev` d2664c85 #3 | 2.5 / 7.2 / 8.6 ms (0) | 1 / 1 ms | 6.4 s | 12.2 %, 20 ms |

- **The gate passes in all six** (before the fix: 4 to 22 of 40 missed in every run). 21cba7c6 #2 failed one
  required row: `page-hidden-governor`'s IPC shape passed its second act, because the first act had asked for no new
  reading (remote-host's own tick had just probed). d2664c85 fixed the shape (it makes the reading stale first,
  checks a probe went out, and tries up to 3 times); the fail-closed mutation still fails it. The three runs of
  d2664c85 are the three passing runs that made the gate required (8ccfacb9).
- **T2** refused in every run: the act after an 80 ms reading, the act after a heavy act by IPC, and 10 of 10 acts
  during the 2 s load; every act 0.4 s later ran.
- **T5**: 40 to 42 of 116 to 117 heavy acts ran hidden (the device budget refused the rest), a 12.2 to 12.5 %
  main-thread share against 16 % allowed; the Mac's own input (script from Swift) p95 at most 0.6 ms. The window "on
  screen" read visible in one run (share 12.6 % hidden 11.6 %, a run of the uncommitted tree); in the others it read
  hidden (the screen lock) and the row said it didn't compare.
- **T8**: the hold went off 2.98 to 3.08 s after the plugin rows (the 3 s debounce), after 10 changes since launch;
  12 runners stayed listed (9 stopped, 3 suspended).
- **T7**: the page back about 3.1 s after the kill, probes p95 ≤ 1 ms; and the reloaded process was never napped
  within 15 s of letting go (`page-hidden-reload-release`, 6 of 6, since dropped), as "Tests" explains.
- The self-test took 138 to 139 s (was 85 s before the page rows), inside the 240 s watchdog.

### CPU and wakeups, 10 minutes each (M6; the mini, screen locked, the window closed, no phones)

A scratch build (the fixed tree plus a power step at the end of the self-test), `ps` CPU time at each edge and
`top -stats pid,cpu,idlew,time` every 30 s for the app, the main page's WebContent process and the Network process
the app started (that one is the one the pool-wide token reaches).

| 10 min each | WebContent CPU, wakeups | Network CPU, wakeups | the app CPU, wakeups |
|---|---|---|---|
| A: remote on, the hold (SPI off) | 2.34 s, 4.0 a second | 0.00 s, 14 in all | 28.0 s, 426 a second |
| A: remote on, SPI back on (as before the fix) | 2.38 s, 2.5 a second | 0.00 s, 1 in all | 27.1 s, 465 a second |
| B: remote on, the hold | 2.48 s, 8 in all | 0.00 s, 0 | 45.6 s, 4.7 a second |
| B: remote off | 1.78 s, 1.4 a second | 0.00 s, 1 | 36.4 s, 562 a second |

- **A is the fix alone** (the remote on throughout; only the SPI changes): the main page's WebContent process used
  the same CPU (0.35 % against 0.40 % of a core) and woke from idle 1.5 more times a second; the Network process
  14 times in 10 minutes against once. That is the measured cost of the hold on this mini, idle and hidden.
- **B changes the remote too** (its own keep-awake assertion), so it doesn't isolate the fix; it is reported because
  it ran. Its WebContent wakeups went *up* once the remote was off, the opposite of A: something besides the SPI
  moves them (a guess: the remote's own system assertion changes how idle the CPU gets; not looked into).
- **The app's own numbers vary run to run** (5 to 562 idle wakeups a second in the four halves, unrelated to the
  hold in A). They are the self-test app's, which keeps its own activity and a null audio output running; a guess
  as to which part, not looked into. They say nothing about the fix.
- One run of each, held first and released second, on a locked desktop Mac on mains power. A laptop on battery
  (Energy Impact) is MAC_CHECK 42.

### Phase 2c: the skeptic's fixes (native/docs/reviews/pl8-hostfix-skeptic.md, "merge after fixes")

- **S1, CI** (the coordinator's call, the E4 precedent): an unpushed lane can't get a macos-15 run, so on GitHub
  Actions the five page rows and `plugins-setflow-gate` are reported, not required. check.sh passes
  `RIG_SELFTEST_CI=1` only when `GITHUB_ACTIONS` is exactly `true`; `RigSelfTestCI.policy` (pure) relaxes exactly those
  six rows then, and selftest.json still records each result, with `"marker": "ci-reported"`. On a Mac they stay
  required. The workflow's result step turns a failed reported row into a `::warning`. Flip to required after the
  first green macos-15 run on v2-native (the coordinator: empty `RigSelfTestCI.ciReportedRows`). *Superseded:*
  `page-hold-plugins` left the list (PL8B, R2-3), and the flip waits until the rows pass on macos-15, not any green
  run (REDPL8 R2-6; BACKLOG "PL8's reported-only page rows failed on CI").
- **S2, a lost probe**: remote-host gives up on a probe still out after `LAG_GIVEUP_MS` (1 s): its time so far is
  the reading (that act still fails closed), a generation makes its late answer count for nothing, and the next tick
  or act sends a fresh probe. Refusals while a probe is out log one `console.warn` per host (PL8B, R2-2: now the
  give-up itself logs, once per host; routine refusals don't). Before, one probe that
  never came back refused every act but PANIC for good (the node test: 59 of 60 refused).
- **S5, no switch**: the docs now say what the code does. On a WebKit without the selector `page-hidden-tasks` and
  `page-hidden-reload` are warnings, but the governor, flood and gate rows FAIL: the accepted fail-safe (such a
  WebKit needs a new host fix before the gate can hold). Their "not run" path is required too now (it followed the
  switch).
- **S6**: the `plugins` hold's debounce is a pure `RigPluginPageHold` (RigPlugins carries out its steps), unit-tested
  in swift-unit (tests/plugins/page-hold.swift): a restart storm is one take and no release, `restarting` holds, a
  stop releases only when the delay is over, Stop then Run cancels the release.
- **S7**: `page-hidden-reload-release` dropped (above); budget numbers fixed (MAC_CHECK.md, RigSelfTest.swift); the
  "fake probe" wording corrected. The page rows now take 37 to 38 s on the mini (53 s with the dropped row).
- **S8, S9**: RigHost sets the switch on the preferences object it made the web view with, and NSLogs every call
  (launch and each edge, about 15 lines in a self-test run) with whether it was set.
- **S3, S4, S12**: MAC_CHECK 42 steps (two quick changes on a slow Mac; a reload, then hidden 2 minutes; the exact
  check.sh command and the 7 s opaque window). No code.
- **S10**: code left; CONTRACT_CHANGES says both hooks are read-only and ship in release builds.
- **S11**: DECISIONS.md D37 lists the WebKit SPIs the app uses.

Tests and mutations (each mutation applied alone, then put back; the app ones built and self-tested by check.sh
`--src` from a copy):

| Fix | Test | Mutation | Caught |
|---|---|---|---|
| S1 | swift-unit selftest-ci.swift | the policy relaxes off CI too | 6 failures ("relaxed off CI") |
| S1 | swift-unit selftest-ci.swift | the policy never relaxes | 6 failures ("still required on CI") |
| S1 | swift-unit selftest-ci.swift | `GITHUB_ACTIONS=true` alone counts as CI | 6 failures |
| S1 | mac-check check-sh.test.mjs | check.sh's flag always 1 | 1 failure |
| S1 | selftest-scripts.test.mjs | `check()` records the row's `required`, not the policy's | 1 failure |
| S2 | remote-host.test.mjs | the code before S2 | "59 of 60 refused" |
| S2 | remote-host.test.mjs | `giveUpLost` does nothing / no generation / a warning every time | 1 failure each |
| S6 | swift-unit page-hold.swift | `restarting` not live | 4 failures (the storm flaps) |
| S6 | swift-unit page-hold.swift | released at once (no debounce) / the release never cancelled | 6 / 1 failures |
| S6 | self-test `page-hold-plugins` | RigPlugins ignores the `release` step | T8 and T9 FAIL (`plugins` 1 after 5 s) |

No test fails without S5's not-run change (it needs a run with no window or no remote), S8 (checked by reading the
log: 15 `rig host: page hold` lines a run, the first at launch, each saying `set`) or S9 (the old way worked too).

Gate (the mini, `--rev f677528c`, check.sh `--stage apple-mac,selftest --jobs 3`): every required row passed,
85 checks in 124.5 s; the D39 gate p50 / p95 / max 6.7 / 7.7 / 13.2 ms (0 missed); T1 p95 1 / 1 ms; T9 re-nap 7.4 s;
T5 hidden share 11.9 %, on screen 12.6 % (the window read visible this time). The same tree as CI would run it
(`GITHUB_ACTIONS=true`, the uncommitted tree): the six rows carried `ci-reported` and were not required, and the run
passed with one of them failing (next paragraph). apple-sim compiled (T10). Unit suites: setflow 79, plugins 147,
native-shell 102, selftest 24, remote 225 (5 skipped), shared 328, mac-check 6, swift-unit 1636, shell unit PASS.

**T2 shape 3, the second act** (found in phase 2c; explained by the second round, fixed in PL8B): with S2 in, 2 runs
of 5 let shape 3's second act (about 210 ms after the first) through; without S2, 0 of 10. Phase 2c judged acts from
the third on and called it not explained. The mechanism (skeptic round 2, R2-1; it predates S2): an act arriving less
than `LAG_TICK_MS` (100 ms) after the last reading sends no probe (remote-host `noteRemote`). Shape 3 began right
after shape 2's last act, whose probe on the idle page left a reading of about 0 ms. When that reading was still
under 100 ms old at the load's first act, the first act sent no probe, so the second act sent the first probe taken
under load and was judged with that probe out 0 ms and the pre-load reading (about 0 ms): it ran. When the reading
was over 100 ms old, the first act probed and the second was refused. The age sat about 20 ms from the threshold, and
remote-host's own throttled tick could probe at any moment, hence the coin-flip; S2 changes nothing on this path.
PL8B makes the reading stale (over 120 ms old, `G.stale()`, as shapes 1 and 2) in the same script that starts the
load, and judges every act after the first again ("PL8B" below).

### PL8B: the second round's findings (native/docs/reviews/pl8-hostfix-skeptic.md "Round 2")

- **R2-1, shape 3**: `RigSelfTestPageTasks.loadScript` waits for a reading over 120 ms old with no probe out
  (`G.stale()`, up to 3 tries) and starts the load in the same script, so no task runs between the two and no tick
  can probe in between. The first act then always probes and the second always meets its probe, and the row judges
  every act after the first again (and fails if the reading couldn't be made stale; `pageHidden.governor.loadStale`).
  The acts are timed from the load's start, after the wait. Acts 3 and later can still meet a reading up to about
  240 ms old, 10 ms inside LAG_FRESH_MS (PL8B round 1, R1-1 below).
- **R2-2**: remote-host's `console.warn` is in `giveUpLost()` (a probe given up after `LAG_GIVEUP_MS`), once per host;
  a refusal while a probe is out logs nothing (routine: T2 shape 2 does it in every run).
- **R2-3**: `page-hold-plugins` is required on CI too (out of `RigSelfTestCI.ciReportedRows`). It checks the hold's
  end state and edge count, not WebKit timing. On macos-15 it passed in both attempts of run 47885093956 (reported
  then): the hold off after 123.3 and 3015.6 ms, 10 changes. BACKLOG has the row for the other five.
- **R2-4, R2-5, R2-6**: the restart storm test goes through `.stopped`; RigHost's S9 comment; MAC_CHECK 42's crash step.

**What the instrumented runs show.** A scratch build logged the governor's reading as each shape 3 act ran (check.sh
`--src`, the mini; scratch, not committed). With the fix (C0): act 1 saw a reading 240 ms old and probed; act 2 saw that
probe's answer, 60 ms, and was refused; every later act saw 60 ms readings 120 to 180 ms old (LAG_FRESH_MS is 250) and
was refused. In two other runs (C1, C2) an act met a tick's reading 60 ms old, so it posted no probe, and the next act
met that reading 240 ms old with no probe out: refused, 10 ms inside LAG_FRESH_MS (skeptic R1-1). Without the stale step
(C1, the code before), act 1's reading was 120 ms old in one run (it probed) and 60 ms old with remote-host's own probe
just out in the other: act 2 refused both times, so the coin landed on the passing side twice. With a fresh reading
forced and the load's first task posted (C2), act 1 saw a reading 59 ms old and sent no probe; act 2 ran on the pre-load
reading (0 ms, 239 ms old): the row failed, 2 of 2. Phase 2c's rule (from the third act) would have passed both C2 runs.

**Shape 3 on CI (UNVERIFIED until a macos-15 run).** In run 47885093956 shape 3 failed twice (reported): the first
two acts `rate-limited, ok` then 3 of 5 refused; `ok, rate-limited` then 4 of 6 refused. In both, acts from the third
on got through (the 3rd and 5th; the 3rd and 7th). The stale step only changes what the first act sees, so PL8B
should not change that result: the row should still fail there, and now act 2 counts too. A guess at why (UNVERIFIED):
on the mini each act comes 173 to 216 ms after the last (six runs), and the reading it meets is at most 240 ms old
(the five instrumented runs), just inside LAG_FRESH_MS (250 ms). On CI the acts were sent 190 to 363 ms apart, so
a reading could be over 250 ms old with no probe out, which the governor treats as no reading (the act runs and
probes). The gaps don't sort the CI acts cleanly (a 353 ms gap refused, a 230 ms one ran), and run 47885093956's
selftest.json has no per-act reading. Since R1-1 the row records one (`pageHidden.governor.loadReadings`, and the
detail names the reading each act that ran met), so the next macos-15 run will show it.

Tests and mutations (each alone, then put back; the C runs built and self-tested by check.sh `--src` from a copy):

| Fix | Test | Mutation | Without the mutation | With it |
|---|---|---|---|---|
| R2-1 | self-test `page-hidden-governor` | C0: none (instrumented) | ok | |
| R2-1 | self-test `page-hidden-governor` | C1: no stale step | ok | ok, 2 of 2 (not caught: the coin-flip) |
| R2-1 | self-test `page-hidden-governor` | C2: a fresh reading forced, the load posted | ok | NOT OK, 2 of 2 |
| R2-2 | remote-host.test.mjs | remote-host.js as at 708eddff | ok 66 | not ok 2 (M3, S2) |
| R2-3 | swift-unit selftest-ci.swift | `page-hold-plugins` back in the list | ok 1635 | 2 failed |
| R2-3 | selftest-scripts.test.mjs | the same | ok 25 | not ok 1 |
| R2-4 | swift-unit page-hold.swift | a live runner doesn't cancel a release | ok 1635 | 2 failed (storm; stop, run) |

R2-4's mutation fails the storm assertion now. The storm test before R2-4 passed with it (that file failed only in
"stop then run"). R2-5 and R2-6 are comment and docs only.

Gate (the mini, check.sh on the code of 01e5652, built as 8360194, a WIP commit with the same code): `--stage
apple-mac,selftest` then `--stage selftest`: every required row passed, 85 checks in 123.7 and 124.2 s; shape 3 10 of 10
refused after the first both times; the D39 gate p95 6.7 / 6.4 ms; T9's re-nap after 6.4 / 7.5 s. `GITHUB_ACTIONS=true`:
five rows `ci-reported`, `page-hold-plugins` required and ok. apple-sim compiled. swift-unit 1635, remote-full (WebKit)
51/51, remote (WebKit) 27/27, selftest-scripts 25, remote-host 66; `npm run test:unit` 2 failures, both exs ffmpeg tests
that fail the same way on origin/v2-native on this Mac (CONTRACT_CHANGES "PL8B").

### PL8B round 1 (native/docs/reviews/pl8b-skeptic.md, MERGE with nits)

R1-1: shape 3 records the governor's reading as each act arrives (`G.actLogged`, `pageHidden.governor.loadReadings`;
the row's detail names the reading met by each act after the first that ran), and the comment says acts 3 and later
can meet a reading up to about 240 ms old. R1-2: page-hold.swift checks that a cancel clears the pending release.
R1-3: a page step skipped for time reports its rows with `notRun`, relaxed on CI (the hold included), still required
on a Mac. R1-4: CI wording. R1-5: the give-up warning says "no answer". R1-6: the gate cites 01e5652. Each fix's
mutation and the gate (719ad35: selftest PASS twice, once as CI; swift-unit 1675; selftest-scripts 26; remote-host
66; remote-full WebKit 51/51) are in CONTRACT_CHANGES "PL8B".

## Host changes (each for its own review)

Phase 1 changed none of the host's behaviour (Swift or JS); PL7's net policy is untouched. Phase 2b's host fix is
its own section above ("Host fix: as built"; CONTRACT_CHANGES "PL8: the D39 gate's host fix"). Phase 1's test and
tooling changes:

1. `native/apple/Sources/Shared/RigSelfTestSetFlow.swift` (new): the `plugins-setflow` and `plugins-setflow-gate`
   self-test rows and a fake SetFlow server (NWListener on 127.0.0.1, our code). It uses the self-test's
   `selfTestNet` hooks exactly as `plugins-integration` does (loopback as LAN, a fake DNS for `setflow.local`), and
   ends them with the row. During the gate it wraps the page's `__rigShell.pluginAct` (timing only; put back after)
   and saves three snapshots on the song it uses (put back after, with its key: `hearIn` and `transposeOctave` as
   saved, on every path, early failures included; review N3).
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
- **Why the hidden page is slow** is now measured: the switch is WebKit's page-visibility process suppression. Off,
  the waits go away (12 diagnostic runs, "Host fix: as built"). How WebKit does it was read in WebKit's source by
  the midway reviewer, not tested on this macOS's WebKit.
- **The self-test's "visible" window** is the self-test's transparent window, ordered in; not a window a person sees.
- **Two new waits are judged, not tuned:** 2 s for Rig's song topic to show a switch, 1.5 s for its snapshot topic to
  catch up with the plugin's own `scenes.go`. The app's delays seen here were under 0.4 s.
- **Mutation checks**: the first round was by hand; the review round used a scratch script (not kept in the
  repo), one mutation at a time.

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

- **A hidden main page was slow to run plugin acts** (answered by phase 2b's host fix, "Host fix: as built"): with
  the window ordered out, the main page's tasks waited up to ~190 ms, and remote-host's lag governor then refused a
  trusted plugin's next act for 250 ms. The main page is now kept out of WebKit's process suppression while the
  remote is on or a plugin runs.
