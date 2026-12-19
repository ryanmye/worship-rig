# Lane MAC26FIX

Branch `lane-mac26fix` from `origin/v2-native` (b759972). D59 follow-up: fix what the one macOS 26 mac-check run
(GitHub Actions 47007279280) found, in the affected code only. No new macOS 26 run was dispatched.

## Inputs
- macOS 26 artifact (run 47007279280, b759972): selftest FAIL, `timeout: no result within 60 s`; apple-mac and
  apple-sim PASS with three compiler warnings.
- macOS 15 artifact (run 47005573897, f6fdb19, mac-check): selftest PASS in 55.46 s.

## Findings
- Timeout: no stall. Every phase was a little slower on 26 (summed `ms` 40.9 → 44.1 s; remote-v2 15.0 → 17.1 s,
  boot 3.0 → 4.1 s, engine 1.2 → 2.0 s). Not run on 26: importer-cuts, midi, webcontent, console, http. The 60 s
  budget left under 5 s on macOS 15 already.
- `remote-v2-live` warn (`live acked false`, also on 15 and on this Mac): a self-test bug. It waited for any frame
  naming `st-ch2`, and the patch (tagged `cause: "st-ch2"`) goes out before the ack.
- `receive failed: A JavaScript exception occurred` (15, 26 and this Mac): the core's first `midi ports` event reaches
  the empty pre-commit document, where `window.__rigNative` is undefined. Dropped by design (the first `midi listen`
  reply carries the ports). Harmless, left.
- `window-timers` warn: WebKit throttling the ordered-out page (known, not required). Left.

## Changes
- `RigSelfTest.budget` 60 → 90 s (worst case about 64 s on macOS 26 plus 40 %). Docs and check.sh messages follow.
- Each check in the self-test JSON has `at` (s since start).
- remote-v2-live waits for the `"t":"ack"` frame of st-ch1 / st-ch2.
- Warnings: unused `[self]` (RigSelfTest.swift), `UnsafeRawPointer?` for the NULL converter config
  (RigAudioConvert.swift; same bytes, not a live memory bug), `cfstr_to_c` inside `#if TARGET_OS_OSX`
  (rig_apple_audio.c).
- CONTRACT_CHANGES `## MAC26FIX`, native/docs/MAC_CHECK.md "Self-test".

## Local gates (Mac mini M4, macOS 27.0.1, Xcode 27.2)
- Baseline b759972: apple-mac PASS (3 warnings), selftest PASS 37.0 s, remote-v2-live warn.
- This lane (`check.sh --src . --stage apple-mac,selftest,apple-sim --jobs 3`): apple-mac PASS, selftest PASS 55
  checks in 37.9 s with remote-v2-live ok, apple-sim PASS 0 warnings. The commit (`--rev`, fresh cache): apple-mac
  PASS with 1 warning (RigApp.swift:423, Xcode 27 only), selftest PASS 55 checks in 36.7 s, remote-v2-live ok.

## Unverified
- Nothing has run on macOS 26 since the fix (D59: once only). That the 90 s budget is enough there, and that the five
  checks never reached on 26 pass there, is projected, not measured.
- menubar-hidden's 200 ms trailing deadline passed at 177 ms on 26: close to its limit, not changed here.
- Xcode 27.2 here also warns at RigApp.swift:423 (`weak` capture); not in the CI logs, so not touched.

## Review (mac26fix-skeptic: MERGE)
N1 and N5 applied at merge. N2 (a timed-out run is reported as "N required checks failed"), N3 (warn past ~75 % of
the budget) and N4 (long floats) go to BACKLOG 2.0.x.
