# CONVFIX skeptic review (2026-12-02)

Branch `lane-convfix` @ 92a02ddb (b1260e0f, 3d23ccab, 92a02ddb on d3064b82). Reviewed in a throwaway detached worktree
in the session scratchpad. The fix was reverted or mutated there, never in wt-convfix, and nothing was stashed. Release
build of `rig_hostkit_tests` and `rig-hostkit` in a separate scratch build dir, -j4, with 52 GB free.

## Verdict: MERGE

There are no must-fix findings. Both fixes do what the lane says. The failing-first tests fail for the right reasons.
server.js and hostkit match byte for byte, including the cap. The engine is untouched and no fixture changed. The nits
below are worth a follow-up, and N1 and N2 matter for the conversion plan more than for this diff.

## Evidence

- **`app/js/engine` untouched:** `git diff --name-only d3064b82..lane-convfix -- app/js/engine` is empty.
- **Fixtures clean:** `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` is empty, and the
  diff touches none of them. The wt-convfix tree is clean, apart from this file.
- **Lane head, node:** `validate-pack.test.mjs` passes 3/3 and `packs-cap.test.mjs` passes 2/2.
  `test/unit/server/**` + `test/unit/exs/**` + `samples-shape`: 89 pass, 2 fail, 12 skipped. Both failures are
  environmental, as LANE.md says: `spawn ffmpeg ENOENT`, and a CLI log line that says `ffmpeg ×8` where `×2` is expected.
- **Lane head, native:** `rig_hostkit_tests` passes 219/219 (5 skipped). The CONVFIX cases print −20.13 dB at 2 s and
  −inf after the cap for cap20 / cap30 / legacy (16 s). cap60 gives −20.13 dB at 38 s.
- **Parity at the lane head**, with `RIG_HOSTKIT_CLI` set to the scratch build: `parity.test.mjs` +
  `samples-parity.test.mjs` pass 13/13 in 14.6 s. That covers the `caps` and `edge` trees at the new cap. The ctest
  TIMEOUT is 300 s.

### Failing-first checks (fix reverted or mutated in the scratch worktree)

| Change in scratch | What fails |
|---|---|
| `validate-pack.mjs` back to the base version | validate-pack 1 and 2 fail. Test 3 passes, for the wrong reason: the "not in schema" error also mentions maxSec. LANE.md says so. |
| `server.js` back to the base version | packs-cap 1 fails (`500 !== 900`). packs-cap 2 fails, but only on `USER_PACKS_MAX undefined` (the missing export), not on the missing line (N4). |
| server.js cap 2000, but silent | packs-cap 2 fails |
| server.js error added per root, not once (`scanUserSamples`) | packs-cap 2 fails |
| server.js error only in `scanUserSamples`, none in `listPackDirs` | packs-cap 2 fails (`[]`) |
| server.js `listPackDirs` error per root | packs-cap **passes**. Only `parity.test.mjs` edge catches it, which needs a built CLI (N3). |
| server.js cap 500, with the line | packs-cap 1 and 2 fail |
| hostkit `patches.h` / `patches.cpp` / `samples.{h,cpp}` back to the base versions | ctest "900 converted packs" fails: `500 == 900`, `sk-0499 == sk-0899`, `REQUIRE(0 == 1)` errors |
| hostkit `patches.cpp` silent (no line) | Only `parity.test.mjs` edge (`unit.hostkit-parity`) catches it. All the ctest C++ cases pass. Acceptable, because ctest runs the parity test. |
| hostkit `samples.cpp` per root (`capped = true` removed) | ctest `REQUIRE(2 == 1)`, and samples-parity caps fails |

### server.js and hostkit behaviour

I read both sides line for line:
- **Order of checks:** dot-folder and non-dir skip, then the cap, then the duplicate slug check.
- **Counting:** both count registered packs. A sample folder without a manifest doesn't count; `listPackDirs` counts
  every folder.
- **Once per scan:** the `capped` flag also stops later roots.
- **Which packs survive:** the same packs as before the fix. The skips moved ahead of the cap check, but skipped entries
  never changed the count.
- **Error text:** the same text, built from the unresolved `root` in both.

The parity corpora still reach the cap:
- **samples `caps`:** 2060 folders, about 41 of them without a manifest. The test asserts `packs.size === USER_PACKS_MAX`
  and exactly one cap line.
- **patches `edge`:** r2 has 2005 folders plus others. `zz after the cap` and `root three` are still cut.

Byte-for-byte parity therefore covers the line's text and position on both scans.

### Is 2000 safe?

I generated realistic packs in the scratchpad: one instrument each, 3 layers × 88 notes, pretty-printed.

| | 900 packs | 2000 packs |
|---|---|---|
| `scanUserSamples` | 210 ms | 228 ms (warm) |
| `scanUserPatches` | 75 ms | 87 ms |
| Merged `/api/user-samples` body | 1.6 MB | 3.6 MB |
| Node heap growth | | +14 MB |

At 2000 packs, `rig-hostkit samples-scan` takes 0.14 s (82 MB max RSS) and writes a 4.35 MB merged manifest.

Nothing caps the merged manifest's size:
- the core reads it with `yyjson_read_file` (manifest.cpp:414);
- the bridge has no reply cap;
- the 4 MiB `kUserManifestMaxBytes` applies to each input manifest, not to the merged one.

No other limit assumed 500. I grepped app/, server.js, native/ (core and apple), test/ and the md docs for the constant
names and `500`. The only hits are in older reviews.

### The validator against the engines

- **`maxSec` in [1, 60]:** this matches sampler.js `MAX_SEC_RANGE` and process_sample.h `kMaxSecMin/Max`. `null` and
  `false` are accepted, as the engines read them as the legacy rule.
- **`undampedFrom`, an integer 0..128:** this matches the `clamp(round(u), 0, 128)` in both engines.

The validator is stricter than the engines in a few places, which is right for a lint:
- for `maxSec`: `"30"`, `0`, `0.5` and `true`;
- for `undampedFrom`: `"90"`, `60.5` and `true`.

The engines would coerce or clamp these values, and in one case play a 1 s cap (`maxSec: true`).

All four trial manifests on disk (read-only) give `[]`, including the current piano at `maxSec: 15`.

## Findings

No S findings.

- **N1: the lane's premise no longer matches the trial packs on disk.**
  `~/Music/Worship Rig/Samples` (mtime 2026-12-02 20:15 local, after the lane's measurements) now holds two
  **category** packs. `sunday-keys-piano/manifest.json` lists `sk-church-grand` with `dir: "sk-church-grand/v0-74"`,
  2 velocity layers [0-74][75-127] and `maxSec: 15`. `sunday-keys-pad/` holds `sk-juno-saw-pad` with `maxSec: 30`.
  The nested `<pack>/sk-*/manifest.json` files are never read: the scan is one level deep.
  - LANE.md:3-4 and :17-25 describe one pack per instrument (`sk-*/manifest.json`), 3 layers and maxSec 20.
  - With the category layout, ~900 instruments are a handful of packs, so the 500 cap would never have been hit. The
    fix stays correct and harmless.
  - The limit that now matters is `USER_MANIFEST_MAX_BYTES` (4 MiB per pack, server.js:75). At ~750 B per compact
    entry, that is about 5,500 instruments per category pack, so it is fine.
  - Worth one line in the conversion notes. The decode figures in LANE.md (960000 frames for `v0-59/A0`) are for files
    that are no longer there.
- **N2: in the category layout, `--validate` fails on size** (outside this lane's diff, but next to its goal).
  tools/exs/validate-pack.mjs:111 defaults `maxMb = 120` for the **whole pack**, and :162 enforces it. On disk,
  sk-church-grand is 11 MB and sk-juno-saw-pad is 12 MB. A category pack with more than ~10 instruments therefore fails
  `pack is N MB > 120 MB` unless it is run with `--max-mb 0`. A per-instrument size check would fit both layouts.
- **N3: `packs-cap.test.mjs` doesn't check "once" for the patch scan.** In test/unit/server/packs-cap.test.mjs:60,
  `scanUserPatches([root])` uses a single root and `includes(line)`. With `listPackDirs` adding the line for each root,
  the test still passes (mutant above). Only `parity.test.mjs` catches it, and that test is skipped without a built
  `rig-hostkit`. Suggested fix: `scanUserPatches([root, root])`, then assert exactly one cap line.
- **N4: the "fails before" wording for packs-cap test 2 is inaccurate.** LANE.md:23 and CONTRACT_CHANGES.md:14946 say
  "2/2 fail before: 500 !== 900". Test 2 fails on the base only because `USER_PACKS_MAX` isn't exported
  (`'USER_PACKS_MAX undefined'`). The mutants show that it does test the line itself.
- **N5: the cap line can be wrong or hard to see.**
  - **Wrong:** the line says "more than 2000 packs" whenever any candidate folder follows the 2000th registered pack.
    That folder may not be a pack: a song-only folder, a folder with no manifest, or a link to a file. The wording
    should be "at most 2000 packs are read; …" (server.js:81, patches.h:34).
  - **Hard to see:** the line goes in at its sorted position, so after any earlier pack error it isn't `errors[0]`. The
    rescan toast shows only `errors[0]` (controller.js:3040). The native launch scan only `NSLog`s its errors
    (RigSamples.swift:102). So at launch the cap is still invisible until Rescan, and in a messy library it is hidden
    behind "n problems (first one, …)".
  - These are UI questions, and changing the order would touch both ports and parity.
- **N6: the remote snapshot gets bigger.** remote-host.js:700 sends `inst: listInstruments()` in every snapshot, inside
  `snapshotMax` (4 MB, remote_v2.h:73). A user catalogue entry is ~404 B (cache_service.cpp `userCatalogueJson`), so
  about 355 KB for 900 instruments and about 790 KB for 2000. That comes out of the library's budget in the BACKLOG
  "Snapshot size, S-A" row. It doesn't come from the cap: one pack can already list thousands of instruments. Worth
  adding to that row.
- **N7: memory is bounded only per manifest.** Each manifest may be 4 MiB, so 2000 packs could in theory add up to
  8 GiB of JSON (2 GiB before), and neither port has a total. Patch packs do have one (`USER_PATCH_TOTAL_MAX_BYTES`
  8 MiB). This is only a pathological case. An aggregate cap would need to be the same in both ports.
- **N8: stale line references.** patches.h:18 says `// server.js:76-88` and samples.h:22 says `// server.js:75-76`.
  The constants moved down by 3 lines.
- **N9 (for the conversion, not this diff): no default `undampedFrom` for converted pianos.** Converted pianos with
  `category: "piano"` get no `undampedFrom` default, because user packs are `secondary`: sampler.js:129,
  manifest.cpp:287. So their top notes are damped, unlike the factory pianos. The trial piano has no `undampedFrom`. If
  undamped top notes are wanted, the converter should write `undampedFrom` explicitly. The validator now accepts it.

## Couldn't verify

- I didn't run the UI suites, as instructed. So I couldn't check how pickers, Settings and the remote page perform with
  900–2000 instruments.
- I didn't run the ASan or llvm@20 builds. I ran only a Release build of the two hostkit targets, not the full ctest
  (124).
- I didn't time a cold-disk scan of 2000 real packs. My figures are warm-cache, on generated trees.
- The lane's AAC decode and memory figures are for trial files that have since been replaced (N1). I didn't re-measure
  them.

No test files were added for this review. The throwaway worktree and build dir were in the session scratchpad.
