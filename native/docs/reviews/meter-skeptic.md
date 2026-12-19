# METER skeptic review (origin/v2-native..HEAD: 3dd95ce5, 6743d2e6)

**Verdict: MERGE AFTER FIXES**. Both fixes are one-liners. The pacing design is sound and the C++ side needs no change.

Checked and found fine:
- **Native delivery path.** RigHost.flush → `__rigNative.receive` → webkitTransport `deliver` → BridgeLink `_receive`
  → `_onTick` is synchronous all the way, so no page timer sits in the tick path.
- **Pulse release.** `remote-mac stopHost` → `host.dispose` → `stopPulse`. A v2 restart/off sends an empty `subs`,
  and the empty union releases the pulse.
- **Re-entrancy.** `_onTick` iterates a copy of the listener set, so an unsubscribe during a callback is safe.
- **Cost with no phone, and other hosts.** No phone means no listener and no work. Chrome/Electron have no
  `onTick`, so `pulse` is undefined there.
- **C++ server.** The `m` size cap of 4096 is unchanged by rate. `publish()` keeps at most one meter OutItem
  (remote_server.cpp:2010-2015), and `v2SendMeter` holds only the newest frame behind `kMeterQueue` (:2269). A
  higher hidden rate (15/s, up to ~18/s visible) cannot pile up a queue or trip a limit; there is no meter rate
  limit to exceed.
- **Ticks stopping.** Asleep, stopped or not started: `Engine::emitTick` returns early (engine.cpp:417). The timer
  still paces at the old throttled rate, and the bridge answers 0 there anyway.
- **Bridge idle rate.** It is 8 Hz in practice: the core clamps the bridge's 4 Hz to `kIdleTickHz` 8 (meter.h:53).
  The first pulse read calls `_touchMeters`, which puts the rate back to 30 Hz. If a phone subscribes only to an
  empty or out-of-range slot, the reads never touch the bridge and the feed runs at 8/s of zeros, which is harmless.
- **Unit tests.** `node --test` on remote-host, remote-mac and meters: 80/80 pass. The with-pulse pacing test
  (28–32 frames) does fail without the pulse.

## Must fix

**S1: a backward wall-clock step starves the meter feed (new regression).** remote-host.js:706 with :327.
- `now` defaults to `Date.now()`, and `remote-mac` passes no `now`. `meterDue()` gates **both** the timer and the
  pulse on `now() - lastMeterAt >= 56`.
- Scenario: the Mac's clock steps back by N seconds (a manual change, or an NTP step after wake). The difference
  stays negative, so phones get **no meter frames for N seconds**, with nothing logged. Before this change the
  timer path sent unconditionally.
- Fix: treat a negative difference as due, i.e. `const d = now() - lastMeterAt; return d < 0 || d >= ...`. Or base
  the meter gate on `performance.now()` (a monotonic clock).
- Test: advance the fake clock backwards by 10 s and assert that frames continue.

**S2: the required self-test threshold is too close to the expected rate for a slow CI runner.**
RigSelfTest.swift:2148 and :2195 (required by default).
- Ordered out, frames come only on the tick pulse. With a gate of 56 ms against a 33.3 ms tick period, a send moves
  to the 3rd tick whenever the earlier tick's main-thread delivery lagged more than ~10.7 ms behind the later one.
  It also drops a frame whenever two ticks land in one `flush` batch (they share one `now()`).
- On a loaded runner the rate can sit between 10 and 15/s, so ≥ 10 is a coin flip at the low end. Comparable
  hidden-window checks (`window-timers`, `menubar-latency`) are `required: false`.
- The bug's measured value is **1.0/s**, so a much lower bar still separates fixed from broken. Fix: require
  `hidden >= 5` (and `shown >= 8`), and keep the 15/s figure in the detail text. Alternatively make it
  `required: false` for the first few CI runs, then promote it.
- Also see N1: a wider slack shrinks the jitter loss itself.

## Nits

**N1: the slack sits off-centre.** remote-host.js:25 `METER_SLACK_MS = 10`.
- With a 33.3 ms tick, gate G sends on consecutive ticks when jitter exceeds G − 33, and skips to the 3rd tick
  when jitter exceeds 66.7 − G. At G = 56 those tolerances are 23 ms and 10.7 ms; G = 50 (slack 16) balances them
  at ±16.7 ms.
- Visible, G = 50 caps the rate at 20/s (today 18/s). The test bound at remote-host.test.mjs "does not double"
  (≤ 54 frames in 3 s) would need ≤ 60.

**N2: the JSDoc says "no allocation per tick", but `[...this._tickCbs]` allocates an array on every tick while a
listener exists.** bridge-engine.js:478.
- It is cheap at 30 Hz, but the claim is wrong. Either fix the comment, or iterate the Set directly: deleting
  during `for…of` over a Set is safe, and an add during iteration would just run that tick.

**N3: a listener that keeps throwing logs `console.warn` 30 times a second.** bridge-engine.js:479-483.
- For example, `remotePublish` throwing after shell teardown. Log only the first failure per listener, or rate-limit
  the warning.

**N4: no settle time after the window comes back.** RigSelfTest.swift:2145.
- `orderFrontRegardless()` is followed at once by `remoteV2Remove` (v2js host polling, page timers). `stepWindow`
  waits 0.6 s after re-showing for the page's visibility and timers to recover.
- Add the same `asyncAfter(0.6)` before `remoteV2Remove`, so a still-throttled page cannot slow or flake
  "page remote-host gone".

**N5: no explicit test that the pulse keeps the bridge's meter subscription at 30 Hz.** The claim relies on remote
reads calling `_touchMeters`. The bridge's own `_sweep` is also a page timer, throttled while hidden, so it is only
ever late, which is harmless.
- A meters.test.mjs case would pin it: rate idle, then an `analyserL.getFloatTimeDomainData` read from an
  `onTick` callback, then expect a `config` with rate 30.

**N6: the unit-test throttle model is a fixed 330 ms minimum delay.** WebKit aligns hidden timers to ~1 s, so this
is fine for pacing, but the "≤ 8 frames without pulse" bound proves less than the self-test's measured 1.0/s. The
self-test is the real proof; keep it required, but with S2's threshold.

**N7: the change's records are not committed.** CONTRACT_CHANGES.md "## METER: hidden-window meters" and
REMOTE-FULL.md are modified but uncommitted in the working tree, while the committed code comments cite that
section. Commit them with the change. Also correct "idle 4 Hz" to "8 Hz at the core" where it matters.

**N8: `ws.texts` grows by ~60 meter frames, and `frames()` rescans it each time.** Negligible. A start-index scan
(as `find(from:)` does) would be cleaner.
