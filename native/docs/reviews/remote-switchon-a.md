# Full remote switch-on review A: security and robustness (REMOTE-FULL §9 step 11)

Reviewer: switch-on reviewer A, 2026-11-29. Tree: worktree `/home/claude/wt-review-a`, branch `review-switchon-a`,
at origin/v2-native f0f21af. Only this report is committed. Reviewer B covers UX, functional completeness and the
Mac integration.

## Verdict: OK-AFTER-FIXES

Counts: **1 blocker, 2 should-fix, 4 nits.**

- **B1.** The control-plane reserve (202cdfb) can be held by unauthenticated WebSocket upgrades. An attacker on the
  LAN with no code can again keep out pairing and band phones' reconnects (with their PANIC). This is the B5-1 class
  of attack, which the reserve was built to close.

The fixes are small. Every earlier blocker and should-fix still holds on today's tree (B5-1 only against its own
attack modes: B1 is a new route around it); the table is below. D53 (plain
HTTP) is not reported as a finding. Nothing found here makes it worse, apart from S1, which needs a token, and a
sniffed token gives the attacker one.

## Runs (ASan+UBSan, this tree)

| what | result |
|---|---|
| `cmake --build native/core/build/asan --target rig_hostkit_tests rig-hostkit rig-remote-dev` + `ctest -R hostkit` | **29/29** (every `hostkit-remote*` suite, review7 / round7 / fix8 / d52 / d52-core2 included) |
| `node --test test/unit/remote/*.test.mjs` | **176/176** |
| `node test/phase2/remote/run.mjs` (basic page, v2 off), RIG_REMOTE_DEV = the ASan build | **30/30**, zero console errors |
| `node test/phase2/remote-full/run.mjs`, same server | **41/41** (WebKit not installed: skipped) |
| sanitizer reports in the server's inherited stderr | none |

`affected-gates.sh` with no changes runs nothing, so I built and ran the suites directly. The commands are in
`/home/claude/scratch/switchon-a/{build.sh,js-suites.sh}`; the logs are next to them (`asan-ctest.log`, `js-*.log`).

PoCs, all under `/home/claude/scratch/switchon-a/`:
- `poc_a.cpp` includes `test_remote_v2_server.cpp`, so it uses the real helpers. Build and run it with
  `./build.sh && ./poc_a_asan -ts=switchon-a`. Set `POC_TRACE=1` to trace.
- `resync-reload.test.mjs` runs with `cd /home/claude/wt-review-a && node --test …`.
- `charts7-rerun.test.mjs` is round 7's `charts.test.mjs` pointed at this tree.

---

## Blocker

### B1. The reserve is held by unauthenticated WebSocket upgrades. CONFIRMED

**Where.** `native/core/src/hostkit/remote_server.cpp`:
- `:984`: `reserveAdmit`'s `pick()` skips any reserve socket that is `c->ws` (or `headSeen`).
- `:673`: an unauthed reserve WebSocket is closed only after `kGraceMs` (1.5 s).

**How the attack works.**
- Once a socket has its 101, nothing can make room in the reserve for 1.5 s.
- Four addresses each send a bare `GET /ws` upgrade, never authenticate, and reconnect as soon as the 1013 arrives.
  That fills `kReserve` = 4 almost all the time.
- Every reserve newcomer then finds no victim and is closed unanswered. That includes a pairing POST, a band phone's
  v1 or v2 reconnect, and Ryan's laptop's first socket.
- The squatter needs no code and no token. It also costs less than round 7's half-head squatters, because the server
  keeps the socket open for it.

**Precondition.** Normal room must be full. That is the same load the reserve was built for and that
`hostkit-remote-round7` uses: 12 healthy static readers (≥ 16 KB/s each) from 3 addresses.

**Measured** (`./poc_a_asan -ts=switchon-a -tc='A-1*'`, about 10 s per mode, SO_SNDBUF 4 KB):

| | pairing from a fresh address answered | band phone's v1 reconnect + PANIC acked | healthy transfers cut |
|---|---|---|---|
| no squatters | 30/30 | 30/30 | 0 |
| 4 upgrade squatters | **1/30** | **0/30** | 0 |

(The squatters were held 24 times, 1.34 s on average.)

**Impact.**
- During a service, with Full remote on, a LAN host can:
  - stop any band phone that drops off Wi-Fi from coming back, so its PANIC never reaches the Mac;
  - stop every new pairing.
- Phones already connected keep working.
- Ryan's trusted phone still gets in through the overflow slot, which `acceptAll` tries after the reserve.
- With v2 off nothing changes (the reserve only exists with the full page on).

**Fix.**
- In `pick()`, let an unauthed reserve WebSocket be a victim, oldest first. Authed ones have already left the
  reserve, so every WebSocket there is unauthed. A short floor such as 250 ms after its 101 is enough, because a real
  page sends `{"auth":…}` in the same round trip.
- Optionally, close an unauthed reserve WebSocket after about 500 ms rather than `kGraceMs`.
- Add the upgrade squatter to `hostkit-remote-round7`'s case next to the half-head squatters.

---

## Should fix

### S1. One code-paired token from one address can hold all 24 slots (fix 8 regression). CONFIRMED

**Where.**
- `remote_server.cpp:925`: fix 8 counts only *unpaired* sockets against the per-address 6.
- `:1457`: an authed WebSocket leaves every per-address count, and nothing caps the sockets of one token. The plan's
  "8 × 2" exists only in comments.

**How the attack works.** Any code-paired device does this: a band member, anyone who saw the code during the
window, or the holder of a sniffed token (D53). It opens plain v1 WebSockets (no hello needed), authenticates each
with the same token, and pings every 30 s.

**Measured** (`-tc='A-3*'`):
- one token from 127.0.0.2 holds **24 authed sockets** (6 more were refused);
- a pairing from a fresh address is answered **0/10**;
- another band phone's v1 reconnect with PANIC is acked **0/10**.

Before fix 8, the per-address 6 counted every socket, so this took ≥ 4 addresses (the old N3-4 "8 tokens × 2 from 4
addresses").

**Recovery.** Ryan's trusted phone still gets in: its overflow slot plus `v2Admit` push out an attacker socket.
Settings lists the token under `basic`, and two Removes close the window against it. But a band phone that drops off
Wi-Fi stays out until Ryan notices.

**Fix.**
- Cap authed sockets per non-trusted token at about 3 (the full page uses 1, a second tab 1, the basic page 1). The
  4th closes the token's own oldest socket with 1013.
- Or keep fix 8's rule for the first 2 paired sockets of an address and count any more against the per-address 6.
- Add a ctest: 24 authed sockets from one token and one address → at most the cap are open, and a pairing gets in.

### S2. After a Mac page reload, a phone's resync freezes its nav until the new feed's seq passes the old one. CONFIRMED (unit level)

**Where.**
- `app/remote/full/remote-store.js:590-591`, `:617`: `keepNav` / `navHoldUntil` from 29cd470 (D52 core2).
- `app/js/remote-host.js:308`: `let seq = 0`, so every new page's feed starts again at 1.

**What happens.**
1. The Mac page reloads: remote-host is created anew, and the server's `clearState` empties the feed.
2. The phone's first new patch, seq 1, is `stale`, so `main.js` resyncs.
3. `resync()` records `{seq: 500, nav}` and gets the new page's snapshot (seq ≈ 2). Since 2 ≤ 500, it keeps the *old*
   nav and sets `navHoldUntil` = 500.
4. Every nav write of the new feed up to seq 500 (`settings.currentSongId`, `setlistIndex`, …) is then skipped. At
   ≤ 20 patches/s with ordinary use that can be most of a service.

**Measured** (`resync-reload.test.mjs`): the Mac is on song 1 and then moves to 2 and 3; the phone shows song **0**
throughout (`{"macSong":1,"phoneAfterBase":0,"phoneAfterTwoSongChanges":0}`).

**Effect.**
- Every remote shows the wrong current song.
- A trusted phone's or charts phone's edits to "this song" (notes, Edit, chart) are written with that song's id. They
  land on a song other than the one playing, and nothing on the phone says so.
- The Mac's own state is not at risk.

**Fix.** Pick one:
- Give each feed an epoch. remote-host draws a random id per `createRemoteHost`, sends it in `snap` and `ctl`, and
  `keepNav` requires the same epoch.
- Or set `needsBase` when `applyPatch` answers `stale` for `p.seq < seq`, which means a new feed.

Add the PoC as a full-store case.

---

## Nits

- **N1** (CONFIRMED by reading) DECISIONS D52 still says "only if the approver was heard from within 60 s"
  (`native/docs/DECISIONS.md:841`). Review 7 N7-4 dropped that rule, and REMOTE-FULL says so. Fix: strike it from
  D52, so nobody presents it as a protection.
- **N2** (PLAUSIBLE, by reading) `RigBus.swift:636` takes `NSApplication.didBecomeActiveNotification` as "unlocked"
  (S2's fail-closed exit).
  - `NSApp.activate()` is called by `askRecording` (Quit or Reload while recording), `showMain` and `showPopover`.
  - I found no path to any of them from a remote. If one runs while the screen is locked (an AppleScript `activate`, a
    hotkey) and the app does become active there, R12 fails open for control devices until the next lock.
  - Fix: on `didBecomeActive`, re-read `sessionScreenLocked()` and only unlock when it says `false` (or is
    unreadable).
  - MAC_CHECK item 19 could add "activate the app over ssh while locked; a control phone's Next stays refused".
- **N3** (by reading) A phone approver can push Ryan's own pending requests into cooldown. `deny`, or an Allow with a
  wrong pick, from any full-access phone ends someone else's pending request with a doubling cooldown (within the
  4/h approvals bucket). A stolen phone can therefore keep Ryan's laptop from being Allowed for a while; the Mac's
  Allow, made from the card before the cooldown, still wins. Fix (optional): don't let a phone deny a request whose
  device the Mac allowed this session, or record the denier in `lastRevocation` so the Mac sees it.
- **N4** (PLAUSIBLE, by reading; builds on S1) Snapshot copies scale with sockets, not devices. The cached bucket is per device
  (3, then 0.5/s), but every socket's `outCap` rises to the snapshot size + 256 KB, and a socket that keeps pinging
  without reading is held until `wsIdleMs`. With S1's 24 sockets, one token can make the server hold about 24 × 3 MB.
  S1's per-token cap bounds this too.

---

## Checked and fine (the areas never reviewed for security)

- **`loopOnce` read-before-accept** (f0f21af):
  - `acceptAll` now runs after the polled clients are served.
  - `fds` indexes only clients that existed at poll time.
  - A victim is marked dead with `fd = -1`, and every later pass skips dead clients; the reap closes only `fd ≥ 0`.
  - No index shifts inside the turn (the erase happens once, at the end).
- **Reserve, fix 8, cached bucket:**
  - The reserve's half-head churn works (round-7 ctest).
  - A static GET in the reserve gets 503.
  - A trusted reconnect still gets overflow.
  - The cached-snapshot bucket bounds copies per device (N4 is about sockets).
- **D52 gate:**
  - `gate` / `chartsOp` in C++ and `tierError` in JS agree.
  - Round 7's PoC rerun (`charts7-rerun.test.mjs`) gives the same fence table.
  - `setChart(nosuch | hasOwnProperty)` is `invalid` (N7-3 fixed).
  - No prototype pollution.
- **Held charts** (S7-1):
  - A held chart whose author is made control is dropped (events `held, dropped`), never written.
  - Under Lock, a charts author's chart is not written at the song's end.
  - The author is re-checked in `applyPending`, in `checkPending` and on the server's tier notices.
  - A device can't forge a notice: `{t:"tier"}` from a device parses as `Kind::None` and is refused `invalid`, and
    notices reach remote-host only with `from.device` null.
  - Device ids are never reused.
- **Revocation cascades:**
  - `dropApprovedBy` runs on Remove, Remove pairing, Make control, Make charts, the device lowering itself and the
    idle / 24 h drop.
  - The switch runs `dropPhoneApproved`.
  - All of these run under `mu_` alongside `phoneDecision`: a Remove before a decision turns the sender into
    `Unpaired`, and one after it cascades.
  - The inherited clock (`min` of the device's and its approver's start) never extends.
  - `macLimited` blocks a phone's full grant.
  - `decide` refuses a grant above the device's request, above the approver's own level, to the approver itself, or
    within `decisionGapMs` of the last decision.
- **Phone approval:**
  - Allow, Deny and NewCode are full access only, in the gate.
  - A phone-approved device can't approve.
  - The New code URL uses the validated `Host`.
  - Requests go only to approver sockets.
  - `PHONE_CHARTS_ONLY` is a page default only; the server enforces the real bounds.
- **Meters:**
  - A `sub` from a control or charts socket keeps its `rta`, but the union names only sockets with `c.trusted`.
  - `c.trusted` follows every `OutItem::Tier`, the idle drop and the cascades included.
  - Non-trusted sockets get `withoutSpectrum`.
  - remote-host reads the analyser only while an `rtaBy` device is trusted now.
  - The facade moved to `js/shared/analyser-facade.js` (served, and pure).
- **Page and Mac UIs:**
  - **No HTML sink.** `shell.js` `h()` uses `textContent` / `setAttribute`, with attribute names taken only from
    code. The approvals card's `data-testid` carries a server-validated device id.
  - **The Mac side.** `settings-remote.js`, the remote-mac chip (`el()` with textContent, the peek in a `<pre>` by
    textContent) and the toasts all write names as text.
  - **Trusted-only actions.**
    - Show (`act applyPendingChart`) is `not-trusted` for charts devices.
    - Allow and New code are `not-trusted` below full access.
    - Nothing on the page decides a tier.
- **RigBus:**
  - Tier 3 maps to `charts`.
  - The stamp is ranked and never raised.
  - `now` is the reading.
  - `phonesCanApprove` is persisted under `rig.remote.phonesCanApprove.v1`, on by default, and applied at every
    start.
  - The screen lock uses `.deliverImmediately` observers and fails closed at the first watch (N2 aside).
- **v1 basic page:**
  - v2 off: 30/30 in the suite.
  - v2 on: the screen lock refuses v1 `/api/cmd` and WebSocket commands except PANIC (ctest "B1 (remote-mac-skeptic)").
  - The B1 and S1 above hit it the same way as the full page.

## Verified still fixed (earlier blockers and should-fixes)

| round | id | status on f0f21af | evidence |
|---|---|---|---|
| 1 | B1 device-local leaks | holds | `test/unit/remote/leak.test.mjs` (176/176) |
| 1 | B2 control amplification | holds | `hostkit-remote-v2-review` B2.1–B2.6 (ASan) |
| 1 | S1–S9 | hold | `hostkit-remote-v2-review` S1–S8, `dedupe` cases in unit |
| 2 | S2-1 pairing lockout by basic tokens | holds | `hostkit-remote-v2-review2` S2-1 (S1 above is a new route to a lockout) |
| 2 | S2-2 act panic capped, S2-3 free catch-up | hold | review2 suite |
| 3 | S3-1 PANIC every tier, S3-2 first and last, S3-3 cost | hold | review3 suite; unit `remote-host` budget cases |
| 4 | S4-1 cmd song changes, S4-2 governor | hold | review4 suite; unit governor cases |
| 5 | B5-1 slot squatting | holds for the round-5 modes; **the reserve that replaced S6-1's trade-off is bypassed (B1)** | round5 suite; `poc_a` A-1 |
| 5 | B5-2 dedupe after reload | holds | `round5.test.mjs`; ctest session ids |
| 5 | S5-1 armed QR / Remove undone | holds | round5 suite; remote-full e2e "Remove at the Mac…" |
| 5 | S5-2 lost offline edits | holds | `round5.test.mjs` |
| 5 | S5-3 case / symlinks | holds on Linux | static suites; APFS still MAC_CHECK |
| 6 | S6-1 healthy transfer cut | holds | round6 suite (no reader cut in `poc_a` either) |
| 7 | S7-1 held chart outlives Remove / Lock | **fixed** | `charts7-rerun.test.mjs`: events `held, dropped`; not written under Lock |
| 7 | S7-2 switch / idle don't revoke | **fixed** | `hostkit-remote-review7` "S7-2…" |
| 7 | N7-1 picks, N7-2 Mac cap, N7-3 setChart acks | fixed | review7 suite; rerun shows `invalid` |
| mac-skeptic | B1 screen lock on v1 | holds | ctest "B1 (remote-mac-skeptic)…" |
| mac-skeptic | S1 / S2 lock notifications | fixed by reading | `RigBus.swift:613-636` (N2 is a residual) |
| views-skeptic | B1 / B2, S1–S8 (security parts) | covered by remote-full 41/41; not re-attacked (reviewer B) | — |

