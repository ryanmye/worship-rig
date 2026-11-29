# N4 skeptic review: My Pads in the native Mac and iPad app

Lane `lane-n4` (worktree /home/claude/wt-n4), builder tip 118e505e on bb399738. Rebased twice by the skeptic:
- onto **bc64702b**: 2 commits, the self-test quit step and the remote suites. `RigSelfTest.swift` was touched by
  both sides and merged cleanly; the samples → pads → files chain is intact. Every gate below ran on this tree.
- onto **cd45bceb**: 18 commits, EXSID and full remote switch-on A. Only the logs conflicted. CONTRACT_CHANGES and
  DECISIONS kept both sides; in DECISIONS the remote lane's "D52 correction" stays before **D54**, whose heading
  had been D53 in the first lane commit. Per Gate scope that needs no rerun. As a sanity check, because upstream
  changed hostkit (remote): g++ `rig_hostkit_tests` / `rig-hostkit` / `rig-remote-dev` and `ctest -R hostkit`:
  **32/32**.

Review tip: see the final line.

**Verdict: MERGE AFTER FIXES.** The fixes below are committed on the lane, so this means "merge as it is now", with
the Swift watch list for the first mac-check run, and two questions for Ryan (Q1 Forget, Q2 adopting a folder from
another Mac's backup), neither of which blocks.

## Gates (this review, on the bc64702b tree)

| gate | result |
|---|---|
| own base render: bb399738, g++ Release `rig_render` | 117 WAVs. The builder's base-renders came from 29cd4709, and `native/core/src/model/perform.cpp` changed after that, so the skeptic rendered its own base |
| g++ Release: full build, fixtures `cmp`, full ctest | 117 compared, **0 differ**; ctest **121/121** (13 golden skips, the git-ignored goldens, as for the builder) |
| clang++-20 Release (-Werror): full build, `cmp`, ctest | 0 warnings; 117 / **0 differ**; ctest **121/121** |
| ASan + UBSan (the CI `asan` preset: RelWithDebInfo, `address;undefined`): full build, ctest | 0 sanitizer reports; ctest **121/121** (1801 s). `hostkit-pads` / `hostkit-core` doctest 9/9 cases, 4461 assertions; the extended parity file 7/7 through the ASan `rig-hostkit` (churn included) |
| `app/js/engine` diff, fixture folders' `git status` | empty / empty |
| JS: shell-unit, unit, native-shell, settings, migration-1x, ui-v6, ui-v6-edit (UI6_PURITY_BASE=origin/v2-native) | shell-unit PASS; unit 1101 pass / 0 fail / 41 skip; native-shell 46/46; settings 134/134; migration-1x 116 / 0 fail; ui-v6-edit 51/51; **ui-v6 97/98**: see below |
| pads-parity as a non-root user (`setpriv` uid 65534; root ignores `chmod 000`) | 7/7 |

The ctest runs include the extended `unit.hostkit-pads-parity`. It took 84 s on g++ under load (19 s when run
alone), against its 300 s timeout.

**ui-v6's one failure** is the known flag-off purity race at `select[setting-midi-clock] > option` (the E2 list):
- **What it is:** the purity test snapshots three boots (the base, the branch with `?chart=0`, the branch) 1.5 s
  after the views exist. The second `<option>` is the ALSA "Midi Through" output, which Settings adds when Web
  MIDI's `devices` event lands. Under load, one boot at random misses it, and which side has the extra element
  flips between runs.
- **Runs, alone (`UI6_ONLY='flag-off purity'`) at load 5–8:** the KBD3 builds and fuzz kept the box busy, so a
  quiet run was not possible.
  - The lane: 3/8 pass.
  - A control, origin/v2-native plus a comment-only `app/` change, so that the comparison runs: 5/7 pass, failing
    the same way (element 2090, the same option).
- **Why it is not N4's:** the lane touches no MIDI or Settings boot path (Chrome has no `rig.listPads`). Not fixed
  here, as asked. It passes alone, and it fails on the base too.

## 1. hostkit `rig_hostkit_list_pads`

Read line by line against server.js `walkPads` / `listPads` (server.js:183-243, 860-874). The same checks in the
same order: the depth, file and folder caps at walk entry; realpath, `within`, `seen`; stat counted before readdir
(server.js's `dirs.set` precedes the readdir, so an unreadable folder still counts); the localeCompare sort; dot
names; links followed only into the root; the file cap returning from the folder that reached it. `dirs` is a counter
where server.js keys a Map by the `dir` string. They are equal: every visit has a distinct real path (`seen`), so it
has a distinct `dir` string. `listPadsJson` resolves first and answers `missing` on a failed stat or a non-folder, as
`listPads` does.

**Memory and the C ABI:** `rig_hostkit_list_pads` copies into one `malloc` (`dup`), returns NULL only when that fails
(try/catch), and `rig_hostkit_free` is `free`. Every caller frees exactly once:
- RigPads: `defer { rig_hostkit_free(raw) }` after `String(cString:)` copies;
- devhost: `json(200, body)` copies into a std::string before the free;
- the CLI: `print`;
- the doctest: `take`.

The Swift `String` → `const char *` bridging lives only for the call, and hostkit copies before returning. ASan
covers the new suites (doctest `hostkit-pads`, and the parity file through the ASan `rig-hostkit`).

**New generated trees (committed in pads-parity.test.mjs; every one byte-identical with server.js):**
- link chains (a1 → a2 → a3 → real, walked once under the first name), a link loop pair, a link to the root's
  parent, `..` back to the root, a same-prefix sibling `<root>2` (the `within` prefix check), links to `/dev/null`
  and to a FIFO, a FIFO named `.wav`, a chain of folder links that reaches depth 5 by a shortcut;
- the root through a relative link to a link, a `..` root, and a root that is a link loop or a dangling link
  (`missing`);
- exactly 2000 files, 1999 + 2, 2000 + 1, 1000 + 1000; 4998 / 4999 / 5000 sub-folders (the root counts, so 4999 is
  exactly the cap);
- NFC and NFD of the same name side by side, NFD folders, full-width / Arabic-Indic digits, Hangul NFC and NFD,
  ligatures, ß, case pairs, ZWJ emoji, zero-width, newline / DEL / U+2028 / U+0001 names, mixed-case extensions;
- 255-byte names in 1-, 2- and 3-byte characters, a 255-byte folder name;
- non-UTF-8 bytes: an encoded surrogate, an overlong, a sequence past U+10FFFF, two truncated sequences;
- a root of about 3.6 kB, whose paths pass PATH_MAX two levels down (Linux only: macOS's PATH_MAX is 1024), and a
  root past PATH_MAX (`missing`);
- permission denied, as a user that is not root: a folder that can be read but not searched lists its names from
  readdir's types; one that can be searched but not read lists nothing; a link into the unsearchable one is skipped;
- a tree that changes under the walk: another process removes and recreates folders and links for 4 s while hostkit
  lists in a loop. Every answer is a valid listing, and there is no crash (also under the ASan CLI).

One divergence is left, not fixed (O6): on a file system that gives no `d_type` (DT_UNKNOWN), Node lstat()s each
entry and **rejects the whole readdir** when one lstat fails, while fs_node keeps the other entries. It needs both a
file system without d_type and an entry that cannot be lstat'ed (a permission race). This is shared fs_node
behaviour (N1 / N2's scanners too), so it is noted for the hostkit owner, not changed here.

## 2. Swift (`RigPads.swift`; RigHost, RigInfo, RigSamples, RigSelfTest)

Checked against Apple's documentation:
- Apple's "Providing access to directories" (UIKit) for the picker, `directoryURL`, the delegate methods, bookmark
  and resolve, and stale handling;
- FileManager `createSymbolicLink(at:withDestinationURL:) throws`.

The calls already in compiled code are the same as there:
- `NSOpenPanel.beginSheetModal(for:completionHandler:)`, `begin(completionHandler:)`: RigFiles;
- `UIDocumentPickerViewController(forOpeningContentTypes:asCopy:)`: RigLibrary;
- the `UIAdaptivePresentationControllerDelegate` swipe-away, `presentationControllerDidDismiss(_:)`: RigFiles
  ExportDelegate, n3-skeptic F3.

The rest compile as written in Swift 5.9 mode (project.yml):
- `URL(resolvingBookmarkData:options:relativeTo:bookmarkDataIsStale:)` with `var stale`;
- `bookmarkData(options: [] …)` on iOS (`.withSecurityScope` is macOS-only and correctly not used);
- `getenv(…).map { String(cString:) }` (Optional.map on the IUO);
- `withUnsafeBytes(of:)` by value with `Data.append(contentsOf:)` of an `UnsafeRawBufferPointer`;
- `[weak padsHandler]` in RigHost's init;
- `rig_status != RIG_OK`.

Other compile checks:
- `#if os(macOS)` / `#else` split: `use` / `set` / NSOpenPanel only under macOS; `PickDelegate`, `adopt`, `hold`,
  `resolveBookmark` and `refreshIfGone` only under the `#else`. The iOS-only call `refreshIfGone()` is under
  `#if os(iOS)`. `UniformTypeIdentifiers` is imported only on iOS, the only place UTType is used.
- `RigSelfTestPads` sits outside the macOS-only runner, so it compiles on iOS; it uses Foundation only.
- Threads: `handle` runs on the main thread (WKScriptMessageHandler). Only the listing runs on `rig.pads`, which
  reads a String copied on main, and the reply goes back on main. The security scope is process-wide, so the
  worker-thread readdir and the core's decoder threads are covered while it is open.
- No `@MainActor` annotations: the same as RigFiles / RigLibrary, which compile in minimal concurrency checking.

**Fixed:**
- **S1 (iPad) scope leak:** `hold` only stopped the old scope when `old != url`. A second pick of the same folder,
  or `refreshIfGone` re-resolving it on every Rescan while it is missing, made a new URL whose start was counted, and
  the old start was never balanced. `hold` now always stops the previous one; callers start the new URL first, so
  access never drops to zero in between.
- **S2 (Mac) `usePadFolder` input:** the block's path passes the store only as "a non-empty string". `use` now also
  refuses a NUL, which the C strings would cut and Foundation may refuse, and a path of 1024 bytes or more (macOS
  PATH_MAX).
- **S3 (self-test) `pads-note`:** it measured 1.6–2.1 s after switching to files mode with the song's 4 s key fade
  (the comment said 1.5 s), so a fading-out synth drone alone could pass "> -100 dBFS". It now sets `drone.fade` 1,
  as the devhost e2e does. It is still not required.
- **S4 (self-test):** stepPacks' three failure exits went to `stepFiles`, so a run whose packs step failed carried
  no pads result. They now go to `stepPads` (samples stays skipped, as before).

**Watch in mac-check** (what to change if it fails):

| # | where | if it fails |
|---|---|---|
| W1 | `getenv("RIG_PADS_DIR").map { String(cString: $0) }` | `if let p = getenv("RIG_PADS_DIR") { env = String(cString: p) }` |
| W2 | `!path.contains("\0")` (S2) | if the overload is ambiguous: `!path.utf8.contains(0)` |
| W3 | `PickDelegate` conforms to `@MainActor` UIKit protocols | the same as RigFiles.ExportDelegate; on an isolation error, mark the class `@MainActor` |
| W4 | `RigSelfTestPads.sine` nested funcs capturing `var d` | write bytes as `[UInt8]` arrays: `d.append(contentsOf: [UInt8(v & 0xff), UInt8(v >> 8 & 0xff), …])` |
| W5 | `infoHandler.padsRoot = { [weak padsHandler] in … }` before `super.init` | set it after `super.init()` (`infoHandler` is a local) |
| W6 | iPad bookmark `options: []` | Apple's sample uses `.minimalBookmark`; if a relaunch does not reopen the folder, switch both `bookmarkData` calls to `.minimalBookmark` |
| W7 | `startAccessingSecurityScopedResource()` false after resolving (iCloud / USB) | listPads answers `missing`; if the folder is really there, check that the bookmark is resolved before `fileExists` |
| W8 | self-test budget | the baseline is 46.9 s of 60 s (CI run 46234046536); pads adds about 2.6 s. If it times out, the pads step's 1.6 + 0.5 s waits are the first to shorten |
| W9 | `pads` self-test order | `listed` is compared with Swift `==`, which is canonical-equivalence, so an NFD readdir still matches the NFC literals |

## 3. D54 adopt (`rig.usePadFolder`)

- **Crafted paths:**
  - `/`, `/Users/<me>`, a huge tree: adopted (they are folders), and the walk is bounded by the caps (depth 4, 5000
    folders, 2000 files) off the main thread. But D11's import awaits that listing, and a walk of `/` would go into
    `/Volumes` (network mounts), so it could be slow. This is O3, accepted: it is the user's own backup.
  - `~`, relative paths: `not allowed` (`hasPrefix("/")`).
  - A non-folder: `missing`.
  - A symlink to a folder: adopted under the link's path, as 1.x.
  - `..` segments: standardised.
  - NUL / over-long: refused since S2.
- **Who can call it:**
  - Any main-frame `rig://app` script can call it. Every RigPads method goes through `RigShellRouter.allowed`
    (n8-skeptic S1: main frame and the app origin only), the same as the other shell methods. Subframes and the
    crash page get "not allowed".
  - In the app, only `controller.applyDeviceSettings` calls it. That runs for the D11 first-launch import, "Import
    latest backup" (both `sameMachine: true`), **and Settings' import of a backup's device settings
    (`sameMachine: false`)**, which is Q2.
  - It is asked only when the store's `padFolder` is unset and untouched (DEVICE_SELECTIONS / DS1), so the shell's
    folder never changes under a folder Settings shows. The skeptic added that case to the D54 test: a folder set
    here, then Forgotten here, is never replaced, and `usePadFolder` is not even called.
- **Persistence:** a refused or missing path returns before `set(url)`, so nothing is written to UserDefaults and
  `root` is unchanged.
- **iPad:** the member is not defined (55-pads.js) and Swift answers `not available`.

## 4. JS

- `controller.attachPads` keeps `f.url || f.path`.
  - Chrome's entries are `{name, url}` (listDirectory, restoreChromePads). Electron's listPads gives
    `{name, path, url}`. Both are kept as before.
  - Chrome has no `rig.listPads`, so no path-only entry can reach the web engine.
  - The bridge engine sends `path ?? url`, so Electron is unchanged and native gets `path`.
- **"missing", Rescan:** `reloadPads` warns "Pad folder not found — is the drive plugged in? Using the synth drone."
  and Settings shows "My Pads folder not found — is the drive plugged in?". Covered by
  unit/native-shell/pads.test.mjs and phase2 native-shell "My Pads".
- **Forget (Q1):** this is a real bug, small and also in 1.x / Electron. Forget clears Settings' folder but not the
  shell's (UserDefaults `RigPadsRoot` / the iPad bookmark; Electron's rig-shell.json `padsRoot`). The controller's
  start-up `reloadPads()` lists the shell's folder whatever Settings says. So after Forget and a relaunch, songs on
  My Pads play the forgotten folder's pads again, while Settings says "No My Pads folder yet".
  - Fix options:
    - a `rig.forgetPadFolder()` shell member (Swift clears the saved folder and `root`, so listPads answers `[]`;
      Electron the same in main.js);
    - or start-up listing only when Settings has a folder. That breaks `RIG_PADS_DIR` without a setting, which the
      self-test and 1.x tests use.
  - Not changed here, because it changes Electron.
- **55-pads.js** follows the other shell scripts:
  - the same guard (`rig.shell === 'native'`, `__rigShell.call`);
  - "injected once" on its first member;
  - argument coercion as 50-samples.js;
  - Mac-only members behind `rig.platform === 'macos'` (as `revealFile`);
  - every `shell.call` name declared once in Swift (polyfill.test.mjs list updated).
  - No DOM, no globals beyond `window.rig` / `__rigShell`. The ui-v6 purity gates ran with
    UI6_PURITY_BASE=origin/v2-native (results above).

## 5. Self-test `pads`

- **Deterministic:**
  - The folder is written before the host exists, and `setenv("RIG_PADS_DIR")` comes before `RigHost(selfTest:)`,
    whose init runs `pads.restore()` (getenv, the live environment) right after `createEngine()`.
  - The controller's start-up `reloadPads` is awaited inside `controller.start` (before `__rig.ready`), so
    `atStart` is set well before the step.
  - The listing order is fixed (localeCompare), and the Rescan is raced against 8 s.
  - `RigPads.persist = false`, so UserDefaults is never touched.
- **Cleanup:** the tree is under `tempRoot`, which `finish()` removes; `removeItem` removes the link, not its
  target. A timed-out run leaves it, as every other step's temp files.
- **Budget:** see W8.

## 6. Bit-identity

The skeptic's own base render (bb399738), then g++ and clang++-20 renders of the lane, compared with `cmp`: 117 / 0
differ each. The rebase onto bc64702b touched no `native/core`, engine or fixture file. The `app/js/engine` diff is
empty.

## Questions for Ryan

- **Q1 (Forget):** after you press Forget on your pad folder and restart the app, your pads come back and play
  (Settings says there's no folder). 1.x does this too. Should Forget really forget the folder in the app as well?
  The default if you don't answer: a small follow-up that makes Forget clear it in both the Mac app and Electron.
- **Q2 (another Mac's backup):** if you import a backup made on a different computer through Settings, and you
  haven't chosen a pad folder on this Mac yet, the app takes that backup's pad folder when the same path exists here
  (say a USB drive with the same name). Is that what you want, or should only this Mac's own backups bring a pad
  folder? The default if you don't answer: keep it as it is, because it only fills an empty setting and you can
  Change it.

## Only Ryan's Mac / iPad can check

- MAC_CHECK step 4 item 27 as written:
  - the first launch with this Mac's 1.1.1 backup adopts the folder;
  - Choose opens a folder sheet;
  - unplug the drive, then Rescan gives the warning; plug it back in and Rescan, and the pads return;
  - quit and reopen;
  - a folder with an accent and a space;
  - a Finder alias or symlink out of the folder is not listed.
- Also try the pad folder on an **exFAT / FAT32 USB stick** with an accented folder name. The panel's path
  normalisation versus the drive's names is [U] on non-APFS volumes.
- The step 5 iPad bullet:
  - pick a Files folder (On My iPad, iCloud Drive, a USB drive);
  - relaunch and it still plays;
  - pick the **same folder twice**, then Rescan a few times (S1);
  - an iCloud folder whose files are not downloaded (placeholders) [U].
- The CI mac-check self-test: `pads` required, `pads-note` reported, the total time against the 60 s budget (W8).

Review tip: the commit that adds this file, on origin/v2-native cd45bceb (rebased, not pushed).
