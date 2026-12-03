# PL3 skeptic review (importer kind): the full pre-merge review

Reviewed: `lane-pl3` at 390b92bb, five commits on v2-native 81cc971c (bcb36ddb, c4734cec, de7815ff, e1d75a9b,
390b92bb). Contract: worship-rig-plugins 7eba0d1 (api.md §6, §8, §9.3, §11, §12; permissions.md). Design:
PLUGINS-PROPOSAL §3.3–3.6. I read LANE.md and `pl3-security-midway.md` as claims and tested them. The orchestrator's
rulings are not flagged: atomic per item, quarantine, `scope` for a path where a handle goes, grants bound to `read[i]`,
leftover cleanup only with the switch on, and `/~f/` outside §12.1.

## Verdict: MERGE AFTER FIXES (S1–S3)

The read boundary, the staging rules, deep-tree removal and commit atomicity all held under attack. The rigShell seams
are not reachable from a plugin or from the phone. Three things are still wrong, and all three are in `convert`, the
path the spec says should produce most of an import's bytes:

- **S1.** The afconvert child inherits the io queue's blocked signals. In the app, the CPU limit never fires and
  RLIMIT_FSIZE never kills the child. The unit test misses this because it spawns from the main thread.
- **S2.** The 25 GB floor is checked against a free-space figure that conversions never refresh. With a large
  `quotaGB`, a convert-only plugin can fill the disk to zero.
- **S3.** An `out.write` to the path a conversion is writing replaces that conversion's reservation. The quota can then
  be passed by up to two running conversions.

Each fix is a few lines. The S1 fix is already verified in a scratch copy (below).

"Ran" means I ran it, and the output is quoted. "Reasoned" means read from the code and not executed. Every harness was
built from the branch's own sources with swiftc, with the same file list as `tools/plugins/swift-unit.sh`. Each ran under
the session scratchpad, never in `~/Music` or the store.

## S-items (must fix)

### S1. Conversions inherit the GCD thread's signal mask, so the CPU limit and the SIGXFSZ kill do nothing in the app

- **Where:**
  - `RigPluginImportFS.swift:602`: `spawn` sets `POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_SETPGROUP`, with no
    `POSIX_SPAWN_SETSIGMASK` or `SETSIGDEF`.
  - `RigPluginImports.swift:1153-1162`: the app calls `spawnLimited` inside `run.io.async`, a libdispatch worker
    thread. Those threads block SIGXFSZ and SIGXCPU, and posix_spawn passes the caller's mask to the child.
- **Scenario:**
  1. A conversion runs past its reservation, or afconvert spins on a crafted file.
  2. RLIMIT_FSIZE turns into EFBIG, not SIGXFSZ. afconvert exits 1 and deletes its output.
  3. `convertDone` (`:1243`) never sees `xfsz`. The size watch (`:1191-1203`, `st_size > cap`) can never fire,
     because the kernel stops the file at exactly `cap`.
  4. The call answers `failed`, not `too-large`, and the run does not abort (§9.3).
  5. `ulimit -t` raises SIGXCPU, which is blocked, so it does nothing. A child orphaned by a crash is not stopped by
     its CPU limit, contrary to LANE.md ("a child that writes past its reservation dies of SIGXFSZ, even when the app
     is gone"; "also stops by its own CPU limit").
- **Shown (ran):** spawnLimited from the main thread compared with a serial DispatchQueue (the app's `io` setup) and a
  global queue:

  ```text
  main: main=true SIGXFSZ blocked in caller=false child=signal 25 size=10240
  serial-queue: main=false SIGXFSZ blocked in caller=true child=exit 1 size=10240
  global-queue: main=false SIGXFSZ blocked in caller=true child=exit 1 size=10240
  main thread: awk loop with ulimit -t 2: signal 24 after 2.0 s
  GCD serial queue (the app's io): awk loop with ulimit -t 2: signal 9 after 8.5 s   <- my 8 s watchdog, not the limit
  tinycap from a GCD queue (afconvert, 20-min FLAC to WAV, cap 1 MB): exit 1 size=-1
  ```

  The disk bound itself holds: the file stops at the cap either way.
- **Why the tests miss it:** `tests/plugins/import.swift:864` spawns `dd` from the unit binary's main thread. The
  self-test's convert row only exercises the reservation refusal, never the RLIMIT path.
- **Fix (verified in a scratch copy):**

  ```swift
  var none = sigset_t(); sigemptyset(&none); posix_spawnattr_setsigmask(&attr, &none)
  var dflt = sigset_t(); sigemptyset(&dflt); sigaddset(&dflt, SIGXFSZ); sigaddset(&dflt, SIGXCPU)
  posix_spawnattr_setsigdefault(&attr, &dflt)
  // flags: | POSIX_SPAWN_SETSIGMASK | POSIX_SPAWN_SETSIGDEF
  ```

  With that change, all three threads give `child=signal 25 size=10240`, and the awk loop gets `signal 24 after 2.0 s`
  from the GCD queue. Also move the unit test's spawn onto a DispatchQueue, so it fails without the fix.

### S2. The disk floor does not hold for `convert`: reservations are checked against a stale free figure

- **Where:**
  - `RigPluginImports.swift:1140`: `reserveAndSpawn` checks `budget.check(key, size: cap, free: run.free)`.
  - `run.free` is set only in `grantsFor` (`:334`, `:347`) and after an `out.write` (`:704`). A conversion never
    refreshes it.
  - `RigPluginImportPolicy.swift:666-677`: `check` tests `free - grow < floor` for this key alone. It doesn't subtract
    the other reservations that are still in flight, or the bytes written since `free` was read.
- **Scenario:**
  1. The user approves an importer with `quotaGB: 40` (permissions.md allows up to 60) on a Mac with 30 GiB free.
  2. The plugin never calls `out.write`. It converts granted or staged sources to WAV, each with an output under
     5 GiB (a 198 KB FLAC of silence becomes a 230 MB WAV, per the mid-way review).
  3. Every reservation sees 30 GiB free and passes `30 - 4.5 ≥ 25`.
  4. The quota stops it at about 39 GiB, past the 30 GiB the disk had. The boot disk fills.
  5. With the default 2 GB quota, the floor is passed by up to 2 GB.
  - Committed pads items (`~/Music/Worship Rig/Pads`) keep the bytes after the run.
  - permissions.md: "Whatever the quota, Rig keeps 25 GB of the disk free."
- **Shown (ran):** RigRunBudget with the same calls `convert` and `reserveAndSpawn` make, and `free` left as the app
  leaves it:

  ```text
  quota 40 GB, 30 GiB free at the run's start, floor 25 GiB: 9 conversions of 4.5 GiB reserved = 39 GiB; the disk had 30 GiB
  reservations of 900 MiB passed with free=26 GiB, floor=25 GiB: 9; reserved 8100 MiB -> 18524 MiB would be left
  ```

  The wiring is reasoned from the code: `grep -n "run.free"` finds only lines 334, 347, 690, 704, 1080 and 1140. The
  real outputs I measured are 0.38–0.79 of their cap (see "held"), so 39 GiB reserved is about 30 GiB written.
- **Fix:**
  - Re-read the free space on `io` right before each reservation, or after each conversion ends.
  - Check `free - (reserved bytes not yet on the disk) - grow ≥ floor`: keep a running total of open reservations in
    RigRunBudget.
  - Add a unit vector with two reservations against one free figure.

### S3. An `out.write` to a converting `dst` replaces the conversion's reservation, so the quota can be passed

- **Where:**
  - `RigPluginImports.swift:687-694`: `out.write` sets the budget key `<out>/<slug>/<path>` to the size it writes.
  - `:1078-1084` and `:1147`: `convert` reserves `cap` under that same key.
  - `:1294`: when the conversion ends, the key is set to `min(bytes, reserved)` with no `check`.
  - `:1069`: `it.cases.claim` lets a file path be claimed again as the same file.
- **Scenario (quota 2 GB):**
  1. `convert` to `o:a.wav` reserves 1.9 GB.
  2. `out.write {path: "a.wav", b64: "AA==", append: false}` while it runs sets the key to 1 byte, and the budget drops
     to 0.
  3. `convert` to `o:b.wav` reserves 1.9 GB, and the same `out.write` trick drops it again.
  4. Both finish. Each output is renamed over its `dst`, and the keys are set back to 1.9 GB without a check.
  5. 3.8 GB is staged (or installed by a commit) against a 2 GB quota, and nothing answers `too-large`. Later
     reservations are refused, so the overshoot is bounded at about two running conversions.

  This undoes the mid-way S2 rule "the output's most bytes are reserved before anything runs". Combined with S2, the
  extra bytes also escape the floor.
- **Shown (ran):** the same budget calls in that order:

  ```text
  convert A → o/s/a.wav (1.9 GB reserved): ok budget 1900 MiB
  out.write 1 byte to o/s/a.wav while A runs: ok budget 0 MiB
  convert B → o/s/b.wav (1.9 GB reserved): ok budget 1900 MiB
  out.write 1 byte to o/s/b.wav while B runs: ok budget 0 MiB
  after both finish: 3800 MiB staged against a quota of 2048 MiB, no too-large
  ```

  The app-level wiring is reasoned from the lines above.
- **Fix (either works):**
  - Answer `busy` to `out.write` / `out.mkdir` on a path with a conversion running, which needs a set of running
    `dst` paths per item.
  - Or keep reservations in their own map that `out.write` can't overwrite.

## N-items (optional; worth doing)

### N1. `.imports.json` loses records: an unserialised read-modify-write on a concurrent queue

- **Where:** `RigPluginImports.swift:1012-1024`.
  - Each commit's completion dispatches a read, append and atomic write to `DispatchQueue.global`.
  - Two commits that finish within one append's time overlap, and the later write drops the earlier record.
- **Scenario:** a pads import of many small items. The ledger is PL4's "installed by" and a later lane's removal list.
- **Shown (ran):** the function copied as it is. One append with 3000 records takes 6.5 ms. 20 installs 5 ms apart:
  **19 of 20 recorded.**
- **Fix:** a serial queue for the ledger, or append on the run's `io`.
- **Integrity holds otherwise:**
  - A plugin cannot write `.imports.json` or `.import-children.json`. Plugin writes go only below
    `<id>/.import-staging/<token>/<out>/<slug>/`, through relPaths that refuse dot names.
  - The store's own folders are 0700.

### N2. welcome's `grants.read` order follows the store, not `read[i]`, so a plugin can't tell its picks apart

- **Where:**
  - `RigPluginImports.swift:1751-1757`: `grant()` removes the old entry and appends the new one, so a re-pick goes
    last.
  - `:305-329`: `grantsFor` lists in store order.
  - Each handle's `label` is the picked item's name (api.md §8.2 says so).
- **Scenario:** an importer with two folder picks ("Library", "Presets"). The user re-picks index 0, and from then on
  handle 0 is the Presets folder. Reasoned.
- **Fix:** sort by `index` (grants are bound by index now). Also a PL1 question: add `index` to each handle.

### N3. A scan answer that arrives after the 600 s deadline is applied to the next scan

- **Where:** `RigPluginImports.swift:1601-1625`. The page callback checks only `run.state == "scanning"`. It has no scan
  generation, and the deadline (`:1587-1592`) leaves the host wait in place.
- **Scenario:**
  1. The plugin answers page 1 at 601 s, after the user has started a new scan.
  2. The old page goes into the new tracker, and a second page chain starts.
  3. If the old chain ends first, the state becomes `scanned`, and the new scan's own `end` is never called.
  4. Its deadline then sees `state != scanning` and doesn't reply either, so `pluginImportScan` never answers.

  Reasoned. A plugin controls the timing.
- **Fix:** a scan generation captured in the closure, and remove the waits when the deadline fires.

### N4. `importer.import` has no timeout, and `pluginImportCancel` is advisory

- **Where:** `:1662` and `:1708-1713`.
- **Scenario:** a plugin that ignores `importer.cancel`, and makes one call every few minutes to dodge the idle drop,
  keeps `pluginImportRun` pending indefinitely. PL4 has to offer Stop, or the host should stop the plugin when a cancel
  goes unanswered for N seconds. Reasoned. The spec has no import timeout, so this is a PL1 question too.

### N5. A re-pick doesn't end the running run; a revoke does

- **Where:** `grant()` at `:1740-1758`, compared with `revoke()` at `:1762-1769`.
- **Scenario:** the user replaces pick 0 with another folder. The running importer keeps reading the old folder
  through the root fd until the run ends. Reasoned.
- **Fix:** stop it with `revoked` when a grant is replaced, as `revoke` does.

### N6. Grant roots on the main thread can mount a volume

- **Where:** `:309`. `URL(resolvingBookmarkData:)` uses `.withSecurityScope, .withoutUI` without `.withoutMounting`,
  on main, inside `grantsFor`.
- **Scenario:**
  1. A grant on an SMB share that isn't mounted makes resolution try to mount it while the main thread waits.
  2. Then `open()` (`:316`) on a hung mount blocks it again. LANE.md lists the open, but not the mount.

  Reasoned; there is no network volume here.
- **Fix:** `.withoutMounting`, as a minimum.

### N7. The leftover-child killer accepts `/bin/bash`, and two small lifecycle gaps

- **Where:** `:263`, `:1153-1183`, `:1352`.
- **The `/bin/bash` entry:** a recorded pid is bash only for the microseconds before `exec afconvert`. Listing it lets a
  stale or forged record kill a user's shell and its process group. A forged record needs same-user write access,
  which can kill anything anyway, so this isn't a privilege boundary. Tighten it to afconvert.
- **Not recorded:**
  1. The pid reaches main (`childStarted`, which records it and arms the kills) one hop after the spawn on io.
  2. A quit in that gap misses `appWillTerminate`, and the child is not in `.import-children.json`.
  3. With S1 unfixed, nothing stops it except its own end.
- **Fix:** record the child from `io` right after the spawn.
- **Pid and start time:** the matching is sound. A different process can't share both, and exec keeps both, so only
  the same afconvert matches. The N8 revert was checked below.

### N8. A commit in flight when the run stops still installs, after the driver has replied

- **Where:** `:764-803` and `:1652`. `endRun` answers the import wait with `stopped`, and `finishImport` replies without
  that commit.
- **Scenario:**
  1. A commit already queued on `io` completes after `stopped`.
  2. The pack is on disk and in the ledger, but not in the reply.
  3. If it is the only samples item, there is no rescan, so My Samples shows it after the next rescan or launch.

  Reasoned.

### N9. AudioToolbox probe: no crash found; its cost scales with a hostile file's packet count

- **Fuzz (ran):** 400,000 mutated files from WAV, AIFF, CAF (PCM and ALAC), M4A, ADTS AAC, FLAC and MP3 seeds.
  - Mutations: header bytes, extreme 32-bit fields, truncation, insertions, deletions and block copies.
  - Half were opened with the extension hint and half without, as a convert source is.
  - Result: no crash, no hang, slowest open 11 ms. Each ran in process, as the app does.
  - The probe runs on `io` (`:778`, `:1105-1117`), never on main.
- **Cost (ran):** a 200 MB file of minimal MP3 frames (MPEG-2 Layer III, 24 bytes each) took 5.1 s and 48 MB peak RSS
  for the whole process. It reports 209,190 s, so a convert from it is refused `too-large`.
- **Extrapolated, not run:**
  - A 2 GB staged file would take about 50 s of `io`, and every commit probes each audio file.
  - A 60 GB quota of such frames could reach GBs of transient memory in the app's process.
- **Fix:** cap the bytes or packets read per probe, or skip the packet count for MP3 and ADTS above some size.

### N10. Smaller things

- **out.write chunk + 1 or + 2 bytes:** answers `invalid`, not `too-large` (`:670-676`). The coarse length check lets
  it through, and then `decodedCount > chunk` is `invalid`.
- **A vanished entry:** `fs.list` answers `failed` (`RigPluginImportFS.swift:162`), but `fs.stat` / `fs.open` answer
  `scope` (`:495`). Pick one.
- **knownIds:** cached once per run (`:922-929`). Two importers running at once can each install a pack with the same
  instrument id. Reasoned.
- **8-channel AAC:** `-d aac` with 8 channels fails in afconvert (exit 1, ran). This is a plain `failed`, which is
  fine, but say so in the spec questions.

## Mid-way fixes: re-attacked

| Claim | Result | How |
|---|---|---|
| S1 deep-tree removal | holds | ran: a 3000-deep chain with a file at each level removed in 0.63 s; 20,000 files + 600 nested folders in 0.76 s |
| S1 16-component staging cap | holds | revert spot-check below |
| S2 output bound (disk) | holds | ran: the file stops at `cap` (10240 of 204800 bytes) even with SIGXFSZ blocked; afconvert deletes its partial output |
| S2 ulimit wrapper: injection | holds | reasoned: the script is a constant; plugin text never reaches argv (src is fd 3, dst is a host path `.import-staging/<token>/.tmp/c<n>.<ext>`, format and rate from allowlists); the env is PATH alone (no BASH_ENV, POSIXLY_CORRECT or SHELLOPTS) |
| S2 `-f` block size | holds | ran: /bin/bash 3.2.57 on macOS 27.0.1, argv[0] `/bin/bash`, so not POSIX mode and 1024-byte blocks (POSIX mode would be 512, a smaller cap: fail-safe) |
| S2 killed group leaves no grandchild | holds | reasoned: bash execs afconvert, which doesn't fork; the group kill reaches it |
| S2 output caps vs real afconvert | hold | ran, lane argv: AAC 0.20–0.39 of cap (1, 2 and 6 ch; 44.1/48 kHz; 96 kHz source); WAV 0.61–0.79; 20-min 8 kHz FLAC 0.79 |
| S2 crash safety (CPU limit) | **does not hold in the app** | S1 above |
| S3 progress fields and bounds | holds | revert spot-check; `progress()` keeps four fields of scanned keys |
| N3 hard-link truncation | holds | revert spot-check |
| N4 hidden files (dot, UF_HIDDEN, via links) | holds | revert spot-check; read `list`, `inside` and `openChain` |
| N6 disk floor | **partly** | `out.write` and `out.mkdir` hold; `convert` doesn't (S2) |
| N8 pid + start time | holds | revert spot-check; reasoning in N7 |
| N9 manifest allowlist | holds | read `instrumentKeys`, `layerKeys` and `checkExtras`; only `instruments` at the top; 1 MiB |
| N10 AudioToolbox probe | holds (no crash found) | N9 above |
| N12 probes | present and passing | self-test: `fetchOtherPlugin` and `fetchMainApp` 0 or 404, the iframe blocked, the top-frame navigation refused, the handle never served |
| N13 RigGrantRoot locking | holds | `dupFd` and `close` under one lock; `closed` is unused; revert spot-check |

## Other claims tested

| Claim | Result | How |
|---|---|---|
| Commit atomicity | holds | ran: kill -9 at 0–120 ms into `stage` + `finish` of a 400-file item, 60 runs: 30 whole, 30 none, **0 partial**; the dot commit folder is left in 30 (cleaned at launch with the switch on, as ruled) |
| Collisions with user packs | hold | reasoned: any-case name in the destination, any slug in later My Samples roots, installed instrument ids, then `RENAME_EXCL` |
| rigShell seams | not reachable | `RigShellRouter.allowed`: rig://app main frame only. Plugin views have no rigShell. The phone's commands are `PAGE_COMMANDS` (7 transport commands), and app/js has no `shell.call` with a computed name |
| Runner states | hold | reasoned: `endRun` on stopped, failed, suspended and restarting (crash); quit emits no event, but `appWillTerminate` kills the children; stop during a scan or import answers `stopped` |
| Main thread: fs.list paging | fine | ran: building a 535-entry page takes 0.88 ms (-O), so cursor replays at 100 a second cost about 9% of main |
| `validGrants` | holds | it drops only on a mismatch at an index; deterministic for a given manifest |

## Revert table spot-check (ran, scratch copies)

Each revert was applied in a fresh copy, then `swift-unit.sh` was run:

| Revert | Result |
|---|---|
| S1 depth cap | exit 1: "S1: a 17-component staging path: valid; … convert dst: valid; out.write 17 deep: written" |
| N3 O_TRUNC | exit 1: "N3: out.write (replace) through a hard link: truncated" |
| N13 dupFd | exit 1: "N13: a closed root's fd: dup'd" |
| grants, pick only | exit 1: "types widened at the index: kept; label changed at the index: kept" |
| N8 start time | exit 1: "killed 2, status 9" |
| N4 UF_HIDDEN in list | exit 1: "only the visible file is listed: [Library, a.wav, flagged.wav]" |
| S3 progress fields | exit 1: "a progress item with an unknown field: accepted" |

All 7 are killed as LANE.md says. The table has no row for the signal mask: the RLIMIT test runs on main (S1).

## Gates (ran)

| Gate | Result |
|---|---|
| `tools/plugins/swift-unit.sh` | ok 999; 176 of 176 scope vectors refused |
| `node --test test/unit/plugins/*.test.mjs` | 42 pass, 0 fail |
| `tools/mac/check.sh --rev lane-pl3 --stage apple-mac,selftest --jobs 3` | apple-mac PASS (1 warning); selftest PASS, 74 checks, 64.85 s; all seven `plugins-import*` rows ok. Cache deleted afterwards |

## Not verified

- Every app-level wiring claim in S2 and S3, and in N2–N8, is reasoned from the code. The budget arithmetic is run.
- The S1 fix was verified in the pure harness, not in an app build.
- No real crash recovery, network volume or NSOpenPanel click was tested, as in LANE.md.

## Round 2

Reviewed: `lane-pl3` at 45c5764a, rebased onto v2-native f9ebf975 (PL4 merged). The fixes are cacbe37e, and the
LANE.md round notes are 45c5764a.

### Verdict: MERGE

S1–S3 are fixed, and I re-ran each one against the new code. N1–N8 and N10 are fixed as the author claims, as far as I
checked them. Three app-level reverts each fail their own self-test row. The new nits below (R2-1 to R2-4) are optional
and need not block the merge.

### S-items, re-run

- **S1 (ran):** the round-1 harness was rebuilt from the new sources, with spawnLimited called from the main thread, a
  serial DispatchQueue and a global queue.
  - All three give `child=signal 25 size=10240`.
  - The CPU loop with `ulimit -t 2` gets `signal 24 after 2.0 s` from a GCD queue (round 1: still running at 8.5 s).
  - The 20-minute FLAC, converted from a GCD queue with a 1 MB cap, gets `signal 25`.
  - `RigChildLedger.spawn`, called from a GCD queue: the child is in `.import-children.json` before the call returns,
    and `killAll` ends it with SIGKILL.
  - Unit revert (dropping `SETSIGMASK | SETSIGDEF`): the test fails with "status 256, wrote 10240" and "status 9 after
    6.0 s". The test now spawns from a queue, so it guards the fix.
- **S2 (ran):** the same numbers as round 1, with the new `RigRunBudget`.
  - Quota 40 GB, 30 GiB free, floor 25 GiB: the **second** 4.5 GiB reservation is refused ("less than 25 GB would be
    left"); round 1 allowed 9.
  - With 8 MiB of writes in flight and 10 MiB above the floor, a 4 MiB reservation is refused.
  - In the app, `run.free` is now re-read before each `out.write` (`RigPluginImports.swift:705`) and each reservation
    (`:1191`), and promises still in flight come off it (`unwritten`).
- **S3 (ran):** the round-1 sequence again.
  - Reserve A: 1.9 GB.
  - An `out.write` to A's path now answers `busy` in the app (`:693`, `:748`; the dst and staged src checks at
    `:1104`, `:1112`). Even a 1-byte set of that key leaves the budget at 1900 MiB, because the reservation is kept
    apart.
  - Reserve B is refused: over the quota.
  - `settle` checks the quota again (`:1355`).

### App-level reverts, spot-checked (ran)

One build of a scratch tree with three reverts in it: `check.sh --src`, apple-mac and selftest. Each revert failed its
own row:

| Revert | Row that failed |
|---|---|
| S3: the `busy` guards in `out.write` and `out.mkdir` taken out | plugins-import-convert: "out.write / out.mkdir on a converting dst: ok / invalid (want busy)" |
| N5: a re-pick doesn't stop the run | plugins-import-lifecycle: "N5: a re-pick left the run going (running)" |
| S2: free space not read again before a reservation | plugins-import-floor: both cases `ok`/`ok` ("two conversions over the floor"; "a conversion after the free space fell") |

The three rows are independent, so one build was enough. Exit 1; the other 74 checks passed.

### The self-test budget on CI: no overrun expected from this lane

**70.2 s is the whole run, not the part that counts against the 90 s.** RigSelfTest's `budget` (90 s) covers only the
checks before the plugin rows. The plugin rows have their own 75 s (`pluginBudget`, less 5 s for the end checks).

Measured on this tip (ran, the mini, from selftest.json's check times):

| Part | Time | Budget | At 1.3x (CI) | Notes |
|---|---|---|---|---|
| Before the plugin rows | 36.7 s | 90 s | about 48 s | the last such check at 36.7 s |
| Plugin rows | 32.6 s | 70 s usable | about 42 s | `plugins.totalMs` 32,637 |

- **Before the plugin rows:** PLCI's own CI numbers had these checks ending at 55.7 s (macos-15) and 67.2 s
  (macos-26), and they are untouched by PL3. Fine.
- **Plugin rows:** PLCI sized 75 s as twice the mini's rows plus about 20 s for diagnostics on a failure. At 1.3x plus
  those 20 s, the worst case is about 62 s of the 70 s usable.
- **What this lane added:** the importer rows grew from 4.5 s to 7.6 s (lifecycle 2.88 s, floor 0.19 s). That is
  about 10 s of the margin at CI speed. It's fine now, but it's the thing to watch: one more slow row, or a slower
  runner, and the diagnostics path would hit "not run" rows.
- Reasoned: I have no CI run of this tip.

### Other fixes (read; checked where noted)

| Item | Status | How |
|---|---|---|
| N1 | fixed | `RigImportLedger` serial queue; the author's unit revert drops records |
| N2 | fixed | `RigGrantRules.valid` returns index order, one per index |
| N3 | fixed | the scan generation is captured in the page callback and the deadline (`:1631-1663`); the self-test row passes |
| N4 | fixed | the import timeout (1 h) and `enforceCancel` (10 s, then `cancelled` and a stop as `user`); read, and the row passes |
| N5 | fixed | app revert above |
| N6 | fixed | `.withoutMounting` on a concurrent queue, main waits at most 2 s; see R2-3 |
| N7 | fixed | the child is recorded before spawn returns (ran); `leftoverTools` is afconvert only; quit runs `killAll` |
| N8 | fixed | a late commit installs, then a rescan; the row passes. Committing bytes are held (`committing`/`refund`) |
| N10 | fixed | `writeSize` answers `too-large`; `fs.list` of a vanished folder answers `scope`; `RigInstrumentIds` takes one lock around the check and the rename |

### New nits (optional)

- **R2-1. `ulimit -f` rounds the block count up** (`RigImportFS.swift:576`), so a file may reach `cap + 1023` bytes.
  Ran: a 1,000,000-byte cap stopped at 1,000,448. An output in that window is caught by the 100 ms watch or by
  `bytes > job.reserved` (it aborts), so this fails closed. Rounding down removes the odd case.
- **R2-2. The reservation is released at reap** (`:1287`), before `settle` puts the output into `staged` (`:1355`).
  For that moment the bytes are in neither, so another reservation's quota check doesn't see them. `settle` then
  refuses and the run aborts: this fails closed. Releasing inside `settle` would be exact.
- **R2-3. N6:**
  - Each run start still costs main up to 2 s when a pick hangs.
  - Each hung open strands a thread of the concurrent queue.
  - A pick left out shifts the later handles, so handles still say nothing about their `read[i]`. Adding `index` to
    each handle stays a PL1 question.
- **R2-4. Leftover child records with no start time.** `RigChildLedger.spawn` records `(0, 0)` when `startTime` fails,
  which can never match at launch. That's fine, but it leaves a dead row until the child is reaped.

### Gates (ran on 45c5764a)

| Gate | Result |
|---|---|
| `tools/plugins/swift-unit.sh` | ok 1096; 190 of 190 scope vectors refused |
| `node --test test/unit/plugins/*.test.mjs` | 53 pass |
| `check.sh --rev lane-pl3 --stage apple-mac,selftest --jobs 3` | apple-mac PASS (1 warning); selftest PASS, 77 checks, 69.9 s; all nine importer rows ok |
| Settings (mac) | not re-run |

The check caches were deleted afterwards.
