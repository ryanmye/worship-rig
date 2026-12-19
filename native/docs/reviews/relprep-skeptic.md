# relprep-skeptic: review of lane RELPREP (2.0 release prep)

Lane `lane-relprep`, base `origin/v2-native` edbead5c (unchanged at the end of the review, so no rebase), builder tip
484247bd. Light review: docs, site, workflow and tests; no native build. Ryan's answers to R1–R5 arrived during the
review (relayed by the orchestrator) and are folded in as DECISIONS **D57**.

**Verdict: MERGE.** The fixes below are committed on the lane. No blocker is left for this lane. One release-process
gap (F6, the main merge) is fixed in the checklist, and it needs a lane of its own before the release.

## F1. release-native.yml (latest on -rc / -beta refused)

- **The guard holds.** Both checks use `GITHUB_REF_NAME`, which the runner sets and no dispatch input can change, and
  the same anchored regex `^v[0-9]+\.[0-9]+\.[0-9]+$`. I ran the workflow's own `if … fi` chain in bash for these
  tags:
  - Refused with `latest` (exit 1) and a pre-release without it: `v2.0.0-RC1`, `v2.0.0+build`, `2.0.0`, `V2.0.0`,
    `v2.0.0.1`, a trailing space, a trailing newline. (Git refuses most of these names anyway, and a non-`v2.` ref
    never reaches the release job.)
  - `v2.0.00` and `v02.0.0` pass the regex as plain tags, but the mac job's Version step stops them: `2.0.00` is not
    `MARKETING_VERSION`.
  - `LATEST` other than exactly `true` (`True`, empty) gives "full, not latest", or a pre-release on an rc. Both fail
    safe. A string `publish` fails `inputs.publish == true` in the release job's `if:`, so nothing publishes.
- **Branches behave as documented:** latest + plain → `--prerelease=false --latest`; plain, unticked →
  `--prerelease=false --latest=false`; anything else → `--prerelease`.
- **The test really runs the workflow's bash.** I ran 10 mutations of the workflow, and each one failed the test
  (1–2 failures):
  - the refusal switched off, turned into `exit 0`, or unanchored;
  - each of the three kind branches changed;
  - the mac guard switched off, unanchored, or its `if:` changed.
  `actionlint` passes on every workflow.
- **A plain push never publishes.** The `release` job needs `workflow_dispatch && publish == true && refs/tags/v2.`.
  A push to `v2-native` that touches `release-native.yml` (this lane's push will) runs only the `mac` job: a dry run
  of about 75 minutes on macOS, with the guard skipped because `inputs` is empty.
- **Residual (noted, no fix):** GitHub reads the workflow from the tagged commit. A `v2.*` tag on a commit from before
  RELPREP would run the old workflow, which has no guard. MAC_CHECK step 8 item 2 already says to tag a commit that
  has the current workflows.

## F2. Site download links

- **Where the site is served from:** `pages.yml` deploys `docs/site/` only on a push to `main` that touches it
  (all 5 recent Pages runs: `main`, push). Nothing on `v2-native` is live. So the builder's `v2.0.0` links would only
  have gone live at the release merge. Even then they would have 404ed from the `main` push until the publish run:
  release-native has to be on `main` before it can be dispatched, so that gap is two Mac builds, up to 75 minutes
  each, or longer if that first real publish fails.
- **D57 R5 settles it.** 2.0.0 is ticked "latest", so both buttons are back on
  `releases/latest/download/Worship-Rig-arm64.dmg`. They never 404. Until the publish they serve 1.1.2's arm64 file,
  which runs on every Mac that 2.0 does. They need no edit for each 2.x release. The HTML comment, the checklist,
  MAC_CHECK steps 7–8 and item 25, and the notes' Editor's note 3 now say this.
- **The asset name matches:** release-native uploads `assets/Worship-Rig-arm64.dmg`, and the current latest release,
  v1.1.2, has `Worship-Rig-arm64.dmg`, `-x64.dmg` and both zips. The Intel / older-macOS links go to `tag/v1.1.2`,
  which exists. "All downloads" goes to `/releases`.
- **Link check** (script, not committed): `index.html` has 91 refs and `privacy.html` 17. Every local asset exists,
  every `#anchor` resolves, and every `blob/main/…` path exists on `main` or `v2-native`. The 1.1.1 / 1.1.2 notes
  exist only on `main`, which is fine after the merge. Tags balance in both pages.

## F3. Release notes accuracy (15 claims sampled)

Checked against code, CONTRACT_CHANGES and DECISIONS:

- **Correct:**
  - the touch-model list (12 models, the same as `keyboard-models.js`);
  - the D50 pedal rule and its amendment (`controller.js` `pedalHeard`, `perform.cpp`);
  - the global shortcuts and that they are off by default (`hotkeys.js`);
  - the update check, on by default (`settings-mac.js`);
  - full access: 12 h idle / 24 h maximum (`remote_v2.h`), and Phones can approve on by default;
  - chart history keeps 20 versions (`CHART_HISTORY_MAX`);
  - the voices / buffer / voice-limit choices, and Auto is 128 on the Mac and 64 on the iPad;
  - outputs up to Out 15–16;
  - Dynamics up to 60 dB, widening downwards only past 30 dB (`touch-curve.js`);
  - Calibrate: 5 steps × 6 notes, 12 curve points;
  - the importer: AAC m4a, no ffmpeg (`RigAudioConvert.swift`), and Stop;
  - EXSID;
  - iOS 17.5 for the full remote;
  - the 2 MB / 2.5 MB library limits;
  - the Rig menu items (`RigMenus`);
  - the Settings paths (Mac › Menu bar / Updates / Remote).
- **Fixed:**
  - "Phones can approve" → **Phones can approve requests**, and "First" → **First keyboard (automatic)**, as the app
    labels them.
  - "64 frames played with no dropouts" was a timing probe (MAC_CHECK Mac check #3), not someone playing. It now
    says "in a timing test".
  - Patch packs and My Samples in the Mac / iPad app had no "not yet tried" mark, although MAC_CHECK items 29 and 18
    are open. Marks added, and Editor's note 1 lists 18 and 29.
- **README (fixed):** its intro still said the 2.0 app lacks My Samples, packs, the importer, My Pads, menu-bar mode,
  shortcuts, the update check, clock out, Open at login and keep-awake, which contradicts the notes and the site.
  Five later lines said the same. They now say what 2.0 does and point at the release notes. Other README sections
  still describe the 1.x app here and there; I didn't audit the whole README.

## F4. MAC_CHECK renumber

- Every live reference is right. "Item 16" in item 19, step 5 and the N0 CONTRACT_CHANGES section means N0's item,
  which is still 16. Item 15's Song bank line and item 18's bank-song line say 29. The historical reviews
  (n0/n1/n2-skeptic) describe the state at their time.
- Nothing in `tools/mac/check.sh`, the tests, the site or the notes refers to a step-4 item number.
- The order 16, 29, 18, 17, 19… reads a little oddly, but 17 / 18 were already out of order, and renumbering would
  break the history.
- Ryan's one ticked box (step 7, engine version) is untouched.

## F5. Licences

- "Up to and including v1.1.2" is consistent across LICENSE-1.x.md, LICENSES.md, CONTRIBUTING, the README, the site
  ("The 1.x releases (up to 1.1.2)") and the notes. The `v1.1.2` tag's `LICENSE` is the GPL v3, so the new link in
  LICENSE-1.x.md is right. DECISIONS D38's "up to 1.1.1" is historical.
- **NOTICE.webaudio "read from main, not 157":** this is moot now. GitHub's raw mirror does serve
  `157.0.8103.78`; it answers 429 when asked too fast. I read every listed file at 157, and the kept entries' licence
  texts match it verbatim.
- **D57 R2 audit** (each entry against its port and the 157 file):
  - Kept, ported line for line:
    - `audio_utilities.cc`: TimeToSampleFrame, including its saturation, in `oscillator_schedule.h`;
      DiscreteTimeConstantForSampleRate;
    - `delay.cc`: ProcessARate / Scalar;
    - `biquad.cc`;
    - `direct_convolver.cc`;
    - `dynamics_compressor.cc`;
    - `reverb.cc`: CalculateNormalizationScale, with the same constants and steps;
    - `up_sampler.cc` and `down_sampler.cc`.
  - Dropped, only read:
    - `audio_buffer_source_node.cc`, `oscillator_node.cc` and `periodic_wave.cc`. In 157 these are node objects
      (defaults, argument checks). The ports' `.cpp` headers name the `*_handler.cc` files, which are Chromium
      Authors files covered by `LICENSE`.
    - `biquad_filter_node.cc`: param-range constants.
    - `audio_param.cc`: thin bindings that forward to the handler.
  - `biquad_dsp_kernel.cc` and `biquad_processor.cc` don't exist in 157; they were merged into
    `biquad_filter_handler.cc`, a Chromium Authors file. Also, `synth_extra_dsp.cpp` re-implements the behaviour
    rather than copying the code. So there is no entry, and R2's open point is closed.
  - The LICENSES.md row says what the notice lists. `stage-licenses.sh --check` passes (13 files; it says "14" because
    `LICENSE.unicode` is named twice, which is cosmetic).
- **Left for a later core lane:** comments in `dsp/buffer_source.h`, `dsp/oscillator.h`, `inst/synth_extra_dsp.cpp`
  and `fx/delay.cpp` name the older or non-157 file names. I didn't edit them because they are in `native/core/src`,
  which needs the full gates.
- **R1–R5:** framed accurately, with sensible defaults. They are now D57.

## F6. RELEASE-CHECKLIST-2.0.md

- **Order:** decisions → Mac checks → prepare (versions, notes, site, legal) → merge → tag → dispatch → verify →
  site download → later releases. That's sound, and every tier-1 section (A, B, D) is marked Ryan-only. No step asks
  an agent to do a tier-1 action. C is cloud work on `v2-native` after Ryan's "go".
- **Gap, fixed:** D1 had Ryan merge `v2-native` into `main` by hand. `git merge-tree` shows **12 conflicting files**,
  including app code: `controller.js`, `store.js`, `touch-curve.js`, `settings*.js`, `release.yml`, the site and
  shell tests. The commit that gets tagged would then be one that no gate ever ran on.
  - New **C5:** a cloud lane, with its own skeptic, merges `main` into `v2-native`.
  - D1 is now a fast-forward `git push origin <release commit>:main`. If it isn't a fast-forward, stop and redo C5.
  - MAC_CHECK step 8 items 1–2 match.
- D1 also says why `main` goes first: Run workflow lists only workflows on the default branch. D3 ticks latest, and
  D5 checks that the downloaded app is 2.0.0.

## F7. Gates (tree ce4fded8, origin/v2-native edbead5c unchanged)

- `test/unit/release`: 20 / 20. `actionlint`: all workflows clean.
- `gates.mjs unit`: PASS (1145 pass, 0 fail, 44 skip). `shell-unit`: PASS (tree b66f7b8a; only docs changed since).
- `build-lint --no-boot`: 46 / 46, 2 skipped (no .app on Linux; `--no-boot`).
- `stage-licenses.sh` stage plus `--check` in a temp dir: exit 0.
- `release-notes.mjs --tag v2.0.0` builds the preview; `--require-final` refuses the draft, as it should.
- Site link and asset check as in F2. Temp dirs deleted (`/home/claude/scratch/relprep-skeptic`, `test/logs`).

## Fixes made (commits `relprep-skeptic:`)

- 8200b89b: NOTICE.webaudio credits only copied files (D57 R2); LICENSES.md Chromium row.
- 4196d698: D57 in DECISIONS; site buttons back on `releases/latest`; checklist A / C3 / D / E, MAC_CHECK 7 / 8 / 25;
  release-notes fixes (F3).
- b66f7b8a: README's stale "not in 2.0 yet" lines.
- 4ff66fd4: checklist C5 (merge `main` into `v2-native` first), D1 as a fast-forward.
- ce4fded8: CONTRACT_CHANGES "RELPREP" records D57 and these fixes.

## For Ryan / the orchestrator

1. **C5 needs a lane** (cloud, reviewed) before release day: merge `main` into `v2-native` and resolve the 12
   conflicts, keeping v2-native's `release.yml` and its TOUCH (D43) code.
2. **`audio_utilities.cc` stays in NOTICE.webaudio** although only two small functions are ported line for line. Under
   R2 that counts as "copied"; drop it only if you read R2 more narrowly.
3. **Between the `main` push and the publish** (about two Mac builds), the site describes 2.0 while its button gives
   1.1.2's arm64 file. That follows from D57 and is harmless (1.1.2 runs on those Macs), but it is a visible mismatch
   for an hour or two.
4. **Unverified:** whether `gh workflow run --ref v2.0.0` could dispatch release-native before it is on `main` (the
   API sometimes accepts workflows that exist only on another branch). The checklist assumes it can't, which is the
   safe order.
