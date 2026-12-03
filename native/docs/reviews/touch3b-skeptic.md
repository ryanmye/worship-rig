# TOUCH3B (D60) skeptic review: the starter-curve offer waits while Perform shows

Branch `lane-touch3b` @ d534a8d9 (0101ff81, d534a8d9 on origin/v2-native 16a6de23), in wt-touch3b, reviewed
2026-12-02. Diff `origin/v2-native..lane-touch3b`: app/js/main.js, test/phase2/settings/touch3.mjs,
CONTRACT_CHANGES.md `## TOUCH3B`, native/docs/MAC_CHECK.md item 23, docs/release-notes-2.0.md, LANE.md. Nothing
pushed or stashed. My probe scripts are in the session scratchpad only (not committed).

## Verdict: MERGE

The fix does what D60 asks. No offer appears while Perform shows, in either layout, by any path I could find. A
keyboard plugged in on Perform stays unspent, and its offer comes when Settings opens or on a connection on Edit. An
offer still up when Perform comes back is taken down, whichever path brings Perform back. The tests fail on the base
`main.js` and pass on the branch. The engine is untouched. The findings below are nits and one small follow-up (N1).
None blocks the merge.

## Evidence

- **Frozen code is untouched.** `git diff --stat origin/v2-native..lane-touch3b -- app/js/engine native/core
  app/js/shared` is empty. `shared/keyboard-models.js` is unchanged (`starterOffer` and the five curves with 0 points,
  per D60 Q2).
- **Style.** No added line is over 120 characters (counted in characters, not bytes). No `console.error`. No new
  fetch, so no 404 risk. The change stays in main.js, which owns the toasts, the views and Settings; no view module
  changed.
- **Branch suite:** `SETTINGS_MODES=app,v6 node test/phase2/settings/run.mjs` gave **70/72**. All six TOUCH3B tests
  pass. The two failures are `[app] settings: output latency > 60 ms shows the Bluetooth hint …` and `[v6] TOUCH3 [v6]:
  one offer on a keyboard's first connection …` (Playwright: "waiting for element to be visible, enabled and stable"
  on Use its curve).
- **Failing first:** I wrote `git show origin/v2-native:app/js/main.js` over `app/js/main.js`, ran the same command and
  restored the file with `git checkout lane-touch3b -- app/js/main.js` (the worktree is clean afterwards). Result:
  **56/72**. All six TOUCH3B tests fail on assertions ("no toast over Perform"; deep-equal on `modelOffered`). The
  same two known failures show (Bluetooth hint [app]; TOUCH3 [v6] one offer). Eight more fail in app mode as a
  cascade (see N5).
- **Known base failures:** confirmed in this run for Bluetooth hint [app] and TOUCH3 [v6] "one offer" (one run each,
  so "flaky" is the lane's word; I saw it fail twice out of two). I didn't run fixture mode, so the second Bluetooth
  failure (fixture) isn't confirmed here.
- **Unit:** `node --test test/unit/shared/keyboard-models.test.mjs test/phase1/shell/touch3.test.mjs`: 9/9.
- **Probe** (a scratch Playwright script on the branch, real app, classic `?ui6=0` and v6 `?ui6=1`, real
  `window.__rig.ctx` functions, the suite's fake-port technique), all OK in both layouts, zero console errors:
  - A: offered on Edit, then `setView('perform')`: taken down, `modelOffered` stays. (This path, `applyView`, isn't
    covered by the lane's tests: N3.)
  - B: offered on Edit, then `store.set('settings.view', 'perform')` (the menu or shortcut path, through the store
    subscriber): taken down.
  - C: waiting on Perform, Settings opens (offer), then Perform lock goes on: Settings closes and the offer goes. While
    locked, a new keyboard gets no offer. Unlocking on Perform: still none, still unspent (`kb` null).
  - D (v6): offer up in Settings, then `openBank` (the Song bank browser over the stage): taken down. A keyboard
    plugged in while the browser is up: no offer, unspent. It was offered at the next Settings open.
  - F: a devices event with Settings open over Edit, then closeSettings and setView('perform') in the same tick:
    nothing left up (but spent, see N2).
  - G: Esc closes Settings onto Perform: taken down.
  - E/H (information): three keyboards waiting, then Settings opens. All three are spent at once, and how many
    stay visible depends on the 2-toast stack (N1). Two ports of one model merge into one toast "×2" and both are spent
    (TOUCH3 behaviour, unchanged).

## Paths checked by reading the code

- **Classic and v6 Perform, the v6 Song bank browser, the chord chart and the Quick sheet** all have
  `settings.view === 'perform'` with Settings closed, so `performShowing()` is true and `offerKeyboardModels` returns
  before it reads a port.
- **Every way Settings closes** goes through `closeSettings()`: the ⚙ button, Esc, a backdrop click, `openBank`, and
  the lock subscriber. Every view change goes through `applyView()`, called by `setView` and by the store subscriber.
  Both call `hideModelOffers()` when Perform shows.
- **Races.** There is no deferred offer: the guard and the toast run in the same synchronous call, so a devices
  event after the switch is suppressed, and a toast made before the switch is taken down by that switch.
- **Second window:** the `status.instance === 'secondary'` guard is unchanged, and a second window never starts MIDI.
- **Remote phone:** the remote's full page loads `app/remote/full/main.js`, not `app/js/main.js`, and has no offer
  code. `view` is in remote-host's `HIDDEN_SETTINGS`, so a phone can't change the Mac's view. Remote events are
  allowlisted, so the offer toast never reaches a phone.
- **Perform lock** closes Settings and keeps it shut, and `locked()` still guards both the offer and
  `useStarterCurve`.

## The lane's choice: an offer taken down by Perform counts as shown

I agree, from a live-set point of view. The alternative is to clear `modelOffered` when the toast is cut short.
Then every Settings open would bring the 20 s toast and its "Use its curve" button back until the player waits it
out. A Settings open during a service is usually quick and about something else, such as a theme, the pads folder or
the audio output, so the offer would keep coming back during the service, which is what D60 is meant to prevent. The
cost of the lane's rule is a missed nudge, and the model menu in Touch… still preselects the guessed model. One
refinement is worth a look (N2): an offer that was never painted, or was dropped by the stack at once, did not
really show.

## Findings

### N1. An offer can be spent by a toast the stack drops at once (TOUCH3 behaviour, now more likely)

`toast()` keeps at most two toasts and drops the oldest of the lowest severity (`main.js` toast(), `while
(liveToasts.size > 2)`). An offer is `info`, the lowest rank. If two warn or error toasts are up, the new offer is
dropped in the same call that made it. `offerKeyboardModels` has already saved `modelOffered` and added the name to
`modelOffersShown`. Seen in the first probe run: two boot warns were up, and the FP-10 offer was created and removed
at once with `modelOffered: true` saved. TOUCH3B makes this a little more likely, because Settings open releases every
waiting offer in one go: with three waiting keyboards the third drops the first (probe E). So CONTRACT_CHANGES' "The
'once' rule is spent only by a toast that is actually shown" isn't strictly true. How often two warns are up when
Settings opens in real use is a guess; I'd say rarely. Suggested fix (a few lines): after `toast(...)`, check that the
toast is still live (have the handle report it, or check `liveToasts.get(text)`). If it isn't, undo
`modelOffersShown.add` and skip `setKeyboard`, so the offer waits for the next trigger. Fine as a follow-up.

### N2. "Shown" includes zero time on screen

Probe F: an offer made and taken down in the same tick (a device event with Settings open over Edit, then Settings
closes onto Perform) is spent though it was never painted. With the lane's rule, a quick Settings open and close spends
it after a fraction of a second. Optional refinement: count it as shown only if it stayed up for, say, 2 s; otherwise
leave it waiting. This keeps the no-nagging property. Not needed for D60.

### N3. The Edit → Perform take-down isn't tested

The lane's tests cover the take-down only through `closeSettings` (test 2). Delete the `hideModelOffers()` line in
`applyView` and every TOUCH3B test still passes: in test 3 the Edit offers are cleared by `restore()` without an
assertion. Probes A and B show the path works. Add one assertion to test 3: after the ES100 offer, `setView('perform')`
and wait until no "looks like" toast is up.

### N4. In app mode, later tests now run Settings over Perform, not Edit

`restore()` ends with `setView('perform')` and opens Settings. In app mode the suite switched to Edit at boot
("Settings is tested over the new Edit view", run.mjs header), and tests further on (e.g. 1490 and 1560) return to Edit
when they finish, so they assume Edit is underneath. After TOUCH3B, every app test from "MIDI Learn refuses the
sustain pedal" to the D24.7 test runs over Perform. They pass, and the Esc-without-Panic test arguably gets stricter.
But it's a state leak: have `restore()` put back the view it found (read `settings.view` at the start of each test).

### N5. One failing TOUCH3B test cascades into many

On the base `main.js`, each TOUCH3B test's `finally` reopens Settings, and then run.mjs's CI-1 failure handler presses
Esc and closes it. So the next tests, which expect Settings open, fail too: 8 cascade failures in app mode. The lane
saw the same in the other direction (`TOUCH3 [v6]: Start from a keyboard model` passes now only because TOUCH3B
reopens Settings). This only matters when something already fails, so leave it. If touched: have the tests that need
Settings open it themselves.

### N6. Small wording and doc points

- CONTRACT_CHANGES says the tests were "failing first on origin/v2-native 2a495233". The branch is now on 16a6de23,
  and I confirmed failing-first there.
- MAC_CHECK item 23 is clear. It could add "with Settings open over Edit and closed, the toast stays", but that's
  optional.
- `modelOfferToasts` keeps handles of toasts that timed out until the next take-down. They're harmless: `dismiss` on
  a gone toast does nothing.

## Not verified

- The real Mac app (WKWebView shell), real hardware, Bluetooth pairing and real port names. Everything above ran in
  headless Chromium with fake ports.
- A second window and a remote phone: checked by reading the code only, not run.
- Fixture mode, and the mac and bridge modes of the settings suite. I didn't run them; the lane's change doesn't reach
  them.
- Whether the TOUCH3 [v6] "one offer" failure is flaky or always fails: I saw it fail on both of my runs (base and
  branch). The lane reports it passing once on the base. Its cause (the toast button not "stable") is a guess on my
  part: probably another toast entering or leaving moves it. It isn't on this lane's path (Settings is open there).
- How often two warn toasts are up when an offer fires (N1): a guess.
- Whether a fading (`.leaving`, 200 ms) offer's button can still be tapped: `.toast.leaving` doesn't set
  `pointer-events: none`, so it probably can. That's true for every toast and was the same before TOUCH3B. Hitting it
  would take a tap exactly where the toast was within 0.2 s of Settings closing. Not tested.
