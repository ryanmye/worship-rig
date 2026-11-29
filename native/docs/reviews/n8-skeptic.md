# n8-skeptic: lane N8 (global shortcuts, native Mac shell)

Reviewed lane-n8 b8b0690..1f16d95 (7 commits on origin/v2-native b586e36, still the tip on 2026-11-29). I read the
Swift as a compiler and an AppKit reviewer would. It is not compiled here; CI mac-check builds it first. Scratch
files are in /home/claude/scratch/n8-review/.

## Verdict: MERGE-AFTER-FIXES

0 blockers, 1 should-fix, 10 nits.

S1 is a missing frame and origin check in Swift. Nothing can exploit it today, and the fix is one line. If Ryan
prefers to merge now, S1 can be the first follow-up, because R-4 still holds in Swift and presses go to the main
frame only.

**What holds:**
- **Parity with 1.x.** These match global-hotkeys.js line for line, and test/unit/shell/global-hotkeys.test.mjs runs
  1.x's 14 cases against both modules:
  - the states (`ok` / `taken` / `invalid` / `none` / `off` / `paused`);
  - pause while Settings records a combination;
  - press-to-test, with the 10 s safety timer, one press ending it, and "changed" when the combination changes;
  - `MASTER_PENDING_MS` and `masterStep`;
  - the argument checks and the status shape.
- **Deviations.** Each is documented in LANE.md and CONTRACT_CHANGES, and none is visible to the user:
  - `masterNow` reads `controller.menuBarState().master`, not the last published state;
  - duplicates are checked against the earlier candidates in the swap.
- **R-4 holds three times over:**
  - the store normaliser;
  - the page (`isStrongAccelerator`, so a weak combination never reaches Swift);
  - Swift `parse`, at RigHotkeys.swift:268-292. It needs exactly one key from the table, modifiers before the key, no
    repeats, and either a function key or two of ⌃ ⌥ ⌘. `A` and `Shift+Command+A` are among its fixed cases.
- **The other entry points cannot reach `hotkeysApply`:**
  - the popover: RigMiniRouter answers only `popoverMethods`, and only from the main frame on rig://app;
  - the browser remote: bus commands only, and remote-ops lets a remote `set` only `settings.mono` / `performLock`.
- **No keylogging is possible.** Presses go only to `host.webView`'s main frame, and only for combinations that pass
  R-4.
- **Lifetime:**
  - The Carbon handler has `userData` nil and reaches the object only through `private static weak var active`.
  - Every swap starts with `releaseAll`, a WebContent crash calls `pageGone` → `releaseAll`, and quitting frees the
    keys with the process. No `EventHotKeyRef` is leaked.
  - The commit check is correct whichever order the new page's first swap and the didCommit arrive in. IPC to one
    WebContent process is ordered, and `hotkeysDoc` is set at document start, before any swap.
- **Delivery to a hidden page.** evaluateJavaScript on the main view (inactiveSchedulingPolicy `.none`, N5), then
  `__rigShell.bus` (the path the popover and remote take), then N7's `afterLocalCommand` pumps.
- **The `isMacPlatform` fix** (n0-skeptic O2) is complete. No other app code gates on `'darwin'`; see N10.

## Gates (rerun by the reviewer at 1f16d95)

| Gate | Result |
| --- | --- |
| `PLAYWRIGHT_BROWSERS_PATH=/home/claude/pw bash /home/claude/scratch/remote/affected-gates.sh --repo /home/claude/wt-n8` | dev-remote-tools PASS. ui: native-shell PASS 31 s (38 pass), settings PASS 372 s (126/126). unit TIMEOUT at its 180 s run-all limit: the box load average was 10 on 2 CPUs, from other sessions. Fixtures PASS (clean). Log: scratch/n8-review/affected.log |
| `xvfb-run -a node tools/cloud/gates.mjs unit,shell-unit` (load 4.5) | unit PASS 73 s, 1009 pass / 0 fail / 31 skip. shell-unit PASS 35 s, "shell phase-1: all suites passed" |
| `node --test` hotkeys, global-hotkeys, polyfill and selftest-scripts test files | 79/79 pass |
| `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` | empty |
| `git diff --name-only origin/v2-native...HEAD`, checked for other lanes' files: N2 (RigSamples, RigPaths, 50-samples); TOUCH and TOUCH2 (touch-curve, velocity, keyboards, sampler, controller.js); KBD (layer-input); remote (RigBus, remote*) | none |
| `git merge-base --is-ancestor origin/v2-native HEAD` | true, so the lane rebases cleanly onto the tip |

The unit timeout is load, not the lane: the same tree passes in 73 s once the box is quieter. The lane's own counts
in CONTRACT_CHANGES match mine exactly.

## Should-fix

**S1. Swift does not check that `hotkeysApply` comes from the main page.**
- Status: CONFIRMED for the code gap; PLAUSIBLE for the impact.
- Where: `RigShellRouter.swift:33-41`. `grep -c frameInfo RigShellRouter.swift` gives 0. The handler is added with
  `addScriptMessageHandler(..., contentWorld: .page, name: "rigShell")` (RigHost.swift:121).
- What the contract claims: CONTRACT_CHANGES says "`window.rig` (Mac main page only)". That rests only on the user
  scripts being `forMainFrameOnly: true`. The message handler itself is exposed to every frame in the page world.
- Scenario: any document in the main view could post `{m: 'hotkeysApply', accs: [...16 combos]}`:
  - a `blob:` or `data:` subframe, which RigNavigation.swift:47-55 lets load;
  - the crash-loop page (`loadHTMLString`, baseURL nil);
  - any future iframe.

  Swift would then take up to 16 R-4 combinations (or plain F1–F20) system-wide until the main page's next swap.
- Impact, bounded:
  - Swift still enforces R-4.
  - The presses go to the main frame's `__rigShell.hotkey`, so nothing reaches the posting frame.
  - The app has no iframes today.
- Why fix it anyway: it is the first shell method with a system-wide effect, and N7 already added exactly this check
  to the popover's router (n7-skeptic N9).
- Fix: in `RigShellRouter.userContentController`, refuse a message unless `message.frameInfo.isMainFrame`,
  `securityOrigin.protocol == RigSchemeHandler.scheme` and `securityOrigin.host == RigSchemeHandler.host`. Use the
  same three lines as RigMiniRouter (RigMenuBar.swift:843-845).
  - If refusing every method is too broad for this lane, apply it only to a `mainPageOnly: Set<String> =
    ["hotkeysApply"]`.
  - Add a source-reading assertion to hotkeys.test.mjs, as the menubar tests do for the popover.

## Nits

- **N1. On a malformed request, Swift keeps the old registrations ("fail open").** CONFIRMED by reading.
  - Where: `RigHotkeys.swift:92-101`.
  - Scenario: more than 16 entries, an entry over 80 characters, or a non-string entry. Each returns
    `{error}` before `apply`, so the old registrations stay. The page then maps the reply to "every candidate invalid,
    hold none" (60-hotkeys.js `done(null)`). The old combinations stay swallowed system-wide, presses reach the page
    and do nothing, and Settings says Invalid.
  - Only a forged call can do this: 60-hotkeys never sends more than 7 entries, all within ACC_RE.
  - Fix: call `releaseAll()` before replying with the error.
- **N2. A failed `InstallEventHandler` is only logged.**
  - Where: `RigHotkeys.swift:179-185, 114-116`.
  - Scenario: if the install ever fails, every `RegisterEventHotKey` still succeeds and the page shows `ok`. Each
    combination is then swallowed system-wide and does nothing.
  - Fix: if `!handlerInstalled` after `installHandler()`, answer `invalid` for every candidate and register nothing.
- **N3. The same physical combination under two spellings reaches Carbon twice.** CONFIRMED for the page side.
  - Probe: `node --test --test-reporter=spec /home/claude/scratch/n8-review/probe/dup.test.mjs`. The swap sent is
    `["Control+Alt+Command+K", "Alt+Control+Command+K"]`.
  - Its outcome is exactly the [U] that `hotkeys-exists` measures:
    - If macOS answers `eventHotKeyExistsErr`, Settings shows "Another app already uses this", which is wrong because
      it is this app's own other row.
    - If macOS lets one process hold a combination twice, one press fires two Carbon events, so the command runs
      twice.
  - Only a forged config or a direct `rig.setHotkeys` can do this. The store's normaliser drops the second (same
      probe).
  - Fix: in `apply`, keep a `Set` of the `Combo`s already registered in this swap and answer `invalid` (1.x's
    duplicate state) without calling Carbon. The page's case-insensitive check could also compare parsed
    combinations. Then `hotkeys-exists` must call `register` itself.
- **N4. `pageCommitted` treats an evaluateJavaScript error like a foreign token.** PLAUSIBLE.
  - Where: `RigHotkeys.swift:161-165`.
  - Scenario: the new page's first swap is processed before didCommit (the NMA O5 order), and the evaluate then fails
    (a second navigation, an interrupted load). The new document's keys are dropped, while its Settings shows `ok`
    until the next change.
  - Fix: on `error != nil`, ask once more, or keep the keys. Release only on a successful answer that is not the
    owner's token.
- **N5. The self-test passes Swift `Bool`s through callAsyncJavaScript into strict checks.** PLAUSIBLE.
  - Where: `RigSelfTest.swift:2398`. The checks are `pauseHotkeys`' `typeof on === 'boolean'` and `setHotkeys`'
    `cfg.on === true`.
  - Background: JSC maps a CFBoolean NSNumber to a JS boolean, and remoteV2Probe's `!== want` relies on the same
    mapping, so this is probably fine.
  - Scenario: if WebKit ever converts the Bool to the number 1, four of the required `hotkeys` sub-checks fail (pause,
    unpause, off, states) on the first mac-check.
  - Fix (cheap): coerce in the probe, with `on = on === true || on === 1` and `cfg = {...cfg, on: cfg.on === true ||
    cfg.on === 1}`.
- **N6. `hotkeys-synth` posts real HID key events on a developer's Mac.**
  - Where: `RigHotkeys.swift:320-337`.
  - Scenario: Ryan runs check.sh from a Terminal that has Accessibility. `CGPreflightPostEventAccess()` is then
    probably true for the child process, so ⌃⌥⇧F9 is posted system-wide. If the registration failed, or another app
    holds the combination, the press lands in the frontmost app. Harmless with F9, but it is a real key press during
    a self-test.
  - Fix: gate the synthesis on an env flag (`RIG_SELFTEST_SYNTH=1`) as well as the preflight. CI can set the flag.
- **N7. 1.x and 2.0 running together both act on a press.** Both apps register the same default combinations, and
  macOS reports neither. During the migration period Ryan may keep 1.x open, and an imported library carries
  `settings.hotkeys` with `on`, so ⌃⌥⌘] steps songs in both apps.
  - MAC_CHECK step 1 says to quit 1.x, which covers the check.
  - Fix: add one line to RELEASE_NOTES_2.0-migration.md ("quit 1.x, or turn its global shortcuts off").
- **N8. Keypad Enter registers as the main Return key.**
  - Where: shared/hotkeys.js `CODE_KEYS.NumpadEnter → 'Return'` → `kVK_Return`.
  - Scenario: a combination recorded with keypad Enter never fires from keypad Enter.
  - This matches 1.x and Electron. Document it, or map it to `kVK_ANSI_KeypadEnter` if the page ever keeps a
    distinct name.
- **N9. Housekeeping:**
  - SHELL.md:126 still lists "global hotkeys" under "Later tasks (not started)". Mark it done (lane N8), as N2, N3 and
    N5 did.
  - test/unit/native-shell/polyfill.test.mjs:152 is 133 characters (the limit is 120). Rewrap the method list.
- **N10. `'darwin'` grep.** The only app-code gate was settings-mac.js, and it is fixed. Command:
  `grep -rn "'darwin'" app/ --include=*.js`.
  - Test fixtures still model the native shell as `'darwin'`: test/phase2/migration-1x/lib.mjs:145, `nativeShell({…
    platform = 'darwin'})`.
  - That is harmless today, because no app code reads the value. It is a fidelity slip, though, since the real shell
    says `'macos'` (00-core.js:29). Default the fixture to `'macos'`.

## Swift compile risks (ranked, all low)

The Carbon half closely follows soffes/HotKey's HotKeysController, which compiles: the same `GetEventParameter` call,
`InstallEventHandler` on `GetEventDispatcherTarget()` with `&` on a static `EventHandlerRef?`, and
`OSStatus(eventNotHandledErr)`.

1. **`GetEventParameter(..., MemoryLayout<EventHotKeyID>.size, nil, &hk)`** (RigHotkeys.swift:190-192).
   - The risk: `inBufferSize` is `ByteCount`. HotKey passes an `Int` here, so it is imported as Int.
   - If CI says "cannot convert Int to UInt", write `ByteCount(MemoryLayout<EventHotKeyID>.size)`, which compiles
     whichever way `ByteCount` is imported. `&hk` → `UnsafeMutableRawPointer` is fine.
2. **`static let carbonHandler: EventHandlerUPP = { _, event, _ in RigHotkeys.handleCarbon(event) }`** (175-177).
   - A closure literal as a `@convention(c)` pointer. It captures nothing, and a static method reference is not a
     capture.
   - Fallback: a file-scope `private func` with the C signature, as HotKey does.
3. **`InstallEventHandler(GetEventDispatcherTarget(), carbonHandler, 1, &spec, nil, &handlerRef)`** (182).
   - `&` on a `private static var`, and `&spec` to `UnsafePointer<EventTypeSpec>`. Both are allowed, and HotKey does
     the same.
   - `ItemCount` takes the literal 1 either way.
4. **Type-checker load** (240-263, 297-310).
   - The 84-entry `[String: Int]` `keyCodes` and the 17-tuple `[(String, Combo?)]` with `|` expressions are both
     annotated, so they should be fast.
   - If CI reports "unable to type-check in reasonable time", hoist `control | option | shift` into a `let`, as `cos`
     already is.
   - The self-test's `fired` (RigSelfTest.swift:2469) and the `press` note's `ours == ["nextSong"] && answers[...] ==
     "nextSong"` are fine, but they are the next candidates.
5. **Carbon constant conversions.**
   - `OSType(kEventClassKeyboard)`, `UInt32(kEventHotKeyPressed)`, `EventParamName(kEventParamDirectObject)`,
     `EventParamType(typeEventHotKeyID)`, `UInt32(controlKey)` and the rest: all are Int imports, wrapped correctly.
   - `kVK_*` are Int, which matches `[String: Int]` and `Set<Int>`. `kVK_Help` and `kVK_ForwardDelete` exist.
   - `import Carbon.HIToolbox` provides kVK, the modifier constants, RegisterEventHotKey and the `*Err` constants.
     `noErr` comes from MacTypes.
6. **`private static weak var active: RigHotkeys?`** A weak static stored property of class type is legal. The
   minimal concurrency checking under Swift 5.9 gives no "global mutable state" error.
7. **CGEvent API** (320-337).
   - `CGPreflightPostEventAccess()` (10.15+);
   - `CGEventSource(stateID: .hidSystemState)`, which is optional and is passed into the `CGEventSource?` parameter;
   - `CGEvent(keyboardEventSource:virtualKey:keyDown:)`;
   - `CGKeyCode(UInt32)`;
   - `.flags` and `post(tap: .cghidEventTap)`.

   All are fine; AppKit brings CoreGraphics.
8. **RigHost init order.** `hotkeys` is a `let` assigned before `super.init` inside the same `#if os(macOS)` block as
   `menuBar`, and `hotkeys.host = self` comes after `super.init`. The iPad sees neither the property nor the type,
   and RigSelfTest's hotkeys code sits inside its `#if os(macOS)` (707-2567).
9. **Self-test closures.**
   - `answers` is a local `var`, mutated inside the escaping `onDeliveredForTest` closure and read in `poll`'s closure.
     That is legal: it is boxed, and it is not an inout parameter.
   - The `[self]` capture lists with implicit self are already used throughout the file.
   - The `report.check(_:_:required:ms:_:)` argument order matches line 754.
10. **Actor isolation.** There are no annotations, and evaluateJavaScript is called from nonisolated main-thread
    code, as RigHost.flush, RigBus and RigFiles do. Strict concurrency is off, so this gives no diagnostic.
11. **project.yml.** `- sdk: Carbon.framework` is in the macOS target only, the same form as ServiceManagement. The
    deprecated framework is still in the macOS 15 SDK, and the module import autolinks it anyway.

First-run behaviour to watch, not compile:
- N5 (the Bool arguments).
- Whether `hotkeys-exists` reports `taken`.
- A press arriving while the app is inactive. `GetEventDispatcherTarget` does this in HotKey-based apps.
