# Skeptic review: lane TAPGO, "Tapping a song" (branch lane-tapgo, a2a690e4 on origin/v2-native e3cb1760)

Worktree `/Users/pengye/Documents/projects/wt-tapgo`. I read the whole diff (`git diff e3cb1760 a2a690e4`), the
controller's cue / GO machinery around it (`entryOf`, `sameEntry`, `songState`, `cueSong`, `goTo`, `go`, `stepSong`,
`goTarget`), remote-host's serial / budget gate, the remote's `act`, and every setlist tap site. No tracked file was
left edited. Mutations were restored with `git checkout -- <file>`. My scratch tests lived in `test/.tapgo-scratch/`
and are deleted.

## Verdict: FIX FIRST

Cue mode ("Cue it", the default) is unchanged. I compared the removed view code with `tapSong`'s cue branch line by
line, and the Lane S browser test still passes through the new path. Store, migrate, validation and backups are sound,
and the remote can't write the setting. No setlist tap site was missed.

"Play it at once" has one real behaviour bug, T1: a tap on a song that is still loading, followed by GO or Next,
plays the song **after** the one tapped. On the old Perform view the GO button names the tapped song while that
happens. The remote's two-message path (T2, T3) behaves differently from the Mac's own tap. It can also leave a stray
cue on the Mac in switch mode. T1 is a few lines. T2 and T3 need a small decision (a real wire op, or a guard).

---

## Findings

### T1 (major): switch mode, tap a cold song, then GO / Next / Enter / a `go` footswitch plays the song after it

- **Where:** `app/js/controller.js:2437` (`return goTo(e);` in `tapSong`), interacting with `go()` (`:2504`),
  `stepSong` (`:2526`) and `goTarget` (`:2447`).
- **Why:** the switch-mode tap clears the cue and calls `goTo(e)` with `dir = 0`. While the tapped song's samples
  load (`going`, not started), `go()` finds no cue and calls `stepSong(1)`. `stepSong` only treats a waiting GO as
  "the same request" when `way.dir === 1`. With `dir = 0` it steps from the song on its way, so it drops the pending
  tap and switches to the next entry.
- **The label disagrees.** On the old Perform view, `renderGo` (`views/perform.js:1322`) prefers `status.go`, so the
  GO button reads "Go · <tapped song> · Loading… goes when ready". Pressing it plays a different song, live. The v6
  GO reads `goTarget()`, which already names the next song, so v6 is at least consistent.
- **Repro** (node, `tap-go.test.mjs`'s `setup({tap:'switch'})`, playing index 2):
  1. `engine.forget('ep-rhodes')`, then `tapSong(ids[5], {index: 5})`.
  2. `status.go` is `{id: song6, index: 5, waiting: true}`, while `goTarget()` is `{id: song7, index: 6}`.
  3. `go()` gives `status.go = {song7, index 6}`. After the preload resolves, the current index is **6**, not 5.
  4. `nextSong()` during the wait also ends on 6.
- **Why it matters:** a player who taps a cold song and hears nothing yet is likely to press GO, a GO footswitch or
  Enter to make it go. In cue mode that same tap → GO plays the tapped song. Program Change on "switch" has the same
  pre-existing flaw (`goTo` with `dir` 0, `controller.js:1969-1974`), but PC rarely meets a cold song mid-wait. A
  setlist tap is the main interaction of this mode.
- **Suggested fix:** make a GO / Next during a tap's wait "the same request". For example, `goTo(e, 1)` from
  `tapSong` (then `stepSong(1)` returns `way.promise`, and `goTarget` names the tapped song), or a tap-specific `dir`
  that `stepSong` treats like 1. I tried `goTo(e, 1)` temporarily (since restored). GO and Next during the wait both
  became the same request, `goTarget` named the tapped song, and all 6 `tap-go` tests still passed. With `dir = 1`,
  Prev during the wait steps back from the tapped song; onto the playing song it just drops the waiting GO
  (`stepSong`). Add a node test: switch tap on a cold song, then `go()` and `nextSong()` → the tapped index.

### T2 (major): remote switch mode can leave a cue on the Mac and skip the switch (rate limit between the two acts)

- **Where:** `app/remote/full/remote-controller.js:263-264`.
- **Why:** each act is gated on its own. remote-host charges every `SERIAL_ACTIONS` call at least `SERIAL_MIN_MS`
  (40 ms) against a 200 ms per-device burst refilling at 100 ms/s (`remote-host.js` `BUDGET`). The native server has
  its own 2/s, burst 4 heavy bucket (`remote_v2.cpp` `heavyOp`). In switch mode one tap spends two heavy acts, so
  the `cueSong` can pass and the `go` be refused `rate-limited`. The Mac is then left with a cue in "Play it at once",
  a state the lane says never exists. The remote shows a "busy" hint, the iPad chip shows "cued", and the Mac's next
  GO / Next / Enter plays that cue.
- **Repro** (node, real `createRemoteHost` with a recording controller; my scratch test): taps 100 ms apart, each
  `act cueSong` then `act go` on success:
  `cue ok/go ok | cue ok/go ok | cue ok/go rate-limited | cue rate-limited/- | cue ok/go rate-limited`.
  - The third and fifth taps left a cue and no switch.
  - A trusted pool shared by two iPads makes this easier to reach.
- **Suggested fix**, either:
  - (a) a real one-message act (`tapSong`, or `go` with an entry argument), so the Mac decides in one step. This is
    the change the lane avoided (ACTIONS, HEAVY_OPS, SERIAL_ACTIONS, `remote_v2.cpp`, the Swift manifest lists).
  - (b) at least, when `go` is refused after a `cueSong` that answered true, send `clearCue` (it is neither serial
    nor heavy). Also gate `tapSong` behind the remote's own in-flight guard, as `cmd()` does for Next / Prev
    (`serial.has('song')`), so a second tap isn't sent while the first is still on the wire.
  - Add a unit test with a `go` answered `{ok:false, error:'rate-limited'}`.

### T3 (minor): the remote's switch tap is not "the same switch as the Mac's own tapSong"

The lane doc's claim is in `TAPGO-LANE.md`, "Why the remote composes…", and in `CONTRACT_CHANGES.md` `## TAPGO`. It
doesn't hold in three cases:

1. **While a remote-started switch waits for a cold song, every other remote tap is refused.** That includes a tap on
   the playing song to cancel. `go` returns a promise, so remote-host holds the device serial until it settles, up
   to 30 s (`remote-host.js:1181`, `:1142`). Repro, scratch test: `cueSong B` ok, `go` pending, then `cueSong C` →
   `{"ok":false,"error":"rate-limited"}`. On the Mac the same taps retarget or cancel at once. Cue mode shares this
   after a GO, but in switch mode every tap is a GO.
2. **Next / GO during the wait behave differently.** On the remote path the cue stays set during the wait (`cueSong`
   set it, and it is spent only when the entry plays, `controller.js:869`). So Next / GO during the wait is the same
   request and lands on the tapped song. A Mac tap lands one past it (T1). Repro, scratch test: Mac path ended on
   index 6, remote path on index 5. Fixing T1 the suggested way makes these agree.
3. **The playing song during a switch.** Tapping the playing song A while a switch to B is already running: the Mac
   (`isPlaying && !switching()` is false) goes back to A. The remote's `cueSong(A)` sees A as playing, clears the cue
   and answers false, so no `go` is sent and B plays.

Suggested fix: (a) under T2 removes all three. Otherwise, fix T1 and correct the doc to list these differences.

### T4 (minor): stale mirrored setting

`remote-controller.js:261` reads the setting from the remote's mirror when the tap is made. If the Mac switches to
"Play it at once" just before a remote "cue"-mode tap lands, the Mac gets a plain `cueSong`. `onSetting` has already
run, so a cue now sits in switch mode. That is the same stray state as T2. The reverse makes a remote tap switch in
cue mode. The window is one patch round trip. Fix (a) under T2 removes it, because the Mac would read its own setting
when the tap is made. Otherwise accept it and document it.

### T5 (nit): doc says a tap on the playing song "does nothing except drop a waiting GO"; it also drops any cue

`controller.js:2429-2432` clears the cue before the playing-song check, so tapping the playing chip in switch mode
also erases a cue set by PC "cue", `cueNext` or a plugin. This is defensible ("any cue is dropped when a song is
tapped"), but `TAPGO-LANE.md` ("A tap on the song that is playing does nothing, except…") and the `tapSong` JSDoc
say otherwise. Fix the wording, or move the cue drop below the playing-song return. Then decide what that tap should
do with a PC cue.

### T6 (nit): `tapSong`'s cue branch resolves the index before the "cued?" check; the old view didn't

The old view asked `songState(id, rawIndex).cued`. The new code asks `sameEntry(cue, e.id, e.index)` with
`e = entryOf(id, rawIndex)`. They differ only when `rawIndex` is stale (it no longer points at `id`) and the song is
repeated in the setlist. Then the old code matched by id and un-cued; the new code compares against the first
occurrence and may re-cue instead. The views pass the index of the rendered row, so I could not reach this through
the UI. Recording it for completeness: the "moved unchanged" claim is true for every input a view produces.

### T7 (nit): CLAUDE.md line length and an unused export

- `CONTRACT_CHANGES.md` (the "Tests:" bullet of `## TAPGO`, the line starting `` `sidebar.tests.mjs` (+1) ``) is
  136 characters; the limit is 120. Every other added line is ≤ 120.
- `SONG_TAP_ACTIONS` is exported and tested but used nowhere in `app/`: `normalizeSettings` and `store.set` hard-code
  `'switch'`. Either use it in the validators or drop it.

### Checked and fine (no finding)

- **Cue mode, every path.** The removed view code was
  `songState(id, index)?.cued ? (key ? go() : clearCue()) : cueSong(id, {index})`. `songState.cued` is
  `!isPlaying && sameEntry(cue)`, which is exactly the new predicate. The unknown-song case returns false, as before
  (`songState` → null → `cueSong` → false).
  - **Perform strip:** mouse, Enter / Space with `key: true`, the cued chip, and the playing chip all match.
  - **v6 Setlist:** it still never passes `key`, as before.
  - **The remote's cue mode** makes the same act calls as the old sidebar fallback.
  - **Evidence:** the ui-core Lane S test (cue, un-cue, Lock cues, PC cues, Enter = GO) passes against the new code.
- **Switch mode, on the Mac:**
  - A double tap is one request (`goTo` returns `going.promise`).
  - Rapid taps on two songs: the second drops the first's pending GO, or, once started, the engine keeps the newest.
    The first's `done` doesn't clear the second's `going`.
  - The playing song while a GO waits: the GO is dropped. The playing song mid-switch: switches back (1.x-like).
  - Perform lock: Settings is frozen, the taps are live, and the LOCK table says so.
  - PC "switch" and PC "cue" are independent. Turning the setting on clears the cue (`onSetting`).
- **Store:**
  - `normalizeSettings` keeps only `'switch'`. `set` folds `'cue'` / null to absent, refuses other values and deeper
    paths.
  - `migrate` is idempotent and keeps unknown fields. A replace import and export carry the setting.
  - It is not in `DEVICE_LOCAL_SETTINGS`, so the remote mirror sees it. It is not in `SETTINGS_WRITABLE`, so a remote
    `set` is refused `mac-only`.
- **Tap sites:** I grepped `selectSong(` / `cueSong` / `clearCue` / `songState(` / `navIds()` in `app/js/views`,
  `app/remote`, `main.js`, `native/apple` and `native/core/src`. The only setlist taps are perform.js `tapChip`, the
  v6 sidebar `tapEntry` (Mac and full remote), and both now go through `tapSong`. Edit's setlist rows, the bank's Try,
  the start screen and the toast's "Edit it" select on purpose. There are no controller proxies that would hide
  `tapSong` from a window.

---

## Checks I ran

- **Unit tests:** `node --test test/phase1/shell/tap-go.test.mjs test/unit/remote/full-controller.test.mjs`:
  14/14 pass.
- **Unit mutations**, one at a time, each restored:
  - M1, drop `if (opts.key) return go();`: tap-go test 3 fails.
  - M2, the switch branch keeps the cue: test 5 fails.
  - M3, no `dropPendingGo` on a playing-song tap: test 4 fails.
  - M4, no playing-song guard (always `goTo`): test 4 fails.
  - M5, `onSetting('songTapAction')` does nothing: test 5 fails.
  - M6, the remote sends `go` even when `cueSong` answered false: remote test 14 fails (it hangs on the unanswered
    go).
  - M7, the remote ignores the mirrored setting: remote test 14 fails.
  - M8, `normalizeSettings` keeps bad values: store test 2 fails.
  - M9, the controller ignores the setting (always cue): tests 4 and 5 fail.
  - M10, the cue branch without `!isPlaying`: **no test fails**. The state is essentially unreachable (a cue on the
    playing entry is spent at apply), so this is not a gap that matters.
- **Browser mutations:**
  - perform.js `tapChip` without the `tapSong` line (the old logic): in ui-core, boot and Lane S pass and **TAPGO
    fails**, so the test catches a missing wire-up.
  - The v6 sidebar `tapEntry` without the `tapSong` line, `UI6_ONLY=TAPGO`: **TAPGO Setlist fails**.
- **ui-core** (`node test/phase2/ui-core/run.mjs`): 80/80.
- **ui-v6** (`node test/phase2/ui-v6/run.mjs`): 98/99. TAPGO Setlist and flag-off purity pass; `U7c song menu`
  fails. With the base's `app/` and `test/phase2/ui-v6` checked out and `UI6_ONLY=U7c`, U7c fails on the base
  too (a `waitForFunction` timeout), so it is not TAPGO's.
- **settings** (`node test/phase2/settings/run.mjs`): 160/161. TAPGO passes in app, fixture and v6;
  `[v6] TOUCH3 … Use its curve → Undo` fails. With the base's `app/` and `test/phase2/settings` and
  `SETTINGS_MODES=v6`: 27/28, the same TOUCH3 failure, so it is not TAPGO's.
- **remote-full** (`node test/phase2/remote-full/run.mjs`; real controller, remote-host and `rig-remote-dev`):
  51/51, TAPGO phone Setlist passes.
- **T1 fix check:** with `tapSong` temporarily returning `goTo(e, 1)` (restored afterwards), the T1 scratch case
  ends on the tapped index (5) for both GO and Next, and `goTarget` names it. `tap-go.test.mjs` is still 6/6.
- **Scratch tests:**
  - A switch tap on a cold song, then `go()` / `nextSong()` (T1): it ends on the next entry (6), not the tapped
    one (5).
  - remote-host, act cueSong + act go, rapid taps and a tap during a cold wait (T2, T3): as quoted above.

## What I did not verify

- Native Mac app / `tools/mac/check.sh` (no native change in the diff), Electron suites, the soak.
- The native `remote_v2.cpp` heavy bucket hitting T2 first: I reproduced T2 against the JS remote-host budget only.
  The native bucket (2/s, burst 4) is read from the code, not exercised.
- Real iPad timing for T2 / T3: the rapid-tap cadence is synthetic (100 ms apart).
- The full ui-v6 run overlapped two node-only checks of about 1 s each, during which `controller.js` held the
  temporary T1 fix (`goTo(e, 1)`). A page load in that window would have served it. The results match the author's
  (98/99, the same base failure), and the targeted `UI6_ONLY=TAPGO` mutation run was clean. I did not re-run the
  full suite.
- Engine-side behaviour of a tap during `fadeOutAll` or a trial song. `tapSong` uses the same `goTo` → `trackSelect`
  path as Next / PC "switch", so I treated those as pre-existing and did not test them.

---

## Round 2 (fixes in 11811595)

I read `git diff a2a690e4 11811595` and re-ran the suites against 11811595. I wrote my own mutations and two scratch
tests: a real `createController` plus the real `createRemoteHost` plus the real `createRemoteController`, all wired
in node. Every mutation was restored, and the scratch tests are deleted.

### Verdict: FIX FIRST

- **Fixed:**
  - T1 is fixed, and its two new tests fail without the fix.
  - T5 is documented and pinned.
  - T7 is fine.
  - The T3 / T4 doc rewrites are accurate.
- **T2 is fixed for the case it targets** (a `go` refused by the budget), but the clean-up is too broad. Its
  `clearCue` is unconditional on the Mac. `controller.clearCue` drops the cue **and any GO still waiting**
  (`controller.js:2400-2404`). The remote sends it whenever `went !== true`, and the only "someone else's" check is
  on `status.cue`. That opens two new races (T8, T9). Both cancel a song change a player asked for, and the
  rate-limit case T2 fixed was the rarer one.

### T8 (major): an iPad tap on a song that takes more than 10 s to load is cancelled by its own clean-up

- **Where:**
  - `app/remote/full/remote-controller.js:304` (`if (went !== true) await clearTapCue(…)`);
  - `app/remote/full/transport.js:29` (`ACK_MS: 10000`);
  - `app/js/controller.js:2236` (`GO_WAIT_MAX_MS = 30000`).
- **Why:** remote-host acks a `go` only when its promise settles (`remote-host.js:1190-1205`), which is up to 30 s
  for a cold song. The page's transport gives up after 10 s and resolves `{ok:false, error:'timeout'}`. `act` turns
  that into `null`, so `went !== true`, and `clearTapCue` runs.
  - `status.cue` is still the tap's own cue (cueSong set it), so the check passes.
  - The `clearCue` (not a serial act, so the held serial slot doesn't stop it) reaches the Mac. It drops the GO that
    is still waiting for the samples.
  - The song never plays. In round 1 the switch would have happened when the samples landed.
  - The page also shows a 'timeout' refusal toast for `go`.
- **Repro** (scratch node test, real controller + remote-host + remote-controller, the request for `go` raced
  against a manual "timeout"):
  1. Switch mode with index 2 playing; `engine.forget('ep-rhodes')`; `rc.tapSong(ids[5], {index: 5})`.
  2. The Mac shows `go {index 5, waiting:true}` and `cue {index 5}`. Fire the timeout.
  3. The wire carries `cueSong, go, clearCue`, after which the Mac's `status.go` is `null`.
  4. Resolve the preload: the playing index stays **2**.
- **How likely:** a cold load of a large sample set on a busy Mac can take more than 10 s; the 30 s GO cap exists for
  exactly that.
- **Suggested fix:** clean up only when the `go` provably did not run, that is a refusal that comes before running
  (`rate-limited`, `locked`, `not-trusted`). To see that, `act` must hand the ack's error back to `tapSong` (today
  it collapses every failure to `null`).
  - Never clean up on `timeout` or `offline`: the GO may still be waiting.
  - Alternatively, give `go` acts an ack timeout of at least `GO_WAIT_MAX_MS` plus slack.

### T9 (major): the clean-up cancels another player's song change that is waiting to load

- **Where:**
  - `app/remote/full/remote-controller.js:121` (a `null` `status.cue` passes the check);
  - `:304` (`went === false` triggers the clean-up).
- **Why:** `clearTapCue` stops only when `status.cue` shows a different entry. When the Mac has *no* cue, it goes
  ahead and sends `clearCue`, and `clearCue` also runs `dropPendingGo()`. A Mac-side switch that is waiting for its
  samples has no cue. That covers a Mac tap in "Play it at once", Next / Prev (`stepSong` clears the cue), PC
  "switch", or another device's tap. The remote's clean-up therefore cancels it.
- **Deterministic repro** (scratch node test, the same wiring as T8):
  1. Switch mode with index 2 playing; songs 5 and 13 cold.
  2. The iPad taps 5, so `go {5, waiting}`.
  3. The player taps 13 on the Mac, so `go {13, waiting}`. The Mac's own tap drops the iPad's pending GO and the cue.
  4. Song 5's samples land, so the iPad's `go` answers `ret: false`, which means `went !== true`.
  5. `status.cue` is `null`, so `clearCue` is sent and the Mac's `status.go` becomes **null**.
  6. Song 13's samples land: the playing index stays **2**. The Mac player's tap was silently cancelled.
- **The retry window makes it wider.** The same happens when the first `clearCue` is rate-limited and a retry
  (250 to 3750 ms later) lands after a Mac player pressed Next or tapped a cold song.
- **Suggested fix:**
  - Clean up only while the Mac still shows the tap's **own** cue: `c && c.id === id && (index matches)`, never on
    `c === null`.
  - Clean up only when `status.go` is null (no switch of anyone's waiting).
  - Don't clean up when `go` answered `false`: a `false` means something else superseded it (a tap, Next, a select),
    and that already dealt with the cue.
  - A narrower Mac-side act would be safer still. For example, `clearCue` with an `{id, index}` argument that only
    clears when the cue is that entry and never touches a GO, or the one-message `tapSong` op.
  - Add a test with the Mac tapping a cold song during the iPad's wait.

### T10 (minor): the "someone else's cue" test doesn't model the feed lag that matters

`tapgo-remote.test.mjs` "the clearCue clean-up stops when the Mac shows another cue" pushes a ctl frame
synchronously inside `go`, so `status.cue` is already fresh when the check runs. In the real races (T8, T9) the feed
shows the tap's own cue, or `null`. Neither stops the clean-up. The test passes and the hole stays. Add tests with
the feed showing `null` and with a `go` answered `false`.

### T11 (nit): the tier check in the clean-up is untested

Mutation R7 (drop `if (tier() !== 'trusted') return false;`, `remote-controller.js:122`) fails no test. That's
harmless today: `act` refuses before sending anyway, and an untrusted device's `clearCue` is refused by the Mac.
It's noted only for completeness.

### Timers, disconnects, the guard (no finding)

- **The retry loop is bounded**: four waits, 3.75 s in all. `transport.request` never rejects: offline gives an
  `'offline'` ack, which ends the loop because it isn't `rate-limited`. A dropped tier also ends it.
- **Disconnects:** after a disconnect at most one pending `setTimeout` (≤ 2 s) remains. It ends at the next check.
  `dispose()` does not cancel it, and no request is made once offline. That's acceptable.
- **Reconnects:** a reconnect inside the window can still send a `clearCue`. That's the T9 class, closed by the
  same fix.
- **The `'tap'` in-flight guard** shares the `serial` Set with `'song'` under its own key. It's held through the
  `go` and the clean-up (≤ 10 s ack timeout plus 3.75 s). A switch tap during that time gets `busy`. That matches
  what remote-host would refuse anyway, and I found no new interleaving.
- **The T1 fix is sound:**
  - With `dir = 1`, `stepSong(1)` and `go()` (with no cue) return the waiting tap's promise, and `goTarget` names
    the tapped song.
  - Prev steps back from the tapped song; onto the playing song it just drops the waiting GO.
  - `trackSelect`'s `dir` is read only by `stepSong` / `goTarget`, so nothing else changes.
- **T7:** `normalizeSettings` and `set` now read `SONG_TAP_ACTIONS`, with the same behaviour. No added line in
  11811595 is over 120 characters.

### Round 2 checks

- **Unit tests:** `tap-go.test.mjs` + `tapgo-remote.test.mjs` + `full-controller.test.mjs`: 20/20.
  `test/unit/remote/*.test.mjs`: 209 pass, 0 fail, 5 skipped.
- **Mutations** (each restored; the clean tree passes 20/20 again):
  - R1, `goTo(e)` again: both T1 tests fail.
  - R2, no `clearTapCue` after a failed GO: the rapid-tap T2 test fails.
  - R3, the clean-up ignores another cue: the "someone else's cue" test fails.
  - R4, no in-flight guard: the in-flight test fails.
  - R5, `TAP_CLEAR_RETRY_MS = []`: the rapid-tap test fails (the retries are needed).
  - R6, the playing-song tap keeps the cue: the T5 test and test 5 fail.
  - R7, no tier check in the clean-up: **nothing fails** (T11).
- **Browser suites** (ports checked free first, run one at a time):
  - remote-full: 51/51.
  - ui-core: 80/80.
  - I did not re-run ui-v6 or settings. 11811595 doesn't touch their views; its only app changes are the
    controller's `dir`, the store validators and the remote controller.
- **Scratch:** T8 and T9 as quoted, against the real controller, remote-host and remote-controller.

---

## Round 3 (fixes in 95da91e8)

I read `git diff 11811595 95da91e8` (`remote-controller.js`, `tapgo-remote.test.mjs`, the lane doc and
CONTRACT_CHANGES). No Mac-side, protocol or native change is in it. I ran my own mutations against the new tests,
and one scratch test copied from the new harness (since deleted). Every edit was restored.

### Verdict: MERGE

The code matches the coordinator's round-2 rule. T8 and T9 are closed, and every condition is pinned by a test
that fails without it. Both documented risks are acceptable: each needs two rare events at once, and the bad
outcome is a cue the player can see. The one new issue, T12, is a minor UX cost: taps are dropped for about 3.75 s
after a refused tap. It is a one-line change and can ride along or follow. T13 and T14 are doc and test nits.

### The rule, checked against the code (`app/remote/full/remote-controller.js`)

- **The go was refused before it ran.** `:330` cleans up only for `TAP_CLEAN_ERRORS` (`:37`: `rate-limited`,
  `locked`, `not-trusted`). `actAck` now returns the ack, so `timeout`, `offline`, `failed`, a `false` answer and
  success never clean up.
  - I checked that each of those errors is produced before the act runs:
    - remote-host refuses `rate-limited` only at its budget / serial gates, before running;
    - the native `remote_server.cpp` refuses `rate-limited` at its op / heavy buckets and `admit`, before it forwards
      (`:2697-2717`), and `not-trusted` at the tier gate;
    - the page refuses `not-trusted` itself, before sending.
  - `locked` is never produced for a trusted act today (only for a control device's `cmd`), so listing it is
    harmless.
- **The mirrored cue is the tap's own.** `:142`: `!!c && c.id === id && (no index || c.index === index)`. A null
  cue is not "own".
- **The mirrored `status.go` is null.** `:142`: `&& !status.go`.
- **The page is still trusted.** `:139`, first in every loop pass.
- **Re-checked before every try.** All of the above is read inside the loop (`:137-150`). The waits come from
  `TAP_CLEAR_RETRY_MS`, and a non-`rate-limited` refusal of the `clearCue` stops it.

### Do the new tests model the feed delay and the clock?

Yes, well enough to trust:
- `tapgo-remote.test.mjs` wires the real controller (a cached engine whose warm-ups can be held open), the real
  `createRemoteHost` and the real `createRemoteController`.
- The Mac and the page share one fake clock. remote-host's ctl timer (`CTL_MIN_MS` 100 ms) runs only when the clock
  moves. `env.step` hands the page the frames published so far, so the page sees the cue and GO late, while acks
  arrive at once. That's the right direction of skew: in the app, ctl frames are throttled separately from acks.
- The refusals are real, not faked:
  - `refuseGo` flips remote-host's `tierOf` so its `tierError` refuses the `go` 'not-trusted' before it runs;
  - the rapid-tap test uses the real budget;
  - `holdGo` keeps a `go` on the wire past the page's timeout.
- **One gap:** the stale-frame race itself (a GO pressed inside the frame the clean-up reads) is not tested. It is
  the documented risk, so that's acceptable.

### Mutations (each restored; the three TAPGO files are 30/30 on the clean tree)

- R1, clean up after any failure: the held-`go` T8 test fails.
- R2, `timeout` added to `TAP_CLEAN_ERRORS`: the held-`go` T8 test fails.
- R2b, `offline` added to `TAP_CLEAN_ERRORS`: **nothing fails** (T14).
- R3, a null cue counted as own: the "no cue (Prev replaced it)" test fails.
- R4, no `status.go` check: the "GO waits on the Mac" test fails.
- R5, the index not compared: the "same song at its other place" test fails.
- R6, the id not compared: the "no index" test fails.
- R7, clean up after a `false` answer: the T10 test fails.
- R8, no tier check: the T11 test fails.
- R9, no retries: the rapid-tap test fails.
- R10, give up at once when the feed doesn't show the tap's cue: the rapid-tap test fails, so the re-check is
  needed.
- R11, no in-flight guard: the in-flight test fails.
- R12, the guard released before the clean-up: **nothing fails** (T14).

### T12 (minor): after a refused go the clean-up can't apply, new taps are dropped as "busy" for about 3.75 s

- **Where:** `remote-controller.js:148` (the loop always runs every `TAP_CLEAR_RETRY_MS` wait when the state isn't
  "own"), inside the `'tap'` guard (`:319-330`).
- **Why:** when the feed shows someone else's cue, a GO waiting, or no cue, the loop waits out every retry:
  250 + 500 + 1000 + 2000 ms. All that time the guard is held, so every switch tap from that iPad is dropped with a
  `busy` hint.
- **Repro** (scratch test on the new harness): the iPad taps 6, the Mac takes a PC cue on 9, and the iPad's `go` is
  refused. Taps on 11 every 500 ms then went `+900 busy, +1400 busy … +3900 busy, +4400 sent`.
- **Cost:** a player who taps again a second later (once the budget has refilled) gets nothing, repeatedly.
- **Suggested fix:** keep re-checking a non-"own" state only until the feed is fresh, then stop. For example,
  `if ((!own && i >= 1) || i >= TAP_CLEAR_RETRY_MS.length) return false;` (one 250 ms wait, over two ctl frames),
  and keep the full schedule only for a `rate-limited` `clearCue`. I tried exactly that line temporarily: all 13
  `tapgo-remote` tests still pass, and in the repro the next tap went through at +900 ms. Restored.
- **Keep the guard held through the clean-up** (don't apply R12): while it is held, the iPad can't re-tap the same
  cold song and have a late `clearCue`, read off a stale frame, cancel its own new GO.

### T13 (nit): the stale-frame risk is a little wider than the doc says

- `TAPGO-LANE.md:102` says the window is a GO pressed "by another device or the Mac player". The same window also
  covers **this iPad's own** GO button (`act go`) or Next (`cmd nextSong`, which GOes the cue). These are not behind
  the `'tap'` guard, and Next is the natural press after a "busy" hint.
- It's the same size of window (one ctl frame plus transit, at each try) and the same outcome (a cold GO cancelled).
- Say so in the doc. A code fix isn't worth it without the Mac-side "clear only this cue" op.

### T14 (nit): two choices the tests don't pin

- **R2b (`offline` in the list) passes.** That is low-risk today: an offline page can't send the `clearCue`, and
  the loop stops on the first non-`rate-limited` refusal. Still, `offline` after a socket close can mean "sent and
  maybe ran", so a test with a `go` answered `offline`, then a reconnect, would keep it out of the list on purpose.
- **R12 (the guard released before the clean-up) passes.** If T12 is fixed by shortening the wait, add a test that
  a re-tap during the clean-up is dropped. Otherwise someone may "fix" T12 by releasing the guard.

### The two documented risks: acceptable

- **A cue left behind after a timeout, `offline`, a failure or a `false` answer.**
  - I looked for a worse case: a `go` lost on the wire (it timed out, never reached the Mac), or a `go` replaced by
    an Edit select (`false`; selectSong keeps the cue).
  - Either way the stray cue persists until the next tap, Next or GO. It is visible on the Mac (GO reads
    "Go · <song>" with ✕) and on the iPad chip.
  - It never plays on its own, and the next switch-mode tap drops it. That is the safe side, as the doc says.
- **A GO pressed within one stale feed frame.**
  - It needs a `go` refused by the budget or tier (rare), and then a GO, Next or footswitch on that exact cold cue
    within about 100 ms plus transit of a clean-up try. Each try only happens while the feed shows "own cue, no
    GO". See T13 for the iPad's own presses.
  - A ready song is never hurt: its switch starts at once, so `dropPendingGo` is a no-op.
  - I found no case where the clean-up can touch a cue or GO on another song or entry: id, index and `status.go`
    are all checked on every try.

### Round 3 checks

- **Unit tests:** `tapgo-remote.test.mjs` + `full-controller.test.mjs` + `tap-go.test.mjs`: 30/30.
  `test/unit/remote/*.test.mjs`: 219 pass, 0 fail, 5 skipped.
- **Mutations:** R1–R12 as above.
- **Browser** (ports checked free first): remote-full 51/51. Not re-run: ui-core, ui-v6 and settings. 95da91e8
  changes only `remote-controller.js`, tests and docs, and ui-core passed on 11811595.
- **Line length:** no line over 120 characters in the changed code, tests, lane doc or this file.
