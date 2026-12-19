# n7-skeptic: lane N7 (menu-bar mode and Open at login, native Mac shell)

Reviewed lane-n7 783d8fc..75db4d3 (8 commits on cf5622f), 2026-11-29. Swift read as a compiler and an AppKit
reviewer would read it; it is not compiled here (CI mac-check builds it first). Scratch: /home/claude/scratch/n7-review/.

## Verdict: MERGE-AFTER-FIXES

0 blockers, 3 should-fix, 11 nits. The security rules hold:
- The popover cannot reach the core. Its content controller has no `rig` handler. `rigShell` answers only
  `popoverMethods`, and only from the main frame on `rig:`. Navigation is limited to `/mini.html`.
- A command with `via` is refused locally (`via: null` too).
- The remote's validation, its Lock gate and its command path are unchanged: RigBus only adds the local fan-out.
- The controller change does not alter hello or remote behaviour. A remote `hello` is refused before the switch
  (REMOTE_COMMANDS has no hello). A local hello is answered by bus.js, which clears `pending`, so the new
  `flush()` does nothing.

S1 is a contract/code mismatch, with the test checking the wrong call. S2 is a tray-hidden rule that is stricter than
1.x and produces false positives. S3 is a required self-test step that proves less than it claims. None of them
breaks a user flow.

## Gates (rerun by the reviewer at 75db4d3)

| Gate | Result |
| --- | --- |
| `PLAYWRIGHT_BROWSERS_PATH=/home/claude/pw bash /home/claude/scratch/remote/affected-gates.sh --repo /home/claude/wt-n7 cf5622f` | dev-remote-tools PASS; ui: native-shell PASS 12 s, unit PASS 55 s, mini PASS 30 s, shell-unit PASS 29 s; fixtures PASS (clean). Log: scratch/n7-review/gates.log |
| `node test/phase2/mini/run.mjs` | exit 0, mini-theme 14/14 (scratch/n7-review/mini.log) |
| `node --test` on the lane's node files (unit/native-shell menubar, polyfill, app; unit/selftest selftest-scripts; phase1/shell menubar) | 67/67 pass |
| `node tools/cloud/gates.mjs settings` | settings PASS 115 s |
| `git diff --stat cf5622f..HEAD -- app/js/engine native/golden native/core test/fixtures` | empty: engine untouched, fixtures byte-identical |
| Other lanes' files (N2 RigSamples/RigPaths/20-samples/hostkit samples; TOUCH touch-curve/velocity-cal/settings-keyboards/sampler.cpp/controller MIDI note path; KBD layer-input) | none in the diff. The controller diff is only `publishState` |
| `bash native/apple/scripts/stage-licenses.sh --list` | no new third-party asset. `build/trayTemplate{,@2x}.png` is 1.x's own icon (build/make-tray-icon.mjs, in the tree since 1.x), so it needs no LICENSES.md row |
| `git merge-tree --write-tree HEAD origin/v2-native` (7615839) | one conflict, CONTRACT_CHANGES.md (both appended). See N11 |

## Should-fix

**S1. `busPump` sends `force: true`, so every pump re-sends the state; the docs, LANE and the controller change
describe the opposite.** CONFIRMED.
- Where: `app/js/native-shell/90-menubar.js:55`; `app/js/controller.js:4559-4562`;
  `test/unit/native-shell/menubar.test.mjs:228` asserts `{force: true, immediate: true}`.
- Contract text that disagrees:
  - docs/menubar-mode.md:297: `busPump()` → `publishState({immediate: true})`, "sends nothing when nothing is held".
  - CONTRACT_CHANGES N7 "controller publishState({immediate: true})".
  - RigMenuBar.swift:18.
  - LANE "no re-send".
- Failure scenario: with the popover or the status menu open, the 250 ms pump plus 2 pumps per command each produce
  a full `busPublish`:
  1. JSON.stringify of the state;
  2. the IPC;
  3. `rig_bus_check_state` (a parse of up to 64 KB);
  4. `rig_remote_publish_state` (a second parse, then a wake of the server thread).

  This happens even when nothing changed. RigBus and the remote's `setState` dedupe it downstream, so it costs CPU, not
  correctness. The controller's new "unchanged + immediate → flush" branch is never reached by the pump (force skips
  it), so the code the docs describe is dead. The phase1 test (`menubar.test.mjs:563`) tests `{immediate}`, which is
  not the call the shell makes.
- Probe: `node --test /home/claude/scratch/n7-review/probe/pump.test.mjs` prints `forced pumps sent 4 of 4;
  {immediate} pumps sent 0 of 4` on an unchanged state.
- Fix: `c.publishState({ immediate: true })` in busPump, and update the node assertion. Non-force is sufficient: a
  changed state still differs from `lastPublished` and is published. Alternatively keep force and correct the
  three docs and drop the controller branch. The first fix is the one that matches the stated design.

**S2. The tray-hidden rule flags a status item whose menu bar has slid up (auto-hide menu bar, full-screen Space).**
The rule divergence is CONFIRMED; the macOS behaviour is PLAUSIBLE.
- Where: `RigMenuBar.swift:558-564`, checked from `notifyState()` on every visibility, popover and state change.
- The rule: N7 adds two conditions that 1.x `tray-visibility.js` does not have: "on no screen" and "not at the top of
  its screen". When the menu bar is hidden (System Settings "Automatically hide and show the menu bar", or any
  full-screen app's Space), the item's window sits above the screen's top edge. It then intersects no screen and
  reads as hidden. 1.x reads the same frame as visible.
- Probe: `node /home/claude/scratch/n7-review/probe/tray.mjs` gives `menu bar slid up: N7 hidden=true, 1.x
  hidden=false`. The in-bar and parked-at-origin frames agree.
- Failure scenario: the worship use case is a full-screen ProPresenter/Keynote Space with the rig in menu-bar mode.
  1. A visibility change fires `checkTray`; 1 s later it emits `trayHidden`.
  2. The page shows its one-per-session "icon hidden" toast, and Settings shows the note.
  3. `trayShown` comes only at the next check, so `trayHiddenSent` can stay true for a long time.
  4. While it is true, a click from the Rig menu opens the panel from the anchor and not under the icon.
- Fix: port 1.x's rule as it is (zero size; parked at the origin/left edge; below or left of its display). If the
  "not at the top" rule stays, treat a frame whose minY ≥ the matching screen's maxY - 1, within the screen's x-range,
  as visible. Then add that frame to `stepMenuBarTray`'s table, which is pure, so the case is cheap to pin.

**S3. The required `menubar-hidden` step does not test what it is named for.** PLAUSIBLE (by reading).
- Where: `RigSelfTest.swift:1553-1643`.
- (a) "Answered" counts any publish in [send i, send i+1). The shell pumps 50 ms after every send, and the 250 ms
  pump timer runs because `miniBecameVisible(true)`. Each window therefore contains a publish whether or not the hello
  answer arrived, so `rtt.count == n` is close to vacuous. The flip side: if the first hello's round trip exceeds
  100 ms and no pump lands in that window, the step fails with nothing actually wrong. The latency budget the lane
  itself allows (p95 ≤ 300 ms) permits that.
- (b) The trailing check polls 3 s (`:1591`). bus.js's own 250 ms page timer fires within ~1 s even at the measured
  6/20 throttle. A broken pump therefore still passes the required step; only the non-required `menubar-latency` (≤
  400 ms) would notice.
- (c) The step orders the window out (`:1553`). The shipped path closes it, which detaches the web view from any
  window (another WebKit activity state).
- (d) The runner holds its own `[.userInitiatedAllowingIdleSystemSleep, .latencyCritical]` activity (`:704`), so
  nothing here can show what RigPower's `menubar` reason adds.
- Fix:
  - Correlate replies: for example, send `master` values that alternate between two levels and match each reply by
    content. Or require only `arrivals.count == n` and report the round trip.
  - For the trailing state, require it within 400 ms: that is the pump's claim. Keep the 3 s as the "arrived" detail.
  - Say in the step's comment that (c) and (d) are MAC_CHECK item 22's job, not the self-test's.

## Nits

- **N1** `RigMenuBar.swift:482-483`. The menu key is a ternary over `[brief(cur)] + modes.map { brief($0) } +
  ["\(low)", "\(memory)"]`. This is the top type-checker risk in the lane (see the compile list). Build the array in
  three statements. CONFIRMED (code shape).
- **N2** `RigMenuBar.swift:436-446`. `CharacterSet.controlCharacters` is General Category Cc **and Cf**, per the
  Foundation docs. It turns ZWJ (U+200D) and the soft hyphen into spaces, which splits emoji family sequences in song
  names. 1.x stripped only `[\x00-\x1f\x7f]`. Test `u.value < 0x20 || u.value == 0x7f`. CONFIRMED (API definition;
  Swift not run).
- **N3** `RigMenuBar.swift:231-237`. The backup-on-close and the Dock hide hang off RigApp's visibility *transition*.
  A window that is already reported not visible when it closes (occluded behind another app's always-on-top window,
  then ⌘W) gets no backup (M5) and keeps its Dock icon. Have RigApp call an `onClose` hook from its willClose branch
  instead. PLAUSIBLE.
- **N4** `RigAppDelegate.swift:75`.
  1. In menu-bar mode, Quit from the status menu reaches the recording question; Cancel then runs `openMain()` and
     opens the hidden window.
  2. The window opens under `.accessory` until the next visibility event fixes the Dock.
  3. 1.x left a hidden window hidden.

  Skip the reopen when `menuBar.on` and the window was closed to the menu bar. PLAUSIBLE.
- **N5** `RigMenuBar.swift:307-311` and 471-516.
  - With the mode off, every changed state still rebuilds the NSMenu and calls `task_info`. 1.x `refreshTrayMenu`
    returns at once when the mode is off. Guard with `on`, then rebuild with `force: true` in `apply(true)`, as it
    already does.
  - With the menu open, a rebuild removes and re-adds the items while the menu is tracking. Electron built a new
    menu. Defer the rebuild to `menuDidClose`, or update titles and states in place. PLAUSIBLE ([U] in LANE).
- **N6** `RigMenuBar.swift:664-670` and 713-724. A panel opened from Rig › Open menu-bar panel with the mode off
  creates the popover web view, which stays until the next `setMenuBarMode`. "Mode off releases the popover" is
  only true when the mode was on. Drop the popover in `popoverDidClose` when `!on`. CONFIRMED (code path).
- **N7** `RigMenuBar.swift:617`. The popover's `inactiveSchedulingPolicy .none` is not needed: a shown popover is
  never inactive, and 1.x deliberately let the hidden popover throttle. It is cheap today (mini.js runs no timers once
  it has a state). Leave the default.
- **N8** `RigPower.swift:86`. `.latencyCritical` is held for as long as the mode is on, which for a menu-bar user is
  the app's whole life (n5-skeptic N5 kept it off for that reason). The Swift timers that need it only run while the
  popover or the menu is open, and the app is frontmost then. Consider holding it only while
  `miniShown || menuOpen`. The self-test cannot measure the difference either way (S3 d).
- **N9** `RigMenuBar.swift:786-787`. The popover router checks the scheme but not `securityOrigin.host == "app"`.
  Navigation already pins `/mini.html`, so this is belt-and-braces only.
- **N10** `RigLoginItem.swift:52-55` and settings.js:1736-1740. On `requiresApproval`, the item *is* registered and
  System Settings opens, but the page gets `{error}`. Settings then flips the switch back and toasts "could not be
  changed". Answer the snapshot with `loginItemStatus: 'requiresApproval'` and let Settings say "Allow it in System
  Settings". The current behaviour is also acceptable if documented.
- **N11** Housekeeping:
  - `app/js/shared/bus-relay.js:60` and LANE step 2 name `app/js/native-shell/mini/00-mini.js`; the file is
    `app/js/native-mini/00-mini.js`.
  - `snapshot().trayBounds` is in AppKit coordinates (origin bottom left), while 1.x's `tray.getBounds()` is top left.
    Say so in menubar-mode.md, since that field is the L-30 diagnostic.
  - In the self-test, `miniWindow.contentView` keeps the popover web view alive after `menubar-off`, so "popover page
    dropped" checks only RigMenuBar's reference. Set `miniWindow?.contentView = nil` before the check.
  - Rebase onto origin/v2-native 7615839: the CONTRACT_CHANGES.md conflict is append-only.

## Checked and fine

- **Retain graph.**
  - The status item button's target, `menu.delegate` and `popover.delegate` are AppKit-weak.
  - Notification tokens are removed in deinit, and the Timer and asyncAfter closures are `[weak self]`.
  - RigMiniRouter and RigMiniNavigation hold the bar weakly. `rigShell` goes through WeakReplyHandler, so the
    content controller's strong retain of its handler makes no cycle.
  - RigSelfTestMessageHandler is added only in the self-test.
- **Main thread.** Everything runs on the main queue: notifications use queue `.main`, WK callbacks arrive there, and
  the pump Timer is in `.common` mode, so it also runs during menu tracking.
- **Seq.** It moves only on a changed state, a subscriber takes only a newer seq, and the popover's sent-seq resets
  on commit, terminate and drop. A reload counts as a change (`lastState` is nil while loading). This is 1.x's
  ordering minus the empty bumps, which carried no new content.
- **Hidden popover.** It gets no pushes (`miniShown` gate). It still gets `menuBarState`, as in 1.x.
- **Quit from the status menu.** It goes through `NSApp.terminate`, then N5's `applicationShouldTerminate`: the
  recording question, the last backup and `rec stop`.
- **Start hidden.**
  - Both orders are covered: launch-then-window and window-then-launch.
  - The stored mode is read (75db4d3), and the restore's async is enqueued in RigHost.init before `windowAppeared`'s
    close, so `keepsRunningWithoutWindow` is already true when AppKit asks.
  - The page learns that it is hidden from `apply(true)`'s forced resend once it boots.
- **Mode off.** It removes the status item (sending `trayShown` if needed), drops the popover, releases the power
  reason, restores `.regular`, reopens a closed window and sends `windowFollowDocument`.
- **Settings › Mac rows** are gated on `setMenuBarMode` / `setLoginItem`, with non-booleans refused in JS; the
  native-shell and settings suites pass.
- **shared/bus-relay.js** is pure (it imports only bus.js). The engine is untouched, and no `setTimeout` was added to
  the engine.

## Swift compile risks (ranked by likelihood; macos-15 runner, Swift 5.9 language mode, minimal concurrency checking)

1. **`RigMenuBar.rebuildMenu` key expression** (`RigMenuBar.swift:482-483`). A ternary whose else branch is
   `[String] + map-closure + literal array of interpolations`, then `.joined`. Operator chains that contain a closure
   are the classic "unable to type-check this expression in reasonable time" shape. Medium.
2. **Global-actor inference.**
   - `RigMenuBar` conforms to `NSPopoverDelegate` and `NSMenuDelegate` in its primary declaration. Under the
     macOS 15 SDK these are UI-actor protocols, so the class may be inferred `@MainActor`. It is then used from
     nonisolated code:
     - RigHost.init (`RigMenuBar()`, `.persist`);
     - the `RigAppDelegate.keepsRunningWithoutWindow` static closure;
     - `deinit`;
     - the nonisolated `RigShellFeature` witnesses.
   - In Swift 5 mode these should be warnings, and RigFiles (`RigShellFeature + WKDownloadDelegate`) is a precedent
     that already builds.
   - It becomes an error if any of it is promoted.
   - Low to medium.
3. **The 6-term `&&` chains with `Optional == literal`** (`RigSelfTest.swift:1484` `miniOK`, `:1493` `menuOK`), plus
   the 10-term `ok` (`:1510`). They are annotated `: Bool`, and the largest pre-existing chain that passed CI has 5
   terms (stepPower `remoteOK`). Low to medium.
4. **The multi-literal `+` concatenation with `?? "?"` on `Any?` inside the interpolations** (`RigSelfTest.swift:1673`,
   and `reportHidden`'s latency detail). Low.
5. **`host.bus.lastState.flatMap { try? JSONSerialization.jsonObject(with:) } as? [String: Any]`**
   (`RigSelfTest.swift:1581`): closure result inference through `try?`, then a cast of the whole chain. Low.
6. **`RigLoginItem.noteLaunchEvent`**: the `kAEOpenApplication` / `keyAEPropData` / `keyAELaunchedAsLogInItem`
   conversions. `truncatingIfNeeded` covers both Int and FourCharCode imports. Very low.
7. **Protocol-witness signatures** of `RigMiniRouter` (`replyHandler`) and `RigMiniNavigation` (`decisionHandler`)
   against SDK blocks marked `@MainActor @Sendable`. These are identical to RigShellRouter and RigNavigationDelegate,
   which build. Very low. A mismatch on an *optional* WK delegate method would only warn ("nearly matches") and leave
   the method uncalled, so check the build log for "nearly matches".
8. **Small standard idioms**, all known to compile: `task_info` / `mach_task_self_` (concurrency warning only);
   `NSViewController()` followed by assigning `view`; the multi-statement `map` closure in `scheduleTrayChecks`;
   `NSStatusItem.autosaveName` as a String literal. Very low.

Not risks: macOS API availability.
- Deployment target 14.5.
- `SMAppService` and `openSystemSettingsLoginItems`: 13.
- `NSApp.activate()` and `WKPreferences.inactiveSchedulingPolicy`: 14.0.
- `isInspectable`: 13.3.
- The SF Symbol `pianokeys`: 11.
- `ServiceManagement.framework` is linked in project.yml.
- The tray PNGs exist at `../../build/` (Xcode may combine them into a TIFF; `NSImage(named:)` finds either).
