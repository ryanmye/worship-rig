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
