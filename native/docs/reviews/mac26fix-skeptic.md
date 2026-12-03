# MAC26FIX skeptic review

Lane `lane-mac26fix`, commit fd480858 (base b759972e). Reviewer: skeptic (adversarial). Uncommitted.

## Verdict: MERGE

No must-fix (S) findings. The three changes do what they say, the remote-v2-live fix matches remote-host.js's frame
order and is not vacuous, the C ABI is unchanged, iOS builds without the warning, and no frozen path or fixture is
touched. N1 (two stale "60 s" lines) is a two-line doc fix worth folding in before merge; the rest are optional.

## What was checked

- Diff: `git show fd480858` touches only `CONTRACT_CHANGES.md`, `LANE.md`, `rig_apple_audio.c`,
  `RigAudioConvert.swift`, `RigSelfTest.swift`, `RigSelfTestImporter.swift` (comment), `native/docs/MAC_CHECK.md`,
  `tools/mac/check.sh` (two message strings). `git diff --name-only b759972e fd480858` has nothing under `app/`,
  `native/core/`, `test/`, or `native/apple/selftest/` (fixtures). Frozen app/js and engine untouched; no fixture touched.
- macOS 26 artifact (run 47007279280) read: `selftest/summary.json`, `selftest.json`, `selftest.log`,
  `apple-mac.log`, `apple-sim.log`.

## Gates run by the reviewer (Mac mini, macOS 27.0.1, Xcode 27.2; disk 52 GB free; 8437/8438 free before)

- `check.sh --src wt-mac26fix --stage apple-mac,selftest`: apple-mac PASS (17 s, "0 compiler warnings"), selftest
  PASS, 55 checks in 36.24 s, only window-timers not passed (known). `remote-v2-live: playing true, asked first true,
  Mac chart kept true, live acked true, written live true`. Every check carries `at` (e.g. remote-v2 / remote-v2-live
  21.09, importer 34.67, http 36.24).
- `check.sh --src wt-mac26fix --stage apple-sim`: PASS (29 s), "0 compiler warnings".
- Caveat: both builds were incremental in the shared `local` cache (no `CompileC` / `SwiftCompile` lines in either
  log; the lane's own `--src` run had built the same tree), so their "0 warnings" proves nothing about the warning
  fixes. The selftest binary does reflect fd480858 (it emits `at` and acks st-ch2). The warnings were checked
  separately, see "Compiler warnings".

## Budget 60 s → 90 s

- Not hiding a stall. The 26 run's `selftest.log` shows every check ok up to `importer` (NSLog 01:01:25.08); the
  watchdog fired at 60.15 s, i.e. about 0.2 s into importer-cuts. Start ≈ 01:00:25 (stage 62 s from check.sh's
  01:00:24 start). So the run was ~4 s short, consistent with the lane's 64 s projection; nothing sat idle.
- A real hang is still caught: the watchdog thread (`RigSelfTest.swift:1201-1205`) `_exit`s at the budget regardless
  of the main thread. What 90 s gives up is detection of a gradual slowdown of up to ~60 % over today's macOS 15
  CI time (55.5 s), silently. See N3.
- Outer 120 s: the 26 stage took 62 s for a 60.15 s in-app run, so launch + teardown ≈ 2 s. 90 + 2 (+5 s crash-report
  sleep, only on a signal exit) leaves ~23-28 s. Fine.
- CI: `native-core.yml:204` and `release-native.yml:135` selftest steps have `timeout-minutes: 5` (300 s) around a
  120 s tmo: fine. Job timeouts 45 / 75 min: fine. No workflow hard-codes 60.
- The importer deadline is `budget - 5` (`RigSelfTest.swift:3288`), now 85 s: the end checks still get 5 s (they took
  ~1-4 s). Unchanged design, scaled.

## `at` per check

- Additive: `RigSelfTest.swift:980`, a Double next to `ms`; `.sortedKeys` puts it first in each check object.
- Consumers: check.sh reads the line with `grep -F '"tool":"worship-rig-selftest"'`, `secs` via
  `sed 's/.*"seconds":([0-9.]+).*/'`, and counts `"required":` (`check.sh:786-801`); none is affected by a new
  `"at":` key. The CI annotation steps (`native-core.yml:211-220`, `release-native.yml:145-152, 181-182`) `cat` the
  JSON and grep `selftest.log`. No test under `test/` parses selftest.json (`git grep` for selftest/`checks`).
- `elapsed` reads `started`, a `let` (`RigSelfTest.swift:973`), so computing it outside the lock is safe.

## remote-v2-live

- Frame order, `app/js/remote-host.js` `receive` (lines 1093-1150): for an `op`, `flushPatches()` (Mac's pending,
  cause null), then the op runs with `attributing`, then `flushPatches({by: device, cause: id})`, then
  `answer(ack(id, ...))` with `ack = {t:'ack', id, ok, ...}` (line 900). So:
  - st-ch1 (no `live`): `needConfirm` (line 1100) returns need-confirm and writes nothing, so no `cause:"st-ch1"`
    patch; the first frame naming st-ch1 was already the ack. The new `["\"t\":\"ack\"","\"st-ch1\""]` match finds the
    same frame. No behaviour change, only stricter.
  - st-ch2 (`live:true`): the chart is written, a `patch` with `cause:"st-ch2"` goes out first, then the ack. The old
    `["\"st-ch2\""]` matched the patch, which has no `"ok":true`, hence `live acked false` every time. The fix is right.
- `find` (`RigSelfTest.swift:1072`) requires every part in one frame, so a patch can't match (no `"t":"ack"` in a
  patch; the chart text is `[C]Self-test [G]chart`). Same pattern as `st-op1` (line 1949).
- Not vacuous: `liveOK = playing && asked && kept && acked && written`; no ack within 3 s → nil → acked false;
  `ok:false` ack → no `"ok":true` (error acks carry no `ret`, remote-host.js:935-937) → false; a chart not written →
  written false; st-ch1 writing without asking → its ack is `ok:true` with no need-confirm → asked false.
- Failing first: the 26 artifact (b759972) logs `remote-v2-live: playing true, asked first true, Mac chart kept true,
  live acked false, written live true`. The reviewer's run of fd480858 logs `live acked true` (above). Failing first shown on the same CI image.

## Compiler warnings

- `RigAudioConvert.swift:465-470`: `ExtAudioFileSetProperty(_, _, UInt32, UnsafeRawPointer)`. Old: `&config` with
  `config: CFArray?` = address of one 8-byte word holding 0, size `MemoryLayout<CFArray?>.size` = 8. New: address
  of an `UnsafeRawPointer?` holding 0, size 8. Identical bytes and size at the C ABI; the pointer lives for the call
  only, ExtAudioFile reads the CFPropertyListRef value (NULL = resync with the converter, as documented for
  `kExtAudioFileProperty_ConverterConfig`). No UB, no retain/release difference (NULL). Warning text in the 26 log
  (`apple-mac.log:548`) matches.
- `RigSelfTest.swift:1805`: `[self]` removed from a closure that only calls the local funcs `attempt` / `lockDone`;
  the compiler said the capture was unused (`apple-mac.log:627`). Safe.
- `rig_apple_audio.c`: the only caller of `cfstr_to_c` is line 100, inside `#if TARGET_OS_OSX` (lines 65-315); the
  `#else` iPadOS branch (315-368) has none, and `git grep cfstr_to_c` finds no other file. `TargetConditionals` is
  already used at line 6. Reproduced standalone (`xcrun clang -fsyntax-only -Wall`
  on the file at b759972 and at fd480858): iphonesimulator old → `old.c:45:13: warning: unused function 'cfstr_to_c'`;
  iphonesimulator new → none; macosx old and new → none. apple-sim stage PASS (incremental, see above).
- Swift repro of the old and new `ExtAudioFileSetProperty` forms (`swiftc -swift-version 5 -emit-sil`, Swift 6.4.2):
  old → `forming 'UnsafeRawPointer' to a variable of type 'Optional<CFArray>'` (the 26 log's text); new → none.
  `MemoryLayout<CFArray?>.size` and `MemoryLayout<UnsafeRawPointer?>.size` are both 8, and both nil values are eight
  zero bytes (printed with `withUnsafeBytes`).

## Findings

No S findings.

- **N1 (docs, stale 60 s).** The lane says docs follow the budget, but two lines still say 60:
  - `native/docs/MAC_CHECK.md:1337` (the `importer` row): "The probe's wait (scan included) ends 5 s before the 60 s
    budget at the latest". Should read "before the budget (RigSelfTest.budget, 90 s)".
  - `native/apple/Sources/Shared/RigSelfTestImporter.swift:29`: "(the whole self-test must stay under 60 s)". The lane
    fixed the same file's line 81 but not this one.
  Historical CONTRACT_CHANGES entries and old reviews that say 60 s are history and fine as they are.
- **N2 (pre-existing, check.sh:822 and native-core.yml:216).** A timed-out run is labelled as failed checks. The 26
  run's `summary.json` says `"20 required check(s) failed (exit 1, 60.149999999999999 s)"`: with no FAIL line,
  `errs` gets `tail -n 20` of the log (check.sh:810), and the `else` branch counts those 20 lines as failures. The CI
  annotation then shows `selftest: FAIL in 60.15 s`, not the timeout. The lane's stated aim is to make a timed-out run
  readable, so a `case "$line" in *'"timedOut":true'*)` branch ("timed out at the app's 90 s budget; last check: …")
  would fit here. Not a regression; optional.
- **N3 (90 s hides slowdowns until they are big).** The watchdog still catches a real hang (`RigSelfTest.swift:
  1201-1205` `_exit`s from its own thread), so 90 s is not hiding hangs. But a gradual slowdown now goes unnoticed
  until it is 60 % over today's macOS 15 CI time (55.5 s) and 2.4× the local M4 time. Cheap follow-up: check.sh adds a
  "not required" note when `seconds` exceeds about 75 % of the budget (≈ 67 s), so the next creep shows up as a
  warning before it fails. Optional.
- **N4 (cosmetic).** `at` is rounded with `(x * 100).rounded() / 100`, and JSONSerialization then prints the nearest
  double: `"at":0.28000000000000003`, `0.60999999999999999` in the reviewer's selftest.json. The same already
  happens to `ms` and `seconds` (`36.240000000000002` in check.sh's PASS line), so this is consistent, just noisy.
  Integer milliseconds (`"atMs":280`) or an `NSDecimalNumber` would print cleanly. Optional.
- **N5 (trivial).** `rig_apple_audio.c:44-46`: removing the function left two blank lines under the "helpers" banner.

## Unverified

- Nothing ran on macOS 26 after the fix (D59: once only). That 90 s is enough on 26, and that importer-cuts, midi,
  webcontent, console and http pass there, is projected from the 15 run and the 26 partial run, not measured.
- The `at` field has not been seen in a CI artifact yet (only local runs).
- The `[self]` warning fix (`RigSelfTest.swift:1805`) was not seen to clear in a fresh build by the reviewer (both of
  the reviewer's builds were incremental). The lane reports a clean-cache `--rev` apple-mac with only the Xcode 27
  RigApp.swift:423 warning left; the code is plainly safe (the closure uses only local funcs).
- menubar-hidden's 200 ms trailing deadline at 177 ms on 26 (out of scope, noted by the lane).
