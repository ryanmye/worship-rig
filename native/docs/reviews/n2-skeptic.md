# Lane N2 skeptic review: My Samples sound in the native Mac / iPad app

Reviewer: n2-skeptic, 2026-11-28. Branch `lane-n2` (builder tip 95262ac, 17 commits), worktree /home/claude/wt-n2.
Rebased twice: first onto origin/v2-native 5141761 (the remote lane's 16 commits), then onto 9e58e73 (lane TOUCH's
merge and D48, 28 commits). I re-ran every gate on this box myself and
took none of the builder's numbers on trust.

## Verdict: MERGE (after the fixes below, which are on the branch)

- The scanner matches server.js byte for byte on every class I could generate. That includes the new classes
  added here, one of which found a real bug (F4, fixed).
- The core's new `user:` entries in `get instruments` are **identical to what the web engine's registry gives** for
  the same packs, in the same order. This is now a test (`samples-shape.test.mjs`).
- Without My Samples the reply is byte for byte the old one. The oracle and the fixtures are untouched.
- Nothing blocks. The open items are local-only hardening (O1) and things only a Mac or iPad can show.

## Rebase onto origin/v2-native (5141761, then 9e58e73)

- Rebased in place. The pre-rebase tips are kept as branches `lane-n2-prerebase-95262ac` (builder) and
  `lane-n2-prerebase2-1e4c959` (after the first rebase and the fixes).
- **Second rebase (9e58e73, TOUCH + D48):** the only conflict was `CONTRACT_CHANGES.md` (TOUCH's section, then N2's:
  both kept). TOUCH also added a MAC_CHECK step 4 "17." (FP-10 touch), so N2's item is now **18** (MAC_CHECK,
  NATIVE-GAPS). TOUCH changes the native sampler / song code and the golden tooling, not N2's files. The core,
  devhost and gates were re-run on the final tree (Gates).
- **First rebase (5141761):**
  six conflicts, all resolved by keeping both sides:
  - `native/core/CMakeLists.txt`: the remote lane's `unit.hostkit-bus-parity` ctest, then N2's
    `unit.hostkit-samples-parity`.
  - `native/core/tools/hostkit/main.cpp`: both includes (`samples.h`, `rig/rig_bus.h`). The usage line now lists
    `samples|samples-raw|samples-scan|samples-info|user-patches-checked` and `bus-state|bus-command`.
  - `RigHost.swift`: both members, registrations and `host =` lines (`bus` then `samples`). N2's
    `samples.launchScan { loadUI() }` replaces the old `loadUI()`. `bus.restore()` stays right after it,
    synchronously, because it does not depend on the page.
  - `test/unit/native-shell/polyfill.test.mjs`: one sorted method list with both lanes' `shell.call` names.
  - `test/phase2/native-shell/native-shell.pw.mjs`:
    - the fake shell's state has both `opened` / `rescans` and `remote`;
    - both handler blocks are kept;
    - the header comment is the remote lane's (a Mac category exists) plus N2's lines.
  - `CONTRACT_CHANGES.md`: the remote lane's two sections, then N2's.
- These merged on their own, and I checked each: `RigSelfTest.swift` (the chain is packs → **samples** → files →
  **remote** → end), `MAC_CHECK.md`, `.gitignore`.
- **Numbering clash (F1):** N2's `app/js/native-shell/40-samples.js` sat next to the remote lane's `40-bus.js`.
  The two touch no shared member and load in a fixed order ("40-bus" < "40-samples"), so nothing broke. The number
  was still ambiguous, so the file is now **`50-samples.js`**, with every reference updated. The CMake source lists
  are globs (`src/hostkit/*.cpp`, `tests/hostkit/*.cpp`), so no list clashes. The Apple bundle ships
  `js/native-shell` as a folder (`RigShellScripts`: name order).

## Fixes made (commits `n2-skeptic: …`)

| id | what | where |
| --- | --- | --- |
| F1 | `40-samples.js` → `50-samples.js` (the remote lane holds 40) | app/js/native-shell, docs, tests |
| F2 | **A late launch scan could be lost.** When the scan takes longer than 3 s, the page loads first. When the scan lands, Swift calls `__rigShell.menu('rescanUserSamples')`, and `menu()` silently drops an id that no callback listens for. If the page had already done its first `get instruments` but the controller had not yet registered `rig.onMenu`, the picker stayed without the packs until a manual Rescan. `RigSamples.lateRescanJS` now polls `menuReady()` (250 ms, up to 30 s) and sends the id once. If it runs before the page's document exists, it is lost with that document. That is harmless: `rig_set_paths` was posted first, so the page's own first listing already has the packs. Unit test in a vm over the real native-shell files. | RigSamples.swift, test/unit/native-shell/samples.test.mjs |
| F3 | **`openDoc` name check:** `NSString.range(of:options:.regularExpression)` uses ICU, where `$` also matches before a final new-line, so `"garageband-import\n"` passed `^[a-z0-9-]{1,64}$`. main.js's JS regex refuses it. It was harmless (the file lookup then fails), but it was not the rule. The name is now checked byte by byte. | RigSamples.swift, samples.test.mjs |
| F4 | **Raw bytes from `realpath` (parity and robustness bug):** see "F4 in detail" below the table. | fs_node.cpp, samples-corpus.mjs |
| — | The listing shape checked against the oracle: see section 3 | test/unit/hostkit/samples-shape.test.mjs |
| — | Core round trip (ctest hostkit-core) now runs under `…/Samples 漢 #1 50%/Keys Ü/piano soft/C4.wav`: `#` and `%` reach the core's path join unharmed and the sample sounds | tests/hostkit/test_samples.cpp |

**F4 in detail.** hostkit's `fsRealpath` returned the raw bytes, while Node's `fsp.realpath` returns a string
decoded as UTF-8, with invalid bytes becoming U+FFFD.

- **The case:** a pack link with a UTF-8 name pointing to a folder inside the root whose name is not UTF-8, or a
  root that is a link to such a folder.
  - server.js: the decoded path fails its `stat`, so the pack is skipped silently.
  - hostkit (before): it scanned the pack and wrote **invalid UTF-8** into the scan answer and into the core's
    manifest.
- **Measured before the fix** (`.probe` script, pre-rebase CLI):
  - server `ids: []`;
  - hostkit `ids: ["viabad","inbadroot"]`, output not valid UTF-8;
  - the manifest file not valid UTF-8.
- **The consequence on the Mac:**
  - `JSONSerialization` refuses the answer, so RigSamples says "the scan failed" and never calls `rig_set_paths`;
  - the core's yyjson (flags 0) refuses the file, so **every** `user:` sampler is lost, not just the odd one.
  - APFS itself refuses invalid UTF-8 names, so the trigger is a network or foreign file system. Linux (devhost)
    has it trivially.
- **The fix:** `fsRealpath` now decodes like Node. This is the identity for valid UTF-8. N1's patch scanner uses the
  same call, and its parity (main / caps / edge) still passes.
- **Regression cases:** both links are now in the `edge` tree, as is a pack `Hash #2 50% ?q` with rels `p%20q#x?y`
  and `a%41/b#c.wav`. The pre-fix CLI fails the new `edge` tree, and the fixed one passes it.

## 1. Parity with server.js (URL vs path normalised)

I read samples.cpp line by line against server.js:271-433 (safeRel, SAFE_EXT_RE / SAFE_NOTE_RE, safeExt / safeNotes,
rewriteUserInstrument, scanUserSamples). The control flow and texts match, including these points:

- **Checks, in order:**
  - `rootReal` realpath, then stat: a missing root or one that is not a folder is skipped silently;
  - a readdir error gives `<root>: <message>`;
  - the sort is localeCompare numeric / base;
  - the 500-pack cap counts registered packs only (packs without a manifest do not count) and also ends later
    roots;
  - a dot-name, or an entry that is neither a folder nor a link, is skipped;
  - a duplicate slug is reported with `path.join(root, slug)` (not rootReal);
  - a failing realpath or stat on a pack is silent;
  - a pack outside the root is reported with the real dir.
- **The manifest:**
  - its label is `path.join(root, slug, 'manifest.json')`;
  - stat ENOENT is silent, other stat errors are reported;
  - "manifest.json is too large" past 4 MiB;
  - read errors (EISDIR) are reported;
  - V8's SyntaxError text, BOM included.
- **The three list forms:**
  - `json.instruments` that is a string or `null` gives "no instrument list";
  - the object map's `{id, ...v}` keeps `id` in first position with a later `id` winning, and moves index keys to
    the front;
  - `null` or array entries give "(no id) has no usable layers".
- **Instruments and layers:**
  - `String(inst.id)` in "has no usable layers" for number, array and object ids;
  - `L.notes !== undefined` (a `null` notes is checked and fails), `inst.notes === undefined`;
  - `files` as an array (index keys), `{}` (layer dropped silently), a string (uses notes);
  - `files.__proto__ = …` dropped (the prototype setter), `r === ''` dropped, `dir` `""` / `"."` → the pack folder;
  - `{...rest, layers}` keeps the `layers` position, and `{...r, pack}` keeps an existing `pack` key's position.
- **The regexes:** JS `$` (no `m` flag) is the end of input and `\d` is ASCII, so the C++ hand matchers are exact.
- **Measured** (fixed CLI, this box):
  - `main` 88 instruments / 146 packs / 409 errors / 135 sample locations;
  - `caps` 500 / 500 / 1 / 500 (4 MiB read, 4 MiB + 1 refused, the 500 cap);
  - `edge` **20 / 20 / 42 / 23** (the builder's 19 / 19 / 41 plus the F4 links and the `#%?` pack).

  All are identical byte for byte. The three routes over HTTP and 1.x's rescan answer are identical too.
- **N1's parity:** `parity.test.mjs` (patch packs) and `bus-parity.test.mjs` still pass on the fixed CLI (10/10).
- **Divergences kept:** they are documented in samples.h / CONTRACT_CHANGES. I agree with each:
  - a lone-surrogate rel is skipped (server.js would throw a URIError for the whole scan);
  - names with a lone surrogate become U+FFFD in the core's file and the summary (yyjson and JSONSerialization
    refuse the escape);
  - depth > 256 reads as null;
  - a FIFO manifest reads as empty.
- **Not testable here:** EACCES (the box runs as root), APFS NFD behaviour, Electron's ICU on Ryan's folder names.
  All are the same as N1's list.

## 2. `/api/user-patches`

`rig_hostkit_user_patches_checked_json` builds `userIds` from a fresh sample scan of the same roots. That is exactly
server.js `rescanUserPatches`. Both RigSchemeHandler and devhost use it now, and the builder's HTTP comparison covers
it. One cost: Settings' render and the controller each trigger a full rescan, as in server.js.

## 3. The core change: `get instruments` lists loaded `user:` samplers

- **Without My Samples:** `InstrumentServiceImpl::listJson` returns `catalogueJson()` untouched when
  `userCatalogueJson()` is empty. That covers no manifest, an empty list, and a failed read.
  - The 12 golden ctests and the conformance tests pass on g++ and clang++-20.
  - `git diff origin/v2-native...HEAD -- app/js/engine native/golden native/contract` is empty.
  - `node native/contract/tools/build-engine-api.mjs --check`: up to date.
  - The only `app/` change on the branch is `app/js/native-shell/50-samples.js`.
- **The shape is now proven against the oracle** (`test/unit/hostkit/samples-shape.test.mjs`, opt-in with
  `RIG_DEVHOST`).
  - **Native side:** real rig-devhost `--user-samples`, a WebSocket `hello` + `get instruments`.
  - **Web side:** the web `InstrumentRegistry` (instruments.js + sampler.js normalizeManifest) loads server.js's scan
    of the same packs as its secondary manifest. Each `user:` entry is written with build-engine-api.mjs's fields.
  - **The packs:**
    - `release` 9 (clamped to 1.5), `gainTrim` 99 (clamped to 30), `widthDefault` 3 (clamped to 1.5) and 1
      (omitted);
    - `category: bass` → the group, an explicit `group`;
    - `maxMonoLossDb` + `maxSec` → `decodeOpts`;
    - a `files` map, MIDI-number notes, two velocity layers, release 0.123456789;
    - root and pack folders with `#`, `%`, `?`.
  - **Result:** all 5 entries are deep-equal, and the whole list's order is identical (the `user:` samplers after the
    last factory sampler, before the synths, in manifest order).
- **Settings and the picker:**
  - `settings.js userSampleCount` keys on `group === 'My Samples' || id startsWith 'user:'`. Both hold, unless the
    pack sets its own `group`, and then the id still matches.
  - BridgeEngine `_setInstruments` reads `ref`, `range` and `hidden`.
- **Thread and memory:**
  - `userCatalogueJson` and `reloadUser` both run on the control thread (bridge `get` / `onPaths`).
  - `splitCatalogue` is a function-local static: thread-safe init, computed once.
  - yyjson mut docs are freed, and `yyjson_mut_write` output is freed.
- `rig_set_paths` emits no `instruments` event, so a page that is already open learns of new packs only through
  `get instruments {reload}` (Rescan) or F2's request. That is the right design: it is the existing contract.

## 4. Safety

- **Traversal:**
  - No request data reaches the scanner: the roots come from RigPaths / devhost.
  - A pack must realpath inside its root.
  - Rels refuse `..`, `\`, NUL, a leading `/` and a URL scheme (S5), and ext / notes are S5-checked, so
    `<dir>/<note>.<ext>` stays inside the pack folder lexically.
  - The core's `joinPath` resolves `..` lexically on a realpath'd absolute dir, which contains none. It does no URL
    decoding (`%`, `#`, `?` are literal, now tested).
- **O1 (not fixed: parity, local only):**
  - The core opens a sample **through a symlink inside the pack that points outside it**. 1.x's
    `/user-samples/<token>/…` route realpath-checks each file inside the pack and would 404 it.
  - **Impact:** the user's own audio files play as samples, and nothing leaves the machine.
  - **Fixing it** would need the core (or hostkit, per file) to realpath every sample. Notes layers name no files, so
    it can't be done at scan time without a directory walk. I'm leaving it as an option for later.
- **Manifest write:**
  - temp `<path>.tmp-<pid>-<seq>` in the same folder, then `rename`: atomic;
  - the parent is created; a failed write is reported (`writeError`), never thrown;
  - the seq counter is atomic, and RigSamples' queue is serial.
  - **Nit:** no `O_EXCL` and no fsync, both fine for an app-private cache file.
  - **Nit (devhost, dev only):** `/tmp/rig-devhost-<pid>` is a predictable name in a shared /tmp.
- **README.txt:** written only when `fileExists(home)` was false before `createDirectory`, `.atomic`, into the new
  folder. On the iPad the folder is created by `ensureDirectories` at launch, so the README is never written there,
  which is fine.
- **revealFile (Mac):**
  - **The check:** `URL(fileURLWithPath:)` → `standardizedFileURL` (lexical `..`) → `resolvingSymlinksInPath`, then
    a prefix check against Recordings / Backups, resolved the same way, with a trailing `/`. The URL that is revealed
    is the checked one, not the raw string.
  - `..` is resolved before the check.
  - A symlink inside Recordings to elsewhere resolves outside, so it is refused.
  - Percent-encoding is literal (a path, not a URL).
  - `Recordings2/` is not `Recordings/`.
  - A NUL can only shorten an inside path to a prefix that is still inside.
  - The folder itself is refused (as 1.x).
  - **Residual:** a symlink planted inside Recordings to a folder elsewhere makes "not found" and "not allowed"
    reveal whether a file exists under that folder. It needs write access to the user's own Recordings, and the
    class is the same as 1.x S6.
  - **Not 1.x:** there is no `writtenPaths` exception, which is fine because native takes always land in Recordings.
- **openDoc:**
  - only `^[a-z0-9-]{1,64}$` (byte-checked since F3);
  - only `Resources/docs/<name>.md` that exists (otherwise "unknown doc"), copied to the per-user
    `temporaryDirectory`;
  - `readme` and the iPad open a fixed GitHub URL.
- **Memory (ASan + UBSan):** see Gates.
  - The C API wraps each body in `catch (...)`.
  - Swift frees each result once in `defer`, after `Data(bytes:count:)` copies it.
  - devhost copies the result into a `std::string`, then frees it.

## 5. Swift, read line by line (CI mac-check is the first compiler)

- **tree-sitter-swift 0.7.4:** all 15 `Shared/*.swift` parse with 0 ERROR / MISSING nodes. That count includes
  RigBus from the remote lane and my edits.
- **C imports** match `rig_hostkit.h` / `rig_engine.h`:
  - `rig_hostkit_scan_samples(String, String)`;
  - `_user_samples_info_json(String, String)`, `_manifest_json`, `_user_patches_checked_json` →
    `UnsafeMutablePointer<CChar>!`, held in the `hostkit(task)` closure as `…?`;
  - `rig_set_paths(OpaquePointer, String, nil)` → `rig_status`, compared `== RIG_OK` and given to
    `rig_status_string`, as RigHost already does.
- **Threads:**
  - Every `handle` runs and replies on main.
  - Scans run on one serial `.utility` queue and are parsed there with `JSONSerialization`. The result goes back to
    main, where `rig_set_paths` is called.
  - Scheme routes run on the scheme queue and are answered on main through `respond`, the existing pattern.
  - UIKit / NSWorkspace calls happen on main.
- **No main-thread block beyond 3 s:**
  - `launchScan` returns at once.
  - The first page load waits for the scan or for `asyncAfter(3 s)`, whichever comes first. Both run on main and
    clear `launchReady` before calling it, so `loadUI` runs exactly once.
  - A late scan lands, applies, and then asks for a rescan (F2).
  - A Rescan during the launch scan queues behind it (serial).
- **Retain cycles:** none.
  - `host` is weak.
  - Every escaping closure is `[weak self]`, and RigHost's `ready` closure is `[weak self]` too.
  - `reply` closures are not stored.
- **API floors (macOS 14.5 / iPadOS 17.5):** all are available.
  - `NSWorkspace.open(URL)`, `activateFileViewerSelecting`;
  - `UIApplication.open(_:options:completionHandler:)`;
  - `URL.standardizedFileURL` / `resolvingSymlinksInPath`, `FileManager.temporaryDirectory`;
  - `addingPercentEncoding(.urlPathAllowed)`, `Data.write(options: .atomic)`;
  - `guard let self else` (Swift 5.7);
  - `String.utf8.allSatisfy`.
- **iPad `shareddocuments://<percent-encoded path>`:**
  - This is the commonly used undocumented scheme for "Files at this folder", and it is marked [U].
  - `open` needs no `LSApplicationQueriesSchemes` (only `canOpenURL` would).
  - On failure, `done(false)` → `{error}` → Settings' "could not be opened" toast. Nothing crashes.
- **RigPaths:**
  - `userSamplesManifest` is under Application Support (`Worship Rig Native/` on the Mac, the container on the iPad),
    and `<temp>/user-samples.json` in the self-test (hermetic).
  - `userSamplesHome` = the first root, as server.js `userSamplesHome`.
  - **Nit:** `RIG_USER_SAMPLES` entries are trimmed of `.whitespaces` only, where JS `trim()` also strips new-lines.
    The env var is for tests only.
- **RigInfo.userSamplesDir:**
  - The Mac gets the home path (1.x).
  - The iPad gets null unless it is overridden. Settings then reads `/api/user-samples`, which gives the Files name
    (n1-skeptic O3 holds: settings.js prefers `getInfo().userSamplesDir`, and nothing in `app/` calls
    `rig.userSamplesDir()`; it exists for 1.x parity).
- **Self-test `samples`:**
  - The `samplesProbe` JS is unit-tested.
  - The Swift writes the pack with `createDirectory` + `write`, then checks count 1 && listed && decoded && reloaded
    && manifest written && no errors.
  - `samples-note` is not required.
  - The chain after the rebase is packs → samples → files → remote → end.

## 6. Zero console.error, no 404s

- **Chrome / Electron:** no `app/` file changes apart from the native-only `50-samples.js`. It returns at once
  without `rig.shell === 'native'`, and Chrome never loads it.
- **Native paths:**
  - **The routes:** `/api/user-samples`, `/api/user-samples/manifest.json` and `/api/user-patches` answer 200 from
    hostkit (500 only on allocation failure). The page asks only for the first and last; the controller fetches the
    manifest only on `http:`.
  - **devhost:** Playwright `samples-devhost`, `songbank-devhost`, `devhost`, `native-midi-devhost`: 0 console
    errors, 0 HTTP ≥ 400 (see Gates).
  - **MockNative / native-shell Playwright:** 0 console errors, 0 HTTP ≥ 400, and the shell's files never requested
    (see Gates).

## 7. Gates (this box: 2 CPUs, another lane's heavy gates running; one suite at a time)

Two trees: **A** = 1e4c959 (after the first rebase and every code fix), **B** = 3e3d2b3 (A rebased onto 9e58e73,
TOUCH; N2's code identical to A, docs only). The build dirs are the lane's (`build-n2-{gcc,clang,asan,dh}`), brought
up to date incrementally.

| gate | result |
| --- | --- |
| ctest g++ Release | A: 96/96. B: 97/97 (TOUCH's new `golden.touch` reports **Skipped**: its references `dyn-range-*` are not rendered in the main checkout's `native/golden/out` on this box, TOUCH's not N2's) |
| ctest clang++-20 Release (`-Werror` via RigWarnings) | A: 96/96, 0 warnings in the build log |
| ctest g++ ASan + UBSan (RelWithDebInfo) | A: **96/96**, `unit.core3` included (the builder's tick-gap failure did not recur at load ~2) |
| goldens | A: the 112 renders of g++, clang++-20 and ASan byte-identical (cmp, 0 differ). Oracle / fixtures: `git diff origin/v2-native...HEAD -- app/js/engine native/golden native/contract` empty; `build-engine-api.mjs --check` up to date |
| C API abuse under ASan | roots `not json`, `[`, `{}`, `[1,null,…]`, `null`, `["/"]`, `["/proc"]`, a 6000-char path, `"a\u0000b"`, `"\ud800"`, a relative root, 60000-deep `[`, through `samples`, `samples-raw`, `samples-info`, `user-patches-checked`, and `samples-scan` with manifest paths ok / a directory / unwritable / new nested non-ASCII / empty: 0 crashes, 0 sanitizer reports, 0 leaks; a directory target gives `written:false, writeError:"rename …: Is a directory"` and leaves no temp file |
| parity (node, fixed CLI) | samples main / caps / edge + routes + rescan answer: 5/5; N1 patch parity + bus parity: 10/10 |
| hostkit doctest | 64 cases / 1407 assertions (round trip now under `#1 50%`) |
| devhost (build-n2-dh) | A and B: devhost_tests 22/22, ctest 5/5 |
| devhost Playwright (`RIG_DEVHOST`) | A and B: samples-devhost, **samples-shape** (new), songbank-devhost, engine-bridge/devhost (2), native-midi-devhost: all pass, 0 console errors, 0 HTTP >= 400 |
| gates.mjs, tree A (clean) | shell-unit PASS 36 s; unit PASS 112 s (781 pass / 0 fail / 16 skip); native-shell PASS 19 s (26/26); settings PASS 166 s (118/118); migration-1x PASS 159 s; ui-core PASS 471 s (96/96) |
| gates.mjs, tree B (clean, 3e3d2b3bd304) | shell-unit PASS 42 s; unit PASS 142 s (790 / 0 / 16); native-shell PASS 21 s; settings PASS 214 s (119/119); migration-1x PASS 146 s; ui-core **FAIL** first run at load 10-12 (another lane's gates): TAP "got 97" BPM and the knock-on L-31 "97 BPM" width, the same load-timing failure the builder saw; **PASS** on rerun (407 s, 96/96, load ~4) |
| Swift | tree-sitter-swift 0.7.4: 15 files, 0 ERROR / MISSING nodes (compiled only by CI mac-check) |

Not re-run on tree B: clang and ASan (B changes no N2 code; TOUCH's core files are TOUCH's, already on
v2-native). build-n2-asan deleted afterwards (disk).

## Open questions

- **O1** (above): sample files reached through a symlink out of the pack. Keep the parity, or add a per-file
  realpath check in the core?
- **O2 (doc link):** `openDoc` on the iPad, and `readme` everywhere, opens `github.com/…/blob/main/docs/<name>.md`.
  Until 2.0 reaches main, that is the 1.x text, without N2's "In the Mac app" section. It is a fixed string. Use a
  `v2-native` URL until then?
- **O3 (MAC_CHECK numbering, pre-existing):** step 4 has two "16." items (N0 and N1). N2's item (now 18) says "(item
  16)" for N1's bank songs. Renumbering would help Ryan.
- **Not built (by design, NATIVE-GAPS N2 tier 2):** the iPad extra folder by security-scoped bookmark. The Rig menu
  items Open My Samples Folder / Rescan belong to N5.

## Only a Mac / iPad can verify

- **CI mac-check compiles the Swift:**
  - RigSamples (incl. F2 / F3), the RigSchemeHandler routes, RigHost's launch gate, RigPaths, RigInfo.userSamplesDir;
  - the self-test steps `samples` / `samples-note`;
  - `build-core.sh` still merges `librig_hostkit.a` (with `samples.cpp` / `fs_node.cpp`) into every slice.
- **Ryan's real packs** (MAC_CHECK step 4 item 18):
  - 1.x / CLI packs play with no re-import;
  - m4a through `rig_apple_decode_file`, with level and attack as in 1.x;
  - NFD folder names from Finder;
  - launch time with 20+ packs;
  - Open folder in Finder, the GarageBand guide in the .md app, Open backups folder, the recording toast's Show.
- **iPad:**
  - a pack in Files › On My iPad › Worship Rig › Samples plays and survives a relaunch;
  - whether `shareddocuments://` opens Files at the folder [U].
- **F2's poll on a slow first launch:** the Console line "My Samples scan took longer…", followed by the packs
  appearing without Rescan.

## Tip

See the final commit on `lane-n2` (this report). Rebased on origin/v2-native 9e58e73; 0 commits behind at the time of
writing. Not pushed.
