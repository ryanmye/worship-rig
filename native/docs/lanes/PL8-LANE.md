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
- **Correction (review S7).** An earlier version of this file said a sooner retry "would count toward suspension".
  That was wrong: page refusals (the lag governor, SERIAL, the device budget) come back through
  `RigPluginSession.actResult`, which does not call `limitedHit` (RigPluginPolicy.swift). Only Swift's own `rig.act`
  bucket refusals and broker refusals count toward the 100-a-minute suspension. And part of the slow tail was the
  plugin's: a refused `scenes.go` set a 300 ms wait that the *next*, newer change also waited out. Both are fixed
  (260 ms; a newer intent goes at once); the numbers after the fix are below. Host
  options, each for its own review: keep the main page's process unthrottled while plugins run (or while the window is
  merely ordered out), or let remote-host's governor tell a stale scheduling delay from real main-thread load. The
  gate row is not required so it doesn't fail every self-test until then; flip `required` when it passes.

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
| off mid-span, at runtime | first 20: 102 / 176 ms; last 20: 0 / 1 ms | n/a | 5, all in the first 20 | 7.1 ms |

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
- **Guess, not read in WebKit's source:** suppression lets App Nap coalesce the WebContent process's run-loop timers,
  which WebKit's event loop runs on. IPC arrives on a Mach port and is not coalesced.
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

## Host changes (each for its own review)

None in the host's behaviour (Swift or JS); PL7's net policy is untouched. Test and tooling changes only:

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
- **Why the hidden page is slow** is a guess (WebKit throttling the hidden page's process); what is measured is
  where the time goes (see "The gate").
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

- **A hidden main page is slow to run plugin acts.** With the window ordered out, the main page's tasks wait up to
  ~190 ms at times, and remote-host's lag governor then refuses a trusted plugin's next act for 250 ms. Should
  plugins (or D49's trusted devices) keep the main page's WebContent process unthrottled while the window is merely
  ordered out? Should the governor tell a scheduling delay from main-thread load? Until then the gate can't be met
  from the plugin side.
