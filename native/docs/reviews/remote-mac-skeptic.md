# remote-mac-skeptic: REMOTE-FULL §9 step 8 (Mac wiring), lane-remote-mac 9e69809..160811c on 531aa28

Reviewer: remote-mac-skeptic (2026-11-29). Scope: the 7 lane commits (20 files): 40-bus.js `rig.remote` v2 members,
RigBus.swift hub, remote-mac.js, settings-remote.js, the main.js hook, CSS, RigSelfTest remote-v2 steps, tests, docs.
Read against REMOTE-FULL §4.6 / §4.10 / §4.11 / §4.15 / §4.16, the round 1–4 Status notes, D49 and
CONTRACT_CHANGES "Full remote: Mac wiring (step 8)". The Swift was not compiled (no Mac here). It was reviewed by
reading only.

## Verdict: MERGE-AFTER-FIXES

The JS and Settings wiring is careful. No path raises a tier except `rig_remote_allow` with the card's
(device, check), and the server checks both. Names and addresses are text everywhere. `tierOf` is
min(server stamp, RigBus reading, page map) and drops a device that is gone. Full remote is off by default twice
over, and with it off the v1 basic page and the v1 server path are unchanged. The fixes are needed before Full
remote is turned on for real:
- B1: the screen lock (R12, made live by this step) does not stop a code-paired device. It sends the same command
  over the v1 path, and that path runs it.
- S1 and S2: the lock signal can be missing or late, and every such failure leaves control devices unblocked.

## Gates (rerun on 160811c)

| gate | result | command / log |
|---|---|---|
| affected gates (dev-remote-tools, native-shell, settings, unit, shell-unit, fixtures) | all PASS | `PLAYWRIGHT_BROWSERS_PATH=/home/claude/pw bash /home/claude/scratch/remote/affected-gates.sh --repo /home/claude/wt-remote-mac` → `/home/claude/scratch/remote-mac-review/affected-gates.out`, `/home/claude/scratch/remote/gates-160811c-ui.log` |
| settings (through `tools/cloud/gates.mjs`, inside the run above) | 119/119 (app, fixture, mac, bridge, v6) | `.git/worktrees/wt-remote-mac/rig-gates/settings.log` |
| native-shell (gates.mjs) | PASS 18 s | `rig-gates/native-shell.log` |
| `node test/phase2/remote/run.mjs` | 30/30, zero console errors | `/home/claude/scratch/remote-mac-review/remote-suite.log` |
| `node --test test/unit/remote` | Node 22 won't take a directory (MODULE_NOT_FOUND). As `node --test test/unit/remote/*.test.mjs`: 86/86 | `unit-remote.log` |
| `node --test test/unit/native-shell/*.test.mjs test/unit/selftest/*.test.mjs` | 76/76 | (stdout) |
| fixtures | clean (`git status --porcelain native/golden native/core/tests/fixtures test/fixtures` empty) | |
| `app/js/engine`, `worklets`, `engine-bridge` | untouched (`git diff --name-only 531aa28..HEAD -- …` empty) | |
| N2 / TOUCH2 / KBD files (RigSamples, hostkit samples/patches/fs_node, touch-curve, velocity-cal, settings-keyboards, controller.js) | none touched; RigSelfTest / MAC_CHECK / CONTRACT_CHANGES are shared-additive (RigSelfTest re-chains `stepRemote → stepRemoteV2 → stepPower`) | `git diff --stat 531aa28..HEAD` |

The CONTRACT_CHANGES numbers line says "`test/unit/remote` 86". The literal command `node --test test/unit/remote`
fails on Node 22. Write it as the glob.

## Blockers

### B1. A code-paired device gets past the screen lock (R12) on the v1 path with the same token. CONFIRMED

- Where: `native/core/src/hostkit/remote_service.cpp:411`. The v1 `/api/cmd` gate is `if (locked_)` (Perform Lock
  only). The screen lock is read only in the v2 gate, `remote_server.cpp:1530`
  (`svc_.locked() || screenLocked_ || …`). Step 8 is what makes `rig_remote_set_screen_locked` live
  (`RigBus.swift:380, 479`), and MAC_CHECK item 19 tells Ryan "lock the screen … within a second its Next is
  refused".
- Failure: a phone paired with the code (control tier, D49) is on the full page. The Mac screen locks during a
  service, and Perform Lock is off. The phone's v2 `cmd nextSong` is refused `locked`. A POST of
  `{"id":"k1","cmd":"nextSong"}` to `/api/cmd` with its `X-Rig-Token` runs, and so does the basic page that the
  same phone (or any other code-paired phone) can open. R12 ("control devices are blocked by the Mac's screen lock
  like Perform Lock") therefore holds only for clients that choose to speak v2. The MAC_CHECK step would pass on the
  full page and miss this.
- Proof: `node /home/claude/scratch/remote-mac-review/screenlock-v1.mjs <dev-remote>/rig-remote-dev
  app/remote/index.html` (output in `screenlock-v1.out`):
  ```
  welcome d1 control
  v2 cmd nextSong under screen lock: {"t":"ack","id":"c1","ok":false,"error":"locked"} …
  v1 /api/cmd nextSong, same token, under screen lock: 200 {"id":"k1","ok":true}
  commands the page got on the v1 hook: [{"v":1,"type":"nextSong","via":"remote"}]
  ```
- Fix: in `Service::command`, refuse every non-PANIC command with `locked` while the screen is locked *and v2 is
  on*. That keeps the v1-only basic page exactly as D34 when Full remote is off. The service needs a
  `setScreenLocked` mirror of `Server::setScreenLocked`. Show "Mac locked" on the basic page too (its view already
  has `locked`), and add a ctest plus a case in `busv2-e2e`. If Ryan would rather leave the basic page unblocked,
  write that into R12 and change MAC_CHECK item 19 to say so. Either way this needs a decision before Full remote is
  on, because step 8 is what turns the lock on.

## Should fix

### S1. The distributed lock notifications can be held back while Worship Rig is not the active app. PLAUSIBLE

- Where: `RigBus.swift:492-503` (`dnc.addObserver(forName:object:queue:using:)`).
- Apple's documentation for `DistributedNotificationCenter.suspended` says: "The NSApplication class automatically
  suspends distributed notification delivery when the application is not active"
  ([suspended](https://developer.apple.com/documentation/foundation/distributednotificationcenter/suspended.md)).
  Observers that don't choose a suspension behaviour get the default (coalesce, from memory, not checked), so
  notifications are queued until the app becomes active again. The block-based `addObserver(forName:…)` has no
  suspension-behaviour parameter.
- Failure: the screen locks while the app is inactive. That covers menu-bar mode (N7), another app in front, or
  Worship Rig resigning active when loginwindow takes the front, which is when the lock happens. Unless loginwindow
  posts with `deliverImmediately` [U], `screenIsLocked` arrives late, possibly only after unlock. Control devices stay
  unblocked for the whole lock. R12 fails open, in exactly the situation it exists for.
- Fix: use `addObserver(self, selector:, name:, object: nil, suspensionBehavior: .deliverImmediately)` (needs
  `@objc` handlers; RigBus is an NSObject). Extend MAC_CHECK item 19 to check the lock with another app frontmost and
  in menu-bar mode, and note any delay.

### S2. A launch with the screen already locked is treated as unlocked until the next lock / unlock. CONFIRMED (by reading)

- Where: `RigBus.swift:56` (`screenLocked = false`, "unknown at launch: unlocked"); `restore()` →
  `setEnabled(true)` → `rig_remote_set_screen_locked(r, 0)` at `:380`.
- Failure: Open at login with "Remote" left on, a relaunch after a crash or an update while the Mac is locked, or a
  relaunch from the self-test or check.sh on a locked Mac. The server starts with screen lock off, and control
  devices can step songs or switch the drone until someone unlocks and locks again. The builder lists this as [U];
  it fails open.
- Fix: read the real state when observation starts and at each start. `CGSessionCopyCurrentDictionary()` has key
  `"CGSSessionScreenIsLocked"` [U: an undocumented key in common use; MAC_CHECK should confirm it]. If it can't be
  read, fail safe: assume locked until the first `screenIsUnlocked`, or until the app becomes active, which needs an
  unlocked session (`NSApplication.didBecomeActiveNotification` → `screenLockChanged(false)`). Add a MAC_CHECK
  case: lock the screen, relaunch over ssh (`open -a`), and a control phone's Next must be refused.

## Nits

- **N1** `remote-mac.js:145`: `queue.length < QUEUE_MAX` drops anything past 64 messages while remote-host.js
  loads, PANIC included. Eight devices × 32 in flight (round 2 N2-8) is more than 64. It is unlikely (the load takes
  a few ms) but PANIC is the one message that must never be dropped. Fix: always keep a PANIC (`cmd panic`, or
  `act panic` with no args), or drop the oldest non-PANIC instead. PLAUSIBLE.
- **N2** `settings-remote.js:317-322`: "Make trusted" focuses the card's first enabled button. In 'confirm' that is
  **Allow**, so one Enter or Space after "Make trusted" allows without the person reading the check number. In
  'pick' it is a random one of the three numbers, so Enter is a two-in-three wrong pick, which counts as Not now and
  starts a cooldown. It doesn't raise a tier by itself (it is still the right device's card), but it gets around the
  "Does the phone show this number?" step. Fix: focus the card (`tabindex="-1"`) or the check line, not a button,
  and call `lockDecisions()` on Make trusted. CONFIRMED by reading.
- **N3** `settings-remote.js:366`: the request signature is `device:check` only. A pending device that sends hello
  again with a new name (allowed, `remote_v2.cpp:320`) changes its card's text and the aria-label without the 1 s
  lock. Fix: add name and address to the signature. The devices list (`:373`) has no lock at all. A row removed
  above (eviction, Remove from elsewhere) moves Make control / Remove under the cursor onto another device. That can
  only lower a tier, but signing the device list the same way is cheap. PLAUSIBLE.
- **N4** `remote-mac.js:152` / `40-bus.js:67`: every info reply, including the start-up `remote.info()` and
  Settings' `refresh`, replaces the page's tier map and can flip `wantOn`. That is correct only because WebKit
  delivers a reply-handler answer and later `evaluateJavaScript` pushes in order [U, not documented]. Even if it
  didn't, `tierOf` stays fail-safe (RigBus re-stamps min(stamp, reading) and remote-host takes min(stamp, map)), so
  this costs at most a needless host restart. You could stamp infos with the registry `version` and ignore older
  ones.
- **N5** `remote-mac.js:109`: `baseline` is read once, when remote-host starts. Once wt-fullpage wires
  `ctx.baseline`, a remote-host started before that keeps `act revert` answering `failed` until Full remote is
  switched off and on. That is documented. A getter (`baseline: () => ctx.baseline`) inside remote-host would close
  it.
- **N6** `styles.css:1192`: the `::after` line sits at `bottom: calc(100% + 4px)`. v6's hold caption sits at
  `bottom: calc(100% + 8px)` (`styles-v6.css:261`, z-index 5), so the two overlap while Revert is being held. The
  caption wins, and the line shows again after. It is cosmetic. Also `[data-testid$="-revert"]` will pick up any
  future `*-revert` hold button. The line is safe as text: `attr()` content is never parsed as markup, and the
  value is `cleanName`'d plus the server's name rules.
- **N7** `RigBus.swift` `setEnabled` failure path (`:373`): when the restart after a Full remote switch fails to
  bind, it writes `enabledKey=false`. The Remote switch then turns itself off for good, and the user only sees
  "Couldn't restart the remote". Say that in the error, or don't persist the false on a restart.
- **N8** `RigSelfTest.swift:729-740`: `URLSessionWebSocketTask.maximumMessageSize` defaults to 1 MB [U from memory].
  The self-test library is about 33 KB (`/home/claude/scratch/remote-mac-review/snapsize.mjs`), so this is fine
  today. A larger fixture would make `receive` fail, set `closed`, and time out every later wait with no clear
  cause. Set `t.maximumMessageSize = 8 << 20`.
- **N9** R2's "Swift calls it only from the Settings click" is enforced by convention, not mechanism. Any script in
  the main page can call `rig.remote.allow(device, check)`, and the check is in `info.requests`. So any future HTML
  injection on the Mac page is a trust escalation. Step 8 adds no HTML sinks (no `innerHTML` /
  `insertAdjacentHTML` in the diff; `h()` and `setBanner` / `toast` use textContent or setAttribute), so this is not
  a bug. It is a reason to keep it that way, and to say it in §4.10.
- **N10** MAC_CHECK item 19 should also cover: the lock with the app inactive or in menu-bar mode (S1), a launch
  while locked (S2), and the basic page under screen lock (B1, whichever way Ryan decides).

## Checked and fine

- **Tier raise.** Only `remoteAllow` → `rig_remote_allow(r, id, check)` (`RigBus.swift` `settingsAction`). 40-bus
  sends `allow` only with an integer check. `setTier` refuses anything but `'control'`. No v1 or v2 message maps to
  Allow. The server (`remote_v2.cpp:362-374`) needs a pending request, the exact check, and a 1 s gap since the last
  decision.
- **'pick'.** A wrong number calls `deny` (Not now, with cooldown). Allow is called only with `n === c.check`. The
  distractors are 10..99, like the check (`requestTrust` draws 10..99), so they can't be told apart by digit count.
  Choices are kept per `device:check`.
- **The request list changing under a click.** Every render rebuilds the cards. A changed signature locks every card
  button for 1 s. `decide()` checks `locked() || busy` and locks before calling. The click's closure carries the
  device id it was drawn for, and the server binds (device, check).
- **Text only.** Names, addresses and check numbers reach the DOM through `h(…, {text})` or setAttribute
  (settings-remote), `setBanner` (`main.js:505`, textContent), `toast` (textContent), and the `data-edited-from`
  attribute drawn by CSS `attr()`.
- **`tierOf`.**
  - Missing map → `null` → message dropped (remote-host `:769`).
  - Device gone → RigBus drops it when `rig_remote_v2_tier` is 0, and the map loses it on the next info.
  - The stamp never goes up: `trusted` only when the server stamp is trusted and the reading is 2.
  - The map is cleared when v2 or the remote goes off (no `devices`).
  - `hasOwnProperty` stops prototype keys.
- **v2 hook.** It copies both C strings (`String(cString:)`) on the server thread before `DispatchQueue.main.async`.
  It is a static `@convention(c)` closure with no captures, the same as `onCommand`. `stop()` calls the hook
  synchronously on the main thread (the subs notice). That is safe because it only enqueues. `deliverV2` drops
  everything while `!v2Started`, so the "nothing subscribed" notice after an off is dropped, which is harmless
  because remote-host is disposed on the same info.
- **`withCString`.** Every pointer is used inside its closure, and the nested `replyV2` uses `dev` and `$0` within
  both scopes. `rig_remote_v2_reply` / `_publish` take a `string_view` used synchronously, and the server copies it before it returns (`remote_c.cpp:132-147`). `len =
  utf8.count` matches the buffer.
- **Restart.** `rig_remote_stop` ends every pairing and trust (`remote_server.cpp:322`). It purges pending, rolls
  the code and sends bye `remote-off`. Device ids don't restart from d1 (`nextId_` is kept), so a stale queued
  message can't land on a new device with the same id. `rig_remote_set_v2` is called only while not running. There
  is one remote-host per `wantOn` edge: load races are handled at `:108` and `:125`, the queue is cleared on stop.
  The power reason is held through a restart and released on off and on a failed start; the self-test checks
  counts 1, 1, 1, 0.
- **Page reload.** Messages for a page that is reloading reach a page with no listener and are dropped. The C++
  `clearState` (from `pageLoading`) drops every device's in-flight messages (round 2 N2-8), so no device is left
  stuck at 32 unanswered.
- **v2 off.** The server runs `rig_remote_set_v2(r, 0, …)`. The screen lock gates only the v2 path, so v1 is
  unchanged (see B1). Settings shows only the new "Full remote (beta)" row; the device and request lists are hidden.
  `app/remote/` and `settings.js` are unchanged.

## Swift compile risks (ranked; nothing compiled)

1. **`DistributedNotificationCenter.addObserver(forName:object:queue:using:)` (`RigBus.swift:497`).** It compiles as
   NotificationCenter's inherited API with `object: nil`. In Xcode 16's SDK the block is `@Sendable`, and capturing
   a non-Sendable `self` (weakly) passes only under Swift 5.9 minimal checking, as RigApp's observers do. The bigger
   risk is behaviour, not the build (S1). The S1 fix moves to the selector form, which needs `@objc` methods.
2. **WebKit `@MainActor` APIs from a non-isolated class.** `evaluateJavaScript` in `deliverV2`, `pushTiers` and
   `screenLockChanged`, and `callAsyncJavaScript` in the self-test, are called from RigBus / RigSelfTestRunner, which
   aren't actor-annotated. This is fine in Swift 5 mode with minimal checking (the RigFiles / existing `deliver`
   precedent). Any move to `SWIFT_STRICT_CONCURRENCY=complete` or Swift 6 mode turns these into errors.
3. **The `URLSessionWebSocketTask` API (`RigSelfTest.swift:726-790`).**
   - `webSocketTask(with: URLRequest)`, `receive(completionHandler:)` with `Result<Message, Error>`,
     `send(_:completionHandler:)` with `{ _ in }`, and `cancel(with: .goingAway, reason: nil)` all match the
     macOS 10.15+ API.
   - `@unknown default` is right for the non-frozen `Message`; at worst it is a warning.
   - The receive block is `@Sendable` in the newer SDK. Weak `self` plus a hop to main is fine in 5.9 mode.
   - ATS for `ws://127.0.0.1` [U]: Info.plist has no `NSAppTransportSecurity` keys. This rides on whatever lets the
     v1 step's `http://127.0.0.1` through (loopback / IP addresses are expected to be exempt [U]). If the v1
     `remote` step has never gone green on mac-check, both are unproven.
4. **Trailing-closure matching on `v2js(_ phase:, _ device: = "", check: = 0, want: = false, _ done:)`.** Calls like
   `v2js("host", want: true) { … }` and `v2js("tier", run.device) { … }` rely on SE-0286 forward scan, which skips
   the defaulted non-function parameters. That is valid Swift 5.3+. If a compiler disagrees, label `done:`.
5. **The C function-pointer static `onV2: rig_remote_v2_fn = { ctx, from, msg in … }`.** It captures nothing (locals
   only, plus `Unmanaged` and `DispatchQueue`), and a private instance method is reached through `bus`. It matches
   `onCommand` / `onInfo`. It is a risk only if the bridging header doesn't expose `rig_remote_v2_fn` (it is in the
   same `rig_remote.h` as the others).
6. **Nested `[self]` closures in RigSelfTest** (`stepRemoteV2` → `remoteV2Trust` → `remoteV2Op` → `remoteV2Lock` →
   `remoteV2Remove`, up to 6 deep). `[self]` on a final class is SE-0269, and `Self.monoOp` inside works. `return
   finishRemoteV2(run)` in Void closures is fine. These are long closures with explicit `Bool` annotations on the
   compound conditions, so type-checker time should be fine.
7. **Expressions.**
   - `r["tier"] is NSNull` on `Any?` is fine. The probe returns a JSON string, parsed by JSONSerialization, so JS
     `null` becomes NSNull and a missing key becomes nil (false).
   - `after["v2"] == nil` on `Any?` is fine.
   - String `+` chains of 5 terms (`deliverV2` `call`, `pushTiers`) are fine.
   - `Int32(clamping: n.intValue)`, `json.utf8.count` → `size_t` (Int) and `OpaquePointer` for `rig_remote *` are
     fine.
8. **`#if os(macOS)` balance.** `lockTokens` and `watchScreenLock` are macOS-only and used only under the same
   guard (`deinit`, `restore`, `setEnabled`). `screenLockChanged`, `deliverV2` and `settingsAction` are unguarded
   but call only hostkit C functions, which the iPad target already links for v1. That is fine.
9. **macOS 14.5 availability.** Nothing used here is newer than macOS 10.15.
