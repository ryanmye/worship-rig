# K2CI skeptic review

Scope: every K2CI / K2CI-FIX commit in `62529b3f..f53eeed1`. The server change is `7888b072`
(`native/core/src/hostkit/remote_server.cpp`, three hunks). The tests are in `test_remote_v2_server.cpp`. Docs:
CONTRACT_CHANGES `## K2CI`, the REMOTE-FULL out-queue row, `K2CI-LANE.md`, `K2CI-FIX-LANE.md`. Reviewed on the Mac
mini (macOS 27, M4) in the worktree `wt-k2ci-review`, branch `review-k2ci` (detached from `f53eeed1`). Line numbers are
at `f53eeed1`; the server file is unchanged on `review-k2ci`.

## Verdict: MERGE AFTER FIXES

The code does what it says. The patch-path arithmetic is right, and the cap can't grow without limit. Two of the three
server hunks were covered by tests, and the third is covered now (my test, below). What must change before switch-on is
the stated bound: "a socket that stops reading goes at ≤ ~1.5 MB" is true only for the patch path. After any base, a
socket's cap is the base's, up to 6 029 312 B, and patches fill it (measured). Ryan's K-2 default ("keep the 1 MB
bound") is being decided on the wrong number, and K2CI moved the patch path from 1 MiB to 1.5 MiB without his answer.
Neither fix is a code change: correct the docs, and get Ryan's decision on the numbers below.

## The memory bound (question 1)

### What the code allows

- `flush` (`remote_server.cpp:1557-1558`) drops a socket once `out.size() > cap`, and resets the cap only when
  `out.size() <= kMaxOut`. Every append to `c.out` is followed by a `flush`: `wsSend`, `wsClose`, the pong
  (`:1898`), the close echo (`:1903`), both base paths (`:2398-2400`, `:2508-2509`) and `respond`. The held meter
  message goes in inside `flush`, before the check. So no queue goes past its cap at a check, and nothing grows without
  limit.
- Patch path (`:2414-2417`). The cap rises to `q + p + kMaxOut` while `q + p <= kMaxOut + 2 × publishMax`. The highest
  cap a patch can set is therefore `kMaxOut + (kMaxOut + 2 × publishMax)` = 262 144 + 1 310 720 = **1 572 864 B**. The
  `<=` and the drop's `>` make that exact: a queue of exactly 1 572 864 B is kept. Before K2CI the rise needed
  `q <= kMaxOut`, so the cap was at most `2 × kMaxOut + publishMax` = 1 048 576 B.
- Base path (`:2393` for a page snapshot, `:2507` for a catch-up or cached base). The cap is *set* to `total + kMaxOut`.
  `total` is the snapshot (≤ `snapshotMax`, 4 MiB) plus the ring after it (≤ `ringBytes`, 1 MiB, `Feed::addPatch` pops
  past it) plus the ctl (≤ `publishMax`). So the cap is at most 4 194 304 + 1 048 576 + 524 288 + 262 144 =
  **6 029 312 B**. The cap stays until the queue is ≤ `kMaxOut`, so a slow reader that got a base keeps that cap while
  patches fill it. A patch's `std::max` never lowers it.
- So the true per-socket worst case is **6 029 312 B** (base path). The patch path alone is 1 572 864 B. Both are
  queued payload bytes. Frame heads are inside the cap.
- Socket limits (`remote_server.h`, `remote_service.h`): at most 8 paired tokens (`maxTokens`, the 9th evicts the least
  recently used). Each non-trusted token has at most 3 authed sockets (`kMaxSocketsPerToken`), with 8 per address
  (`kMaxPairedPerIp`) and 20 in all outside the reserve (`maxPairedNonTrusted()` = 24 − 4). Trusted authed sockets
  live outside the 24, at most 8 (`kTrustedExtra`). Overflow sockets (`kOverflow` 2) can't be live until they
  authenticate, and then they count as above. So at most **28 live v2 sockets**: 20 non-trusted and 8 trusted.
- In aggregate (each socket has its own copy: `c.out` is a `std::string` per client, `:187`; the REMOTE-FULL row's
  "shared refcounted chunks" is not what the code does):

| | per socket | 28 sockets (all) | 20 sockets (non-trusted only: what a code holder or a sniffed token, D53, can open) |
|---|---|---|---|
| patch path, K2CI | 1 572 864 B | 44 040 192 B (42 MiB) | 31 457 280 B (30 MiB) |
| patch path, before K2CI / Ryan's 1 MB | 1 048 576 B | 29 360 128 B (28 MiB) | 20 971 520 B (20 MiB) |
| base path (unchanged by K2CI) | 6 029 312 B | 168 820 736 B (161 MiB) | 120 586 240 B (115 MiB) |

  Not counted above (from reading the code, not driven): a socket closed for a socket cap (`capTokenSockets` → 1013)
  is `closing`. It is no longer counted against the 20 (`authedSock` excludes `closing`), and it keeps its queue until
  `closeBy` (5 s). Churn can therefore hold some extra queues briefly. The base buckets limit it (cached: burst 3,
  then 1 per 2 s, per device).

### PoC (committed: suite `hostkit-remote-k2ci-bound`, skipped by default)

Run it with `rig_hostkit_tests -ts=hostkit-remote-k2ci-bound --no-skip`. It is not a ctest entry: `rig_test_suites`
doesn't pick up a suite name followed by `* doctest::skip()`, which is fine for a PoC. The method is in the comment above the suite.
In short: a socket that has read everything stops reading, and from then on the frames queued for it are known exactly.
The kernel's share is FIONREAD (a lower bound) plus at most the server's 4 KB send buffer, with 8 KB of slack allowed.
Whether the server still holds the socket is asked with a PANIC, which reaches the page only from a held socket, and a
"dropped" answer is confirmed by reading to EOF. On macOS loopback the kernel takes a lot (~320 KB, growing for a while
after each publish, even with `SO_RCVBUF` 4096 set before connect), so each step waits for FIONREAD to settle.
Apple clang Release results:

| case | result |
|---|---|
| PoC 1: fill to the rise line, then `kMaxOut − 20` | held at a queue of **≥ 1 562 146 B** (bound 1 572 864; the gap is the K estimate). One more piece: dropped (EOF) |
| PoC 2: 1 KB short of the line, then one piece | dropped: past the line there is no rise |
| PoC 3: 6 non-readers, seeded random sizes (2 KB / 64 KB / ~256 KB / ~512 KB) | most held: 1 554 030 B (upper estimate); each dropped in the end; never above 1 572 864 + slack |
| PoC 4: the largest base (4 MiB snapshot + 2 × 512 KiB ring + 512 KiB ctl), then patches | held at **≥ 6 014 444 B** (cap 6 029 312); one more piece: dropped. Process footprint +6.06 MB |
| PoC 5: 7 non-readers on 127.0.0.1 (full page on), all filled to the patch cap | 7 of 7 held, **≥ 10 934 686 B** queued in all (≈ 1.56 MB each) |

The same PoC against the pre-K2CI patch rule (hunk 2 reverted, uncommitted) gives PoC 1, 2 and 5 failing: the socket
is dropped at the 1.25 MB step, and 0 of 7 are held in PoC 5. PoC 3's most-held was 849 970 B, which matches the old
1 MiB cap minus the kernel's share.

### Can anything exceed the bound, or grow without limit?

- No sequence of publishes takes a queue past its cap: the PoC drove both caps to within the K estimate, and every
  append path ends in the `flush` check.
- No ratchet: a patch's rise is `std::max` with a ceiling. A base *sets* the cap (it can lower it: see N2), and the
  base cap is bounded by the feed's own limits.
- No time limit. The raised cap lasts as long as the queue stays above `kMaxOut`. The 60 s idle timeout (`:704`) counts
  only what the *client* sends, so a client that pings and reads slowly holds its 1.5 MB (or base-sized) queue
  indefinitely. See question 3.
- Reconnects: a dropped socket's queue is freed. A new one costs a base token (cached: burst 3 per device, then 1 per
  2 s) and counts in the same socket caps. Steady-state growth is bounded by 28 × cap, plus the closing sockets above.

### Ryan's "keep 1 MB": what it would take, and what breaks

- The one-line way: lower the rise line to `kMaxOut + publishMax`, which gives cap ≤ `2 × kMaxOut + publishMax` =
  1 048 576 B, and keep F2 (one flush per base). Measured locally (uncommitted):
  - K2CI's pair case fails 3/3 in its **2 × 500 KB** phase: `w` is dropped with 4096 B received. 2 × 393 KB passes
    on this Mac, because the kernel took enough. With little kernel room it is borderline: it needs the kernel to take
    ≥ ~18 KB at once.
  - nits-skeptic K-2, the catch-up case and my Snap-`more` case pass.
  - So a phone on a small send buffer that gets two near-`publishMax` R2-N3 pieces in one turn is dropped and must
    reconnect and catch up. With the 1 MiB ring that works: it costs a reconnect, not data.
- Keep both pieces *and* 1 MiB: lower `publishMax` to 256 KB (`2 × 256 KB + 2 × 256 KB` = 1 MiB). That means
  `remote-host.js` `PATCH_MAX_BYTES` (R2-N3) cuts smaller pieces: more pieces per big chart save, same total bytes.
  This touches app/js (not this lane).
- Or make the aggregate small instead of the per-socket number: share frame buffers between sockets (refcounted, as
  the REMOTE-FULL row already claims). Then 20 slow phones holding the same 1.5 MB of patches cost ~1.5 MB, not 30 MB.
  This is a bigger change.
- None of these touch the base path's 6 MB, which is pre-existing and the larger number. If Ryan's "1 MB" was meant
  per socket in every case, the base path doesn't meet it today either, and never did.

## Correctness of the cap rule (question 2)

- Off-by-one at the top: none. `<=` in the rule and `>` in `flush` give exactly 1 572 864 B, and PoC 1 held a queue at
  the cap.
- Off-by-header at the bottom (N1): the rise needs `q + p > kMaxOut` counted in payload bytes, while the queue holds
  `q + p + head` (4 or 10 bytes). A patch with `q + p` in `(kMaxOut − head, kMaxOut]` gets no rise, and the socket is
  dropped if the kernel takes nothing at that moment. It is a 10-byte window, and it was there before K2CI.
- Does a rise stick after its patch drained? Not past the drain: `flush` resets the cap the first time the queue is
  ≤ `kMaxOut`. While the queue stays above that, the cap stays up, whichever message raised it. That is by design, and
  it is what a slow reader exploits (question 3).
- Bases: F2's single flush is correct. Frames are queued in order and the drop check runs once with the whole base in.
  A base *assigns* the cap (`:2393`, `:2507`) and ignores what is already queued (N2). A socket behind by more than
  `kMaxOut` that asks again (hello on the same socket, `get snapshot`) is dropped at its base. This is pre-existing,
  rare (a page asks for a base after a gap, not while behind), and costs a reconnect.
- Catch-up: covered by the K-2 case and the catch-up case. Both fail with hunk 3 reverted.
- Reserve rules: the D52 / D53 / D55 / D56 items are admission, approval and edit-flow decisions. None of them read
  `out` or `outCap` for an authed WebSocket. `stalled` / `slow` / `idle()` apply only to unpaired and kept-alive HTTP
  sockets. D55 / D56 chart writes are how big patches come about; their size is bounded by `publishMax` as any patch.
- Close paths: a `closing` socket gets no more dispatches (`:2386`). Its queue drains or dies at `closeBy` (5 s).
- 60 s idle timeout: inbound only, so a real page (ping every 10 s) is never cut while draining a big base. The tests'
  50 s cap stays under it, and the pair case pings before each pair.

## Hostile or broken LAN clients (question 3)

- **Never reads:** dropped once its queue passes its cap. With little traffic (a quiet Mac) it simply holds its base
  queue (up to the library size + ring + ctl + 256 KB) for as long as it sends a ping every < 60 s. That is
  pre-existing.
- **Reads slowly on purpose:** it keeps the queue just above `kMaxOut` and the raised cap stays: 1.5 MB per socket from
  patches (was 1 MB), up to ~6 MB after a base. There is no time or rate limit on a raised cap (N3).
- **Many sockets:** the caps above bound it. 20 non-trusted live sockets is 30 MiB on the patch path (was 20 MiB) and
  115 MiB on the base path (unchanged). A charts-level device (D52) can make the Mac publish big patches (chart saves)
  to fill those queues at its op rate.
- **Pair spam:** at most 8 tokens exist, and pairing a 9th evicts the least recently used non-trusted one. That limits
  memory but lets a code holder push phones out. It is pre-existing and outside K2CI.
- **Verdict on question 3:** K2CI's marginal gift to an attacker is +512 KB per socket (+10 MiB over 20 sockets). The
  base path was already the larger lever. On a Mac mini this is not a memory risk (guess: the app's own footprint is
  hundreds of MB), but the docs should say the real numbers.

## Do the tests prove what they claim? (question 4)

- **Hunk reverts** (one at a time, uncommitted, restored with `git checkout --`; Apple clang Release, suites
  `hostkit-remote-switchon-a,hostkit-remote-v2*`):
  - Hunk 1 (page snapshot `more`, one flush): **no test failed** (87/87 passed). This was a gap. I added
    "K2CI review: a page snapshot that comes with later pieces …" (suite `hostkit-remote-k2ci-review`). It fails 3/3
    with hunk 1 reverted (phone dropped, 0 patches) and passes 3/3 with it.
  - Hunk 2 (the rise line): the K2CI pair case fails (`w.eof` at :4685, :4686).
  - Hunk 3 (v2Base, one flush): nits-skeptic K-2 (`s` dropped at its catch-up, :4631, :4632) and the K2CI catch-up
    case (:4726-4728) fail.
- **K2CI-FIX test changes:** nothing that matters was weakened.
  - `waitForProgress` returns at EOF, so a drop can't hide behind it. A lost patch shows as a 15 s stall, then a
    failed check. All four pieces are compared whole and in order.
  - The K-2 case's second half now publishes each 500 KB piece after `w` has the last one. It no longer exercises "a
    reader behind when the next piece arrives", but the pair case does that, in one turn.
  - Its non-reader check went from `< 4` to `< 6`. That is correct: it now really gets its 2 catch-up pieces, where
    before it was dropped at hello and the check was vacuous.
- **15 s stall / 50 s cap:** they can't hide a drop or a loss. They can hide a server-side stall of up to 15 s (N4):
  `maxGapMs` is only printed, never checked.
- **Small test nit (N5):** in the pair case `REQUIRE(!w.waitFor("\"pong\"", 20000).empty())` (:4672) searches all
  of `texts`, so for the second pair it finds the first pair's pong and does not wait. It is harmless (the ping is
  read before the publish either way), but it doesn't do what it says.

## Findings

S (must fix before switch-on; none is a code change):

- **S1** The stated bound is wrong. CONTRACT_CHANGES `## K2CI` ("its queue never above ~1.5 MB … a base allows 4 MB +
  256 KB"), the REMOTE-FULL out-queue row (`REMOTE-FULL.md:435`: "4 MB cap while a snapshot is queued", "goes at
  ≤ ~1.5 MB", "shared refcounted chunks") and the comment at `remote_server.cpp:2410-2413` should say the following.
  The patch path's cap is 1 572 864 B. A base's cap is `total + kMaxOut`, up to 6 029 312 B, and it holds while
  patches arrive. The queues are per-socket copies. The worst case over the 28 live sockets is 42 MiB (patch) or
  161 MiB (base). Ryan is deciding K-2 on these numbers.
- **S2** Ryan's K-2 default is "keep the 1 MB bound", and K2CI raised the patch path to 1.5 MiB pending his answer.
  Record his decision before switch-on. The options and their cost are above: the 1 MiB line drops a slow phone on
  two ~500 KB pieces in one turn; `publishMax` 256 KB keeps both pieces under 1 MiB; shared buffers cut the
  aggregate.
- **S3** (done on `review-k2ci`) hunk 1 of `7888b072` had no test. Merge `d44b4c97` with K2CI.

N (nits):

- **N1** `remote_server.cpp:2414`: the rise is decided in payload bytes but the queue holds frame heads: a 4-10 B
  window where a keeping-up socket gets no rise and can be dropped. Count `frameOf(p)` (pre-existing).
- **N2** `remote_server.cpp:2393`, `:2507`: a base *sets* the cap to `total + kMaxOut` and ignores the queue already
  there. A socket behind by more than `kMaxOut` that asks for a base is dropped. `std::max(c.outCap, c.out.size() +
  total + kMaxOut)` would be consistent (pre-existing).
- **N3** No time limit on a raised cap, and the idle timeout counts inbound only (`:704`): a slow reader holds 1.5 MB
  (or ~6 MB after a base) per socket indefinitely. Consider dropping a socket whose queue has stayed above `kMaxOut`
  for N seconds without falling below it, or a server-wide budget for raised bytes.
- **N4** `waitForProgress` (test :~214): `maxGapMs` is reported but never checked, so a 10 s server stall would pass.
  A loose bound on an idle box, or a log line that CI greps, would catch a regression.
- **N5** Test :4672: the pong wait finds the first pair's pong.
- **N6** (guess, not measured) `c.out.erase(0, n)` (`:1539`) moves the whole remaining queue on every partial send,
  and `std::string` keeps its capacity after a peak. A slow reader with a 1.5-6 MB queue costs a memmove of that size
  per send, and the socket keeps its peak allocation (touched pages stay resident) for its lifetime. A ring or chunk
  list would fix both.
- **N7** (out of K2CI's scope, same class as K-2) Broadcasts (ctl, ev) and replies (`replyV2`, up to `publishMax`:
  bankSong previews, get packs) get no rise (`:2403`, `:2429`). One over ~256 KB + the kernel's share drops a
  slow phone at once. I have not measured how big those get in practice.
- **N8** (doc, pre-existing) REMOTE-FULL's "WS downstream … 64 KB frames": `wsEncodeFrame` sends each message as one
  frame.

## Gates (on `review-k2ci` HEAD; hostkit scope, MACMINI.md §2)

All three configs built `rig_hostkit_tests`, `rig-hostkit` and `rig-remote-dev` (ccache, build dirs in
`build-k2ci/`, git-ignored).

| config | `f53eeed1` (as merged) | `review-k2ci` (+ my tests) | PoC `--no-skip` |
|---|---|---|---|
| Apple clang Release | 33/33 | 34/34 | 5/5 |
| llvm@20 `clang++` `-Werror` (`-DCMAKE_OSX_SYSROOT=…/MacOSX26.5.sdk`) | 33/33 | 34/34 | 5/5 |
| Apple clang `-fsanitize=address,undefined` (`RIG_SANITIZE`, Debug) | 33/33 | 34/34 | 5/5, no sanitizer report |

- The 34th ctest entry is `unit.hostkit-remote-k2ci-review`. PoC numbers are identical in all three configs.
- The llvm and ASan runs went side by side (two heavy jobs). No CPU stress was added.
- Fixtures: `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` is empty.
- Hunk reverts and the 1 MB variant were local and uncommitted, each restored with `git checkout --`.

## What I did not verify

- Linux (CI) behaviour of the PoC. It is skipped by default. FIONREAD and send-buffer accounting differ there, and the
  assertions allow 8-32 KB of slack, which I have not checked against Linux's kernel.
- The base path with a real library: the PoC uses a synthetic 4 MiB snapshot. REMOTE-FULL estimates a real one at
  ≤ ~3 MB, so the field base cap is more like ~4.8 MB (guess).
- Process RSS as a bound. The footprint numbers are rough (PoC 5 read +0 B because memory freed by earlier cases was
  reused). N6's capacity retention is reasoned from `std::string` semantics, not measured.
- The 28-socket aggregate was computed from the limits, not driven: loopback gives one IPv4 address here, so PoC 5
  drove 7 non-readers + 1 witness, the per-address maximum of 8.
- The closing-socket transient (a 1013'd socket's queue lives up to 5 s outside the 20) was read from the code, not
  driven.
- The remaining 12/20 iterations of the K2CI x20 stress loop and Linux CI: only CI can show the latter.
- Sizes of ctl / ev / replies in the real page (N7).
