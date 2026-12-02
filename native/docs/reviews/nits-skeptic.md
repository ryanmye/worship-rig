# NITS: skeptic review (2026-12-02)

Lane `lane-nits` (worktree `/home/claude/wt-nits`), base origin/v2-native `cbeea867` (unmoved during the review),
builder tip `3055980b`. Reviewed: the whole lane diff (`cbeea867..3055980b`), against CLAUDE.md, RESUMABLE.md,
SESSIONS.md, `nits-triage.md`, CONTRACT_CHANGES "NITS: remote-lane nits", REMOTE-FULL §4.9 / §4.10 / D56 "The race",
`chart-history-skeptic-2.md`, `reserve-followups-skeptic.md`, and DECISIONS D52, D55, D56.

**Verdict: MERGE AFTER FIXES. The fixes are made on the lane** (commits `nits-skeptic: …`): two real defects, K-1 in
N-9 and K-2 in R2-N3's delivery. Each has a ctest that failed on `3055980b`. The rest of the lane holds up. The full
remote stays off by default, v1 (D34) is untouched, and no METER file is touched.

## Fixes (on the lane)

### K-1 (N-9): devices lowered in one batch were trimmed one at a time, so the first paid for the next

`retrimAfterTier` ran its three caps (token, address, global) device by device, in batch order. One Make control
lowers several devices in one batch: the approver, then every phone it allowed (D52 `dropApprovedBy`). "Phones can
approve" off and idle expiry do the same. The first device in the batch was trimmed for an address or room overshoot
that the next device caused, before that device's own per-token trim removed the overshoot.

- PoC (ctest "nits-skeptic K-1", all on 127.0.0.1): B is trusted by the Mac and holds 3 sockets. A was allowed by
  B's phone and holds 5. C is a band phone with 2. Make control on B lowers B, then A. The address then holds
  3 + 5 + 2 = 10 non-trusted sockets of its 8, and A alone is 2 over its own 3.
  - **Before:** B kept **1 of 3** (its 2 extra sockets went, **0/2** open), and A was then trimmed to 3 anyway. The
    address ended at 6 of 8, and B lost 2 sockets for nothing.
  - **After:** B **3/3**, A 3 (its oldest), C 2/2. The address is at 8 of 8.
- Fix: every lowered token is trimmed in the same pass, one cap at a time: each token's own cap, then each address,
  then the room outside the reserve. Each close takes the newest socket of the lowered token holding the most there.
  With one device this is exactly the builder's newest-first order, so the builder's two N-9 ctests still pass
  unchanged. It still never closes a non-lowered device's socket, and never a socket with a PANIC queued.

### K-2 (R2-N3): the split pieces were dropped by the 256 KB per-socket out cap

The server drops a socket whose unsent queue passes `kMaxOut` (256 KB). Only a base (snapshot or catch-up) raised
that cap; a patch never did. R2-N3 sends a CJK chart save as 2 patches of 197 + 393 KB, published back to back, and
a control-character save as 2 × 393 KB. A phone's socket buffer can't take that at once, so the rest overran 256 KB
and the server dropped the socket. Before the lane, the same save was refused at publish and the phones fetched a
snapshot, whose cap does rise. So on a real link the lane turned "fetch a snapshot" into "dropped, reconnect, catch
up".

- PoC (ctest "nits-skeptic K-2"): 4 KB server send buffer, 16 KB phone receive buffer, patches of 400 + 200 KB.
  - **Before:** **0 of 2** patches arrived, and the socket was dropped (EOF).
  - **After:** **2 of 2** arrived on the same socket. The phone then got 4 more 500 KB patches while it kept
    reading.
- This was already true before the lane for a single patch between ~256 and 512 KB: an emoji or `"`-heavy 64 K
  chart save is 393 KB. The fix covers that case too.
- Whether a real Mac → iPhone Wi-Fi socket overruns is my inference, not a measurement. It depends on the macOS send
  buffer (128 KB by default, as far as I know) and on autotuning. The loopback test with small buffers stands in for
  it, the same way the round-6 tests use `sendBufferBytes = 4096`.
- Fix (`v2Dispatch`): for a patch that would take a live socket's queue past `kMaxOut`, the cap rises to
  queued + patch + `kMaxOut`, as it does for a base. This happens only when the socket has kept up (≤ `kMaxOut`
  queued), and `flush` drops the raise once the queue drains.
  - A socket that stops reading still goes, now at about 1 MB queued at most (256 KB + 512 KB + 256 KB), which is
    within what a snapshot already allows (4 MB + 256 KB).
  - The same ctest checks this: a socket that never reads, sent 4 × 500 KB, got fewer than 4 and was dropped.
- A patch can't be built to pump memory: the page writes patches (Mac edits, or remote ops through the heavy bucket
  at 2/s), and a dropped socket has to authenticate again.

### Tests added (pass before and after: regression guards for the questions asked)

- **Tier ping-pong at the trusted ceiling:** D holds 8 trusted sockets and X holds 3. Over 3 rounds, X is raised
  (Allow), then made Control. Raised, X keeps its 3 (S-4: open sockets are never closed), giving 8 + 3 trusted.
  Every newcomer of X or D is refused while over the ceiling, X never passes 3, and D never loses a socket.
- **Demotion during auth:** a trusted device opens 7 sockets from another thread while Make control lands, in 4
  timings. It always ends within its 3.

## N-9 (`retrimAfterTier`): the adversarial questions

- **Closing another device's sockets.** Only sockets of a lowered token are ever candidates (`mine`). A device can
  cause tier notices in four ways:
  - Lower itself (Trust want less / Drop): only itself.
  - Cascade to the phones it approved, when it lowers itself or the Mac lowers it. Those phones then sit under the
    ordinary non-trusted caps, and lowering them was already that device's power under D52.
  - As an approver, Allow a request as "charts": a Control → Charts move. The target is non-trusted before and
    after, so it is already within the caps and nothing closes. The one exception is N-8's off-by-one slot, which
    could close the target's own newest at most.
  - A Control device can change no one's tier.
  - So no client can make the server close a socket of a device that was not lowered. K-1 also stops one lowered
    device paying for another.
- **A queued PANIC.** Skipped, same rule as `capTokenSockets`: `v2Pending_` is read under `mu_`, and `v2Dispatch`
  runs before the turn hands `v2Pending_` out. Closing a socket also never drops its queued PANIC (that happens only
  on device removal, `purgePending`). A v1 PANIC sits in `pending_` and isn't tracked per socket; the same is true in
  `capTokenSockets`.
- **The Mac page's own socket.** There is none: the page talks through `v2Hook_` / `publishV2`, in process. The
  builder's "the page's own socket kept" means the phone page's oldest socket.
- **Cost.** It runs only in a turn whose batch has a Tier item. It is O(n · (D + keys)) for the passes, plus
  O(over · n) for the closes, with n ≈ 40 sockets at most and D the lowered devices. Negligible.
- **Iterator safety.** `closeOne` → `wsClose` / `respond` → `flush` only set flags (`closing`, `dead`) and append to
  `out`. Nothing erases from `clients_` or touches the registry. `v2Dispatch` also runs inside `v2Base`, which is
  called from `onWs` during the read loop, from the deferred-base loop and from `reserveAdmit`'s pre-reads. All of
  those index or range over `clients_` without the trim growing or shrinking it. `v2Base` re-checks
  `c.dead || c.closing` after its dispatch, and `onWs` skips messages on a closing socket. `mu_` is never held
  around `v2Dispatch` (it is taken inside), so there is no self-deadlock.
- **S-4.** Trusted sockets stay outside the 24, with a ceiling of 8 that only refuses newcomers. Retrim never closes
  a trusted socket: the device was raised, so it isn't in `lowered`.
- **Raised past 8.** A raised device brings at most 3 sockets (it was non-trusted, so `capTokenSockets` held it
  to 3, and K-1 holds it there across demotions). While the trusted total is past 8, every trusted newcomer is
  refused. So the bound is 8 + 3 × (devices raised while at the ceiling), each raise a Mac Allow or a rate-limited
  phone approval (`approvalsPerHour`). Ping-pong doesn't grow it (ctest above). It is safe and bounded.
- **Demotion during auth.** The registry changes under `mu_` on the Mac's thread.
  - If an auth sees the new tier, `capTokenSockets` trims it.
  - If it sees the old tier, the Tier item is in this turn's or the next turn's batch (the outbox swap comes after
    the reads, and `wake()` follows every change), and retrim trims it there.
  - Either way it ends within the caps (ctest above, 4 timings).
- **Order inside a turn.** Newest-first, while `capTokenSockets` closes oldest-first (its newcomer is the live
  one). After a demotion there is no newcomer. Newest-first keeps the page's first socket, but it may keep a zombie
  socket (a phone that slept) over the live reconnect. The live tab then gets 1013 and retries with backoff, and its
  reconnect's auth closes the oldest (the zombie). This heals itself in one retry. I'd keep it; noted only.
- **Stress** (ASan + UBSan Debug, `taskset -c 0,1` plus one busy loop on CPU 0, 20× each):
  `hostkit-remote-switchon-a` (with the 4 nits-skeptic cases and the builder's 2) **0/20**, `hostkit-remote-reserve2`
  **0/20**, `hostkit-remote-round7` (the reserve) **0/20** failed.

## R2-N3 (remote-host.js `splitPatch`)

- **Older pages.** The pieces are plain `set` / `del` entries. `applyMirror` → `setIn` takes
  `…chartHistory.list.<i>`, appending at `i == length`. The builder's tests apply every piece through the real
  phone store (`app/remote/full/remote-store.js`) and compare with the Mac's song: equal. The basic page (v1, D34)
  never sees v2 patches (it reads the server's v1 view), so it is unaffected.
- **States between pieces.** Every one is valid but briefly behind:
  - A whole song goes first without `chartHistory`, so History hides for a moment.
  - A chart save goes as the chart first, then the history.
  - A long history goes as a prefix with `pos` clamped, then the remaining versions, then `pos`.
  - **Undo mid-split is safe:** `chartHistory` names the version shown (remote-ops "stale"), so a step from a
    clamped `pos` is refused 'stale', never applied to the wrong version. With no history at all, nothing can be
    pressed.
  - Every piece is published synchronously in one loop, so nothing else on the feed comes between them.
- **Seq.** Consecutive, the same `by` / `cause` on each. A phone that misses one sees a gap and asks for a snapshot. A
  reconnect with `have` = a middle seq catches up on the rest from the feed. `host.seq` ends at the last piece.
- **Sizes** (my probe, `scratch/nits-skeptic/probe-n3.mjs`, a 64 K chart saved by a remote after the Mac's own):

  | chart | patches |
  |---|---|
  | ASCII | 1 × 196 941 B |
  | emoji | 1 × 393 558 B |
  | CJK | 196 716 + 393 496 B |
  | control characters | 393 321 + 393 401 B |

  Every patch is under 524 288 B. Patches that fit are byte-identical to before: the same object, key order and
  `feedFrame`, and `seq` is bumped once.
- **A version over 512 KB on its own** is reachable only with a crafted chart object carrying huge unknown fields:
  `text` is capped at 65 536 units, which is at most 393 KB even as `\u00XX` escapes.
  - `splitPatch` returns null, the patch goes whole, and the server refuses it. Phones see the gap and fetch a
    snapshot, as before the lane.
  - If that snapshot is itself over 4 MB, see S-A.
- **Cost on the Mac thread.** The history head search stringifies the head for each k. For a real history (3 pinned
  versions) it takes ~10–25 ms. A synthetic 20 × 393 KB history takes 227 ms, but the history cap of 131 072
  characters makes that unreachable. Noted only.
- **K-2 above:** the split only reaches a phone with the out-cap fix.

## R2-N2 (`showing` counts `settings.currentSongId`)

- **Right under D56.** The phone page's own `showing` already counts `ctl.status.songId`, which the controller sets
  to the song being selected at the start of a load (`applySong` → `setStatus({loading:true, songId:id})`). Before
  the fix, the Mac's check was narrower than the page's. Now they agree, so a steady-state write to the current song
  is asked about on the page first and takes no `need-confirm` round trip.
  - The Perform chart pane and the v6 chart view show `currentSongId`. Edit shows the current song's panels, not
    its chart, but asking there is still a misclick guard on the song that comes up on screen.
- **Stale `currentSongId`.** A deleted song or a trial id fails `hasOwn(songs, id)` before `showing`, so nothing is
  asked and the write fails as before.
- **Bypass.** None. With song A playing and B current, a write to A asks (`songState(A)` is 'playing') and a write to
  B asks (current). The builder's test "R2-N2" checks both, plus a third song that doesn't ask. It's no security
  step either way: D56 calls it a misclick guard.

## R2-N5 (`canStep`)

`canStep` uses the same `historyTarget` that the step itself uses.

- An empty history, or one with no valid `list[pos]`, gives undefined, so both buttons are off.
- At `pos` 0 with no `from`, Undo is off. At the end, Redo is off unless some version was made from the one shown.
- Lock still disables both.
- The builder's tests cover the reorder case (Redo was on with nowhere to go) and a plain run of saves.

## Triage honesty

- **Moved items.** Every reason checks out against the code:
  - R2-N1 is a budget-planner change.
  - R2-N6 is cosmetic Swift that isn't built here.
  - N-2 is reasoned only.
  - N-3 is in the /22 class.
  - N-5 changes the strike bound.
  - N-6 is a CI workflow change.
  - N-8 is one slot for one turn.
  - Each has a BACKLOG line.
- **R2-N7 "no longer applies":** true.
  - `watchBuild` (views review, `adcc8dc0`, 2026-11-29) predates D56 (`3ee537ce`, 2026-11-30). The full remote
    has never shipped (it is off by default and 2.0 is untagged), so no pre-D56 page exists without it.
  - The build id is the version plus the core's git sha. A no-git build falls back to the executable's mtime.
- **S-A was understated** (corrected in `nits-triage.md` and BACKLOG). The chart history goes to the phones too, and
  every version is a whole copy, up to `HISTORY_BUDGET_CHARS` = 500 K characters across the library. A library
  edited in Chinese a lot therefore reaches the 4 MB snapshot with about 270–400 all-Chinese charts, not 450–1 300.
  When it does, the phones never load and nothing tells Ryan why.

## Gates (tip after fixes)

On `5acdbb64` (the fixes; this report's commit adds only docs). ccache, one suite at a time, build dirs deleted.

- hostkit (`rig_hostkit_tests`, `rig-hostkit`, `rig-remote-dev`), `ctest -R hostkit`:
  - g++ Release: **33 / 33**, 0 warnings.
  - clang++-20 Release, `-Werror`: **33 / 33**, 0 warnings.
  - g++ Debug, ASan + UBSan: **33 / 33**, with no sanitizer report.
- Stress: the three suites above, **0 / 20** failed each, with no sanitizer report.
- The full ctest was not run. Nothing outside hostkit changed: `remote_server.{h,cpp}` and the hostkit tests only.
- JS (`tools/cloud/gates.mjs`, `PLAYWRIGHT_BROWSERS_PATH=/root/.cache/rig-pw`, `UI6_PURITY_BASE=origin/v2-native`,
  with only the Release build dir present):

  | suite | result |
  |---|---|
  | unit | 1180 pass / 0 fail / 17 skip |
  | remote | 30 / 30 |
  | remote-full | 49 / 49 |
  | shell-unit | 500 / 500 |
  | chart | 47 / 47 |
  | settings | 134 / 134 |
  | ui-v6 | 98 / 98 |
  | ui-v6-edit | 51 / 51 |
  | edit-v2 | 120 / 120 |
- Fixtures: `git status` of `native/golden`, `native/core/tests/fixtures` and `test/fixtures` is clean.
- Files not touched: METER's (`remote-mac.js`, `40-bus.js`, `RigBus.swift`, `bridge-engine.js`), v1's
  `app/remote/index.html`, and `LANE.md` is kept.
- origin/v2-native is still `cbeea867`, so no rebase was needed.

## Questions for Ryan

1. **S-A (snapshot size against Chinese charts).** For Ryan:
   - The phones copy your whole library when they connect, and that copy has a 4 MB limit. Chinese text takes 3
     bytes a character, so a library of roughly 270–400 all-Chinese chord charts that have each been edited a few
     times would pass it. The phones would then never finish loading, with no message.
   - Options: (a) raise the limit to 8 MB (more memory per phone while it loads); (b) a clear "library too large
     for the remote" message in Settings; (c) leave it for 2.0.x.
   - Default if you don't answer: (c) plus (b) in 2.0.x.
2. **K-2's 1 MB per-socket bound.** A phone that stops reading now keeps up to ~1 MB queued for one big patch (it
   was 256 KB, while 4 MB was already allowed during a snapshot). Default: keep.
