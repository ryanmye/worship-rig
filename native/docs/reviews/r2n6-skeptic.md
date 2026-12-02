# lane-r2n6 skeptic review (R2-N6 rename)

Base origin/v2-native d2f1dca8; lane commits 5b0b3a9, 183af6d. Light review, no builds (no swiftc here; CI mac-check
is the only compile).

## Verdict: MERGE

A pure rename. No behaviour, check id or report string changed. No finding blocks the merge, and none needs a fix.

## What was checked

- **Full diff** (`git diff d2f1dca8..lane-r2n6`): 3 files. `RigSelfTest.swift` has 8 changed lines (7 renamed lines
  and 1 comment), `BACKLOG.md` ticks R2-N6, and `LANE.md` is added (lane-local; the orchestrator removes it at
  merge, RESUMABLE rule 2).
- **Every occurrence renamed.** A repo-wide `grep -rn` for `remoteV2Held|heldOK|heldParts` (all files except
  `.git`/`node_modules`) finds them only in BACKLOG.md (the ticked item names the old ids on purpose), LANE.md, and
  the historical reviews `chart-history-skeptic-2.md:157,227` and `nits-triage.md:18`. Those reviews are records
  and should stay as they are. No other Swift file (Sources/Shared, Sources/Audio, `native/apple/selftest`), no
  `project.yml`, no test target, no JS, no `tools/mac`, and no CI workflow names them. The new names occur exactly
  at the declaration (1104-1105), the call (1979), the func (1987), the two writes (2006, 2008) and the report
  (2153). The old names had the same 7 sites. Nothing uses `#selector`, a keypath or string reflection on them.
- **No clash or shadowing.** `RigSelfTestV2Run` has no other `live*` member, and `RigSelfTestRunner` has no other
  `remoteV2Live`. Inside `remoteV2Live`, the locals (`songId`, `playing`, `mark`, `text`, `args`, `asked`, `kept`,
  `acked`, `written`) and the closure params (`p`, `ack`, `h`, `ack2`, `a`) don't collide with anything. Both
  fields are reached only as `run.liveParts` / `run.liveOK`. The `"live acked"` / `"written live"` strings and the
  `,"live":true` frame are literals, so the rename doesn't touch them.
- **Report output unchanged.** The id is still `"remote-v2-live"`, still `required: false`, and the detail is still
  the same `", "` join of the same 5 parts. MAC_CHECK.md:1288, CONTRACT_CHANGES:13843 and the header comment at
  RigSelfTest.swift:61 already said `remote-v2-live`. `tools/mac/check.sh` and the workflows match no `remote-v2`
  or `held` string.
- **Comment (1098)** "D52: the second phone and the approval; D56: the live chart edit" is correct. `wsB`,
  `deviceB`, `checkB`, `d52Parts` and `d52OK` serve D52's phone B and the A-approves-B part (`remoteV2Approve` /
  `remoteV2PhoneAllow`). `liveParts` / `liveOK` serve `remoteV2Live`, which tests D56: without `live` the write is
  refused `need-confirm` and the chart kept, and with `live: true` it is acked and written at once. D56 says it
  "supersedes D52's hold" and retires the held-chart machinery, so "the held chart" was stale.
- **The remaining "held" / "hold" in the file are a different sense** and are correctly left as they are: RigPower
  reasons held (lines 55, 76, 96, 2156-2159, 2322), bus.js trailing-state holds (2493, 2698, 2801), the hotkeys
  `heldCount` (3005-3136), and "holds" in the sense of "is true" (1275) or "contains" (21, 1229, 2387, 2401, 2515).
  None of them refers to the retired D52 chart hold.
- **BACKLOG** (128-130): the item is ticked in place with `[x]` plus a "Done (lane-r2n6)" note, as the file does for
  its other done items. The 3 lines are 116, 113 and 16 characters (wc of 128-130). The other over-120 lines in BACKLOG.md
  predate this lane and are not in the diff.

## Findings

- **K-1 (observation, no change).** In `remoteV2Live`, the first `v2js("chart")` closure param is `h`
  (RigSelfTest.swift:1997), and the second is `a`. The file also uses `h` for `v2js("host")` results (1823, 2126),
  so it need not mean "held". It is a one-letter local and reads fine as it is. Renaming it is out of scope for a
  pure rename, so it is not done here.
- **K-2 (observation).** The docstring at RigSelfTest.swift:1928-1931 (`remoteV2D52`) was already D56-correct
  before the lane, so it needs no change. The builder's "fix stale held comments" covered the only stale one, at
  1098.

## Fixes

None.

## Unverified

- Compilation: no swiftc on the cloud box. The rename is mechanical and the grep is complete, so the risk is low, but
  only CI `mac-check` proves it builds.
- I didn't run the self-test (it needs the Mac).
