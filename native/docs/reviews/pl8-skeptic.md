# PL8 skeptic review: the SetFlow plugin (lane-pl8, 615ebc1f, 320075ea, eb2b72e4)

Reviewer: a separate skeptic. This was a review only: I committed and edited nothing except this file. I read the
whole diff `aca96e0a..HEAD`, plus the host code it relies on: plugin-topics.js, plugin-actions.js, remote-host.js
(the lag governor and the serial and budget refusals), controller.js (goScene, swell, fadeOutAll, transposeBy), the
core's wheels.cpp swell and glide, RigPluginPolicy/Runner `rig.act` and `actResult`, and RigHost's WebView settings.
I did not clone or run SetFlow, and I did not run check.sh or the app.

The repros ran on a scratch copy (`git archive HEAD`) at
`/private/tmp/claude-501/s/382803371892/scratchpad/pl8-skeptic/base`. The repro file is
`test/unit/plugins/skeptic-repro.test.mjs` there. It uses the lane's own `world()` harness, and in some tests it
makes the fake Rig refuse one act. The baseline suite passes, 31 of 31.

**Verdict: fix first.** Three majors (S1 to S3) make Rig do the wrong audible thing on stage, and all three were
reproduced. The fixes are small. Most of the gate analysis holds, but one cause is plugin-side and one premise is
wrong (S7).

## Findings

### S1 (major): a SetFlow song that Rig doesn't have, or has twice, transposes and re-snapshots the song Rig is playing

- **File:line:** `plugins/setflow/lib/follower.js:177` (key intent), `:238` (scene intent), `:263-268`
  (`targetSong()` falls back to `this.rig.song.id`).
- **Scenario:** SetFlow loads a song that Rig doesn't have. That is common: the band plays a song the keys player
  hasn't set up. A title shared by two Rig songs does the same. The status line correctly says
  `"Build My Life": no Rig song` or `2 Rig songs are called that`, and no `selectSong` is sent. But `keyChanged()`
  and `sectionChanged()` still build intents whose `rigId` is `targetSong()`. With no match, that is whatever Rig
  plays now, usually the previous song still ringing out. So that unrelated song is transposed to the new song's
  key, and its snapshots follow the new song's sections. `transposeBy` writes `hearIn` into the library, so the
  wrong key persists after the service.
- **Reproduced:** yes, in repros R1 and R1b. With "Build My Life" in G missing from Rig, Rig on "Other Song" (D) gets
  `transposeBy(5)` and `scenes.go(0)`, and Other Song is left in G. With two "Way Maker"s in Rig, Other Song gets
  `transposeBy(3)` (D→F).
- **Fix:** when `followSong` is on and `matched.rigId` is null, make no key or scene intents. For example,
  `targetSong()` returns null, and the key and scene plans return `'done'` for a null `rigId` while following songs.
  Once `rematch()` finds the song, it already re-runs `keyChanged()` and `sectionChanged()`. Add R1 and R1b as
  tests.

### S2 (major): a vamp that ends while `swell(true)` is refused or in flight leaves the swell on

- **File:line:** `follower.js:158-159`, `:345-349` (retry), `:409` (`swellOn` set by the answer), and `:135-139`
  (the `!s` early return never lets a swell go).
- **Scenario:** the vamp starts and `swell(true)` is sent. The vamp ends before that act has succeeded, either
  because it was refused (`rate-limited`, `busy`, `timeout`) and is waiting out its 300 ms retry, or because it is
  still in flight. The lane measured both as common with the window hidden. The off intent is made only
  `if (this.swellOn && …)`, and `swellOn` is still false at that moment. So no off intent is queued. Then:
  - a refused swell's retry sends `swell(true)` after the vamp has ended, because the intent object is unchanged;
  - an in-flight swell's answer sets `swellOn = true`.

  Either way the pad swells up during the next section and stays up until a snapshot with a wheel value glides the
  wheel (core `glideWheel` ends a swell) or a new song loads. A status with `state: null` (SetFlow stops while
  vamping) also never lets the swell go, because of the early return at `:135`.
- **Reproduced:** yes, R2. The first `swell(true)` is refused and `NEXT` follows 40 ms later. The `swell` acts are
  `[[true]]` and the swell is still on 600 ms later.
- **Fix:** make the lane declarative. Compute `want = !!s && s.vamping && s.status !== 'ended' &&
  settings.vamp === 'swell'`, set by every status (including `!s`). The plan compares `want` with `swellOn`, and a
  swell answer re-pumps. At least: queue `{on: false}` whenever the swell lane holds or is sending `{on: true}`, not
  only when `swellOn` is set. Add R2 plus an in-flight variant (a slow fake act).

### S3 (major): a fade waiting for its retry lands on the next song

- **File:line:** `follower.js:161-164` (the fade intent has no session), `:345-349` (the retry), `:401-402`
  (`plan('fade')` always sends).
- **Scenario:** the MD presses END and `fadeOutAll(6)` is refused (`rate-limited` from the lag governor, which the
  gate saw 4 to 8 times a run). The MD presses NEXT within the 300 ms wait. The new song is selected first, then the
  retried fade lands and fades out the new song's pads and drone until the next note un-fades them.

  The `timeout` path is worse. Swift answers `timeout` after `actTimeout` (10 s) even though the act may still run
  on the page. The plugin then sends a second `fadeOutAll` about 10.3 s after END, well into the next song.
  `newSession` doesn't clear the fade lane: it clears only `scene`.
- **Reproduced:** yes, R3. Act order: `… selectSong, transposeBy, fadeOutAll`.
- **Fix:** stamp the fade intent with its `sessionId`. `plan('fade')` returns `'done'` unless SetFlow is still on
  that session with `status === 'ended'`. Clear `lanes.fade.intent` on `newSession`. Don't retry a fade after
  `timeout`.

### S4 (minor): a status without a state, then the same session, re-applies song, key and snapshot over the player

- **File:line:** `follower.js:135-140` (`!s` forgets the session), then `:140` (`newSession = !prev || …`).
- **Scenario:** the keys player has moved to another song (or snapshot) by hand. SetFlow sends a status whose state
  doesn't read: it is malformed, `state: null` for a moment, or perhaps part of SetFlow's `recovery` flow (a guess).
  The next good status has the same `sessionId`. The follower treats it as a new session and sends `selectSong`
  back to SetFlow's song, the key and the current section's snapshot. The lane says a broken shape reads as
  "nothing playing" and is harmless; here it overrides the player.
- **Reproduced:** yes, R4. A status of `{recovery: null}`, then the same status again: a second
  `selectSong r-way`, and Rig leaves the player's song.
- **Fix:** keep the last session id (and its key, occurrence and status) across a `null` state. A returning id is
  not new. Release the swell on `!s` (see S2).

### S5 (minor): presses already waiting still run after control is turned off, and can take control

- **File:line:** `plugins/setflow/lib/conductor.js:138` (`run` picks `conduct` for any mode that isn't clicker,
  `'off'` included) and `:180-209` (no mode check after the control POST or before the send).
- **Scenario:** in conductor mode, presses are in flight or queued (up to 4, each waiting up to 4 s for an ack, and
  the POST can wait behind the section fetches, see S6). The user sets control to Off. Those presses still
  `POST /api/session/control` and send their commands. Separately, turning control off doesn't hand control back:
  SetFlow keeps Rig's client id as conductor until the MD takes it back.
- **Reproduced:** yes, R5. Control is set to off while the first press's POST is held. A `NEXT` command is still
  sent, and SetFlow's controller becomes the plugin's id.
- **Fix:** in `run`, re-check the mode and refuse if it isn't the one the press started under. Re-check it after
  the POST resolves and before `link.send`. Optionally reject everything still queued on `settings.changed` to
  `off`.

### S6 (minor): after the MD skips songs, the current song's sections wait behind fetches for sessions that are gone

- **File:line:** `plugins/setflow/lib/plugin.js:61-85`. Currency is checked only after a whole try (`:80`), so the
  first request for every session ever seen is queued on `link.http`'s chain, 1.1 s apart. `sectionsFor` is never
  pruned.
- **Scenario:** the MD presses END and NEXT four times quickly (finding the right song, or skipping one). Each
  session queues a content GET. Each GET answers with the current session, which is thrown away (`:74`), and only
  the last one is used. The first sections of the new song get no snapshot for about 3 s, and a conductor press's
  control POST waits behind the queue too.

  The plugin also doesn't track the broker's 30 a minute `net.http` limit. A long skip can get the fetch refused,
  give up after 3 tries, and log "snapshots won't follow this song". A hostile server that sends a fresh `sessionId`
  in every status grows the queue and `sectionsFor` without bound.
- **Reproduced:** yes, R6. Five content GETs were made, and the 5th song's first verse reached Rig 3179 ms after
  SetFlow's change.
- **Fix:** check that the session is still current before each request, not after the try. Accept a content answer
  whose `sessionId` is the current session even if another session asked for it. Keep `sectionsFor` small (the last
  few ids).

### S7 (minor): the gate, part plugin-side, and the premise that faster retries are unsafe is wrong

- **File:line:** `follower.js:322` and `:347`. `waitUntil` is per lane and survives a new intent. Lane file, "The
  gate", says "retrying sooner … would count toward suspension".
- **Plugin-side contributor:** a refused `scenes.go` sets the scene lane's `waitUntil` 300 ms ahead. The next,
  newer section change arrives 200 ms later in the gate. It is a different act, but it still waits for the old
  retry time, so it lands about 100 ms late. So each refusal costs one superseded change ("never") and makes the
  next change about 100 ms late. That matches the measured "of those that arrived: p95 110-173 ms" better than page
  scheduling alone. **Reproduced:** R7, where the newer change (the bridge) reached Rig 102 ms after SetFlow sent
  it.
- **Wrong premise:** lag-governor refusals reach the plugin through `RigPluginSession.actResult`
  (`RigPluginPolicy.swift:1200-1207`), which does not call `limitedHit`. Only Swift's own `rig.act` bucket refusals
  (`:1130`) and broker refusals count toward the 100-a-minute suspension. So a faster retry of a page refusal is
  safe from suspension; the plugin's TokenBucket already keeps it under Swift's 10/s. A retry just past
  `LAG_FRESH_MS` (250 ms after the bad reading), or an immediate send of a *new* intent, is a plugin-side option
  that the lane dismissed for the wrong reason.
- **The rest of the analysis is supported by the code, but not proven.** RigHost.swift:163 sets the main page's
  `inactiveSchedulingPolicy = .none`. The `window-timers` row and RigMenuBar's "finding 9" show that hidden-page
  timer throttling stays anyway. remote-host.js:69-79 and 1134-1142 refuse a trusted device for 250 ms after a reading
  over 50 ms. A likely mechanism, which I could not test: the hidden page's aligned timers (meters, remote-host's
  patch and ctl timers, views) fire in bunches, and the probe's MessageChannel task waits behind a bunch. Note also
  that `noteRemote()` posts the probe *inside* an act's task, so a reading includes the tail of that act's own work.
  Run 2's visible misses (5 of 15) show bursts that aren't caused by being hidden.
- **Fix:** clear `waitUntil` when a new intent replaces a refused one (`l.intent !== intent` at send time). Retry
  `rate-limited` at about 260 ms. Correct the lane text. Re-measure before concluding that the gate is only the
  host's.

### S8 (minor): retrying after `timeout` can double-transpose or override the player

- **File:line:** `follower.js:345`.
- **Scenario:** Swift answers `timeout` after 10 s (`actTimeout`) while the act is still queued on a stalled main
  page; `callAsyncJavaScript` isn't cancelled. The plugin retries 300 ms later with a new act id, so remote-host's
  dedupe doesn't apply.
  - For `transposeBy`, the song topic is still stale on a stalled page, so the retry re-sends the same delta. When
    the page resumes, both run, and the key moves twice.
  - For `selectSong`, a retry 10 s later switches away from a song the player picked by hand in the meantime.
  - For `fadeOutAll`, see S3.
- **Reproduced:** no, reasoning only (it needs a main-page stall of more than 10 s).
- **Fix:** retry only refusals that mean "didn't run" (`rate-limited`, `busy`). On `timeout`, drop key, fade and
  song intents and re-plan from Rig's next state event; scene, swell and cue are absolute and safe to re-plan.

### S9 (minor): full control is visible only in Settings › Plugins, and a press quietly takes it back from the MD

- **File:line:** `conductor.js:62` (the label depends on the setting, not on SetFlow's `controllerId`) and `:180-188`
  (on every press where SetFlow's controller isn't Rig, control is taken again; only `log('info')` records it).
- **Scenario:** the "FULL CONTROL of SetFlow" prefix is the plugin's `ui.status`, shown in Settings › Plugins. On
  stage, the Perform view gives no sign of it. Suppose the MD takes control back in SetFlow's Control View. The
  keys player's next pedal press silently takes it again, and neither side gets a notice. D39 asks for "opt-in and
  visible". The opt-in is right: the default is off, and nothing is taken without a press.
- **Reproduced:** no, reasoning.
- **Fix:** `rig.ui.notify` ("Worship Rig took control of SetFlow") when control is taken (the 1 per 10 s budget is
  enough). Say in the label when SetFlow's controller is someone else ("FULL CONTROL (MD has it now)").

### S10 (minor): minor and major keys are compared by tonic only

- **File:line:** `follower.js:377-380` (`parseKey` returns `minor`, `keyDelta` ignores it) and `music.js:26`.
- **Scenario:** SetFlow writes the performance key as `Em`, but the Rig song is stored as `G` major (the relative
  major, as many worship charts are written). The plugin transposes the song by -3 semitones, G→E major, which is
  the wrong key.
- **Reproduced:** no, reasoning. How SetFlow spells minor keys is a guess.
- **Fix:** when the modes differ, compare against the relative key (pc ± 3), or send nothing and warn with
  "Can't tell SetFlow's Em from Rig's G".

### S11 (minor, rules): the fake SetFlow's human-readable strings look copied

- **File:line:** `test/unit/plugins/lib/setflow/fake-setflow.mjs:58`, `:68`, `:174-175` and `:207`:
  - `'No performance is running'`
  - `'The performance has ended'`
  - `'This device is not an approved input; ask the MD to allow it'`
  - `'A paired input can only send NEXT or PREVIOUS'`
  - `` `No API route ${method} ${path}` ``
  - the ack reasons `wrong-session`, `unauthorized`, `stale-revision`, `invalid-command`
- **Concern:** the field names are protocol and fine for interop. These sentences, though, read like SetFlow's own
  server text, and the lane says "None of its code, text … is in this repo". I couldn't compare them, because I was
  not to clone SetFlow.
- **Reproduced:** n/a.
- **Fix:** paraphrase the messages; the tests don't match on them. Keep only the machine `reason` codes the plugin
  needs, which are none: it shows `message` or `reason` verbatim. Have the author confirm.

## Nits

- **N1:** the lane's mutation table says "a fade on END from Ready" is caught by "the end fades out …". In fact
  "the setlist moves on" catches it. I reverted it in a scratch copy: only that test failed.
- **N2:** two JSON lines are over 120: `plugins/setflow/manifest.json:7` (243 characters, the description) and
  `plugins/package.json:4` (185). The package test checks only `.js` files.
- **N3:** the self-test's `restore` (RigSelfTestSetFlow.swift, `static let restore`) undoes the transpose with
  `transposeBy(-1)` only if A is current. If the plugin never transposed, A ends a semitone low. `fail()` after
  `prepare` (install, settings or start failing) skips `restore`, so A keeps the PL8 snapshots. No user data is at
  risk, because the self-test's data store is non-persistent. Better: save A's `hearIn` and `transposeOctave` in
  `prepare` and set them back, and run `restore` from `fail()` as well.
- **N4:** when `plugins-setflow` fails early through `fail()`, `plugins-setflow-gate` is not reported at all. It
  should be "not run".
- **N5:** `plugin.js:109-111` calls `follower.onDisconnect()` for every `net.ws.closed`, including one for a socket
  that isn't current. A stray close then makes the next status skip a genuine vamp or END (`away`). Call it only when
  `link.onWsClosed` accepted the event.
- **N6:** following the key writes `hearIn` into the library, as Rig's own transpose does. Next week the song opens
  in SetFlow's last key. Say so in the setting's help text.
- **N7:** `follower.sectionsFailed` is set (`plugin.js:83`) but never shown. The status line could say "no sections
  for this song".
- **N8:** `normTitle` strips marks before `toLowerCase()`, so `'İ'` lowercases to `i` plus U+0307, which splits the
  word. Strip after lowercasing.
- **N9:** `keyReadAfter` is cleared by *any* song-topic event (`follower.js:110`), not by one that shows the new
  key. It is safe today only because the page pushes the topic before the act's ack and Swift's coalescer keeps the
  latest value. Clear it only when the topic's key differs from the key before the transpose.
- **N10:** clearing the `host` setting leaves the socket to the old host open (`plugin.js:114` checks
  `link.host &&`). It should close it and show bad-config.
- **N11:** dead connections (no FIN) are acknowledged in the lane. A "last heard N s ago" in the status, or a cheap
  periodic `GET` within the 30-a-minute limit, would tell the player when Rig has silently stopped following.
- **N12:** the SDK copy's MIT permission text isn't in the plugin package; it has only the SPDX header. Ryan owns
  both, and spec §3 says to bundle it this way, so this is fine. A one-line pointer in LICENSE would make the package
  self-contained.
- **N13:** on `!s`, the old session's pending scene, key and cue intents stay queued and can still run.

## Checked and fine

- **No PANIC on any path.** `panic` is not in the manifest's actions, and the code never names it. A fade happens
  only on active→ended (END at Ready does nothing). `endFade` Off sends nothing.
- **"Keeps playing if SetFlow drops" (D39).**
  - On a drop, `onDisconnect` sends nothing to Rig, and the status says "still playing. Retrying in N s".
  - The first status after a reconnect starts no swell or fade (`away`). A key or section that changed while away
    is caught up; that is a SetFlow change.
  - Backoff is 1, 2, 5, 10 s. An open followed by an immediate close loops at no more than 1/s, never tight.
    `system.wake` reconnects at once.
- **Never fights the player.**
  - A matched song's library change never re-applies key or cue.
  - Each lane acts only on a SetFlow change; plans check that Rig still plays the target song.
  - The `SWITCH_SETTLE` and `SNAP_SETTLE` waits handle state arriving after the ack.
- **Titles.**
  - NFKD and mark stripping, case folding, `&`→and, punctuation ignored.
  - The loose pass drops brackets and a leading "the".
  - Two hits on either pass mean no match. `songLinks` are by id or by a unique name.
- **Retries within a lane.** A stale retry is never sent: the send takes `l.intent` at send time, and a refusal
  retries only `if (l.intent === intent)`. Scene, swell, cue and song plans are absolute and re-planned from Rig's
  state.
- **Pacing.** A 10/s TokenBucket for all acts and 4 burst / 2 per s for `selectSong`/`cueSong`, matching
  `RigPluginActions.heavy`. remote-host's SERIAL `rate-limited` for a second song change while one loads is retried.
  The tests assert `overRate` is empty.
- **Protocol robustness.**
  - `parseMessage`/`readStatus`/`readSections` are tolerant: wrong types read as null, and strings are capped at
    256.
  - The broker caps a message at 64 KiB and 50 a second, and closes on a flood; the plugin reconnects with backoff.
    Logs are clipped to 300 characters and the SDK's log bucket drops the excess.
- **Controller.**
  - Off by default; Off refuses every press locally.
  - Clicker sends NEXT/PREVIOUS only as `input`, never takes control, and asks once per connection.
  - Conductor takes control only on a press.
  - The status prefix survives the SDK's 80-character clip, which cuts from the end.
- **Licences and hygiene.**
  - The SDK hash matches worship-rig-plugins 5f49d30. fake-host.mjs is MIT with a LICENSES.md row.
  - The plugin is PolyForm-Noncommercial-1.0.0 (manifest, LICENSE, SPDX on every `.js`).
  - No binaries. The largest changed file is 128 KB (RigSelfTestPlugins.swift).
  - Every code line is ≤ 120 (the one 123-character Swift line, RigSelfTestPlugins.swift:1239, predates this
    lane).
  - The interop harness's charts are its own placeholders.
- **Self-test.**
  - The data store is non-persistent, so no user library is touched.
  - `__rigShell.pluginAct` is put back in the gate's final page call, which runs on every path through `gate()`
    (`page()` always calls back). The row's hooks end with it.
  - `required: false` only without `RIG_SETFLOW_DIR`. Other "not run" cases fail the self-test, which is honest.
  - The gate row times the server's send to the main controller's `scene` for the right song and snapshot, on one
    wall clock, and counts a missed change as slower than any. That is what it claims to measure.
- **The authors' fixes are tested.** I reverted three in scratch copies and ran
  `node --test test/unit/plugins/setflow-*.test.mjs` on each, one process at a time. Each mutation failed exactly
  one test:

  | Fix reverted | Test that failed |
  |---|---|
  | "fade on END from Ready" (`prev.status === 'active'`) | "the setlist moves on" |
  | "the `away` flag" | "a reconnect into a vamp or an ended song …" |
  | "rematch only unmatched songs" | "never fights the keys player …" |

## Round 2 (59ca8b1c, afe3cd49, ce498528)

Review only, as before: I added only this section and committed nothing. The baseline was a `git archive HEAD` copy at
`/private/tmp/claude-501/s/382803371892/scratchpad/pl8-skeptic/r2`; `setflow-*.test.mjs` passes there, 55 of 55. My
new repros are in `test/unit/plugins/skeptic-r2.test.mjs` in that copy (Q1 to Q4). Tests ran one process at a time.
I did not run check.sh or the app.

**Verdict: fix first.** Most fixes are right and tested. Two fixes bring in audible bugs: R2-1 comes from the S4/N13
fix and R2-2 from the S10 fix. I reproduced both. Both fixes are small.

### New findings

#### R2-1 (major, rare trigger): a status without a state drops a pending song switch or key, and the status says OK

- **File:line:** `plugins/setflow/lib/follower.js:159-168`. On `!s`, every pending intent (scene, fade, song, key,
  cue) is dropped. When the same session comes back it is not new (the S4 fix), so nothing re-creates them.
- **Scenario:**
  1. SetFlow loads song B.
  2. `selectSong(B)` waits for its 260 ms retry: a serial or lag `rate-limited`, which the gate saw 8 to 19 times a
     run.
  3. One state-less status arrives, then B's session again.
  4. Rig stays on song A for the whole of B, and the status line says `Goodness of God · ready` in state ok.

  The same happens to a key intent waiting out the switch (up to 2 s, `SWITCH_SETTLE_MS`): B plays in its stored key,
  not SetFlow's. It also happens to a scene intent waiting for the song to load.
- **Reproduced:** yes, Q1. The acts were `selectSong r-way, transposeBy 1, cueSong r-good` and no second
  `selectSong`; Rig was still on `r-way`. The trigger is the one S4 assumes (malformed, or `state: null` for a
  moment), so it is rare, but the result is the wrong song with an OK light.
- **Fix:** don't drop intents on `!s`. Hold them: the plan returns `'wait'` while `sf.session` is null. If the same
  session comes back they go on. A different session already clears or replaces them on `newSession`. Clear only
  the fade (and set the swell off, as now). This also covers N13: nothing for the old session is sent during the gap.

#### R2-2 (major): the relative-major rule moves a same-tonic mode mismatch by a minor third

- **File:line:** `plugins/setflow/lib/music.js:51` (`keyStep`), used at `follower.js:446`.
- **Scenario:** the new rule reads every minor key as its relative major on both sides. That makes G against Em
  right (0), but it breaks the opposite case, which the old tonic rule got right:
  - Rig's minor flag is easy to leave unset. The song topic's `key` is `keyName(pc, s.minor === true)`, so a minor
    song stored without the flag reads "E".
  - SetFlow may write a minor key without the "m".
  - Either way, Rig "E" against SetFlow "Em" now transposes +3 (to a G-rooted key), and Rig "Em" against SetFlow "E"
    transposes -3, for the whole song, with no warning.

  Both rules are guesses about how two data sets spell modes, and each is wrong in the other's case.
- **Reproduced:** yes, Q3. `keyStep(Em→E) = -3`, `keyStep(E→Em) = +3`, `keyStep(G→Gm) = +3`. Before the fix all
  three were 0.
- **Fix:** don't guess. When SetFlow's mode differs from Rig's, send no transpose for the song's first key and warn
  (`Key: SetFlow says Em, Rig's song is E; not transposed`). Follow later key changes as SetFlow-to-SetFlow steps
  (`keyStep(oldSetFlowKey, newSetFlowKey)`), where the modes agree. Or offer the relative rule as a setting.

#### R2-3 (minor): Off still lets a waiting press's control POST through

- **File:line:** `plugins/setflow/lib/conductor.js:208`. The control POST waits in `link.http`'s queue (`link.js:190`,
  up to 1.1 s behind the sections fetch, or longer behind up to 4 waiting requests). `stillIn` is checked when the
  press starts and again after the POST (`:224`), never when the POST actually goes.
- **Scenario:** a pedal press, then control set to Off within about 1 s. No command is sent (S5 is fixed for
  commands), but SetFlow's conductor still becomes Rig, after the user said Off. The MD's Control View loses
  control.
- **Reproduced:** yes, Q2. One `POST /api/session/control` after Off, 0 commands, SetFlow's controller is the
  plugin's id.
- **Fix:** give `link.http` a `guard` callback that runs when the request's turn comes (`run()`, before
  `net.http`), and have the conductor pass `() => this.stillIn('conductor')`.

#### R2-4 (minor): a swell release refused for good is never tried again

- **File:line:** `follower.js:217-221`. `setSwell` returns early when `on === swellWant`. So after a `swell(false)`
  refused with a code that isn't retried (`failed`, `invalid`), `swellWant` is false and `swellOn` is still true, and
  no later status re-arms the lane. The old code re-made the off intent on every status while `swellOn` was true.
- **Scenario:** the pad stays swelled until the next vamp or a snapshot with a wheel value.
- **Reproduced:** yes, Q4. Swell acts were `[[true]]` (the refused `false` isn't recorded), and the swell was still
  on after two more NEXTs.
- **Fix:** in `setSwell`, set the intent when `on !== this.swellWant || on !== this.swellOn`. Or have `onStatus`
  re-arm the lane when `swellWant !== swellOn` and the lane is idle.

### Round 1 findings, rechecked

| Finding | Status | Notes |
|---|---|---|
| S1 | Fixed | `targetKnown()`: no key or scene intent for an unmatched or ambiguous song while following songs; the status says why. The immediate song-link action (`setSettings` → `rematch` → `pump`) switches Rig only when the user links the song SetFlow plays now and it had no match, which is the user's choice. It never re-applies a matched song, so turning `followSong` back on doesn't fight the player. |
| S2 | Fixed, see R2-4 | `swellWant` against `swellOn` works for refused, waiting and in-flight swells and for `!s`. The plan's `swellWant` comparison is redundant with `setSwell` replacing the intent (reverting it alone changes nothing; see the mutation table). |
| S3 | Fixed | The fade carries its session and is cleared on a new session. The plan sends it only while SetFlow is still ended in that session. It is not retried after `timeout`. |
| S4 | Fixed, see R2-1 | The held session works; dropping the intents is the new problem. |
| S5 | Fixed for commands, see R2-3 | |
| S6 | Fixed | One fetch at a time, for the current session only. A content answer is used for whichever session is current. At most 4 HTTP requests wait. No tight loop: a failed try waits 1.5 s. |
| S7 | Fixed | A retry can't land after a newer change. The send takes `l.intent` at send time, and a replaced intent is never re-sent. Every lane re-plans from SetFlow's current state: fade by session, swell by `swellWant`, scene cleared on a new session. A newer intent sent at once may meet the governor's still-fresh reading and be refused once more; that is not counted toward suspension. |
| S8 | Fixed | Only scene, swell and cue are retried after `timeout`. |
| S9 | Fixed | `"notify": true` is allowed for integrations by the spec (permissions.md §`notify`, api.md §13: "importer, integration") and by the host (RigPluginManifest.swift:149). The SDK's own 1-per-10 s bucket refuses an extra toast locally, so it is never counted toward suspension. The label names the MD when someone else conducts. |
| S10 | Replaced by R2-2 | |
| S11 | Fixed | The strings and reason codes are rewritten ("fake: …", `fake-…`). |
| N3, N4 | Fixed | `restore` sets the saved `hearIn` and `transposeOctave`, and `fail()` runs it and reports the gate row as "not run". |
| N5, N7, N9, N10, N13 | Fixed | N13 is fixed, but the way it was done causes R2-1. |
| N8 | Not a bug, I was wrong | NFKD decomposes U+0130 before the marks are stripped. |
| N2 | Fixed in the JSON | Three new lines in PL8-LANE.md are 121 to 124 characters (lines 208, 222, 247). |

### The afe3cd49 self-test change

The drop step now waits up to 2 s for the gate's last snapshot (`n === last`) before it records "before".
I think this fixes a race in the row and hides no bug:

- The check that matters is still made after "before" is recorded: no `scene` event and the same song and snapshot
  across the drop and the reconnect. A drop or reconnect that moved Rig would still fail it.
- The wait's result is ignored, so a last change that never arrives is still counted in the gate row.
- A retry that lands more than 2 s late (repeated lag refusals) would fail the row falsely. That is a flake, not a
  hidden bug.

One caveat: the row now never exercises a reconnect while a scene intent is still pending. Node covers that case.

### Mutation checks (scratch copies, one at a time)

| Mutation | Result |
|---|---|
| S2: `onStatus` releases only `if (this.swellOn && …)`, as before | "S2 (R2)" and "S2: … in flight" fail |
| S4: `prev = this.sf.session` (no `held`) | "S4 (R4)" fails |
| S3: `plan('fade')` without the session/ended check | "S3: END, then PREVIOUS …" fails; R3 still passes because `newSession` clears the fade, a second layer |
| S2: `plan('swell')` compares `intent.on` instead of `swellWant` | all 55 pass; the check is redundant, not untested |

### The gate (question 4)

The lane's table supports "mostly the host":

- Misses track the page's long holds (tasks over 50 ms) at 0.5 to 1.0 per hold.
- The pre-review plugin missed 10 to 15 of 40 on the same day.
- The visible span misses too (3 to 6 of 15 in three of five fixed runs, 5 of 15 pre-review).
- The arrived tail is gone (p95 about 7 ms), so the plugin's own latency is no longer in the numbers.

Two plugin-related levers are worth one run each before the gate is called host-only:

1. **The plugin's own `cueSong` warm-up.** The visible misses come in the first second or so after the switch. In
   that window the plugin has just cued B (`cueSong`), and the main page warms B's samples (the "cued song warming"
   in the row's comment). That is page work the plugin causes. Run the row once with `cueNext: false` (or cue after
   the visible span). If visible misses drop to 0, delay the cue a few seconds after a switch.
2. **The governor's freshness window.** A newer change sent at once, within 250 ms of a bad reading, is refused
   again. The lane's ratio (0.76 against 0.60 misses per hold) hints at this but can't separate it in 2 to 5 runs. It
   is not counted toward suspension, so it is safe either way.

Beyond those, the misses are the main page's long holds plus remote-host's 50 ms / 250 ms rule, which the plugin can't
change. That is host work: hidden-page scheduling, or telling a scheduling delay from load in the governor. Keeping
`plugins-setflow-gate` not required until then is right.

## Round 3 (c4374c36, 24199106)

Review only, as before: I added only this section and committed nothing. The baseline was a `git archive HEAD` copy at
`/private/tmp/claude-501/s/382803371892/scratchpad/pl8-skeptic/r3`; the SetFlow tests pass there, 66 of 66. My
round 2 repros are re-run in `test/unit/plugins/skeptic-r2.test.mjs` in that copy, and the new ones are in
`skeptic-r3.test.mjs` (T1 to T4). Tests ran one process at a time. I did not run check.sh or the app.

**Verdict: fix first, one finding (R3-1).** The four round 2 fixes hold, and their tests catch a revert. But the new
key-step rule loses a step when an act still in flight is refused after a newer key change has replaced it. Rig
then stays in the wrong key for the rest of the song, and the status light is green.

### The round 2 fixes

| Finding | Status | Evidence |
|---|---|---|
| R2-1 | Holds | During a gap with no session, every lane except swell plans `'wait'`, so a song switch, key, scene or cue waiting for a retry goes on when the session comes back. My Q1 now passes: `selectSong r-good` and its `transposeBy` after the gap. |
| R2-2 | Holds, as ruled | The first key is moved only when the modes agree, and a mismatch is warned about. After that the plugin follows SetFlow's own key steps. My T4 (Rig "E", SetFlow "Em", then "F#m"): no transpose, the warning shows, then +2. |
| R2-3 | Holds | The `guard` runs inside `link.http`'s `run()` after the 1.1 s wait and before `net.http`. A throw rejects the press with "control was turned off". My Q2 now passes: 0 control POSTs, SetFlow's conductor is still the MD. |
| R2-4 | Holds | `setSwell` re-arms when SetFlow's wanted swell differs from `swellOn` and the lane is idle, on every status. My Q4 now passes: `[[true],[false]]`, swell off. The re-arm can't fight the player, because it fires only while `swellOn` (the plugin's own last answer) differs from what SetFlow wants. A swell the player starts or stops by hand doesn't change `swellOn`. |

### New findings

#### R3-1 (major): a refused key act that a newer key change replaced is lost for the rest of the song

- **File:line:** `plugins/setflow/lib/follower.js`:
  - `:249`: `keyFrom` advances to SetFlow's newest key when the intent is made, not when Rig has moved.
  - `:250` and `:260`: an intent that is in flight is not folded into the new one ("already counted").
  - `:436`: an in-flight act that is refused after it was replaced is just dropped ("a newer intent replaced it").
- **Scenario:**
  1. The MD clicks key-up twice quickly, F→G→A (a picker with step buttons makes this natural).
  2. The first `transposeBy(+2)` is in flight when the second change arrives. The second becomes a step of +2 from G.
  3. The first is refused `rate-limited` (the lag governor; the gate saw 7 to 19 refusals a run with the window
     hidden) or `busy`, which means it never ran.
  4. Only the second step lands. Rig plays G while SetFlow says A, for the whole song, and the status says
     `Way Maker · ready`.

  The same happens when the song's first key is in flight. In T2, Rig's E→F (+1) is refused, then SetFlow goes to G,
  and the step +2 lands on E, so Rig plays F# against SetFlow's G. The old absolute rule corrected itself on the next
  plan. Relative steps don't, so every lost step stays.
- **Reproduced:** yes.
  - **T1:** the transposes were `[1, 2]`, and Rig heard G against SetFlow's A.
  - **T2:** the transposes were `[2]`, and Rig heard F# against SetFlow's G.

  Both use a fake act that is held 60 ms and then refused.
- **Fix:** compute every key intent from the last key Rig was actually moved to, not from the last key SetFlow said.
  Keep `keyApplied`, SetFlow's key as of the last transpose that succeeded:
  - On a first key with mismatched modes, set `keyApplied` to SetFlow's key when the warning is shown (Rig counts as
    aligned).
  - The intent is always "step from `keyApplied` to SetFlow's newest key". A first key that hasn't landed stays a
    first key against Rig's heard key.
  - Only a `true` answer advances `keyApplied`.

  Then a refused or superseded act needs no special case, and an answer of `false` ("Rig could not transpose that
  far") doesn't advance either (the same slip, smaller).

  Test with T1 and T2. A plainer alternative: in the error branch at `:436`, when the lane is key and the code means
  "didn't run" (`rate-limited`, `busy`), fold the refused intent into the newer one. That means adding its step, or
  turning the newer one into a first key if the refused one was a first.

#### R3-2 (minor; depends on how SetFlow makes session ids, a guess): same id, another song, not new

- **File:line:** `follower.js:168`. `newSession` compares only `sessionId`, after a gap (`held`) or a reconnect
  (`sf.session` is kept across a drop).
- **Scenario:** SetFlow restarts and its session ids start again, the way the fake's counter does. The same id now
  names another song. The follower keeps the old match, so Rig stays on the old song. Then the key change
  (`prev.key !== s.key`) moves the *old* song to the new song's key.
- **Reproduced:** yes, T3 (a state-less status, then the same id with Goodness of God in Bb). Rig stayed on
  `r-way`, it got `transposeBy(5)` (F→Bb), and the status said `Goodness of God · ready`. Round 1's code had the same
  hole on reconnect; the gap path is new.
- **Fix:** also treat a status as a new session when its `songId` (or title) differs from the held or previous
  session's. One line, plus T3 as a test.

### Nits

- **N-R3-1:** on `newSession`, the key lane is replaced only if the new key reads and `followKey` is on. With
  `followKey` turned off, or an unreadable `performanceKey`, a step held from the old session can still run. Most
  cases end as `'done'` because the plan checks `rigId` against the song Rig plays, but not when the new session is
  the same Rig song, or when `followSong` is off. Clear `lanes.key.intent` on `newSession`, as the song, scene, fade
  and cue lanes are cleared.
- **N-R3-2:** a song switch held through a long gap goes when the same session comes back, even if the player picked
  another song by hand meanwhile. That is SetFlow's song, but the change is old. Consider dropping a held song intent
  after a gap longer than a few seconds.
- **N-R3-3:** the mode warning is cleared by the next successful step (`problems.delete`). That is right, but it means
  the mismatch is shown only until the MD's first key change.

### Mutation checks (scratch copies, one at a time, the whole `setflow-*.test.mjs`)

| Mutation | Result |
|---|---|
| R2-1: the gap drops every intent again (`for (const lane of [...]) intent = null`) | "R2-1 (Q1) …" fails, 65 pass |
| R2-2: waiting steps don't add up (`const waiting = 0`) | "R2-2: steps that wait add up" fails, 65 pass |
| R2-3: `link.http` ignores `guard` | "R2-3 (Q2) …" fails, 65 pass |

### The gate (24199106)

The experiment fits round 2's reading:

- With `cueNext: false`, the visible span had no misses (0 of 15) and lower medians.
- With `cueNext: false`, hidden misses were 14 of 40 against the baseline's 7.
- The 250 ms hold brought back a 50 ms tail and didn't cut misses.

One run each can't separate them, but nothing points at the plugin. Keeping the defaults and leaving the gate to the
host is reasonable. The gate row stays not required.

## Round 4 (4d310769)

Review only, as before: I added only this section and committed nothing. The baseline was a `git archive HEAD` copy at
`/private/tmp/claude-501/s/382803371892/scratchpad/pl8-skeptic/r4`. My round 3 repros (T1 to T4) are re-run there,
and the new ones are in `test/unit/plugins/skeptic-r4.test.mjs` (U1 to U3). Tests ran one process at a time.

**Verdict: OK to merge.** The R3 fixes hold, and their tests catch a revert. Three minor findings remain, all
reproduced with rare or malformed input; none is the plugin acting on a normal SetFlow change. Each is a few lines
and can follow in this lane or the next.

### The R3 fixes

| Finding | Status | Evidence |
|---|---|---|
| R3-1 | Holds | T1 now transposes `[1, 4]`, ending on A against SetFlow's A. T2 transposes `[3]`, ending on G against SetFlow's G. `keyApplied` advances only on a `true` answer, so a refused or replaced act is never lost, and an in-flight act that lands `true` moves the base before the newer step is planned. |
| R3-2 | Holds | T3 now switches to Goodness of God and transposes it, instead of transposing Way Maker. |
| N-R3-1, N-R3-2, N-R3-3 | Fixed | The key lane is cleared on a new session. A held switch is dropped if the player picked a song during the gap. The mode note stays until the modes agree. |

### The timeout rule (the coordinator's question)

A timed-out transpose counts as applied. That can leave Rig in the wrong key only if the act never ran. After Swift's
10 s `actTimeout`, the `callAsyncJavaScript` is still queued on the stalled page and runs when the page resumes. At
that point the governor's old reading is stale, so the act isn't refused. So "ran late" is the normal case. "Never
ran" needs the main page's process to die or reload.

Retrying would double-transpose in the common case. Counting the act as applied is wrong only in the rare case. **So
the rule is the better choice.** What's missing is that the rare case is invisible:

- The "no answer … not sent again" problem is set only when no newer intent has replaced the act.
- The next successful step deletes it (`problems.delete('key')`).

#### R4-1 (minor): a timed-out transpose that was replaced, or followed by a success, leaves no warning

- **File:line:** `follower.js:441` (`keyApplied` is set on timeout), together with the replaced branch below it, which
  shows no problem, and `answered()`'s `problems.delete`.
- **Reproduced:** yes, U3. A step `+2` times out without running, then SetFlow changes to A. The transposes are
  `[1, 2]`, Rig plays G against SetFlow's A, and the status is `ok · Way Maker · ready`.
- **Fix:** on a key `timeout`, always set a sticky note for the session (as `keyNote`), for example
  `Key: Rig didn't answer a transpose; check the key`. Clear it only on a new session. Optionally, compare Rig's song
  topic key with the expected one once it updates, and clear the note when they match.

### New findings

#### R4-2 (minor): a mode change mid-song is compared with Rig's own key, which moves a same-tonic mismatch by a third

- **File:line:** `follower.js:482` (modes differ from `keyApplied`), then the Rig-key comparison at `:490`.
- **Scenario:**
  1. Rig's song reads "E" (its minor flag is unset; this is R2-2's case).
  2. SetFlow says "Em". The first key is a mismatch, so nothing is sent, the note is shown, and `keyApplied` becomes
     Em. This is right, per the ruling.
  3. The MD relabels the key "G", its relative major and the same key signature.
  4. The modes now differ from `keyApplied`, so the plan compares with Rig's "E" (major). The modes agree, so it
     sends +3 and Rig plays G-rooted. The status is green.

  Under the ruling's own premise, that which data set spells the mode right can't be told, this is the same guess
  that R2-2 removed.
- **Reproduced:** yes, U1. `transposeBy [3]`, Rig ends on G, and the status reads `Way Maker · ready`.
- **Fix:** treat a mid-song mode change as the ruling treats a first-key mismatch. Send nothing, show the note, and
  count Rig as at SetFlow's new key (`keyApplied = want`). Later same-mode changes are steps again. The Rig-key
  comparison is then used only for the song's first key.

#### R4-3 (minor, malformed input): one status without a `songId` counts as a new song

- **File:line:** `follower.js:174` (`sameSong`). If either side has a `songId`, they are compared, and `null` is not
  equal to `'x'`.
- **Scenario:** a single status where `songId` is missing or doesn't read (the tolerant reader returns null over 256
  characters or for a wrong type) is treated as a new session:
  - the song is re-selected over the player's own choice;
  - the key is compared from the start again;
  - the snapshot is re-sent;
  - the next good status counts as new again.

  This is S4's failure again, reached by another malformed shape.
- **Reproduced:** yes, U2. With the player on `r-other`, one status with `songId: null` sent `selectSong r-way`, and
  Rig left the player's song.
- **Fix:** compare `songId` only when both sides have one. Use the title only when both lack one, and treat one-sided
  missing data as the same song.

### Mutation checks (scratch copies, one at a time, the whole `setflow-*.test.mjs`)

| Mutation | Result |
|---|---|
| R3-1: `keyApplied` advances when the act is sent, not on `true` | 4 fail ("R2-2: steps that wait add up", "R3-1 (T1)", "R3-1 (T2)", "R3-1: a step Rig answers false for …"); 72 pass |
| R3-2: `newSession` ignores `sameSong` | 2 fail ("R3-2 (T3)", "R3-2: with no song id, another title …"); 74 pass |
