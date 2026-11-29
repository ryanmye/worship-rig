# Lane KBD3 (D50 amendment) skeptic review: a shared note is held while any of its keyboards holds it; core3

Reviewer: kbd3-skeptic (cloud, 2026-11-29). Branch `lane-kbd3`, worktree /home/claude/wt-kbd3. Builder tip 2da257e2
on origin/v2-native 8cde90d2; origin moved to **9572a01c** (N4) during the review and I rebased onto it (below).
Scope: the whole lane diff (`git diff origin/v2-native...HEAD`): `model/perform.{h,cpp}`, tests `test_kbd.cpp`,
`test_core3.cpp`; DECISIONS D50 amendment, MAC_CHECK item 20 line, CONTRACT_CHANGES "KBD3".

**Verdict: MERGE** (with my fixes, committed; ASan and the JS suites not rerun, see Unfinished). No blocker. No stuck note and no wrong release found in the new rule. A reference
model of the rule, written from D50's words and not from perform.cpp, agrees with the core on 2000 random seeds
(109 058 call groups). My one code fix (F1) closes the builder's own "known edge". Everything else is observations
or questions for Ryan.

## Gates (RESUMABLE.md "Gate scope": `native/core/src` changed, so the full set)

| gate | tree | result |
|---|---|---|
| fixtures `cmp` vs my own g++ base of 8cde90d2 (117 wavs; identical to the builder's 964ac3d6 base) | 5a3f6157 (rebased, F1 in) | **g++ 13 Release 117/117, clang++-20 Release 117/117** |
| ctest g++ 13 Release | 5a3f6157 | **122/122** (13 golden.* skip: no goldens in a worktree), 0 warnings |
| ctest clang++-20 (`-Werror`) Release | 5a3f6157 | **122/122**, 0 warnings |
| ctest g++ ASan + UBSan | - | **not run** (stopped for the wrap-up; see Unfinished) |
| ctest g++ Release, pre-rebase, builder's tip + my model test | 27e7045c | 118/119: only unit.core3's untouched tick-gap bound `gap < bound` 51.8 vs 50 ms at load ~5 (another agent's JS gates) |
| unit.core3 alone 5x, g++ Release, load 0.6-1.6 | 9aafaf2c (pre-rebase; core3 / perform unchanged by the rebase) | **5/5** |
| tip check: incremental g++ build + `ctest -R "kbd\|core3"` | b2f3fd12 | build up to date; unit.core3, unit.kbd, unit.kbd-fuzz **3/3** |
| JS shell-unit, unit, native-midi | - | **not run** (`git diff origin/v2-native...HEAD -- app/js` is empty: the lane changes no JS; the builder ran them on fc7d5854: PASS) |
| `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` | b2f3fd12 | empty |

## The rule as built (read in the code)

With a filter on some layer (`routed_`), `Entry::pedals` (a small vector, deduplicated, 0 = "any pedal") replaces
KBD2's single `pedalBy`:
- `releaseSrc`, not the last holder: the releaser's D50 pedal (its keyboard's own once known, else 0) goes on the
  still-held voice if that pedal is down now.
- The last holder: `releaseEntry` adds its own pedal (if down); the voice goes to `pedaled_` if the set is not empty
  (and the layer sustains), else it is released. Mono: the set goes to `Mono::pedals` at the final release.
- A pedal's lift (`sustainPort` → `releasePedaled`) takes it off held voices too (`liftHeld`) and releases the
  pedaled voices whose set that empties. `repedal` (filters back on) drops pedals that went up meanwhile.
- Unrouted: a last release clears the set and uses the sustain as a whole (today's rule); source-less `noteOff`
  clears it too. Non-last unrouted releases record nothing.

## 1. Stuck notes and wrong releases

### Reference-model fuzz (new, `unit.kbd-fuzz` "kbd3-skeptic: D50 + KBD3 against a reference model ...")

`Ref` in test_kbd_fuzz.cpp gets the same calls the controller model sends the core and predicts the probe's N / F /
D per call: a voice is (layer, note); it sounds while a source that struck or joined it holds its key or while a pedal
token is on it; a token is left by a source letting go while its D50 pedal is down and dies when that pedal goes up;
a press on a voice only tokens hold re-strikes it (D + N); a sustain-off layer ignores tokens. The core's probe log
is grouped per call frame and compared group by group (sorted within a group).
- Sources: the FP-10, the Keystation on channels 1 and 2, a Nord, a second input named "FP-10" (one pedal group),
  '@kb' and '@ui' ('@computer'). Pedals on a random subset of the six inputs per seed, so keyboards send their
  **first-ever CC64 mid-hold** (the controller model's "first CC64 up" included). 7 notes only, so voices are shared
  constantly (11.9 M event-voices with two or more holders/pedals over 2000 seeds).
- Events: presses, releases, pedal downs/ups (incl. up while up), **unplugs** (releaseSource: note-offs, then the
  pedal up; the port is reused later, as a re-plug), **panics**, and **layer-input changes between three routed
  configs** mid-hold (Any layers, a keyboard layer, a channel layer, a layer nobody plays, a sustain-off layer).
- Result: **2000 seeds pass** (3.1 M assertions, 8 min); the committed case runs 24 seeds (6 s Release).
- **Mutation**: built against origin/v2-native's perform.{h,cpp} (the KBD2 rule, "the last releaser decides"), the
  model check fails (e.g. a seed's group 20: want `F1:61 F2:61`, got `F0:61 F1:61 F2:61 F3:61`: the shared voices
  released while the first releaser's pedal was still down).
- Not in the model: mono, numeric pedalHold, fades (fadeOutAll's KBD O3 behaviour), unrouted intervals, renames.
  Those have directed cases (below) or the builder's / KBD2's no-stuck fuzz.

### Directed cases (new, `unit.kbd`)

- "kbd3-skeptic: three keyboards on a mono Any layer; a pedalHold layer times from the last release": FP-10 and
  Keystation pedals down, a pedal-less Nord, the same C on all three; let go FP-10, Nord, Keystation: the mono line
  and a pedalHold voice wait; FP-10 lift: still held (Keystation's pedal and the sustain as a whole); pedalHold 2 s
  fades at last-release + 2 s (not first-release + 2 s); the last lift ends the line. Then the mono line glides to
  the Keystation's note when the FP-10 lets go of its own: that note's keyboard decides (its pedal up: it goes); the
  FP-10's pedal keeps only its own layer-1 voice.
- "kbd3-skeptic: a pedal lifted and pressed again while filters are off ..." (F1, below).

### Sequences read in the code (beyond the fuzz)

| sequence | result |
|---|---|
| a key re-struck while pedal-held (its own layer pedaled, the Any voice still held by the other keyboard) | own layer: fade + new voice; Any voice: joined, its token stays and comes off at that pedal's lift (builder's case + model) |
| voice stealing at the polyphony / voice limit | the graph steals inside the instrument; perform's Entry keeps only group ids (no pointers), so nothing dangles; its later NoteOff is a no-op for the stolen voice, as before |
| PANIC | `allNotesOff` clears `sounding_`, `pedaled_`, mono, every port's pedal: tokens go with them (builder's case + model) |
| fadeOutAll | its timer clears `sounding_` / `pedaled_` / mono: tokens go too (noteSrc_ stays: KBD O3, unchanged) |
| song switch | `channelDisposed` drops pedaled entries of the gone channel; held ones return at `releaseEntry`'s `!cfg` |
| sleep | a voice with tokens is in `sounding_` (Sleep's voices blocker); routed pedal calls are queued in order |
| rename with the pedal down (`nameKeyboard`, KBD2 O2) | the old group no longer down: `releasePedaled(old)` takes its token off held voices too; a release, not a hang |
| filters off then on (the builder's edge) | **F1**, fixed |
| a source-less `sustain` while routed | not lifted from held voices (O1); the controller never sends one in source mode |

### F1 (fixed): the builder's "known edge"

A pedal lifted and pressed again while filters were off, with the other keyboard still holding the key, stayed on the
shared voice; once filters came back the voice rang until that pedal's **next** lift. Not a stuck note (the pedal is
physically down then, and lifting it frees it), but a real deviation from the rule, reachable by switching songs
(filtered → Any-only → filtered) or editing a layer's keyboard while holding a pad chord with the pedal. Fix: the
unrouted `sustainPort` now calls `liftHeld` on a lift as the routed one does. It sends nothing (an unrouted release
clears these pedals), so the Any-only sound is unchanged: "every layer on Any" memcmp fuzz and the fixtures stay
identical. unit.kbd +1 case (both "every pedal up" and "the other pedal still down" while unrouted); without the fix
it fails 4 checks.

### Observations (not changed)

- **O1, a source-less `sustain` while routed**: `sustain(false)` frees `pedaled_` but not the tokens on held voices,
  so a later last release could go under a pedal that is up until the next full lift. Unreachable: in source mode
  `updatePedal` only sends per-input calls, the audio-restart resend carries `from`, and the fixtures never route.
- **O2, KBD2's pedaled voices across an unrouted interval**: a voice already in `pedaled_` under the FP-10's pedal,
  whose pedal is lifted while the Keystation's is down (the OR keeps it) and pressed again, all while unrouted, stays
  under the FP-10's pedal when filters return (`repedal` sees it down). Pre-KBD3; pinned in my F1 case as is; not
  stuck.
- **O3, cost**: `Entry` 56 → 80 bytes (+24 per layer voice; at most ~48 KB at 128 notes × 16 layers) and one small
  heap block when a pedal is recorded, all on the control thread (Perform and its `sink().at` timers never run on
  the audio thread). A lift is O(voices × pedals per voice) for the new held-voice walk; the existing
  `pedaled_` erase loop is O(n²) in the worst case, as before KBD3. More pedals than slots can't happen: the set has
  no fixed size and is deduplicated, so it holds at most the distinct groups (≤ 4096, kMaxSources).
- **O4, a pedal pressed after letting go doesn't catch the note** the other keyboard still holds (builder's choice:
  each keyboard's pedal holds what it lets go of while down, as on one keyboard). Question 1 below.
- **O5, the mono line follows the note**: when the line moves to another keyboard's note, the first keyboard's pedal
  no longer holds the line; the final note's own keyboard decides (pinned).

## 2. Unfiltered path: bit identity

- Base: my own g++ 13 Release `rig_render` of origin/v2-native **8cde90d2** (`git archive` of `native` + `app/js`)
  on the lane's `native/golden/manifest.json`: 117 wavs, **`cmp`-identical to the builder's 964ac3d6 base renders**
  (/home/claude/scratch/kbd3/base-renders), so his reference held. Upstream 964ac3d6..9572a01c changed no render
  path (only hostkit, `CMakeLists.txt`, `tools/hostkit`).
- Lane with F1, rebased (5a3f6157): **g++ 13 Release 117/117 and clang++-20 Release 117/117 `cmp`-identical**.
- By reading: the unrouted paths change only in clearing / lifting `pedals`, which the unrouted release ignores.

## 3. Realtime safety

See O3: no audio-thread code changed; the control-thread cost is bounded and small. Nothing references a voice by
pointer, so a stolen voice leaves nothing dangling.

## 4. The core3 change (`kAnswerMs = kLongGapMs` for five answer checks)

- Only the five post → reply checks changed (lines 336, 372, 373, 417, 550); the tick-gap checks
  (`gap < bound`, `maxGapMs < kLongGapMs`) are untouched. Sanitized builds: 250 either way.
- **Mutations** (g++ Release, unit.core3):
  - M1, prebuild adoption off (`takePrebuilt` result dropped): `CHECK(prepMs < kAnswerMs)` fails at **788 ms**
    (plus the stats checks; the supersede case then times out its prebuilt A).
  - M2, an inline build (prepare builds synth / organ on the control thread, as before CORE3): :336 fails at
    **697 ms**; the supersede cases stop at their `REQUIRE(SwitchHold::waitHeld())` (no lane-0 job ever).
  - M3, a 150 ms control-thread stall in every superseding prepare: **:372, :373, :417, :550 fail at 151-154 ms**
    (the tick-gap checks :390 / :425 fail too).
  So every changed check still catches what it guards on this box.
- **Margin on macos-15** (fixed in the comment and the contract note): the builder wrote "6 x below an inline build";
  that is the Linux box (0.7-0.8 s for 10 organs). KBD2's CI log has macos-15 building 10 organs in ~193 ms, so the
  margin there is ~2 x: still caught, but a much faster runner could hide an inline build behind the bound.
- unit.core3 alone 5x (g++ Release, my tree, load 0.6-1.6): **5/5**, the prebuilt neighbour answered in 3.5-4.7 ms.

## Rebase

origin/v2-native moved 8cde90d2 → 9572a01c (N4 pads, remote switch-on A). `git rebase`: one conflict, the
`CONTRACT_CHANGES.md` appends (both kept, upstream first; checked: upstream's file is a byte prefix, the lane's KBD3
section is byte-identical). DECISIONS and MAC_CHECK merged cleanly (the lane's item 20 line, upstream's item 27).
Upstream touched none of the lane's code files. The gates above are on the rebased tree.

## Questions for Ryan

1. **Pressing a pedal after letting go.** With a pad on Any and both keyboards holding the same C: if you let go of
   the FP-10's C first and *then* press the FP-10's pedal, the pedal does not catch that C. When the Keystation lets
   go (its pedal up), the C stops. On one keyboard that's how it works too (the key was already up when the pedal
   went down). Default: keep it.
2. With one pedal (on the FP-10) nothing changes from KBD2: the Keystation has no pedal, so its notes are held by any
   pedal anyway. The amendment only matters with two pedals or the on-screen pedal. Nothing to decide; just so you
   know what you'll hear.

## What only your two keyboards can verify (MAC_CHECK step 4 item 20, the builder's new line)

- Two pedals, one shared note: FP-10 pedal down, Keystation pedal up, the same C on both on an Any pad; let go of
  the FP-10's C, then the Keystation's: the pad's C rings and stops when you lift the FP-10's pedal. Both pedals down,
  let go of both: it rings until the last pedal is up, in either order.
- A pad chord held across a song switch (a song with a keyboard layer → one with every layer on Any → back), lifting
  and pressing the FP-10's pedal on the middle song: letting go afterwards behaves like any other release (F1).
- Nothing new with one pedal: the KBD2 checks of item 20 still hold.

## Unfinished (stopped early: the coordinator asked for a wrap-up)

- ASan + UBSan full ctest on the rebased tree (the builder's ran clean on 5d43f1be; my F1 adds a walk over
  `sounding_` with no new memory handling, so I don't expect a report, but it is not verified). CI's sanitizer job
  is the backstop.
- JS shell-unit, unit, native-midi (no JS in the lane; the builder's runs passed).
- Not tried: a rename mid-hold in the model, the on-screen pedal under the twin keyboards in a directed case.
