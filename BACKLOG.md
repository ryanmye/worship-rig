# BACKLOG — ideas and deferred work (kept so nothing is lost)

Owner: cloud session writes it; either side may propose lines via `.cloud-outbox/status.md` (`BACKLOG: …`) or an
inbox file. Items move to COORDINATION.md "In flight" when scheduled. Last updated 2026-11-22 (2.x section added; v1 gate ticked
against the status log).

Legend: **S/M/L** effort · **who** = which side is the natural owner (cloud = implementation, local = Mac/hardware).


## v1 release gate — SHIPPED: v1.0.0 published 2026-09-30T16:16Z (https://github.com/ryanmye/worship-rig/releases/tag/v1.0.0; arm64 + x64 dmg/zip + Starter JSON; marked prerelease by release.yml — Ryan decides on promoting it). v1.0.1: L-31 (strip tag clip at 1366×768), L-32 (Ember/Studio compositor layer), tools/exs `manifestEntry` maxSec key.
Proposed reading: v1 ships when the items below are done; everything else in sections A–C is v1.1+ unless Ryan pulls
it in. Cloud proposes, Ryan decides.
**Must (v1):**
- [x] Next cloud drop merged on the Mac: review-4 fixes, engine idle-CPU, themes (8, Sanctuary default, T1 font fix),
      popover theming, hardware fixes (L-23/L-25, two-state pedal test, Bluetooth hint), C9 UI idle items, L-24 audit.
      Done: SYNC 083933Z + 164743Z, fast tier 12/12 on the Mac (2026-09-30T17:03Z).
- [x] Low-resource part 2 (drone freeze + audio sleep) merged and measured on the Mac (hidden drone-on ≤ ~10, asleep ≈ 0).
      Measured 2026-09-30T05:31Z: frozen 10.7–11.6 % (slightly over ~10), asleep 0.1 %, hide-on-close 9.8 %.
- [x] Full suites green on the Mac incl. Electron, build-lint, 20-min soak; CI green on main (macos-14).
      Mac: fast 12/12, Electron 17/17, build-lint green on v1.0.1. Soak on the v1.0.1 tree: 12/12 (cloud Linux,
      2026-11-03, seed 738586854: 38 switches, voices → 0 in 0 s, nodes 230 → 230, heap +0.63 MB, max decoded
      698.3/700, max pinned 568.9/600, 0 console errors; load up to 8.4 on 4 CPUs). OPEN: CI red on macos-14
      (engine 81/83, settings 32/37, chrome-fallback 4/5; 2026-10-02) → fixed (ci-macos14): test.yml green on
      macos-14 for ef3d58a, run 41742444055 (2026-11-04).
- [x] Listening pass — Ryan did it offline 2026-09-30 and is happy with the sounds; no calibration round needed.
- [ ] Hardware leftovers with Ryan: split-on-restart recording; MIDI Learn on the second keyboard.
- [x] Release pipeline: v1.0.0 tag APPROVED by Ryan (2026-09-30, after the drop + icon); Release with arm64 + x64 dmg/zip (dry run passes); README "Running on your Mac"
      current; Starter library JSON exported and attached. Done: v1.0.0 + v1.0.1 full releases, stable asset names.
- [x] Site: real content + Mac screenshots (spec sent 2026-09-30), download buttons live once the Release exists.
- [x] Security: S1–S8 done (S1 history rewrite 2026-09-30T00:15Z). Still Ryan's call, not blocking: send the GitHub
      Support purge request drafted in reviews/s1-support-request.md.
- [x] App size < 500 MB per arch (366 / 372 MB today).
- [x] App icon: LOCAL running a proposer/critic loop (brief sent 2026-09-30); Ryan picks from design/icon/options.png. Done: D (W·R ligature)
      shipped 2026-09-30T04:36Z; A stays the in-app mark.
- [x] First-run: Start-here card + key letters (done in review-4) verified on the Mac by a fresh library.
      Verified 2026-11-03 (cloud): Chrome 31/31 + Electron 16/16 on fresh libraries (card, 17 key letters, dismissal
      survives reload/relaunch, 0 console errors, 0 HTTP ≥ 400). Finding FR-1: at ≤ 1340 px the card sits in the
      hidden .p-notes and is auto-dismissed on the first song change unseen; fix assigned to v11-polish.
- [x] Sustain editable per slot (Ryan 2026-09-30: grand piano fades too early under a held pedal — the sampler's 10/16 s
      sample cap; make the cap per instrument, add Release (pedal up) + Pedal hold (pedal down) to slot Advanced). Cloud
      workflow `sustain`, runs after themes-final, before the drop. Done: shipped in the 09-30 drop; pedal ring checked
      on the Mac (EYEBALL 15:51Z).
**Deferred to v1.1 (not gating) — Ryan's rule: v1 stays simple; anything that adds a new screen, mode, setting or concept waits:** everything else in A (menu-bar hotkeys, daily hook, H-sheet Edit, EQ simple mode,
metronome, chord charts, MIDI-out, multitrack, shimmer/choir, Planning Center, in-app importer, disk streaming,
auto-updater, pedal curves, custom velocity curves, scenes, stage display, practice mode, Windows/Linux), the low-resource part 3 items, and
the note-latency-after-switch engine work from reviews/performance.md unless the listening pass makes it audible.

## v1.1 scope — decided by Ryan 2026-11-03; all built and merged on `claude/amazing-ptolemy-r464ae` (2026-11-03)
Done in the cloud, waiting on the Mac checks and Ryan's answers in `reviews/v11-mac-checklist.md`:
- [x] **v11-touch**: custom velocity curve (per-keyboard default, soft/hard fit, Remember/Forget per device) + pedal
      curve and sustain + drone-swell combo.
- [x] **v11-polish**: theme leftovers (voices, EQ canvas tokens, JS hooks, Ember title face) + section B fixes +
      FR-1 (first-run card at ≤ 1340 px). The switch-peak memory goal was not met (about 810 MB; see the checklist).
- [x] **v11-electron**: global hotkeys + "update available" check (not a silent updater: builds are ad-hoc signed).
- [x] **v11-metronome**: click, count-in, time signature, outputs 3–4 option, record-the-click option, MIDI clock
      out.
- [x] **v11-scenes**: up to 3 per song, glide 0.5 s, footswitch / hotkeys / bus stepping.
- [x] **v11-importer**: Settings › My Samples › Import from GarageBand / Logic (Mac app).
- [x] **ci-macos14 / ci-2**: CI fixes (drone-freeze seam level was a real bug), Linux Electron boot fixture, ui-core
      races.
- [ ] Mac verification + CI green on macos-14 + version 1.1.0 + tag (Ryan's word).
Not in v1.1: EQ simple mode, shimmer/choir, chord charts, stage display, Planning Center, daily hook, disk streaming.

## 2.0.x — sound library expansion (Ryan, 2026-11-22: after 2.0 ships, not in 2.0)

- [ ] **Optional sound packs: strings, brass, woodwinds, acoustic bass.** Built for 2.11 (D104), four packs, not published: waits for Ryan's
      ear, his yes to a repository for the files, and signing. Only CC0 sources, verified 2026-11-22 and again 2026-12-24:
      - **VSCO 2 Community Edition.** Strings, woodwinds and brass. "Creative Commons 0 (i.e. public domain)";
        github.com/sgossner/VSCO-2-CE says CC0-1.0.
      - **Karoryfer CC0 libraries** (license as listed on sfzinstruments.github.io): String Cyborgs (violin family),
        Bigcat Cello, Meatbass and D. Smolken Double Bass (double bass), and Ergo (electric upright bass).
      - **VCSL** (CC0), for anything the above miss.

      Not used:
      - University of Iowa MIS. It says "used for any projects, without restrictions" but names no license and grants
        no redistribution. Only with the authors' written OK.
      - Anything marked commercial or CC Sampling Plus, and every Karoryfer library whose license isn't confirmed.
- [ ] **Not in the default download (Ryan).** The app ships with today's 23 sets. The site's download page gets a
      checkbox per pack, so people pick which packs to download. The packs install like a My Samples pack. Building
      on the A-list "optional extra packs" line:
      - The site page is static, so either each ticked box starts its own download or the page builds one zip.
      - **The app installs a downloaded pack itself (Ryan: yes).**
        - Mac: Settings › My Samples › Add pack…, or drag the pack file onto the window.
        - iPad: the same Add pack button opens the Files picker, and a pack can also be opened from the Files app.
      - **Maybe:** a button in the app that downloads packs straight from the same pages, as a checklist inside the
        app (Ryan: "idk", undecided). It would reuse the site's pack list; decide before building.
      - **Where the packs are hosted is undecided.** The rule below keeps the samples out of the git repository.
        GitHub Release assets are not in the repository, but check with Ryan before uploading any.
- [ ] **Rule (Ryan, 2026-11-22): the pack sample files never go into the git repository.**
      - Claude may download the CC0 libraries listed above for Ryan's own use and to build the packs: into
        `sound-packs/` (git-ignored, like `user-samples/`), or onto Ryan's Mac under `~/Music/Worship Rig/Samples/`.
      - Only code, manifests and docs are committed: pack build scripts, per-pack manifest rows, `LICENSES.md`
        attribution, and the site's pack list. The sample audio is never committed, in any format.
- [ ] **Per pack:** a sampler manifest row per instrument, plus sustain loops or long samples (see D: looped
      ~3 s GM samples sounded bad). Trim and encode to a per-pack size target, level-match with `tools/calibrate.mjs`,
      run an audition pass, and have Ryan listen. Ensemble string and brass swells built from solo samples need
      layering. Judge them by ear before shipping. **M per pack, cloud + Ryan's ears**

### 2.0.x: engineering leftovers (E2 triage, 2026-12-01; reasons in native/docs/reviews/E2-triage.md)

Each needs its own check (fixture, parity or Mac measurement). Most are unreachable or inaudible; two can be heard
(e2-skeptic): the T15 drawbar rebuild (live input waits up to ~60 ms per drawbar step on this box; unmeasured on the
Mac), and W3A R5 (a `user:` sampler param set in one song carries into the next song that leaves it out; 1.x does the
same; fixed in the native core for 2.0.2, lane SMALLFIX). The third, T14 monoSwitch legato on a stolen voice, was fixed for 2.0 (lane MONO, Ryan 2026-12-02;
CONTRACT_CHANGES "MONO: mono line after a stolen voice").
- [x] **Re-strike under the pedal cuts the old note (Ryan, 2026-12-03: "after 2.0"; first sound change after the
      tag, D13).** Striking a note the sustain pedal holds fades the old voice in 30 ms (SPEC §3.2; the re-strike in
      `audio.js` and in native `perform.cpp`). Ryan hears it most when a loud note is followed by a soft one: the
      loud tail stops dead and only the soft note is left. A real piano re-strikes a string that is still ringing.
      Proposal: let the old voice release over ~250 ms [guess, tune by ear], cap same-note voices at 2–3, and keep
      30 ms for steals and PANIC. Native core and JS engine together, fixtures / goldens updated, by-ear check. **S–M**
      Done for 2.0.2 (lane RESTRIKE, CONTRACT_CHANGES "RESTRIKE (2.0.2)"): 250 ms release, cap 3, 30 ms cut; no
      golden changed. Open: Ryan's by-ear check of the 250 ms guess (audition pair JS + native).
- [ ] **Core, measure first:** CORE3 O6 (one 148 ms first `cache estimate`; in-memory path, not reproduced); T15
      drawbar change rebuilds 8 PeriodicWaves (~60 ms) on the control thread (CORE3 builder item 3).
      T15 measured on the Mac mini (2.0.2, lane SMALLFIX; `drawbarWaves` timed in the Release core, 40 drawbar steps
      a run): **~7 ms per step at 48 kHz** (median 7.0–7.2, max 7.3–8.7 ms over three quiet runs; 44.1 kHz the
      same) is under the ~10 ms bar, so it stays as is. One run beside other lanes' builds gave a median of 11.3 ms.
      At a 96 kHz device rate it is ~43 ms (max 47–73), which is over the 30 ms debounce. Revisit (cache by
      registration, or build on a worker) if anyone runs the organ at 96 kHz. CONTRACT_CHANGES "SMALLFIX".
- [ ] **Core, cache / prepare edges:** CORE2A O3 (`prepare` waits for reused samplers still loading), O4 (load after
      a future-`when` commit; raw bridge only), O5 (`ThreadPool::pending()` counts re-posted copies; nothing reads
      it); CORE1 open 2 (`setEpochSource` unset on the realtime cache: safe by reading, untested); T06 empty
      `protect` list = no protection.
- [ ] **Core, audio path (fixture each):** T14 tape realtime lead; W3B wash
      `SetFeedback` at `frameOf(t)`; T16 O4 `DroneUnit::later` cap; T05 `LofiUnit` 32-apply counter, R4 / R5;
      T11a bit-exact custom PeriodicWave; CORE3 O2 follow-up / O4 / O5. (W3A R5, the `user:` sampler key reset, is
      done: 2.0.2 lane SMALLFIX, CONTRACT_CHANGES "SMALLFIX".)
- [ ] **Shim / test hooks:** CORE2B N1 (`release` null vs undefined; no reader), N4 (`getParam` test hook off the
      control thread).
- [ ] **UI (today's Edit, cosmetic):** UIA O4 wiring strip columns, UIA O6 820×1180 sideways overflow.
- [ ] **Engine comment (after the D13 freeze):** `app/js/engine/audio.js` `setDynamicRange` JSDoc still says
      `range 1..3`; the range is 1..6 since 1.1.2 / TOUCH (D43, D44). main's 5473b04 fixed it on 1.x; MAINMERGE
      kept the engine byte-identical (mainmerge-skeptic). Comment only, no behaviour.
- [x] **Drone: a failed pad retry at a new Speed still glides the fallback synth in two cases (DRONESPEED skeptic
      round 3, P7 and R3-N1; native/docs/reviews/dronespeed-skeptic.md, lane doc "Known, not fixed").** Both need a
      pad too short at the new speed; each Speed move then dips 2–3 dB for 1–2 s. (1) Low-resource mode with the
      fallback frozen into a loop. Fix idea (the skeptic's, from reading the code, not built): let `synthHolds`
      count a non-fading `frozen_` in the key; `start()` has already cleared `sendMuted_` by then, so that path
      must set it again or the next thaw leaves the live synth without its reverb send. (2) Chord follow on the
      fallback: hold when `follow_.voices` is non-empty and the key is unchanged. Core only, a drone_speed test
      each. **S**
      Done (2.0.2, lane SMALLFIX): both, as proposed. Each Speed move now matches a run with no move (0 dB in every
      1 s window; 3.6 dB and 3.3 dB before). drone_speed "skeptic P7 (2.0.2)", "skeptic R3-N1 (2.0.2)".
- [ ] **iPad narrow windows: Split View, Slide Over and Stage Manager (lane PORTRAIT skeptic F2; U9 item 41).** 2.0
      keeps `UIRequiresFullScreen` with all four orientations, so the iPad app is always full screen. iPadOS 26
      says the key is deprecated and will be ignored. Before that happens, give the iPad window a minimum size
      (`.frame(minWidth:minHeight:)` with `.windowResizability(.contentMinSize)` is macOS-only in
      `WorshipRigApp.swift` today; whether iPadOS 26 honours it is unverified) and a narrow layout for what is
      left. Measured in Chromium at 2025f830: portrait-shaped windows under about 1110 pt tall gave the faders
      0 px of track (585 × 820, 678 × 1024, 507 × 694), and at 375 px the page scrolled both ways. Then drop the
      key. **M**
- [ ] **Tests: DOM-only toast clears (U7CFIX skeptic R1-1).** 12 clears still empty `#toasts` without the app, the
      U7c ghost-toast bug: settings run.mjs (2), shots.mjs, v6.mjs; ui-core slots.mjs, scenes.mjs, run.mjs (2);
      edit-v2 harness.mjs, integration.test.mjs, integration-widths.test.mjs; themes run.mjs. Switch them to
      `clearToastsInPage` (test/integration/lib.mjs). ui-core scenes.mjs's "Scene 1 updated" wait has the U7c shape
      (latent, not failing). **S**
- [x] **Toasts: a confirmation dropped behind stale warnings (U7CFIX skeptic Q7, Ryan's call).** Two "Perform lock is
      on" warnings (7 s) on screen, then unlock and Delete: the "Deleted …" toast (with its backup hint) is trimmed
      the moment it appears (round4-perform P8). Options: take the lock warnings down when Lock turns off, or never
      make the toast just added the trim victim. **S**
      Done (2.0.2, lane SMALLFIX): both. Lock off takes every "Perform lock is on …" toast down; the trim skips the
      toast just added. ui-v6 `U7CFIX Q7`.
- [ ] **PL8's reported-only page rows failed on CI: understand both before the CI flip (REDPL8 skeptic R1-6).** They
      are the only CI evidence on the lag governor so far, and both failed on macos-15 in run 47885093956 (708eddff)
      and again in its re-run (attempt 2): (1) `page-hidden-governor` shape 3 (60 ms page tasks for 2 s) refused 3
      of 5 acts, then 4 of 6, against "all": acts get through a loaded page on that WebKit; (2) `page-hidden-tasks`'
      remote-off control saw no wait ≥ 50 ms in 25 s (max 1.0 ms, then 4.0 ms), so on CI the row can't show that
      the hold matters. On the mini both pass (9 of 9 refused; the control's nap after 6.4 s). Emptying
      `RigSelfTestCI.ciReportedRows` (PL8 S1's flip) waits on these. **S–M**
      If `page-hidden-governor` ever fails on a Mac, read the failing act in selftest.json `pageHidden.governor.
      loadReadings`: an age over 250 ms right after an age under 100 ms is the known margin (PL8B skeptic R2-1), not a
      host-fix regression.
- [ ] **Self-test, FYI (REDPL8 skeptic R1-8; harmless):** RigSelfTest.swift's menu-bar probes compare a fractional
      `nowMs()` with the page's whole-ms `Date.now()` stamps (`t >= since`), the bug class REDPL8 fixed in
      `page-hidden-flood`. It can't misfire there (the event comes over 1 ms after `since`); use
      `RigSelfTestClock.pageStampMs()` if it is touched. **XS**
- [ ] **remote-full's failure diagnostic: gaps (REDPL8 skeptic R2-1, R2-2, R2-3, R2-5).** (1) check.sh keeps
      `webkit.log` only on a failure, so no CI run gives a baseline for MAC_CHECK's `plugins-flood` count. (2)
      fake-mac.mjs `tapPage` hooks `__remote` after `transport.start()`, so each page load's first state (`connecting`,
      `unpaired`, `blocked`) is never recorded. (3) Pages made from their own contexts in run.mjs (step 10, landscape,
      S6 pairing name, S6-1 module-fail, steps 6-7, S5 build) are not tapped. (4) The R1-7 source check in
      selftest-scripts.test.mjs fails on a harmless `: Double` annotation and passes with a decoy `pageStampMs()` line;
      match the whole `late` line or ban `timeIntervalSince1970` in the file. **S**
- [ ] **PL8: flip the four page-hidden-* rows and plugins-setflow-gate to required on CI once they pass on macos-15**
      (PL8B, skeptic R2-3; native/docs/reviews/pl8-hostfix-skeptic.md "Round 2"). On GitHub Actions
      `page-hidden-tasks`, `-governor`, `-flood`, `-reload` and `plugins-setflow-gate` are reported, not required
      (marker `ci-reported`), because they time WebKit and had only run on a Mac. Not after any green run (a failed
      reported row is only a `::warning`): once a macos-15 run of `.github/workflows/native-core.yml` passes them all
      ("PL8's reported-only page rows failed on CI" above has the two that haven't), empty
      `RigSelfTestCI.ciReportedRows` and the list in `native/apple/tests/plugins/selftest-ci.swift` /
      `test/unit/selftest/selftest-scripts.test.mjs`. `page-hold-plugins` is already required there. **S**
- [x] **MIDIFB: carry the all-ports fallback over the menu-bar bus** (skeptic R1-3;
      native/docs/reviews/midifb-skeptic.md). In the fallback (only a virtual port, e.g. an IAC bus) the Mac / Electron
      popover's status line (views/mini.js `statusLine`, from controller `menuBarState().midi`) reads "Sound OK · 4 ms ·
      IAC Driver Bus 1", while the main lamp says "Listening: IAC Driver Bus 1". Bus contract v1 carries only
      `{connected, name}` and is frozen (`shared/bus.js`). Add an optional `midi.fallback` (validated, ignored by older
      readers) and have the popover say "Listening: <port>". Contract change, CONTRACT_CHANGES entry. **S**
      Done (2.0.2, lane SMALLFIX): `midi.fallback` in bus.js and rig_bus (bus_check.cpp), sent by the controller,
      read by views/mini.js; CONTRACT_CHANGES "SMALLFIX".
- [ ] **Tooling / orchestrator:** mackit O4 (`check.sh` lock), CORE1 open 4 (`probe.null.cold`), T15 note 7 (idle
      organ rotary skip), T17-style fixtures (pedalHold with a live pedal-up, T02 #3, T05 R3).

### 2.0.x: deferred by default (Ryan, 2026-12-05: "use defaults")

- [ ] **Full-window instrument picker:** after 2.0. The v6 chooser stays a dialog.
- [ ] **Preview on the iPad remote's chooser:** after 2.0. PREVIEW (WALKTHROUGH item 2) is Mac and browser only;
      the remote's chooser applies at once, as before.
- [ ] **Sunday Keys drones (Tonic maps):** none converted for 2.0. Options for later: the "Mid" voicing of all 111
      (about 4 GB, a guess), a shortlist, or all (25–30 GB). The pad drone (D62) already plays converted pads.
- Also kept as they are: the Local Network prompt text; TAPGO's merged defaults (lock still switches, one
  library-wide setting under Perform view, the brief "cued" flash on the iPad); A2 stays preview; the plugins repo
  stays local (not on GitHub); PL8 stays held until Ryan releases it; tier 2 is reattached by hand after a reboot
  (no login item).

### 2.0.x: D64: remove the classic screens (done in 2.0.2, lane D64)

V6ONLY (D64): v6 is the only layout from 2.0. Ryan said go for 2.0.2 ("get rid of classic UI in 2.0.2"). Removed: the
classic Perform (`views/perform.js`), the classic Edit (`edit/shell.js` `mountEdit` and its slot / drone / effects /
master / bottom panels; the core stays as `edit/core.js`), the classic chart view (`views/chart/index.js`) and its
"Add chart…" dialog, Settings' `syncV6` off branch, `?ui6=0`, `__rig.setUiV6` / `setUiV6Override`, main.js's swap
code, `app/js/ui-layout.js` and `test/classic-ui.mjs`. Details: CONTRACT_CHANGES "## D64: classic screens removed
(2.0.2)".

- [x] **Suites that loaded the classic screens with `?ui6=0`**: each moved to v6 or went with the screen it covered.
      ui-core: a v6 Perform port of its core checks (scenes.mjs and slots.mjs deleted with the classic strip row and
      scene buttons; ui-v6 has its own snapshot tests in snap.tests.mjs and 16-instrument cases in cvd2, editrange
      and u5b, but no footswitch-steps-a-snapshot check: see Follow-ups); edit-v2: the song / song-header / setlist panel files stay, the classic shell, panel and
      integration files are deleted; settings: app and fixture modes drive the v6 Settings, v6.mjs counts the plain
      DOM through a stubbed module; chart: the classic half replaced by `?chart=` / `setChartView` checks on v6;
      themes, native-shell, migration-1x, patch-packs: boot the default (v6); the v6 suites' flag-off / purity checks
      are deleted or turned into `__rig.unmountViews()` / `mountViews()` cycles.
- [x] **Gaps** (behaviour checked only through the classic screens), ported where v6 has the feature: ui-core's
      every-factory-song sound check (setlist cue + GO), Prev / GO, fader drag → engine + localStorage, key grid →
      drone key, transpose, PANIC with held + pedalled voices, REC (OPFS), the first-run overlay; chart's `?chart=`
      boot; settings' Learn table (now MIDI Learn), Chord charts / Tapping a song rows (now Perform layout), the
      category list, arrows and deep links on the v6 category set. Dropped with the classic screens (no v6
      counterpart, or v6 has its own test): the classic Perform's LOCK table, banners, meters, responsive and
      contrast checks, FR-1 Start card and Chart toggle size (ui-v6 / ui-v6-ipad test the v6 ones); edit-v2's Enter
      handling and widths on the classic Edit (ui-v6-edit has the v6 Edit's changed dots and layouts); the classic
      chart import dialog's tests (the v6 Edit chart dialog shares `chartReview`, tested in chart v6.tests.mjs);
      the classic narrow Settings tab strip (the v6 Settings drills in, settings v6.mjs).
- [ ] **Follow-ups found while removing:**
  - The v6 Edit has no per-sound or drone Output picker (OUT D42): only the classic panels called `outputPick`
    (`edit/output-pick.js`, kept, no caller now). Done for 2.10 (D101): Advanced › Output, Drone › Behaviour ›
    Output; the Glue switch per pair needed it.
  - **Theme pass (the themes suite is red until it is done):** `app/styles.css` keeps about 211 rules (~285 lines) for
    classes only the classic Perform produced (a dead-selector scan), and every theme file keeps its classic-screen
    rules. The themes suite's coverage check now walks the v6 screens and finds 37–47 % of each theme file's selectors
    unmatched (limit 5 %; 0.3–1.6 % before D64) and 12–22 selectors per file naming classes that exist nowhere now
    (the classic Edit panels' `ev2-slot-*`, `ev2-fx-*`, …). Prune those rules, and port `walkStates`' classic states
    (slot-muted, key-pop, step-panel, faded) and its v6 Edit category clicks, which time out, to the v6 screens.
    Ember's title face (`Ember Title`) styled the classic `.song-name` only; the v6 song bar's name has the body
    font. The Sanctuary / Nave lancet was a classic drone-card decoration.
  - Touch targets the classic Song bank list had at 44 px are smaller on the v6 screens: the v6 Settings' buttons
    (Rescan, Song bank) are 42 px (`.v6-st .ed-btn`), the Song bank browser's search 40 px (shell patch-packs PP-3
    now checks those numbers). Decide whether the iPad wants 44.
  - themes `layers → studio`: on the v6 Perform the Studio theme draws 23 composited layers against the budget of
    Classic 14 + 8 (the suite measured the classic Perform before D64). A v6 + Studio finding, not a D64 change.
  - `views/components/headerChipRow.js` and `components/setlist.js` are reachable only through `components/index.js`
    now (the classic Perform used them).
  - `test/unit/engine-bridge/ui-core-devhost.mjs` (opt-in) now runs the smaller v6 ui-core port.
  - The classic ui-core `scenes.mjs` checked that a footswitch steps the scenes and that Edit › Song lists them; no
    v6 suite checks the footswitch → snapshot step through the UI (the controller's own unit tests do). Port it to
    ui-v6 if wanted.

### 2.0.x: remote-lane nits (NITS triage, 2026-12-02; reasons in native/docs/reviews/nits-triage.md)

The full remote stays off by default; none of these is reachable with it off.
- [ ] **D55 history:** R2-N1 (a song's own pinned versions are never let go for that song's save; ~2.4 MB libraries
      only; the budget planner needs its own review).
- [x] **Swift, cosmetic:** R2-N6 (`RigSelfTest.swift` `remoteV2Held`, `heldOK`, `heldParts` still say "held"; rename
      in the next lane that builds it). Done (lane-r2n6): now `remoteV2Live`, `liveOK`, `liveParts`; CI mac-check
      builds it.
- [ ] **Reserve, measure or review first:** N-2 (busiest-token tie between 3-socket phones; reasoned only), N-3 (up
      to 256 proofs from a /23 or larger; the /22 class), N-5 (clear a proven strike on a successful pair; changes the
      strike bound, needs a PoC), N-8 (`held` off by one slot for one turn).
- [x] **CI:** N-6 (add `sudo ip addr add 169.254.77.2/32 dev lo` to the Linux test jobs so the link-local accept
      side of `hostkit-remote-reserve2` runs). Done, lane N6: CONTRACT_CHANGES "N6: CI link-local alias".
- [ ] **CI, TSan:** no hostkit ctest runs under TSan (the `-R` list in native-core.yml matches none of the 33), yet
      `remote_server.cpp` has a poll thread plus atomics and mutexes. Measure `ctest -R hostkit` under the tsan preset
      (time on 2 CPUs, reports) before adding it (n6-skeptic K-3).
- [ ] **METER nits (meter-skeptic-2, verdict MERGE):** N1 a test with uneven tick spacing to pin the 10 ms
      `METER_SLACK_MS` (setting it to 0 passes every test today); N2 track the pulse subscription so a source that
      returns no unsubscribe isn't re-subscribed on each `subs` notice (unreachable today); N3 make `remote-v2-meters`
      also check that the page really was hidden or throttled; N5 `performance.now()` for the meter gate instead of
      `Date.now`. **S, cloud**
- [ ] **METER-NITS review nits (meter-nits-skeptic, verdict MERGE):** N-R2 add two edge-tick cases so the jitter
      test pins 16 ms, not 12–18.5; N-R3 tie `METER_SLACK_MS` to the 30 Hz tick rate (comment or assert across
      remote-host.js / bridge-engine.js / meter.h); N-R4/N-R6 wording ("until dispose", "≤ 15 Hz"); N-R5 guard the
      throw-after-subscribe double subscription (harmless today); N-R7 let `meterwatch` poll up to 1 s for
      `document.hidden`; N-R8 cosmetic. Also, pending Ryan: an optional `remote-v2-meters-isolated` check
      (hidden + throttled, not required). **S, cloud**
- [x] **OUT per-pair compressor setting** (D59, Ryan: "yes compressor option would be nice"): each extra output pair
      already has its own master chain with the glue compressor; add a per-pair setting (on/off or amount) in
      Settings › Audio › Output names. Engine is frozen on the web side; native core + UI. **M, Mac**
      Done for 2.10 (D101): Glue on or off per pair, in Settings › Sound › Output names.
- [x] **Pack validator `maxSec`** (sk-mainstage trial, 2026-12-02): the My Samples pack validator's schema list lacks
      `maxSec`, which the engine and server honour; a pack with `maxSec` is flagged. Add it, with a failing-first test.
      **S** — done in lane CONVFIX (also `undampedFrom`; and the 500-pack scan cap, now 2000 with an error line).
- [ ] **Self-test reporting (mac26fix-skeptic N2–N4):** a timed-out self-test is reported as "N required check(s)
      failed" (check.sh:810/822, native-core.yml:216) instead of the timeout; warn when a passing run uses more than
      ~75 % of the 90 s budget; round `at`/`ms`/`seconds` in selftest.json. **S**
- [ ] **Native switch to a `maxSec` sampler waits for the long decode** (CONVFIX): sampler.js starts on the
      neighbour preload's legacy-cap copy and upgrades in the background; SamplerService::build requests the long key
      only, so a prepare waits ~0.5–1 s per converted instrument (church grand: 0.42 s decode on 2 threads).
      Porting it needs voices to keep the legacy buffer across the table swap. **M, core**
- [x] **Desktop sample memory at Sunday Keys sizes** (CONVFIX; HALFMEM): church grand 369 MB f32, Juno saw pad
      186 MB; the desktop cache is 700 / 1050 MB, so a switch between two such songs passed the hard cap (refused
      samples, silent notes). Ryan chose int16 per instrument: manifest `"storage":"int16"` (CONTRACT_CHANGES
      "## HALFMEM"), written by the converter for the large ones; pads ≥ 20 MB decoded are int16 too.
- [ ] **My Samples follow-ups (convfix-skeptic N2, N3, N5, N6):** N2 `validate-pack.mjs:111/162` checks a whole pack
      against 120 MB, so a category pack (`sunday-keys-pad/`, ~11 MB per instrument) fails past ~10 instruments
      unless `--max-mb 0`: check per instrument. N3 packs-cap.test.mjs:60 doesn't check "once" for the song-pack scan.
      N5 the cap error says "more than 2000" even when the next folder isn't a pack, and the native launch scan only
      logs it (shown after Rescan). N6 each remote snapshot carries the instrument list (~355 KB at 900, ~790 KB at
      2000, of snapshotMax 4 MB): add to the S-A sizing. **S**
- [ ] **HALFMEM N8 (halfmem-skeptic round 2):** `refreshPinJobs` doesn't re-key `lowResSavedPins_`, so a `maxSec`
      change by a rescan while low-resource mode is on leaves the old key pinned after release (until the next
      "replace" preload). Apply the same old→new key map; also run the pin-budget check on the re-key's `pinAdd`. **S, core**
- [x] **Flaky: hostkit-remote-v2-review "B1 / B2.3" (CI ubuntu ee7a5720, 5 == 6):** test_remote_v2_server.cpp:930 counts
      the page's "packs" requests right after q2's rate-limited reply, with no `t.pump(100)` (line 925 has one), so q1's
      forward can still be in flight on a slow runner. Fix: pump, or wait for the count with a timeout. **XS**
      Done (LINUXCI): bounded wait for the forwards; it failed twice in a row on ubuntu.
- [ ] **TOUCH3B follow-ups (touch3b-skeptic N1..N6; N1 and N2 done for 2.10, D101):** N1 an offer pushed out of the 2-toast stack (two warnings up,
      or three keyboards released at once when Settings opens) is spent unseen: leave the keyboard waiting if its toast
      is not still up. N2 count "shown" only after ~2 s on screen. N3 add an assertion for the Edit → Perform take-down
      (`applyView`). N4/N5 the TOUCH3B tests' cleanup should restore the view it found and not cascade after a failure.
      N6 CONTRACT_CHANGES failing-first base id. **S**
- [ ] **MENU900 follow-ups (menu900-skeptic N3, N7, N8, R2-N3, R3-N1..N3; R3-N1 done for 2.10, D101):** R3-N1 a hand-made pack with a
      free-form id ("My Piano", non-ASCII) plays but can't be starred (`FAVORITE_INSTRUMENT_RE`): allow any id the
      scanners accept, or map to a safe key. R2-N3/N7 keyboard-reachable stars need the combobox/listbox rework.
      R3-N2 an open phone chooser doesn't refresh favorites; R3-N3 v6 chooser rebuild moves focus from the footer
      buttons to search; N3 v6 doesn't unfold small libraries; N8 letters on an open picker don't play. **S–M**
- [ ] **DELSOUNDS follow-ups (delsounds-skeptic N4, N6, S2 / R2-S1 remainder; N6 done for 2.10, D101):** N4 an undo after several deletes from one
      pack is a puzzle: every rewrite trashes a file named `manifest.json` (Finder renames clashes) with nothing saying
      which pack it came from. Renaming it "<pack> manifest.json" before the Trash was weighed and left: Put Back would
      then restore it under that name, beside the new list, so undo needs a rename by hand instead of one Replace.
      Better: write the removed entry and the pack slug into the sound folder (`.delsounds-entry.json`) before it goes,
      for a later Restore. Also check on Ryan's Mac whether `trashItem(at:)` records Put Back at all (MAC_CHECK item
      32). N6 unticking one alone sound in a pack that mixes alone and shared-folder sounds leaves a shared-folder
      sound ticked by itself, which the confirm step then can only refuse ("delete the whole pack instead"): untick
      its group too, or say so before Move to Trash. S2 remainder: `trash()` takes a path (NSFileManager), so a link
      swapped in for the pack folder between the last check and that call sends the swapped-in file to the Trash
      (recoverable, never overwritten; the new list is written by folder descriptor). On a volume without
      `RENAME_EXCL` or hard links (exFAT) the new list goes in with a plain rename after `fstatat` finds no
      manifest.json: a writer racing between those two calls is overwritten (round 2, R2-S1). SMB untested. **S**
- [ ] **PL2 follow-ups (pl2-skeptic N2, N5, N7, R2-N4; seams):** ~~N7 Install from folder copies and hashes up to 64 MiB
      on the main thread~~ (done in PL4: `RigPluginStore.stageAsync` / `commit`). ~~N5 spec §15 "switching the developer
      switch off disables unsigned plugins"~~ (done in PLUGINS21: without the switch an unsigned plugin is blocked). R2-N4 a `storageSet` after `remove` rebuilds the memory cache entry, so a
      reinstall of the same id would inherit it (~~fence it when PL4 adds Remove~~: done in PL4, fenced until the next
      install). N2 DNS lookups are invisible to the self-test's loopback listener, so a new kind of resolver leak would
      go unseen. The sandbox relies on private WebKit switches that fail closed when missing; re-run plugins-escape on
      every macOS/WebKit update. The scheme-gate numbers (20/s, burst 100, 2 reads, wait listed+100) and the flood
      thresholds are measured on the mini, not derived. PL3 owns the `/~f/` stream caps and abort handling (outside the
      2-read gate) and the importer paging rules. **S–M**
- [ ] **PLUGINS21 follow-ups (2.1, D65; unverified in the running app):** nobody has opened Settings › Plugins without
      the switch in the built app, installed from Available against the real Pages catalogue and a GitHub release, or
      seen a quiet-moment update apply (all covered by unit / fake-host tests only). The first real catalogue must be
      signed with rig-2026-a and checked by the app before the 2.1 tag. Choices to confirm with Ryan: a catalogue
      install lands disabled and the sheet follows (not the sheet before the download); "quiet" = no input for 2 min,
      no drone, not recording; the catalogue is read only when update checks are on, also when Settings opens; one
      bad entry refuses the whole catalogue; Logs stays visible without the switch. A pending quiet update is dropped
      at quit and fetched again next launch. **S, local**
- [ ] **PL5 host follow-ups (found by plugin #1, worship-rig-conversion 553c78b plugin/NOTES.md; unverified causes):**
      (1) `Blob.stream()`/`arrayBuffer()`/`Response(blob)` reject with NotReadableError in plugin pages (measured; cause
      guessed: the content rule list blocks WebKit's `blob:` loads). Ruling: keep the fail-closed rule list and document
      it in spec §2. (2) out.write's 8 MiB/s byte limit (`bigBytesRate`) is in neither api.md §12 nor the welcome's
      limits, the SDK doesn't pace bytes, and the refusal says "over 100 messages a second". (3) A refused commit's
      message is `out.commit: exists: …` but api.md says it "starts `exists`". (4) The commit allowlist has no
      `storage`, so half-memory is a no-op for imported instruments. (5) `convert` takes no quality options (AAC at the
      encoder default, ~-60 dB from the CLI). (6) Staged files can't be read back. (7) 2000 files per run means about 10
      plugin restarts and rescans for the full Sunday Keys library. (8) A commit never replaces an item, and importers
      can't see My Samples ids before committing. **S–M**
- [ ] **PL4 follow-ups (pl4-skeptic R2-N1, nit; unverified):** R2-N1 the launch init-disable of a plugin enabled
      without an approval (PL2-era state) is only an NSLog line: return the disabled ids from `pluginList` and show one
      line in the category (like safe start) or a launch toast. Nit: after View › Reload Window the host keeps pushing
      `pluginChanged` every 0.3 s while a plugin logs until the new page shows and hides the Plugins category once; reset
      the watch on page load. S1 limit: a brand-new runner (relaunch, Remove + reinstall) starts with the stored secret
      only, so an old token the plugin kept in its storage is not masked. Unverified: nobody has opened Settings ›
      Plugins in the running app or clicked the native folder panel (MAC_CHECK "Plugins (developer switch)"). Spec
      questions 1-10 for PL1 are in native/docs/lanes/PL4-LANE.md. **S**
- [ ] **PL3 follow-ups (pl3-skeptic R2-1..R2-4, security-midway N1/N7, N9; unverified):** R2-1 `ulimit -f` rounds up
      to 1024-byte blocks, so a convert output can pass its cap by up to 1023 bytes before the refusal. R2-2 a
      conversion's reservation is released before its output is counted (a brief quota gap; still refused or aborted).
      R2-3 an importer start can block the main thread up to 2 s per pick on a hung volume and strands a thread per
      hung open; a skipped pick shifts later handles (PL1: `index` on each handle). R2-4 a child whose start time can't
      be read is recorded as (0, 0) and never matched at launch cleanup. N9 the AudioToolbox probe takes ~5 s on a
      200 MB file of tiny MP3 frames (off main; cap its time). Leftover cleanup runs only while the developer switch is
      on. Settings › Plugins has no picker or scan/import UI for importers yet (PL4's Run button is the seam). Not
      verified: NSOpenPanel click, a network or second volume, a real crash, the 1 h import timeout at full length,
      afconvert hitting RLIMIT_FSIZE inside the app. Spec questions for PL1: native/docs/lanes/PL3-LANE.md. **S–M**
- [ ] **Snapshot size, S-A:** `snapshotMax` (4 MB UTF-8) against library caps in UTF-16 characters: a library with
      more than ~1.3 M CJK characters (charts and chart history together) can't be mirrored, and the phones then
      never load, silently. Unlikely (~270–400 all-Chinese charts with a full history budget), not impossible.

## 2.x — the big update after 2.0 (Ryan, 2026-11-22; nothing here gates 2.0)

- [ ] **WorshipTools chart import.** Import a song's chart from WorshipTools. Pull out its tempo and its key, and its
      sound or arrangement cues where the chart has them. Use them to add the song to a setlist with that tempo and
      key, and suggest slot sounds. Open questions:
      - What WorshipTools actually exports (ChordPro, PDF or an API) has not been checked yet. Find out first.
      - Which "sounds" a chart carries. Probably only the key, tempo and time signature, plus any section or
        instrument notes.

      Related: the A-list items "Chord / lyric / chart display on Perform" (ChordPro import) and "Planning Center
      Services import" share the parsing and the add-to-setlist path. **M–L, cloud**
- [x] **Smoother setlist UI and song switching.** (2.7 D91; 2.11 D102, CONTRACT_CHANGES "SETS") Make moving between songs in a set quicker and less error-prone on
      stage. Details still to be decided with Ryan. Builds on 2.0's background sample loading (CORE2A: the old song
      plays until the new one is loaded; the newest switch wins), and could preload the next song in the set.
      **M, cloud + Ryan hands-on**
- [ ] **2.1: SetFlow follower (D39).** Rig joins a SetFlow host (github.com/andteklin/setflow, the MD's live arrangement
      tool) as a read-only LAN client, like a musician's phone, and follows it: the song loaded (linked once, or by
      title) and its performance key (transpose; the drone follows per D26.1a), the section type (verse / chorus /
      bridge → a snapshot per type), vamp (hold, or an optional pad swell), end (a song-end fade, not PANIC) and the
      setlist's next song. Talks to SetFlow's WebSocket only; no SetFlow code is copied (the repo has no licence).
      Tolerates unknown fields and keeps playing if SetFlow drops. Native app: local-network permission. Later, on its
      own: SetFlow ChordPro → the 2.0 chord chart (shares the WorshipTools/ChordPro parsing above). **M, cloud**
      Also (Ryan, 2026-11-28):
      - **Rig as the controller.** Rig's pedal / pads / buttons send NEXT, PREVIOUS, REPEAT, VAMP, JUMP <section>, END
        to SetFlow (`POST /api/session/commands` or the WebSocket `command` message), for when the keys player is the
        MD. Two modes: SetFlow's approved-clicker path (NEXT/PREVIOUS only, the MD's Control View stays conductor), or
        full conductor (`POST /api/session/control`). SetFlow has no auth, so full control is opt-in and visible.
      - **Import a SetFlow setlist.** `GET /api/setlists/:id` → each item's song, arrangement and performance key;
        `GET /api/songs/:id` for title/artist/key/tempo; `/api/arrangements/:id/chordpro` for the arranged chart.
        Rig makes (or links) a song per item and a setlist in that order, with key and tempo, and the chart once the
        chord-chart import exists. Imported charts are licensed content: local only, never in git or uploads.
- [ ] **Multiple audio outputs (Sunday Keys gap, Ryan 2026-11-28).** Route each slot / the drone / the click to its
      own output pair on a multi-output interface (pads to their own desk channel). Native core + Windows host; the
      Chrome version keeps one device. **M, cloud + Ryan hands-on**
- [x] **Arpeggiator and Easy Chord (Sunday Keys gap).** Built for 2.6 (D76, CONTRACT_CHANGES "ARP"). MIDI effects per slot: an arpeggiator synced to the song tempo
      / click, and Easy Chord (one key plays a chord in the song's key). Engine-side, so after the 2.0 tag (D13).
      **M, cloud**
- [ ] **A piano arpeggio that sounds played.** 2.6 has the order Piano (D76): better than a run through the chord, still
      stiff to Ryan in all four versions, so it is a choice and never the default. Rules and chance written by guess won't
      get there. What a real cure needs:
      - **Real playing to learn from.** Best: Ryan's own MIDI of a few slow songs (chords, both hands, pedal), with his OK
        and kept out of git; it is his style and needs no licence. Else a licensed performance set. Checked 2026-12-22 from
        papers and a catalogue only, nothing downloaded; read each set's own licence file before any use. CC BY 4.0: ATEPP
        and GiantMIDI-Piano (classical, transcribed from recordings, so touch and pedal are estimates), a small Zenodo set
        on pedalling played on a Disklavier. Non-commercial, so not usable as our licence rule stands: MAESTRO (CC
        BY-NC-SA). POP909 is the nearest in style, but its MIT licence is said to cover the code only. No permissive set of
        ballad or worship accompaniment was found.
      - **Measured, not invented:** timing against the beat, touch per voice (bass, inner, top), note lengths and when the
        pedal changes, which figure follows which; then figures cut from real bars and fitted to the chord, checked against
        playing that was held back.
      - **A more alive piano: built for 2.9 (D99)** as an optional pack (a Steinway D, CC BY 4.0) with the core's half: even levels, another
        take for a repeated note, key-up sounds, half pedal. Open: Ryan's ear; whether the bundled grand gets even levels too (free, but
        it changes old songs); the page in Settings that offers packs (proposal in D99); where the pack is hosted.
      **M to L; starts with a recording from Ryan.**
- [ ] **Plugin hosting (Sunday Keys gap).** Audio Unit instruments on the Mac: built for 2.7 as a beta, off (D90). To leave the beta: a
      few evenings with real plugins (a sampler with a big library, a synth, a piano), Intel-only ones, windows that resize. Left out so
      far: settings over 64 K characters (big samplers), more than one output, the plugin's own latency made up for, a process per
      plugin (macOS gives AUv2 one between them), AUv3 on the iPad, VST3 on Windows (behind the same `rig_ext.h`).
- [ ] **Ideas from Sunday Keys (Ryan, 2026-12-02: "put them in 2.x as backlog ideas").** These come from a read-only
      look at Sunday Keys 2.6.0 on the Mac mini. They are ideas and design only: no Sunday Sounds audio, presets or
      assets are copied or committed (their terms forbid making libraries or instruments from their products). Before
      building any of them, check what 2.0 already has (drone D26, Easy Transpose, MIDI Learn, A-list "Song scenes").
      Sizes are guesses.
      - **Tonic-style key drone.** Build it from one long looped drone per sound (Sunday Keys uses 55–69 s, recorded in
        one key) on 12 key pads, pitch-shifted at most ±6 semitones. Add Brightness and Shimmer knobs, 12–24 s
        attack/release, velocity choosing the timbre, and a **Patch Lock** that saves the drone settings into each song.
        Compare with our drone (D26). **M, cloud**
      - [x] **Up to 5 snapshots per song with timed transitions** (bars or seconds): SNAPTIME, D98 (2.9). Left out: a
        way back to "As saved" over time, tone / EQ in a snapshot.
      - **Layer ranges drawn on the keyboard.** Show each slot's key range as a coloured bar over an on-screen keyboard,
        and set a range by playing its lowest and highest notes. **S–M, cloud**
      - **Per-slot chain:** a MIDI-effect slot (arpeggiator / Easy Chord / octave, see the row above), 3 audio-effect
        slots, and one **Live Control** knob per slot mapped to a chosen parameter. **M, cloud**
      - **Play In / Hear In:** separate transposes per song, one for the key you play in and one for the key the band
        hears. Check against Easy Transpose first. **S, cloud**
      - **MIDI learn on nearly every control, plus a MIDI monitor view** for checking hardware on stage. **S–M, cloud +
        Ryan hands-on**
      - **Output buses by instrument type** (pads, keys, bass…), for the multiple-outputs row above. **folds into that
        row**
      - **Effects gap checklist** from their list: shimmer reverbs and several halls, rotary speaker, cabinet and mic
        modelling. Compare with our fx presets, and the v1 cut of true shimmer / choir. **M, cloud**
- [ ] More 2.x items: Ryan is still thinking. Add them here as they come.

## A. Features Ryan asked for or floated, not yet built — ALL v1.1+ (Ryan 2026-09-30: "don't make the app too complex"; nothing in A gates v1)
- Menu-bar mode v1.1: global hotkeys (`globalShortcut`) for next/prev mode, panic, master ±; Touch Bar strip; multiple
  menu-bar sets; a Windows/Linux tray (Electron supports it; untested). **M, local+cloud**
- Low-resource part 3 (Ryan 2026-09-29, explicitly NOT now): a cheaper reverb for low-resource (short IR / algorithmic)
  and `latencyHint: 'playback'` while hidden — both are audible trade-offs; revisit after part 2 (drone freeze +
  AudioContext sleep) is measured on the Mac. **M, cloud**
- Menu-bar "low-resource" further: unload the reverb convolvers entirely when idle for > 5 min; sleep the AudioContext
  when no MIDI for 30 min and resume on the first message (needs a click-free wake path). **M, cloud**
- ~~Visual identity: every warmth direction ships as a Settings theme~~ **Done (cloud, 2026-09-30, CONTRACT_CHANGES
  `## themes-setup` … `## themes-final`):** 8 themes in Settings › Appearance (Classic, Sanctuary + Sanctuary Day,
  Daylight Stage + Day, Studio, Ember, Nave), **Sanctuary is the default**, the popover follows the theme, runtime
  switches render like a fresh boot (T1/T2 font fix), themes suite green for all 8. Still to verify on the Mac with the
  next drop (v1 gate above). What the theme agents deferred, because it is JS / copy / markup, not theme CSS:
  - **Daily hook**: the "Before the service" / "Light the room" / Today card / session sheet + line check / "last
    time" record start screen. Needs its own first-launch-of-the-day trigger (Electron autoplays, so `#overlay-start`
    never shows; OPTIONS §3 point 3) and a `worship-rig.lastSession` record. **M, cloud**
  - **Copy changes**: each direction's voice strings (Sanctuary §6.3, Ember §5, Studio §4, Daylight #6, Nave §5; e.g.
    "Preparing n of N", "That's the set. Thank you for serving.") and the tests that assert today's strings; "Extra ·
    add a sound" on the empty-slot well; FX captions "SPACE"/"ECHO" are upper case in the markup
    (`headerChipRow.js` `.toUpperCase()` → CSS uppercase in styles.css, themes-critic E2/S2). **S, cloud**
  - **EQ canvas theming**: `eq-keyboard.js` paints the plot, grid and key strip in fixed Classic slate/orange in every
    theme; read tokens instead (plus the `eq-keyboard.css` slate literals in unreached states). **S–M, cloud**
  - Smaller JS hooks: `slot.js` response-curve reference diagonal is hard-coded `rgba(255,255,255,.18)` (invisible on
    the Day themes' paper, themes-critic T3); Sanctuary's lancet lit on audibility, not `drone.mode`; Studio's
    one-shot lamp flash via a `.lit-now` class; pressed keys in the colour of the part that sounded; chord auto-fit;
    Daylight's Day · Stage · Auto switch and Lock forcing Stage. **S each, cloud**
  - Ember's `.song-name` line box is 50/48 (Young Serif metrics; no ink outside, themes-critic E1 title half): an
    `'Ember Title'` face with metric overrides, as done for the chord in themes-final. **S, cloud**
- Edit alternatives kept from the redesign: H-sheet "song-sheet" Edit (one sentence per sound) as an optional simple
  mode; B-v2 switch-bar variant. **L, cloud**
- EQ: octave-bar "simple mode" over the same bands (design/eq/octaves prototype); per-band type change stored as an
  enum in the UI (already in the engine); EQ presets per instrument family; copy EQ between slots/songs; a master EQ
  editor on the same piano axis. **M, cloud**
- Metronome / click track (tempo per song already exists) with a count-in and a MIDI-clock out option. **M, cloud**
- Chord / lyric / chart display on Perform (import ChordPro or plain text per song; auto-scroll; the chord readout
  already exists). **L, cloud**
- ~~MIDI-out to hardware synths (send the transposed notes and program changes per song). **M, cloud+local test**~~ Built for 2.11 (D103); open: a real
  synth (MAC_CHECK "MIDIOUT"), whether the fader goes along (CC 7).
- Multitrack recording (per-slot stems + drone as separate WAVs; the recorder currently captures the master). **M, cloud**
- (Shimmer done in 2.6, D77: Edit > Effects > Room.) True shimmer reverb (pitch-shifted feedback path) and a real choir pad (formant + ensemble) — cut from v1 for sound
  quality reasons; needs listening iteration. **M, cloud + Ryan's ears**
- Planning Center Services import: pull the Sunday set (song names + keys) into a setlist. **M, cloud; needs API key**
- In-app GarageBand/Logic importer UI (today it's a CLI): pick instruments from a list, progress bar, run in a worker,
  then Rescan. **M, local (macOS paths) + cloud UI**
- Sample disk-streaming (play from disk with a small preload instead of decoding whole instruments) — would drop RAM from
  ~400–700 MB to tens of MB; large engine change. **L, cloud**
- Distribution page (Ryan 2026-09-30): a GitHub Pages site for the repo with a download of the built app (.dmg / .zip via
  GitHub Releases, built by CI on tag), a short "what it is" + screenshots (themes), install notes (Gatekeeper: ad-hoc
  signed, right-click › Open), and a changelog. Needs: `npm run build:mac` producing a .dmg (electron-builder `dmg`
  target; ~190 MB zip today), a release workflow on macos-14, and a decision on code-signing/notarization (Apple
  Developer ID costs money; without it users see the unidentified-developer warning). **M, local (CI/build) + cloud (page)**
  - Ryan 2026-09-30: the download must come with preset sounds and settings, i.e. a first launch that already plays:
    the 23 bundled CC-licensed sample sets + the 16 synths/organ (already in the app), the factory songs and setlists
    (`presets.js`), the FX presets, sensible default settings (Sanctuary theme, latency "Lowest", low-resource off,
    menu-bar set = first 3 songs), and a "Starter" backup JSON on the download page for anyone whose library got wiped.
    Optional extras on the page as separate downloads: additional CC0/CC-BY sample packs as pad packs (drop into
    My Pads), and per-genre setlists (worship / lofi / ambient). Never Apple-derived content. **S, cloud (presets +
    page) + local (release assets)**
- Older Macs / Intel (Ryan 2026-09-30): ship a universal or x64 build (electron-builder `arch: [arm64, x64]` or
  `universal`); nothing in the app is arm-specific, so this is mostly build config + size (universal ≈ 2× Electron, would
  break the 500 MB rule → ship two separate downloads instead). Oldest macOS is bound by Electron 44's floor. **S–M, local**
- Windows / Linux (Ryan 2026-09-30: only if it needs no overhaul): the renderer is portable Web Audio/Web MIDI; the
  Electron main uses macOS-only bits (tray template image, dock hide, app.hide, login item API, `open -a`, AppleScript
  in tests) that need per-platform branches, and the My Samples paths / GarageBand importer are macOS-only. Estimate:
  a Windows build is a **M** (platform branches + a Windows tray icon + NSIS target + testing on a Windows machine we
  don't have); Linux similar. Not an overhaul, but blocked on having a test machine — park until then.
- ~~Auto-update / one-click update script (`git pull && npm run build:mac` behind a `.command`, or GitHub Releases +
  electron-updater; `app-update.yml` is already emitted but inert). **S (script) / M (updater), local**~~ Done for the 2.x Mac app in 2.0.2:
  Settings › About › Update and restart (CONTRACT_CHANGES "AUTOUPDATE (2.0.2)"). 1.x Electron stays download-only.
- Set the app icon/branding properly (current icon is a placeholder monogram). **S, cloud/design**
- Custom key sensitivity (velocity) curve tuning (Ryan 2026-11-02). Today each slot picks one of four fixed curves
  (soft / normal / hard / fixed: `slots.<i>.velocityCurve`, applied by `curveVelocity` in engine/audio.js). Add a
  tunable curve: drag points or a shape + min/max output, a per-keyboard default (keyed by MIDI device name, so the
  Keystation and a second board can differ) that slots inherit unless overridden, and a "play soft, then hard"
  calibration that fits the curve to the player's touch. Needs a new PARAMS row or a store field, not just an enum
  value. **M, cloud**
- **iPad / iPhone app (Ryan 2026-11-04): "so I don't need to always use my computer".** Play the rig from an iPad
  (or iPhone) with a USB/Bluetooth MIDI keyboard, no Mac on stage. Not scheduled. Notes for whoever picks it up:
  - The app is plain ES modules on Web Audio, so most of it can run in a WebView. But **iOS Safari has no Web MIDI**,
    so it needs a native shell (e.g. Capacitor or a small Swift app around WKWebView) that bridges CoreMIDI to the
    page, or a native rewrite. USB-C/Lightning class-compliant keyboards and Bluetooth MIDI both work through
    CoreMIDI.
  - Memory: iOS kills apps well below the Mac's budget (roughly 1.5–3 GB on recent iPads, less on iPhones). Today's
    700 MB decoded cap + reverbs needs an iOS profile (smaller cap, fewer neighbours, shorter IRs) or the disk
    streaming item above.
  - Audio: an AVAudioSession "playback" category so it keeps sounding with the screen locked or the ringer switch on;
    latency on iOS is usually good (5–10 ms buffers).
  - Replace the Electron-only parts: menu bar/tray, global hotkeys, GarageBand importer, the local server (serve the
    app from the bundle), recordings via the Files app. Library sync with the Mac via export/import (iCloud Drive)
    to start.
  - Distribution: TestFlight / App Store needs an Apple Developer account ($99/yr). Licensing: 2.0 is PolyForm
    Noncommercial 1.0.0 (D38), not GPL, so the FSF's GPL / App Store conflict no longer applies; Ryan, as the only
    copyright holder, can still grant Apple's terms if needed (D37: no App Store for now). Musyng Kite stays CC BY-SA
    (attribution in-app).
  - Rough size: L (shell + MIDI bridge + iOS memory profile + touch-sized Perform layout), plus testing on real
    devices. **L, cloud (web/shell) + local (Xcode, devices)**
  - **Platform decision lives here** (cloud, 2026-11-04): stay on Electron for the Mac in 1.x. Tauri / a WKWebView
    shell would cut the app to about 15–30 MB but loses Web MIDI and setSinkId (outputs 3–4) and changes Web Audio
    behaviour, so the Chromium-based suites no longer prove it. When the iPad app starts, choose between a WebKit
    shell + CoreMIDI bridge (one codebase) and a native Swift engine (AVAudioEngine/CoreMIDI) shared by iPad and a
    future native Mac app (rewrite, but best latency and memory).
- Expression pedal curve (linear/log) and a "hold pedal = sustain + drone swell" combo mode. **S, cloud**
- Song "scenes" (Sunday Keys "patch snapshots"): 2–3 saved wheel/level states per song, stepped by footswitch. **M, cloud**
- Second-window mode as a real feature (a read-only "stage display" window for the MD/vocalist with song, key, next). **M**
- Practice/warm-up mode: a loop of pads in a chosen key with a metronome and a timer; part of the "daily" idea. **M**

## B. Known quality items deferred (from reviews/audition/local findings)
- Classic base look (themes critics C1 / T4, in every theme, not theme regressions): Quick's "ON" pill 4.14:1 under
  the `.qs` box-shadow (styles.css); mini `.m-num` badges 3.49:1 under Classic (mini.css `--m-faint` fallback
  ≥ `#9a9185`); frozen drone faders under Lock lack `aria-disabled`; Quick › This Song overflows its sheet body
  by 27/5 px and clips the "Sustain pedal" caption. **S, cloud**
- From the hardware pass (2026-09-29, Ryan at the Keystation): **L-23** hold-to-unlock hint clipped at the window bottom
  (cosmetic, cloud, perform.js/styles.css); pedal-polarity wording — say "plug in with the pedal UP" or sample both
  states at connect; Bluetooth output measured 176 ms vs 20 ms on the dock — show a one-line latency warning when the
  output device's latency > 60 ms (Settings/Quick "This Mac"); MIDI Learn untested on hardware (no spare CC control on
  the 49es — retest with the second keyboard). **S, cloud**
- Piano samples at full length (Ryan 2026-09-30 follow-up): the bundled Salamander/VSCO files were trimmed to 20 s by
  the download scripts, so even with the new per-set cap a pedal-held low note ends at 20 s (originals ring 25–30 s).
  Re-fetch the low two octaves untrimmed (~+40–60 MB decoded, ~+15 MB on disk) if Ryan still hears it end early. **S, cloud**
- Memory: after the long-cap swap, the short neighbour copies stay cached unpinned (+160 MB until evicted) and the peak
  during a song switch rose 754 → ~810 MB; the pinned budget and soft cap hold, but a leaner swap (evict the short copy
  as soon as the long one is in) would keep the peak where it was. **S, cloud**
- Salamander piano has anti-correlated L/R on ~27 notes (spaced-pair recording, esp. C5); mitigated with
  `maxMonoLossDb`, but a per-note mid/side correction or a mono-safe sample set would be cleaner. **M, cloud**
- ~~Four GarageBand packs trip the DC-offset check~~ DONE 2026-09-28 (local 334334c: 10 Hz high-pass wrapper in
  `import-garageband.mjs`; DC now ≤ 2.8e-5). Follow-up: move the high-pass into `tools/exs/convert.mjs` `ffmpegArgs` as
  a `highpassHz` option instead of the wrapper. **S, local**
- Calibration by ear: `gainTrim`s are machine-calibrated; Ryan's listening notes should drive a manual pass, and the
  drone level target (−24 dBFS) is a guess. **S, cloud after LISTENING**
- Kalimba +23.6 dB trim: attacks may clip the limiter in the top register; consider a per-instrument ceiling. **S**
- ux-round2 leftovers not yet done: idle chord readout style decision (blank vs dimmed last chord), muted-strip
  pedal light, "EXPERIMENTAL" tag hidden at short heights in Perform (surface it in Edit only), Effects "goes in" rows
  mini-curve. **S, cloud**
- round3/round4 SUSPECTED items left in reviews/round3-*.md and round4-*.md (un-confirmed on Linux; may reproduce on
  Mac): re-check after the hardware pass. **S–M**
- MIDI "first input" heuristics: vendor list is hand-made; add a "remember per device name" UI in Settings with a
  "forget" button. **S, cloud**
- Chrome fallback: recording via File System Access writes a `.crswap` until close — document in-app, not only README. **S**
- Electron on macOS logged `Platform dependent initialization failed` for MIDI when launched from an agent shell;
  fine from Finder/Terminal — confirm during the hardware pass and, if it can recur, add a "MIDI needs a relaunch"
  hint. **S, local**
- Test flakiness under load: tap-tempo tolerance and identity-diff limits were widened; a proper fix is a
  fake-timer path for the tap tempo test and a seeded determinism mode that pins Chromium's input summation order (not
  possible) — accept tolerances. **–**
- `styles-edit.css` remaining `.ed-*` rules serve only Settings; move them into a settings stylesheet. **S, cloud**

## Size budget (Ryan, 2026-09-28): the packaged app must stay under 500 MB on disk; ~400 MB is fine.
- Today: 365 MB app / 193 MB zip (Electron ≈ 285 MB, our asar ≈ 81 MB of which samples 79 MB).
- Headroom ≈ 135 MB. Anything that adds bundled samples or media must be weighed against it; user-samples never count
  (they live outside the app). build-lint should fail the build above 480 MB (guard to add, local). **S, local**

## C. Process / tooling
- Replace the tarball drop with git: once the cloud can push (GitHub connector attached to the session), deliver as
  commits on a `cloud` branch and let `tools/sync-from-cloud.sh` become `git merge cloud`. **S, both**
- A shared status page (STATUS.md rendered) and a changelog generated from CONTRACT_CHANGES.md. **S, cloud**
- Move `reviews/*` and `design/*` PNGs out of the main tree (or git-lfs) before the repo grows further. **S, local**
- CI: GitHub Actions running `npm test -- --fast` on macOS runners (the suites already skip Linux-only checks). **S, local**

## D. Decided against (with the reason, so it isn't re-proposed blindly)
- Sampled GM pads/strings/organ with loop points: GM files are ~3 s with baked-in release; looping sounds bad. Synth
  and additive organ cover these.
- Storing EQ frequencies as MIDI-note floats: doesn't round-trip common Hz values (40 → 39.99…). Stored in Hz.
- A-rate automation on EQ params: 5× the CPU of k-rate for no audible gain at these rates.
- Always-wired 8-band EQ per slot: 1.5× the CPU; engaged-only chain with crossfade instead.
- Cutting held notes on song switch to free memory faster: violates the gapless rule; soft cap instead (L-10).
- Bundling GarageBand/Logic conversions: Apple-licensed personal content; local-only forever.

## 2.y: Record ideas (Ryan, 2026-11-26)
- Capture something you played at the desk. This comes after the instrument controls are simplified (D14).
  Keep this thread open.
