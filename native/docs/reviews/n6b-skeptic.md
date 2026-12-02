# N6b skeptic review: the GarageBand / Logic importer in the native Mac app

Lane `lane-n6b` (worktree `/home/claude/wt-n6b`), builder tip 4b84478a on origin/v2-native c3466aec. At the end of
the review origin had moved to 48d9e311 (reserve follow-ups: hostkit remote C++, its tests and review, SESSIONS.md).
I rebased onto it. The only conflict was the appended CONTRACT_CHANGES log, and I kept both sides (origin's sections
first, then N6b's). No file is touched by both sides, so per "Gate scope" nothing needed re-gating; the fixtures
check is still empty. Reviewer commits are prefixed `n6b-skeptic:`.

**Verdict: MERGE AFTER FIXES.** The fixes are already on the branch (below). What is left is what only CI and the
Mac can show: the Swift has never been compiled. Merge it, let mac-check build it, and fix compile errors forward.
The watch list below gives a fallback for each risky API. The design holds up. The main page never gets a path or
a primitive. The hidden page's CSP is `connect-src 'none'`, so even a compromised page has no way out. Scope comes
only from Swift. Library reads follow links as n6a-skeptic recommended; home writes don't. I found one real hole
(S1: audio could be laundered back into a page), one app-crash path from page numbers (S5) and three smaller races.

## Fixes made (each has a test or a self-test row)

| id | where | what was wrong | fix |
|---|---|---|---|
| S1 | RigImporterFS.read / checkConvert | `convert` writes library audio into the home; `link` or `rename` can then name it `<home>/x/manifest.json`; `read` returned it. Audio reached the page | the home's two reads return **JSON only** (≤ 4 MB, else EINVAL); `convert`'s `dst` must end in `.<format>`. The core only ever reads JSON there |
| S2 | RigImporter / RigAudioConvert | a `convertCancel` arriving while the job's scope check was still on fsQueue found no job: that conversion ran to its end (and past the core's cleanup). A convert checked for a page that was then dropped still started | `cancelledEarly` ids (cleared on `cancelAll`); `generation` bumped by `dropPage` |
| S3 | RigAudioConvert.run | the job is checked on fsQueue but written later on the OperationQueue; in between, a page could rename an existing symlink (e.g. a pack Ryan linked to another drive) into the job's folder | right before its rename, the converter checks again that `dst`'s folder resolves inside the home; otherwise it removes the `.part` and fails. Residual: a transient `.part` can be written through such a link and then removed |
| S4 | RigImporterFS.write | `O_TRUNC` at open: a home file with a second hard link elsewhere was truncated and rewritten | open without truncating, require a regular file with `st_nlink ≤ 1`, then `ftruncate` |
| S5 | RigConvertJob.init, fadeFrames | `Int(a.rounded())`, `UInt32(bitrate)` and `Int(stUs × rate / 1e6)` trap on page numbers like 1e300. That kills the app and its audio | every number bounded before converting; ≤ 64 segments |
| M1 | RigConvertMath | not exactly convert-ref.mjs: `(x × 100).rounded()` rounds a product that is already rounded, while `toFixed` uses the exact value. My JS port of the Swift (`/home/claude/scratch/n6b-skeptic/swiftmath.mjs`) differed on 9506 of 800 k gain values and gave a fade start 1 frame off on 236 of 300 k totals | `jsFixed`, an exact `Number(x.toFixed(d))` (fused multiply-add residual for ties). Its JS twin (`fixed.mjs`, BigInt-exact fma) matches V8 on 7.7 M values with 0 differences. `importer-vectors` also checks 6 toFixed values, a fade start and a gain against V8's |
| W | writeWav | rounded half away from zero; ffmpeg's s16 output is `lrint` (half to even) | `.toNearestOrEven` (exact ties only) |
| U1 | settings-import.js | the 2.0 Mac app told the user "install ffmpeg (brew install ffmpeg) for the best result", which does nothing there | no encoder note when the scan's encoder is `native`. Electron never sets `native`, so 1.x is unchanged. Tests: settings `importer.mjs`, native-shell "lane N6b" |
| T1 | RigSelfTestImporter | the import probe could wait 15 s plus the page's 20 s ready timeout. With ~49.5 s already used, a hung importer would have run the whole self-test into its 60 s budget, which hides every result | the probe (scan included) ends 5 s before the budget at the latest (`deadline` from `RigSelfTestRunner.startedAt`) |
| T2 | RigSelfTestImporter | `importer-cuts` depends on AAC priming behaviour no one has measured | report-only until two mac-check runs show its lags and lengths. Then make it required (one word) |
| — | noPage reply | `"items": []` in a `[String: Any]` literal is an empty collection typed only as `Any`, which may not compile | `[Any]()` |
| — | self-test | `fs.writes` was read on main while fsQueue appends to it | read through `fsQueue.sync` |
| V | scope-vectors.json | thin spots | 95 → 107 cases: freeBytes of `/`, the cache file as a mkdir, the cache folder (write, list), a link from the cache into the home, a rename onto the home, `..importing`, an `.exs` in the home, a sibling of the bundle, tmpDir in another work folder, stat of a `.part`, `manifest.JSON` (byte comparisons) |

`importer-escape` now also checks S1 and S4: a write to a hard link of `Outside/keep.txt` gives ESCOPE (the file
keeps "keep"), and a 4-byte `RIFF` named `manifest.json` gives EINVAL. JS mirror test:
`scope.test.mjs` "n6b-skeptic S1/S4". Without the fix, the link-then-read step returns the bytes.

## 1. Scope (security)

- **Main page → Swift**: only `garageBand*` with `reindex` (bool) and `keys` (≤ 1000 strings of ≤ 64 UTF-16 units),
  checked in 80-importer.js, again in Swift and again in the page. No path, root, home, cache or repoRoot can be set
  by any message. `config` is computed in Swift from env / RigPaths / Bundle every time it is called.
- **Router guard**: `rigExs` exists only on the hidden view's own `WKUserContentController`. The handler checks
  `message.webView === pageView`, main frame, the `rig://app` origin and path `/exs-host.html`. The navigation
  delegate allows only `rig://app/exs-host.html` in the main frame and makes no windows. The main view has no
  `rigExs`, so an exs-host.html iframe or navigation in the main window gets nothing. The hidden page shares the
  scheme handler, so it could GET `rig://app/api/*`. Those routes are read-only and its CSP (`connect-src 'none'`,
  `img-src 'none'`) gives it no channel out.
- **Symlinks / TOCTOU**: the adversary here is the page. It cannot create symlinks: `link` is `linkat` with flag 0,
  of a regular file only (lstat), inside the home. All primitives run on one serial queue, so the page cannot race
  itself, except against the converter (S3, fixed as far as a path API allows). Each check that matters:
  write/read-in-home use `O_NOFOLLOW` on the last component, with the parent's realpath inside the home's realpath.
  mkdir realpath-checks every component as it is made. remove lstat-checks, opens dirs with
  `O_DIRECTORY|O_NOFOLLOW`, walks with `fdopendir` / `fstatat(AT_SYMLINK_NOFOLLOW)` / `openat(O_NOFOLLOW)` /
  `unlinkat`, and never descends a link. A swap between lstat and open fails closed (ELOOP / ENOTDIR). The home itself
  is never removed or renamed. A local process running as the user can race any of this, but it already has the
  user's files.
- **What can still leak to the page** (accepted by design, n6a-skeptic): file *names* through `list` / `stat` /
  `realpath` of a link inside a root or the home, and the bytes of a file that a library link named `*.exs` points
  at. Only someone who can already write into the library can plant either.
- **`manifest.json` read** (beyond the n6a list): needed by EXSID's folderState. It is safe: exactly
  `<home>/<non-dot>/manifest.json`, parent realpath inside the home, `O_NOFOLLOW`, now ≤ 4 MB and JSON-only (S1).
- **Leftover hazard to note, not fixed**: if `RIG_GB_LIBRARY` ever listed a folder inside My Samples, a page could
  rename converted audio to `*.exs` and read it. That takes an environment variable, not a page.

## 2. Swift correctness

Read as the compiler would. No Swift toolchain is reachable from this box (download.swift.org is blocked by the
proxy), so this was by eye. Confirmed against sources:
- The Darwin overlay has `openat(_:_:_:)` and `openat(_:_:_:_:)` (the non-Windows branch of
  [Platform.swift](https://fuchsia.googlesource.com/third_party/swift/+/ff3a272986d6bd73c7c979b248bff163e58dc391/stdlib/public/Platform/Platform.swift)).
- Setting `kExtAudioFileProperty_ConverterConfig` to a NULL `CFArray` after changing the encoder's properties is
  Core Audio's documented flush step
  ([coreaudio-api](https://lists.apple.com/archives/coreaudio-api/2010/Jul/msg00199.html)).
- The delegate signatures match RigNavigation.swift, which CI already builds.
- `stat` shadowing: every call that could hit the instance `stat` / `realpath` / `rename` / `mkdir` / `read` /
  `write` is `Darwin.`-qualified. `lstat`, `fstat`, `fstatat`, `unlinkat`, `rmdir`, `unlink`, `ftruncate` and
  `opendir` have no namesake in the class.
- `inactiveSchedulingPolicy` (macOS 14) and `isInspectable` (13.3) are fine at the 14.5 deployment target.

**Threading**: everything the page and main page touch is on main (WebKit callbacks, replies, `flags`,
`generation`, `inFlight`, `lastState`). The primitives run on the serial `.utility` fsQueue and reply via
`main.async`. Conversions run on the OperationQueue (`cpus − 2`, 1…4) and answer via `main.async`; the only shared
state is `RigConvertFlag` (NSLock) and the stateless `parentResolvesInside`. Swift 5.9 mode, so non-Sendable
captures are warnings at most.

## 3. Converter maths

Order matches convert-ref.mjs: per-segment clamp → per-segment HPF with zero state → join → gain → fade. The biquad
is DF-I in double, and the coefficients match exactly. Precision now matches too (M1). The 15 vectors were already
exact through the port (max |Swift − ref| = 0, worst check error 5e-10). `.part` cleanup happens on every exit:
cancel before decode (no file yet), a Fail inside decode or write, cancel after the write, verify failure, rename
failure and any other error. `unlink` never follows a link.

## 4. Polyfill and gb-importer port

`gb-importer.js` is importer-host.js's state machine verbatim: keys, LIMITS, `busy`, 100 ms throttle with forced
state changes, 5 s cancel grace, dead-worker endings, and `finish` 50 ms after a result. The differences are the
injected `now` and keyOf. The core is stateless across runs, so sharing one core between "workers" is equivalent.
80-importer.js `garageBandGone` reproduces importer-host's dead-worker ending. `garageBandStatus` with no page
returns the last snapshot. Snapshots reach Settings as copies. The Electron files (importer-host.js, main.js,
preload.js, import-worker.mjs, tools/exs/*.mjs) have no diff. The Electron package gains the three new app files
through `app/**/*`, unused there.

**The 10-minute idle drop, for Ryan:** to save ~50 MB, the importer's hidden helper closes after 10 minutes with
nothing running. If you scan, leave the list open for more than 10 minutes and then press Import, it says "That
didn't work. Press Scan again and try once more." Scan again (quick, it uses the saved index) and Import works.
Nothing is lost or half-written. A running import is never dropped.

## 5. Self-test

All five steps are deterministic: generated files, no timers except the import's bounded wait, and fixed signals.
Their cost on top of ~49.5 s is an estimate, not a measurement: page start ~1 s, scan + 3 small conversions ~1–2 s,
the lag search ~0.3 s in Debug, so ~3–5 s. That leaves 5–10 s of headroom, which is why T1 caps the wait. The steps
clean up after themselves: escape removes its links, tree and hard link, and the import writes under
`<temp>` (`worship-rig-selftest-<pid>`), which `finish()` deletes. A budget timeout `_exit`s without cleanup, as
before.
Recommendation: keep `importer-scope`, `-vectors`, `-escape` and `importer` required. They are the only proof the
Swift works. `importer-cuts` is report-only for now (T2).

## 6. Bundling

`stage-exs.sh` stages exactly the 7 modules (checked: `--check` passes on a fresh stage and fails with an extra
file). project.yml adds only `build/exs` to the macOS target; the iPad target gets nothing. package-release.sh
runs `--check` on the built app. check.sh exports `tools/exs` for staging and the vectors, and sets `RIG_EXS_DIR`.
whitelist.test.mjs keeps stage-exs.sh, `exsModules`, core-browser's list and the core's import graph equal. Nothing
else from `tools/` ships in the Mac app.

## 7. Gates (tree 047b8ea7, box load 2–5 from the E2 skeptic's ctest)

| gate | result |
|---|---|
| exs + importer-host (`node --test test/unit/exs/*.test.mjs test/unit/shell/importer-host.test.mjs`) | 104: 97 pass, 7 opt-in skips |
| native-exs + native-shell unit files | 123/123 |
| gates.mjs unit | PASS 100 s (1146 pass, 0 fail, 41 skip) |
| shell-unit | 498/498, 44 s |
| native-shell | 51/51, 47 s |
| settings | 134/134, 164 s |
| electron (`xvfb-run`, boot + importer) | 24: 23 pass, 1 macOS-only skip |
| build-lint `--no-boot` | 46/46, 2 skipped |
| fixtures (`git status --porcelain native/golden native/core/tests/fixtures test/fixtures`) | empty |

**Unit vs the 180 s cap**: at a quiet moment the whole glob ran uncapped in **94.5 s**, and through gates.mjs in
100 s at load ~4. The builder's TIMEOUT was load 7–9, not N6b. The only heavy new file is `exs-host.test.mjs`
(Chromium plus the fake bridge's round trips, 12.2 s alone); the other new files take < 3 s together. Nothing
moved and the cap was not raised. If the cloud box keeps hitting the cap under load, move `exs-host.test.mjs` to the
native-shell suite, which already loads page-harness.mjs.

The scope-vector, jsFixed spot-check and docs commits came after the gated tree. They touch only
`scope-vectors.json` (scope.test.mjs rerun: 7/7), Swift, and logs.

## Watch in mac-check (each with its fallback)

1. `var st = Darwin.stat()` (struct init vs function), and `Darwin.statfs()` likewise. Fallback: `var st = stat()`
   at file scope, or `Darwin.stat.init()`.
2. `while let e = readdir(d)` / `guard let dir = fdopendir(fd)` binding IUO pointers, and `d_name` via
   `withUnsafeBytes(of:)`. Fallback: `withUnsafePointer(to: &e.pointee.d_name) { $0.withMemoryRebound(to:
   CChar.self, capacity: 1024) { String(cString: $0) } }`.
3. `RigConvertJob.init`: closures capture `d` before all stored properties are set, plus a labeled-tuple `map`.
   Fallback: compute into locals first, then assign.
4. ExtAudioFile AAC: the `AudioFormatGetProperty(FormatInfo)` fill, the bitrate on the converter and the NULL
   ConverterConfig. Fallback: drop the bitrate (the encoder's default); if creation fails, set `mFramesPerPacket =
   1024` by hand.
5. AVAudioConverter flush (`.endOfStream` after one whole input buffer) and its **alignment** when resampling.
   `importer-cuts` checks only the length of C5, the 44.1 → 48 kHz file. Fallback: one `convert` call into a
   buffer of `want + 8192`, or `primeMethod = .none` and trimming `primeInfo.leadingFrames`. Follow-up: add a lag
   check on C5.
6. AVAudioFile `framePosition` seeking on compressed sources (m4a / mp3 in a library; Apple's are PCM CAF / AIFF /
   WAV). Fallback: read from 0 and drop frames.
7. Whether AVAudioFile hands back the m4a without the AAC priming. `importer-cuts` accepts both; it is
   report-only (T2).
8. A WKWebView with no window: the page loads and its timers run with `inactiveSchedulingPolicy = .none`.
   Fallback: put it in an off-screen `NSWindow` (never ordered front).
9. `callAsyncJavaScript` arguments (`[String: Any]` with a nested `[Any]` and a Bool; the JSON string to the main
   page). Fallback: pass one JSON string and `JSON.parse` it in the body.
10. `(-p).addingProduct(x, scale)` is a fused multiply-add (IEEE `fusedMultiplyAdd`). If the self-test's toFixed
    spots fail, that is where to look.
11. `NSLog("%@", String)` and `WKPreferences.InactiveSchedulingPolicy.none` spelling.
12. The hidden page's console and HTTP errors count toward the self-test's `console` / `http` checks (it shares the
    hooks and the scheme handler). That is intended, but an error there now fails those checks.

## Questions for Ryan

1. **Leaving the import list open for 10+ minutes** (see §4): fine as it is, or should the importer helper stay
   alive while the Import window is open (≈ 50 MB while open)?
2. **Is `~/Music/Worship Rig/Samples`, or any pack inside it, a link (alias / symlink) to another drive?** If one
   is, everything still works. It only matters for the small leftover risk in S3.
3. The importer no longer shows the "install ffmpeg" hint in the Mac app (U1), because installing ffmpeg wouldn't
   change anything there. OK?

## Only Ryan's Mac can check

MAC_CHECK step 4 item 28, which covers:
- the real library's instrument count and sizes vs 1.x, and how long the first scan takes;
- Yamaha and Wurli by ear: pitch, layers, no clicks at note starts, no crackle on the top notes, loudness vs 1.x's
  mp3;
- no dropouts or xruns while an import converts;
- Stop mid-run with no leftovers;
- the index cache rebuild;
- quitting mid-import;
- nothing written outside My Samples.

Also, on his Mac only: a relocated Logic library (links to another drive), and whether the hidden page behaves the
same on his macOS version.

## Temporary state

The scratch scripts (`swiftmath.mjs`, `fixed.mjs`, `newcases.mjs`, `run-gates.sh`) and the gate logs are in
`/home/claude/scratch/n6b-skeptic/`. No temp dirs are left, and the Swift download folder was removed.
