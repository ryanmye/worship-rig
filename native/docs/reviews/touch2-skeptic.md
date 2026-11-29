# touch2-skeptic: review of lane TOUCH2 (D48), a fuller custom touch

Reviewer: skeptic agent, 2026-11-28/29. Branch `lane-touch2`: the builder's tip was c01e40eb, rebased onto
origin/v2-native 9b00ba9e (D50 docs only, a clean rebase). Scope: the whole diff `origin/v2-native...HEAD` (25 files).
Spec: IO-2.0.md "Lane TOUCH2" and D48. Context: D43, D47, D50, and CONTRACT_CHANGES "TOUCH (D43)", "touch-skeptic
fixes", "KBD (D42)" and "TOUCH2 (D48)".

**Verdict: MERGE**, after the touch2-skeptic commits on this branch. I found and fixed three real bugs (F1–F3) and
corrected one claim (F4). No blocker is left. The frozen paths are untouched:
`git diff origin/v2-native...HEAD -- app/js/engine native/core app/js/shared/params.js app/js/engine-bridge` is empty,
and the golden and fixture folders are clean.

## Findings

### F1 (fixed): the Pianoteq export could make keys under a cut-off sound
`simplifyCurve` cuts a curve to 12 points for "Copy as text". It drops whichever inner point moves the curve least.
Removing the last silent point `(cut − 1, 0)` of a shaped curve costs only a 1-step "error" (0 becomes 1), so on a
crowded curve that point went first. The exported text then played velocity 1 on every key under the cut-off.

- My fuzz (`/home/claude/scratch/touch2-skeptic/fuzz.mjs`: 393 600 curve × setting pairs, with all four sliders at
  their limits together) found 803 exports that lost the silence.
- On random integer 12-point curves it was 27 of 4000 (seed 7).
- The lane's own test checked only `silentBelow − 1`, and only on six well-behaved curves.

The fix:
- The last silent point (`ys[i] === 0 && ys[i+1] > 0`) is never removed. The export is therefore silent for exactly
  the same key velocities. Every velocity after that point is above 0, so no other note turns silent either.
- A `best < 0` guard stops an endless loop when `max` is below 3.
- Regression test `touch2-skeptic F1`: 1500 random 12-point curves × random sliders, silent ⇔ silent at every
  velocity 1..127. It fails on the old code.

### F2 (fixed): "Copy as text" then "Use pasted" bent a saved curve twice
A saved curve's Copy as text writes the **shaped** curve (simplified) into the Pianoteq box. "Use pasted" then saved
those points with the keyboard's current sliders on top, because `commit` always passed `adjust: adj`. So a keyboard
playing that saved curve got its shape applied a second time.

The fix: the editor remembers the last shaped text it put in the box. "Use pasted" with exactly that text saves the
points with the sliders cleared (`commit(curve, {shaped: true})`). Any other pasted text keeps the sliders on top. The
box otherwise mirrors the saved points, so that rule stays consistent.

### F3 (fixed): Calibrate fitted raw velocities, but in play the key balance comes before the curve
With a key balance set, the five-step assistant fitted the curve to raw velocities. Every played note reaches the curve
already balanced, so the medians and the curve disagreed by the offsets of the keys used.

The fix: the assistant now gets `balanceVelocity(compileBalance(balance), note, velocity)` (not for the on-screen or
computer keys). Even out still hears raw velocities, which is correct because its offsets are measured against raw.

### F4 (corrected): "worst export error < 3 velocity steps" is not a bound
- It holds on the lane's 1200 cases (the presets, the FP-10 curve, the assistant's curve).
- A random 12-point saved curve under a slider becomes a shaped curve of up to ~45 points, which cannot fit in 12. The
  worst error I saw was 5.2 steps, and 3.35 with F1's kept point.
- On the presets, the FP-10 curve and the assistant's curves it stays under 1 step.

The UI reports the error with every copy ("within n of the shaped curve"), so the player is not misled.
CONTRACT_CHANGES now says this instead of "< 3".

### O1 (text fixed; question for Ryan): a keyboard's cut-off still silences a Fixed layer
A press that the keyboard's curve makes silent sends no note at all, so a Fixed pad layer stays silent too. Such a
press comes from Silent below, or from a curve that starts at 0 (the FP-10 community curve is silent at velocity 1).

I think this is right for the purpose: ghost notes shouldn't fire pads. But the "Plays at" note said "whatever your
keyboard sends (its touch curve doesn't apply)", which was false for those presses. It now reads: "…(its touch curve
doesn't apply; a press its Silent below makes silent stays silent)."

Ryan decides whether a Fixed layer should sound on every press instead. That would need the controller to send
cut-off notes to Fixed layers only. The engine can't split notes per layer like that today without a contract change.

### Other observations (no change)
- **O2:** Calibrate's "Use this" keeps the Shape sliders on top, as do the presets and pasted text. That is
  consistent with "sliders over the points". But a player who calibrates with Heavier 25 still set won't get p = 32.
  Question for Ryan below.
- **O3:** Rig applies key balance by the physical MIDI note, correctly: `d.note`, before transpose, octave and KBD
  routing. But the keyboard's **own** transpose or octave buttons (the FP-10 has Transpose) shift the note numbers it
  sends, so the offsets then land on other physical keys. Rig can't see this.
- **O4:** On the FP-10 community curve (velocity 1 plays 0), a −20 key offset makes that key silent for raw velocities
  ≤ 21. The curve's own 0 acts on the balanced velocity. This is documented, and I agree with it: the balance evens
  the keys out before the curve's rules apply.
- **O5:** Even out's dashed suggestion bars are drawn on a ±20 scale. A typical ±1–3 suggestion is 1–5 px tall in a
  64 px strip (screenshot `v6-touch2-even-out.png`), which is hard to see. The text above the strip gives the count.
- **O6:** Even out stores and plays offsets for notes outside A0..C8, but the strip doesn't show them. Clear all
  removes them.
- **O7:** Undo after Keep restores the whole balance from before Keep, so a later Black keys change is undone too.
- **O8:** These settings are device-local and never go into a file: `settings.touchCurves`, plus each keyboard's
  points, shape, balance and Fixed value.
  - They are not in an export or a disk backup (security S3 keeps device-local settings on the machine; TOUCH's
    curves already work this way).
  - Only the localStorage `.backup-` rotation keeps them.
  - A new Mac or a reinstall therefore loses the calibration, the balance and the saved curves. Curves can move only
    by Copy as text; the balance can't move at all.
  - This is consistent with every other device-local setting. Question for Ryan below.
- **O9:** The exported text has numbers with 2 decimals (for example 33.73, needed for the 0.01 lift points). Whether
  Pianoteq reads decimals is unverified; it goes on Ryan's check.
- **D50 (not built here):** nothing in TOUCH2 makes D50 harder.
  - `keyboardNoteOn(src, key, …)` keeps the touch per input id and the source per note.
  - D50's "pedal own keyboard once seen" concerns `pedalBySrc` only.
  - A cut-off note sends nothing, so the pedal holds nothing for it.
  - One note for the D50 lane: "on-screen keys play every layer" previews a layer with the on-screen keys' own touch
    (`@computer`), not with the touch of the keyboard the layer is assigned to.

## Checks done
1. **Shape maths** (velocity-cal.js `adjustCurve`).
   - The map: T(y) = 0 for y ≤ 0, else min(cap, 127, max(1, 64 + (127·(y/127)^g − 64)·k)).
     - g = ln(64(1 − w)/127) / ln(64/127), which lies in [0.67, 1.42], so g > 0.
     - k = 1 + spread, which lies in [0.5, 1.5], so k > 0.
   - T is a composition of non-decreasing maps, applied to the saved curve's value, which is itself monotone. The
     cut-off zeroes a prefix of the inputs.
   - The result is sampled at sorted, de-duplicated x and linearly interpolated, so it is monotone for every slider
     combination, not only the sampled ones. `round2` is non-decreasing too.
   - Point count: ≤ 12 saved + 3 corners + 1 lift + 33 grid + 3 cut-off < 64. So the `checkCurve` fallback to the
     unshaped curve can't fire.
   - The fuzz agrees. Over 393 600 pairs: no failure of monotonicity, of the cap, of the cut-off, and no sounding note
     made silent. The pairs include all sliders at their limits together, flat tops, silent starts, flat and
     all-silent curves, and a cut-off above the cap (Silent below 64 with Loudest 1: velocities ≥ 64 play 1).
   - The shape is never applied twice in the note path: `compileKeyboard` runs once, and `calVelocity` once per note.
     F2 was the one UI path that applied it twice.
   - Velocity 0 stays silent. Velocity 127 plays T(f(127)), which is 127 unless capped.
   - Reset shape removes `adjust` and nothing else. The points are the saved ones, rounded the same way by
     `checkCurve`, so the curve is restored exactly.
2. **Key balance**.
   - It is applied by `d.note`, before transpose, octave and KBD routing.
   - `balanceVelocity` clamps to 1..127; fuzzed at ±20 with velocities 1 and 127.
   - Balance comes first in every combination: with a TOUCH curve, with an older `{touch}`, and with the Touch
     setting.
   - It is keyed by input id, so a note from keyboard A uses A's entry, also on the KBD per-source path.
   - `@computer` balance is stripped in `rebuildTouch`, and the editor doesn't build the strip for it.
   - Even out on empty, NaN, string, out-of-range, duplicate and all-clipped data: no throw, and sensible results.
3. **Fixed**.
   - Per keyboard: it overrides balance and curve, and both stay saved (settings test).
   - Per layer: `engineSlot` sends 'custom' + touch {1, v/127, v/127, 127}.
   - An old song with Fixed and no value is passed on **as the same object** (`enginePatch` returns the stored
     patch; the shell test asserts deepEqual and identity). The engine therefore gets exactly the input it got before.
   - Web engine render (my `render-fixed.mjs`: golden page, OfflineAudioContext), 'fixed' vs 'custom' flat at 100/127:

     | instrument | max\|diff\| | 'fixed' vs 'fixed' (run to run) |
     |---|---|---|
     | 808 Sub | **0** | 2.5e-7 |
     | Salamander piano | **7.2e-7** | 4.8e-7 |

     Flat at 70 is quieter and picks the softer sample layer, as a strike at 70 would.
   - Native: `perform.cpp slotTouch` compiles 'custom' (`kind 4`) with the same clamps (`Touch::compile`), so lo =
     v/127 and span = 0.
   - The 2.0 app never sends `midi route` (the direct path), so in native every note also goes through the
     controller.
4. **Storage**.
   - `touchCurves` is in DEVICE_LOCAL_SETTINGS. Exports, disk backups and the remote's HIDDEN_SETTINGS all derive from
     that list.
   - A replace-import keeps it.
   - It is not in DEVICE_BLOCK_SETTINGS. That is consistent: 2.0 never writes a device block, it only reads 1.1.1's,
     and those can't contain it.
   - Bad data on load: `normalizeLibrary`, `normalizeBalance`, `normalizeAdjust` and `validFixed` drop it and never
     throw. Fuzzed with non-objects, `__proto__` keys, Infinity, 999 and '060'.
   - migrate is idempotent (shell test). No SCHEMA bump. `fixedVelocity` absent = 100, and 100 is stored as absent.
5. **UI**.
   - The old layout and v6 share the editor nodes.
   - CSS uses theme tokens only, with the file's usual fallbacks.
   - The purity lists gain exactly one module, `components/key-balance.js`.
   - The sliders are native ranges with `aria-valuetext`.
   - The strip is a roving-tabindex group: ← → Home End pick a key, ↑ ↓ change it by ±1, Shift by ±5, and each key's
     label carries its offset.
   - The settings suite checks for zero console.error and runs the cvd rg / by and Daylight Day modes.
   - The screenshots read fine, apart from O5.

## Gates
Tree e6011a5a (the code fixes; everything after it changes only docs), with `UI6_PURITY_BASE=origin/v2-native`.

| suite | result | time |
|---|---|---|
| shell-unit | PASS | 34 s |
| unit | PASS | 47 s |
| settings | PASS | 170 s |
| ui-core | PASS | 317 s, on the rerun (see below) |
| ui-v6 | PASS | 285 s |
| ui-v6-edit | PASS | 285 s |
| edit-v2 | PASS | 277 s |
| migration-1x | PASS | 65 s |

- The first ui-core run failed one test: "next / prev buttons … the note reaches −52.0 dBFS within 500 ms (expected
  > −50)". That is a sample-load timing flake while another agent's native compile loaded the box. It touches no
  TOUCH2 path, and a quiet rerun passed.
- `unit` now passes as a whole, `acorn` included.
- **Second rebase**, onto origin/v2-native 9273fb81 (full-remote fix 8 and Ryan's 2026-11-29 decisions). It hit
  append-only conflicts in `app/styles-settings.css` and `CONTRACT_CHANGES.md`; both sides were kept.
  `native/docs/MAC_CHECK.md` merged automatically: upstream's item 22 stays and TOUCH2 stays item 23.
- Per "Gate scope", tree 0dbb2d1c re-ran shell-unit, unit and settings: all PASS. The code fixes are e6011a5a, which is
  6be241b0 after the rebase.
- The fixtures check is clean: `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` is
  empty.

## Only Ryan's FP-10 can verify (MAC_CHECK step 4 item 23, with touch2-skeptic's additions)
- How the four sliders feel, and which ones he keeps.
- Whether the FP-10 needs key balance at all: Even out with real hands (a ±1–2 suggestion is just playing noise).
- Whether Pianoteq reads a copied curve, including numbers with 2 decimals (O9).
- A Fixed pad layer under a touch-following piano, and whether a graze below Silent below should stay silent on it
  (O1).
- With the FP-10's own Transpose on, the key balance follows the note the FP-10 sends, not the key pressed (O3).

## Open questions for Ryan
1. **O1:** a keyboard's "Silent below" also keeps Fixed layers silent for those presses. Keep that (the default), or
   should a Fixed layer sound on every press?
2. **O2:** after Calibrate's "Use this", keep the Shape sliders on top (the default), or reset them?
3. **O8:** touch calibration, key balance and saved curves never leave this machine (no export, no disk backup). OK for
   2.0 (the default), with a "Touch" export later?

## Fixes on the branch
- `touch2-skeptic: export keeps the silent keys (F1), Copy as text → Use pasted not shaped twice (F2), Calibrate after
  the key balance (F3), Fixed layer note says the cut-off stays (O1)`: velocity-cal.js `simplifyCurve`,
  velocity-editor.js, layer-input.js, plus the unit test.
- `touch2-skeptic: report, CONTRACT_CHANGES "touch2-skeptic fixes", MAC_CHECK item 23 additions, LANE.md`: docs only.
