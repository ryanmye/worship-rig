# 2.0 product decisions (owner: Ryan; recorded by the orchestrator)

Decisions that change 2.0's scope. Each names where it lands. Agents: treat these as requirements.

## D1 — Polyphony: 64 notes per sound by default, adjustable (Ryan, 2026-11-20)
- Today (1.x web engine): synth/organ sounds cap at 16 voices (`voice.js`/`instruments.js` MAX_VOICES), samplers at 32
  (`sampler.js` SAMPLER_MAX_VOICES); the oldest released, then oldest held voice is stolen with a 20 ms fade.
- 2.0: default cap **64 voices per slot** for every instrument kind, with a Settings › Audio choice of
  **32 / 64 / 128**. Stealing policy unchanged. Fixed-capacity pools stay (no allocation on the audio thread): size
  them for 128 and enforce the chosen cap at note-on.
- Guard rail (orchestrator proposal, not yet Ryan's word): a global ceiling across all slots, sized from the CPU
  measurement on the oldest supported iPad, so 16 slots x 128 voices cannot overload the audio thread.
- Parity: goldens that never exceed 16 simultaneous voices are unaffected; add one fixture that holds > 16 notes
  under the pedal to pin the new behaviour (no web-engine golden exists for it: unit-test the allocator instead).

## D2 — Audio buffer size selectable, 128 frames available (Ryan, 2026-11-20)
- Settings › Audio gets an explicit **buffer size: 64 / 128 / 256 / 512 frames** (default 128) instead of only the
  latency hint. The engine still renders 128-frame quanta internally (ARCHITECTURE §3, the FIFO already handles host
  blocks that are not 128); 64 means two host callbacks per quantum and needs the FIFO path measured for xruns.
- Apple: AUHAL `kAudioDevicePropertyBufferFrameSize` on macOS, `AVAudioSession.setPreferredIOBufferDuration` on
  iPad (the OS may round it: show the actual value). Reported latency must follow the actual size.
- Contract: the `audio` op gains `bufferFrames`; the `state` event reports the granted size.
- **Measured (Mac check #2, 2026-11-21, `MAC_CHECK.md` Results):** Ryan's M2 Pro, Core Audio, a USB-C dock at
  44.1 kHz: 64 / 128 / 256 / 512 frames granted exactly, 0 late callbacks and 0 xruns at every size, latency 2.9 / 5.8 /
  11.6 / 23.2 ms; **64 frames measured safe** on the Mac (`d2_64_frames.safe`). The default stays 128. iPad
  (AVAudioSession rounding) not measured yet.

## D3 — Up to 16 sound slots per song, scrolling (Ryan, 2026-11-20)
- Today: exactly 4 slots (Keys, Pad, Extra, Bass): `shared/params.js` SLOT_COUNT = 4, fixed arrays in the store,
  scenes, wheels routing, Perform strips, Edit tabs, the native graph's fixed UnitSlots.
- 2.0: a song has **1..16 slots**; new songs start with today's 4; the user adds/removes slots. Perform shows the
  strips in a **horizontally scrolling** row (current 4-strip layout unchanged when a song has <= 4); Edit's block
  tabs scroll the same way. Slot colours/names extend beyond the four roles.
- Lands in: params grammar (`slots.<i>` with i < 16), engine-api.json + ENGINE_CONTRACT, store SCHEMA bump with an
  idempotent migration (4-slot songs stay identical), scenes, wheel/pedal routing, MIDI learn targets, the bridge,
  the native graph (16 slot channels + retiring channels sized for 16), memory budget/pin policy (16 samplers can
  exceed the iPad budget: the cache must cap it), Perform/Edit UI, the web shim.
- Parity: the web oracle stays at 4 slots for goldens; slots 4..15 are tested as copies of the slot-0 path (unit and
  bridge tests), plus a native-only fixture with 16 active slots for CPU and memory.

## D4 — Total voice limit across slots: a Setting, Auto + manual (Ryan, 2026-11-20)
Answers the T00c open question (its numbers are kept below). Ryan chose "add to settings", form "Auto + manual".
- Settings › Sound gets **Total voice limit: Auto | 128 | 256 | 512 | Off** (default Auto), next to the per-slot
  **Voices per sound: 32 | 64 | 128** (D1). Store key `settings.voiceLimit` ('auto' | 128 | 256 | 512 | 'off').
- Engine: `config {voiceLimit: 'auto' | 128 | 256 | 512 | 0}` (0 = off), echoed with the effective number in
  `get state.voiceLimit` / `state.voiceLimitEffective`. At the limit a note-on first applies the per-slot cap, then
  steals the globally oldest released voice, then the globally oldest held voice, in any slot (retiring channels
  included), with the usual 20 ms fade. Allocation-free on the audio thread.
- Auto = a per-profile number sized so the render stays at or under about 60 % of the quantum with the measured
  per-voice cost (desktop/Mac and iPad profiles; provisional values from the Linux bench until the Mac/iPad are
  measured, which stays on the Mac list).
- The web engine (1.x oracle) is unchanged: 16/32 voices, 4 slots; goldens unaffected.
- **Measured (Mac check #2, 2026-11-21):** warm-pad costs **4.82 µs per voice per quantum** on Ryan's M2 Pro (Linux
  box ≈ 9 µs); `rig-probe` suggests desktop Auto **256** (raw 271). **Desktop Auto stays 128 for now**
  (`kAutoVoiceLimitDesktop`, `mock-native.js AUTO_VOICE_LIMIT`): the 60 % sizing covers the steady state only, the
  burst of steal fades + voice construction (D4 review R1) is not measured on the Mac, and `unit.voice-limit-cpu`
  holds the budget on the Linux box (fit 125-154 there). The Mac measurement supports 256: **orchestrator / Ryan
  decision** (needs a timed large layered chord on the Mac first). iPad 64 stays PROVISIONAL (no iPad probe yet).

## Settings page restructure (Ryan, 2026-11-20; 2.0 only)
Simplify Settings into **sidebar categories** (one visible at a time, like macOS System Settings; a horizontal tab
strip on narrow/iPad portrait): Sound · Keyboards & MIDI · Sounds & Samples · Look · Library & Backup · Mac (Mac app
only) · About. Every existing setting keeps working; rarely used ones move under an "Advanced" disclosure in their
category. Lands on `v2-native` with the 2.0 Sound options (D1, D2, D4); 1.x keeps today's page.

## D5 — Drone freeze kept, with a Settings toggle (Ryan, 2026-11-21; answers Q7)
- Keep 1.x's drone freeze (low-resource mode renders a short loop of the drone and plays it instead of the live
  synth). `drone-freeze-dry/-wet` stay native fixtures and must pass (T16).
- Settings › Sound › Advanced gets **Freeze drone to save CPU** (store `settings.droneFreeze`, default on = 1.x
  behaviour: freeze whenever low-resource mode is on; off = always the live drone). Engine: `config {droneFreeze: bool}`
  (T16, contract + bridge row); the toggle itself lands with the UI wave.
- D4 follow-up (Ryan, 2026-11-21): desktop Auto stays **128**; 256/512 remain manual choices in Settings.

## Orchestrator decisions for wave 3 (2026-11-21)
- **O-W3-1 voice addressing (T12 O3):** additive `Instrument::fadeNote(int note, std::int64_t frame, float seconds)`
  (default no-op) behind a core `Op::FadeNote` (note in `a`, seconds in `f`), implemented once in `VoicePool` and used
  by synth, sampler, organ, synth-extra; no new audio event. T14 owns the Model side and lands the additive
  frozen-header change (marked `INTERFACE-CHANGE(T14)`); T15 wires it into its instruments.
- **O-W3-2 drone low-resource hook (T13 O6):** `SongState.lowResource` (additive, set by the Model before
  `forEachService`, like `newBar`) plus `config {droneFreeze}`; `DroneService` reads both. T16 lands it
  (`INTERFACE-CHANGE(T16)`).

## T00c measurements behind D4 (was the open question)

Not implemented: D1 as decided is per slot only. The numbers that make the question real (Linux box, 2 vCPU,
g++ -O3, 48 kHz, 128-frame quantum = 2667 µs; ARCHITECTURE 7.1):

- 16 slots with idle strips: 90-100 µs per quantum (3.6 %). 16 slots × 8 test voices: 420-480 µs (17 %).
  16 slots × 64 test voices: **2430 µs (91 %)**: one more step and the audio thread misses its deadline.
- The test voice is the cheapest possible voice (sine + one envelope, ≈ 2.2 µs per voice per quantum). Synth and
  sampler voices cost several of them (T11/T12 publish their per-voice cost), and the oldest supported iPad is
  slower than this box (Mac list). So 16 slots × 64 (the default) can already overload the audio thread when
  everything is held under the pedal; 16 × 128 certainly can.
- Proposal: an engine-wide ceiling N (total live voices across all slots, retiring channels included), sized from
  the per-voice cost on the oldest supported iPad (e.g. the count that keeps the render at ≤ 60 % of the quantum).
  At the ceiling a note-on steals the globally oldest released voice, then the oldest held one, in any slot; the
  per-slot cap still applies first. Cost: one counter per quantum in the Model / graph, a `ceiling` stat.
- Without it, the protection is the per-slot cap alone (16 × 32 = 512 voices at the lowest setting) plus the xrun
  counter in `stats`.

Decided 2026-11-20: a Setting, Auto + manual (D4 above).

## Scheduling
- 2.0 only; 1.1 ships with 4 slots and today's limits.
- These change frozen interfaces, so they land as one serial step **T00c (scale-out amendment)** after the wave-1
  integrator and before wave 2 (T11/T12/T13 build on the amended interfaces). UI work for D3 is a separate task in
  the UI wave.

## Away-week decisions (tier 2, orchestrator; AWAY_WEEK_PLAN §1; easy to reverse)
- **O-AW-1 (Lane C, 2026-11-23): chart import = ChordPro + plain chord-over-lyrics text, plus an optional
  WorshipTools song-list CSV.** WorshipTools has no public API and no bulk export; songs come out as ChordPro, one at a
  time, from Planning's editor (`lanes/C1-worshiptools.md`). So there is no WorshipTools-specific format, and no
  account, key or terms are involved. `{key}`/`{tempo}` are optional on import; a missing tempo is asked for.

## D6: Setlist switching is "Cue, then Go" (Ryan, 2026-11-22; Lane S, tier 1)
- Of the three mockups (<https://claude.ai/artifact/QcJTbknF8qXJ9sb47THV6e>), Ryan picked **C. Cue, then Go**.
- How it works:
  - Tapping a song cues it, and nothing changes until **Go**. Go is a large button or a footswitch.
  - Each song shows its load state: playing, cued, ready, loading or not loaded.
  - Go waits until the cued song is ready.
- Ryan does not like the rest of the mockup UI around it. The visual design gets a separate pass later, with Ryan.
  Lane S builds the cue/go behaviour and its state first, and keeps the look provisional.
- **Amended (Ryan, 2026-12-03, lane TAPGO): tapping a song is a setting**, "Tapping a song: Cue it (press GO to play)
  / Play it at once" (`settings.songTapAction`); the default stays **Cue, then Go**.

## D7: Chart view ships in 2.1, built ahead of time behind a hidden setting (Ryan, 2026-11-25)
- **Superseded on when it ships: D33 (2026-11-27) moves step 1 to 2.0** (task C-SHIP: on by default, Settings ›
  Perform › Chord charts; CONTRACT_CHANGES "C-SHIP (D33)"). The rest of D7 stands.
- **2.0 scope is unchanged.** The chart view is the first 2.x feature.
- **Two steps:**
  1. A chord-chart view with transpose that follows Easy Transpose, auto-scroll and big type.
  2. PDF attachments.
- **Real notation (MusicXML) goes to the backlog.**
- The view is built now behind a hidden setting, off by default, so it can't affect 2.0.
- **The UI is provisional.** Ryan wants to design it together later; the build covers behaviour and plumbing only.
- **O-AW-2 (Lane S, 2026-11-25): with a cue set, a learned `nextSong`, → and the menu/global Next also GO the cue.**
  Before this, only the on-screen GO played the cue; a 1.x footswitch mapped to `nextSong` played the neighbour of the
  playing song and silently dropped the cue (review S-cue-go S5). `prevSong` clears the cue and steps back.
- **O-AW-3 (Lane S, 2026-11-25): existing 1.x Program Change users keep "switch".** A library with
  `programChange: true` and no `programChangeAction` is treated as `'switch'`. Turning PC on in 2.0 writes `'cue'`.
  Review S6: a silent change to cueing would leave program-button users with no GO within reach mid-service. No SCHEMA
  bump.
- **O-AW-4 (Lane S / core, 2026-11-25): song load state on 2.0 comes from a shim fallback for now.** The native core
  never emits `load {phase:'samples'}` (ENGINE_CONTRACT §6, review S-cue-go S3), so every sampler song read "not
  loaded". After each preload the shim asks `get sampleStatus` and fills `_loaded`. The core emitting the event, as
  the contract requires, is an open core item that is done after CORE3 lands; the shim fallback stays as a
  belt-and-braces measure.
  - Lane F1 (2026-11-25): the core now emits it (after a preload's decodes, once a prepare's samples settle, after
    a pin re-warm pass), with no contract minor bump: the shape was already in ENGINE_CONTRACT 6.5 and the shim
    treats the event as optional. The fallback stays. CONTRACT_CHANGES "Lane F1", INTERFACE_LOG "F1".
- **O-AW-F2 (orchestrator, tier 2, Lane F2, 2026-11-25): the core reports eviction, trim and rate changes with
  `load {phase:'samples'}`.** Review F1 open item 1: a sampler evicted at the cache cap or trimmed by
  `rig_host_memory_pressure` kept a setlist chip "ready", and a rate change left one "loading", until the next preload
  or prepare. The other option was a shim re-ask on a `state` sampleRate change, which covers rate changes only.
  Decided:
  - the core emits the samples event whenever a known sampler's loaded state changes because of eviction, a trim or
    a rate change, naming only the ids whose state changed ("known" = the core already told the shim about it, by an
    event or a one-sampler `get sampleStatus` answer);
  - coalesced, at most one such event per control tick;
  - sent from the control thread, with no lock added on the audio path;
  - the shim's `sampleStatus` fallback stays as it is.

  No contract minor bump: same event, same shape (ENGINE_CONTRACT 6.5). CONTRACT_CHANGES "Lane F2", INTERFACE_LOG
  "F2", SHELL.md G5.
- **O-AW-F1 (Lane F1, 2026-11-25): the native shell keeps the newest 10 library backups, as main.js does
  (was 3).** Review E5 open item 4: after a replace import, the debounce backup of the imported library plus two
  more pushed the pre-import backup out. The other option was a `rig-preimport-*` file kept apart from the
  rotation. Chosen: 10, because:
  - it is the rule the Electron app already uses and that SHELL.md promised ("same rotation as main.js"), so the
    two shells and the JS stand-in (`test/phase2/migration-1x/lib.mjs`) stay one contract;
  - it needs no app/js change. A separate pre-import file needs a new `backupNow` kind from the controller, the
    Electron side to match, and a rule for when that file is pruned and how `latestAnywhere` ranks it;
  - the pre-import backup now survives 9 more backups. The controller writes at most one per 10 minutes of editing
    plus one per window close, so that is about 1.5 hours of continuous editing (less with many window closes),
    where 3 was about 20 minutes;
  - the cost is small: a library is at most ~2 MB (the store cap), so 10 files are ≤ ~20 MB, in Application Support
    on the Mac and in the app's Documents/Backups on the iPad.

  Easy to reverse: one constant, `RigBackups.keepLibrary`. A dedicated pre-import file can still be added later if
  Ryan wants a restore point that never rotates.
- **O-AW-E5 (Lane E5, 2026-11-25): Settings › Import… of a whole library into the untouched factory library
  replaces it.** Before this it merged. A 1.x export then became 19 + N songs (the 1.x factory copies doubled), its
  setlists were renamed "(imported)", and its settings were dropped: MIDI Learn, Program Change, theme, touch and
  pedal. The rule:
  - Only a library file with songs counts, and only into a `pristine` seed (meta.edited false). Device-local
    settings are kept, as in every replace.
  - Into an edited library, Import… still merges.
  - Edit's setlist-panel Import is unchanged (merge).
  - It is a store option, `importJSON(text, {replacePristine:true})`, so this is easy to reverse.
  - No SCHEMA bump.
  - E5 skeptic (reviews/E5-migration.md): tier 2 confirmed. No backup is written on this path, and none is needed:
    every write of library content (songs, orders, setlists, MIDI Learn, Program Change, latency, view…) clears
    `pristine`, and that is persisted. What a pristine library can hold is factory songs (re-addable from Edit ›
    Factory…), navigation, device-local settings (kept) and the theme. The theme is the one 2.0 choice the replace
    overwrites; the release notes say so.
- **O-AW-ML (2.x step 5, 2026-11-25): MIDI learn for any continuous PARAMS path.** FX-gap-analysis "MIDI learn",
  CONTRACT_CHANGES "MIDI learn any param (2.x step 5)". The rules:
  1. **Model.** A mapping is `settings.midiLearn[<path>] = {cc, channel, min?, max?, invert?}`. The key is a §4 path in
     the current-song grammar (`slots.1.sends.reverb`, `fx.delay.feedback`). A path is learnable when its PARAMS row
     is numeric with a finite min < max and is not a switch, a choice, a whole-number step (octave, transpose, note
     range, touch.top) or the dynamic `slots.<i>.params.<key>` row (`shared/learn.js isLearnablePath`). The fixed
     LEARNABLE rows, their stored `{cc|note, channel}` and their behaviour are unchanged. New fields are optional; no
     SCHEMA bump; `migrate()` stays idempotent and keeps unknown ids and fields.
  2. **Scope: the mapping follows the current song.** `slots.<i>.*` acts on slot i of whichever song plays, `fx.*`,
     `drone.*` and `master.volume` on that song's own values. A song without slot i (or with it empty) is a no-op.
     This is the rule the UIA slot levels already use. Not chosen: binding a mapping to one song. That would need
     song-keyed ids and a second lookup, and per-song changes are what scenes are for. Easy to reverse: an optional
     `songId` field can be added later (migrate keeps unknown fields).
  3. **Value.** CC 0..127 runs from the mapping's min to its max (the row's when absent) along Edit's slider curve:
     2·pos³ for gains shown in dB, log for log rows (Hz, Q, times), else linear. `invert` runs it backwards. min > max
     is allowed. The result is clamped to the row. With no min/max/invert, a level is exactly the 1.x learned fader.
  4. **One CC, several params.** When the first mapping on a CC is a fader, every fader mapping on that CC moves (one
     knob opens the reverb send and the delay feedback together). A button mapping keeps the 1.x first-match rule.
     Skeptic C1: a CC or note holds either one button or any number of faders. A learn clears the mappings of the
     other kind (or another button) on that control and its overlapping channels, and it reports them.
  5. **Writes.** Through `store.set` (clamped), then the controller's store→engine diff, like a slider drag. So a knob
     edits the song (changed dot, Revert undoes it), as a learned level fader always has. Wheels stay live-only. A
     custom path writes at most once per 20 ms (`LEARN_WRITE_MS`) with a trailing write of the last value. The fixed
     rows are not throttled. A song switch drops a pending write, from the moment the store selects the next song
     (skeptic S1), and the knob picks up again there. Pickup (soft takeover) applies to every learned
     fader. A current value no CC stands for (release's null = the instrument's own) is taken over at once. Pedal
     hold runs on its slider's track, with 'natural' at the top (skeptic L1). A value outside the mapping's range
     picks up at the nearer end.
  6. **Perform Lock.** No learning under the lock: `controller.learn` refuses (`{error:'perform-locked'}`), turning
     the lock on cancels a pending learn, and Edit's menu does not open. Learned controls keep playing.
  7. **UI (provisional).** Edit: right-click, Ctrl-click or long-press a slider, fader or chip whose `data-bind` is
     learnable → Learn MIDI knob / Forget. Long-press is Chromium only: WebKit on iPad touch fires no `contextmenu`,
     so the iPad needs its own gesture before it ships (skeptic open item O1). Settings › Keyboards & MIDI › MIDI Learn lists the custom mappings under
     the fixed rows, with Learn and Remove. min / max / invert have no UI yet (store and controller only).

- **O-AW-PP (patch packs, 2026-11-25): auto-loading personal patch packs and a Song bank (FX-gap-analysis step 1,
  plus Ryan's "song settings bank" scope).** Layout and user-facing rules: `docs/patch-packs.md`. Interfaces:
  CONTRACT_CHANGES "Patch packs (2.x step 1)". Tier 2, and easy to reverse: everything sits behind the
  `'user-patches'` health feature and one optional `meta.packSongs` map, with no SCHEMA bump.
  1. **Identity.** `packId = <pack folder>:<file>`, plus `#<n>` (counting from 0) for an entry of an array file.
     Renaming the folder or the file makes a new song. Reordering an array re-keys its entries, so authors should
     append.
  2. **Once.** Every pack song the library takes in is recorded in `meta.packSongs` and never pruned. An auto song
     is added once, at the end of the library order, in no setlist. This mirrors `topUpFactory`'s version-gated
     "once".
  3. **Edit protection.** At write time the store records `sig = songFingerprint(song)`: a hash of every stored
     field except `id`, over key-sorted JSON. If the current fingerprint differs, the song was edited, and a newer
     pack version never overwrites it. Any persisted change counts, including mutes, levels and key. Undoing an
     edit by hand makes the song updatable again. If a future normaliser changes stored songs, they read as edited:
     the safe direction.
  4. **Update in place.** The rule is "content changed", not "mtime changed": the server's `hash` is over (schema,
     song, bank). An unedited song with a new hash is replaced under the same id, keeping its library position and
     setlists. This also happens on a Rescan while the song is current: Rescan is the player's own action. A
     touched file with no changes does nothing.
  5. **Delete memory.** A deleted pack song keeps its record, so it is never added or updated again. A pack folder
     that is gone changes nothing. A whole-library replace (restore, or O-AW-E5's pristine import) replaces `meta`
     too, so the packs are taken in afresh afterwards.
  6. **Pack writes are not edits.** Top-ups use the seed path, so an untouched factory library stays `pristine`.
     Its pack songs can be rebuilt from the files, so the pristine rules for backups and O-AW-E5 still hold. A
     Song bank add is the player's choice and does count as an edit.
  7. **Bank mode** (`pack.json` `"mode": "bank"`). These songs are never auto-added. **Add to library** copies one
     song with the same record, so rules 3 to 5 apply to it from then on. If the song is already in the library,
     Add returns it. Adding again after a delete is allowed, because it is an explicit request; top-ups still never
     bring it back. Switching a pack from bank to auto adds its unrecorded songs, and never ones that were deleted.
  8. **Bank metadata** `{title, artist, ccli?, originalKey, bpm, timeSig, tags[]}` sits beside `song` in the export
     envelope, so a plain song file imports as before. It is for browsing only and is never written into the song;
     the song body holds the key, tempo and time signature. Bad fields are dropped, and `title` falls back to the
     song name. Search matches every word in the title or artist, ignoring case and accents. The picker UI is
     provisional.
  9. **Gating.** `/api/health` advertises the feature only when a pack has `songs/*.json`. Without packs nothing is
     requested and the library is unchanged. The native shell (rig://) says `userPatches: false` until it serves My
     Samples. A muted second window reads but never writes.
  10. **Bad input.** Malformed, over-cap or future-schema entries are skipped with a warning. Other entries in the
     same file still load. A song that would overflow the 2 MB library cap is skipped without a record, so it is
     tried again later.

## D8: 1.1 ↔ 2.0 in one Chrome profile: fix in 2.0, plus a 1.1.1 patch (Ryan, 2026-11-25; review E5 M4)
- **The problem.** Switching back and forth between 1.1 and 2.0 in one browser profile hides each version's library
  in a backup key. After two round trips, both copies are pruned.
- **The 2.0 fix:**
  - a migration copy is never pruned;
  - a "Restore previous library" action;
  - a warning in the release notes.
- **The 1.1.1 patch.** 1.x refuses to overwrite a library with a newer schema, and offers to keep it.
- **Not yet approved: publishing the patch.** Pushing `main`, tagging and releasing 1.1.1 each still need Ryan's OK.
  Until then, the patch is prepared on a local branch.

## D9: The library size cap warns and still allows restores (Ryan, 2026-11-25; review E5 M3)
- **Saves.** A save that pushes the library past 2,000,000 characters warns but is not refused.
- **Imports.** An import or restore of the library's own backup is allowed up to 1.25× the cap.

## D10: A full browser storage refuses the save (Ryan, 2026-11-26; review D8-D9 K2)
- When storage is completely full, 2.0 refuses the save. It warns and keeps the last good save. It never deletes a
  distinct kept library to make room.

## D11: 1.1.1 is approved to publish, and it also exports 1.x's per-machine settings (Ryan, 2026-11-26)
- **Approved.** Ryan approved pushing `main`, tagging `v1.1.1` and the GitHub release that release.yml makes.
  This is a one-time override of the pre-push guard, for `main` and that tag only.
- **Order.** The release waits until the settings export below is built, reviewed and green on main's `test.yml`.
- **Settings export.** 1.1.1 also writes the device-local settings into its backups and exports, and 2.0 imports them.
  - Covered: touch curves, click, MIDI clock, hotkeys, MIDI and audio devices, the pad folder, menu-bar mode and the
    rest.
  - Not covered: settings that only make sense on the same machine, which is the reason they were device-local.

## D12: The chart view matches through the relative key (Ryan, 2026-11-26; chart-view review V1/O2)
- An Em chart on a song set to G lines up with the G drone. The chart header may show "Key Em".

## D13: 2.x effects work waits for any engine change until 2.0 ships (Ryan, 2026-11-26)
- FX-gap steps 2–4 change the web engine, which is the golden oracle. They start after the 2.0 release:
  - 2: delay sync values and a feedback high-pass;
  - 3: per-slot velocity ranges;
  - 4: one wheel driving several targets.
- Steps 1 and 5 need no engine change and are in progress now:
  - 1: patch packs, with the song settings bank folded in;
  - 5: MIDI learn for any parameter.

## D14: Design philosophy: single sound at the desk comes first (Ryan, 2026-11-26)
- See native/docs/DESIGN_PHILOSOPHY.md.
- **Priorities:**
  - daily desk practice and play-along with one sound;
  - worship nights with one sound all night;
  - song switching as secondary, kept in the background.
- **Main screen:** one sound plus its quick tweaks:
  - pad blend;
  - reverb;
  - tone;
  - transpose and sustain/pad hold.
- **Sound switching:** a full sound browser.
- **Menu bar:** a mini Perform.
- **iPad:** mirrors the Mac in landscape and portrait, as a standalone rig.
- **Recording ideas:** moves to 2.y, after the instrument controls get simpler.

## D15: Modular UI; all sounds are equal instruments (Ryan, 2026-11-26)
- There are no role labels outside the instrument chooser: no Keys/Pad/Extra/Bass and no "pad underneath".
- Every layer is the same instrument card, and the shared cards sit beside the layers.
- Cards can be arranged: show/hide, reorder and resize, with the layout saved.
- Perform, the menu bar and the iPad all use the same modules.
- Each card is a self-contained component.
- This supersedes the role-specific "Pad underneath" card in the first Perform design pass.
- Details are in DESIGN_PHILOSOPHY.md, "Modularity".

## D16: Perform v6 direction: the instrument strips are the main screen (Ryan, 2026-11-26)
- Mockup: `native/docs/design/mockups/perform-v6.html` (artifact "Perform v5 mockups"). Ryan: "looks like something
  i will use". It replaces the v3/v4 card layouts; the open v3/v4 questions lapse unless they come back.
- **Strips fill the stage**, Sunday Keys-style. Each keeps today's channel strip: ON tile, vertical fader + meter,
  dB, the 2×2 Space / Echo / Octave / Sustain buttons, Change and ⋯ (Earlier, Later, Duplicate, Open in Edit,
  Remove). Colours go by position, never by kind of sound (D15).
- **More than 5 instruments scroll sideways** at the 5-across width, with a row of name pills that shows which are on
  screen and jumps on tap.
- **Left sidebar:** a Quick button (today's Quick sheet: This song / This Mac / If something's wrong, opening over the
  strips so nothing reflows) above today's wheel column (wheel, what it drives, Swell, pedal).
- **Right sidebar:** one module at a time as tabs, collapsible to an icon rail; ⋯ chooses and orders the modules
  (Drone, Setlist, Notes, Tone, Snapshots; Chart in 2.1, now 2.0: D33). Drone keeps today's key grid, Synth /
  My Pads and Keep across songs.
- **Song bar** holds key, Transpose and the Space room; snapshots get their own row with Update / Save as new.
- **Kept from today:** the bottom keyboard (range bar per instrument, key letters, held notes), Revert / Fade out /
  PANIC / Lock, and the menu bar popover unchanged.
- **The right sidebar is resizable** (Ryan, same day): drag its left edge, between 200 px and 62 % of the stage;
  dragging below 200 px folds it to the rail. Strips never shrink below 150 px; past that they scroll.
- **The snapshots row folds** (Ryan, same day): ⌃ folds it into one "Snapshot: <name> ▾" chip in the song bar
  (gold dot when edited); ▾ brings the row back. With it and the right sidebar folded, the strips get the most room.
- **Chart placement is the player's choice** (Ryan, same day): on the stage (instruments become live mini faders) or
  as a sidebar tab; "⇥ Sidebar" / "⤢ Stage" in the chart header switches it, remembered per device.
  Mockup: `native/docs/design/mockups/chart.html`.
- **Chart text size is one tap away, in percent** (Ryan, same day): an always-visible small A / % / big A group
  steps 50 · 60 · 75 · 90 · 100 · 110 · 125 · 150 · 175 · 200 % of a default size (100 %; the sidebar opens at 75 %);
  tapping the % (or ⌘0) goes back to 100 %. **Fit** picks the biggest step whose longest line fits the width; pinch,
  ⌘+ / ⌘− and ⌘-scroll work on the chart with a brief "Text 150 %" readout. Remembered per device (as today).
  Implementation note: the hidden chart code stores a px index (CHART_FONT_STEPS); it moves to a percent of a base.
- Still open: whether "you play C" moves into the new song bar (proposed, not yet drawn).

## D17: Song bank: a browser over the stage; Try it replaces the sound (Ryan, 2026-11-26)
- Mockup: `native/docs/design/mockups/song-bank.html` (artifact "Song bank mockups"). Ryan: "looks good".
- Opens over the stage (keyboard row and PANIC stay live) from **Setlist › + Add song › From the Song bank** and
  from **Settings › My Samples** (replacing today's plain list there). Filters: search, key, tempo, feel tags, packs;
  a "Song bank | My library" toggle reuses the browser for the player's own songs.
- **Try it replaces** what is playing, as a trial: nothing is saved, and a banner offers Keep it (add to library),
  Add to setlist, or Back to the previous song (restored exactly, like Revert).
- Data is the existing O-AW-PP bank metadata; no schema change is implied by the design.

## D18: Each instrument's edit has a short category list (Ryan, 2026-11-26)
- Mockup: `native/docs/design/mockups/edit.html`, tabs "Instrument · …" (artifact "Edit mockups").
- In Edit, the selected instrument's panel gets a category list on its left: Sound, Tone EQ, Range, Touch, Sustain,
  Space & Echo, Advanced. Each row shows its current setting under the name and a dot when it changed since the song
  began; the chosen category fills the middle, the Perform strip stays on the right. On iPad portrait the list
  becomes a row of tabs. Purpose: always visible what is being edited.
- **Range uses a real keyboard** (Ryan, same day): Edit › Range shows an 88-key keyboard (A0–C8) with the
  instrument's range as one coloured bar with a handle at each end; keys outside it are dimmed. "Set lowest / highest
  by playing" and the note boxes stay.
- **The range colours on Perform's keyboard are draggable** (Ryan, same day): each instrument's bar above the bottom
  keyboard has a handle at each end; dragging shows "Sub Bass · C2–C5" and sets that instrument's range. Same for
  every screen with the bottom keyboard. Snaps to keys; touch targets are 34 px despite the thin bars.
  **On iPad, tap the instrument first** (Ryan, same day): its strip gets an outline and "changing range", only its
  bar is grabbable (26 px handles), the others dim; tap another instrument to switch, tap the keys to finish.
- **Drone, Effects and Master use the same category list** in Edit: Drone (Key & sound = the sidebar's Drone
  module, My Pads, Behaviour), Effects (Space, Echo, Sends table), Master (Volume & output, Master EQ, Glue, Wheels &
  pedal). The safety limiter and pitch-wheel target in the mockup are proposals to check against the engine.
- (An earlier reading, a per-instrument edit sidebar on Perform, was reverted at Ryan's request.)

## D19: The v6 UI is built in 2.0 (Ryan, 2026-11-26)
- Ryan chose to build the redesigned UI (D16–D18, charts and song bank designs) in 2.0, not 2.x: 2.0 waits until
  it is built and tested. Design continues in this order: finish Edit (Drone, Master, Effects), Settings, MIDI
  Learn + Arrange + dialogs, edge states + a themes check. A build plan follows the designs.
- **Final UI changes wait for Ryan's Mac** (back in about a week from 2026-11-26): the mockups are proposals until he
  has seen the real thing on his machine. Work in the meantime can prepare (plan, components behind a flag), but
  nothing replaces today's UI before then.

## D20: MIDI Learn moves stick; the Revert button undoes them (Ryan, 2026-11-26)
- Answer to lane-learn's open question: "revert with revert button, keep unchanged otherwise". Read as: a learned
  knob's move stays (like any on-screen change) and Revert undoes it. That is lane-learn's O-AW-ML rule 5 as built
  (a knob edits the song through store.set: changed dot, Revert undoes, wheels stay live-only), so lane-learn needs
  no change for this. (An earlier wording of D20 said "live only, song unchanged"; corrected here. Ryan to confirm.)

## D21: Settings design approved (Ryan, 2026-11-26)
- Mockup: `native/docs/design/mockups/settings.html` (artifact "Settings mockups"). Ryan: "something like that is
  fine. just easy to navigate and use". Category list with each category's current state, a search box, MIDI Learn
  and Perform layout as categories, the Song bank entry in Sounds & Samples, theme previews. Guiding rule for the
  build: easy to navigate and use beats completeness on screen.

## D22: Build the v6 UI now; finishing touches before Ryan is back; then 2.0 (Ryan, 2026-11-26)
- "you can build the ui first, and we can work on finishing touches before i get back before releasing 2.0".
- Plan: `native/docs/lanes/UI6-build-plan.md` (U1–U9). Built behind `settings.uiV6` (true or absent, like
  chartView) so today's UI keeps working and stays the default until Ryan flips it after seeing it on his Mac (U9,
  tier 1). Builder then skeptic per task; flag-off purity is a gate.
- No 1.2 with the new UI (Ryan, same day): it depends on 2.0-only pieces (UIA slots, patch packs, Cue-then-Go,
  MIDI learn any param). The new UI ships in 2.0.

## D23: v6 Perform answers: tap PANIC/Lock, move instruments, metronome in the sidebar (Ryan, 2026-11-26)
Answers to the U1 builder's questions (UI6-U1 review O1/O2):
1. **PANIC and Lock go back to a tap**, as today (the 600 ms hold from the mockup is dropped). Esc / ⌘. unchanged.
2. **Duplicate puts the copy next to the original, and instruments can be dragged around** (also ⋯ Earlier / Later).
   This is a real change of the song's slot order (v4 question 1, option a). Needs store API: insert a slot after i
   and move a slot from → to, carrying everything slot-indexed with the instrument (scenes' slot levels, wheel
   targets, the instrument's own fields). Tier 2 (orchestrator): MIDI-learn mappings stay **positional**
   (`slots.<i>.*` = the i-th strip of whichever song plays, O-AW-ML rule 2), so a learned knob keeps moving "strip
   1" after a reorder; colours also follow position (D15). To revisit if Ryan expects knobs to follow an instrument.
3. **The metronome click and the "Loading…" state go in the right sidebar**: a Metronome module (click on/off,
   tempo, Tap) and the song's load state shown in the sidebar (Setlist rows already mark loading songs; the current
   song's "Loading n of m" goes in the sidebar header).

## D24: More v6 answers (Ryan, 2026-11-26)
1. **Lock does not block snapshots**: Save / Update stay live under Lock (as today's Quick sheet).
2. **A range drag is heard while dragging**: write the range during the drag (throttled, e.g. ≤ 1 write per 50 ms,
   plus the final value on release), so the split is audible live. Supersedes U2's write-on-release.
3. **Tap the instrument first on every pointer**, Mac mouse included (U2's coarse-pointer pick mode becomes the
   only mode on Perform; Edit › Range keeps its single live bar).
4. **A new song from the setlist's "+ Add song" is not selected** (as U3 built).
5. **Notes / Setlist in the song bar only open the sidebar**, never close it (as U3 built).
6. **The drone's Bright / Move show a percentage** beside the word, as today's card.
7. **Esc in range-pick mode** (UI6-U2 review O2; Ryan: "go with what you think", orchestrator tier 2): Esc finishes
   the pick, like every other open overlay in today's app (Esc closes what is open first; the next Esc panics).
   ⌘. / Ctrl+. always panic at once, and the on-screen PANIC is a tap (D23). Reason: one consistent Esc rule across
   the app; a stuck note costs one extra key press, never a lost edit.
   Ryan: "or add to settings" → a setting **Settings › Keyboards & MIDI › "Esc always panics"** (off by default =
   the rule above; on = Esc panics at once even with a pick, popover or sheet open). Per device, not in the library.

## D25: Snapshots stay today's scenes; a snapshot can have a name (orchestrator, tier 2, 2026-11-26; UI v6 U7c)
- Answer to UI6-build-plan "Open questions carried into the build: Snapshots vs today's scenes", for the Save snapshot
  dialog (mockup `native/docs/design/mockups/dialogs.html` "Save snapshot").
- **What a snapshot holds is unchanged:** today's scene (`shared/scenes.js`): each instrument's level and ON / OFF, the
  drone's level, and the wheel's position when the song routes the wheel. Not Space / Echo, octave, sustain, range, or
  the drone's ON / key / sound. The dialog's "It keeps" list says exactly that, and what is not kept.
- **New: an optional `name` per scene.** A string, whitespace folded and trimmed, at most 40 characters
  (`SCENE_NAME_MAX`; longer is cut there, by code point); absent = "Scene n", as today. The normalizer drops anything
  else (not a string, empty). A scene with only a name is still unusable (dropped). No SCHEMA bump; `migrate()` keeps
  it and stays idempotent; export / import and slot moves keep it. `controller.scenes.save(n, {name})` sets it;
  without `name` an existing scene keeps its own (Quick's Save scene n and the row's Update never drop it).
- Shown in the v6 snapshots row's chips and the folded "Snapshot: <name>" chip. Today's UI (flag off) still says
  "Scene n".
- **Still open for Ryan:** widening what a snapshot holds (the mockup's "Instruments: … Space / Echo, octave,
  sustain", "Drone: on, C major", "Space & Echo: Hall, dotted 8th"). That is a separate decision: it changes what a
  scene change does to the sound (a reverb or drone change mid-song can restart or retune things), so it is not part of
  U7c. Easy to reverse: the name is one optional field.

## D26: Answers to the 26 Nov summary's open questions (Ryan, 2026-11-27: "1-5 yes sure")
1. **Snapshots also remember Space, Echo and the drone** (widens D25 / today's scenes). Scope for the build (to be
   designed and reviewed): per instrument its Space and Echo sends, the song's Space room and Echo choice, and the
   drone's on/off, key and sound, on top of today's levels / ON tiles / drone level / wheel. Optional fields in each
   scene (no SCHEMA bump; an old scene without them keeps today's meaning: those settings stay as the song has them).
   A snapshot change must not restart a voice or cut a sound (glide what can glide; a drone key change crossfades
   as today's key change does). "It keeps" in the Save snapshot dialog lists the new items.
2. **Range bars are draggable in Edit too** (D18 "every screen with the bottom keyboard"), with Perform's guards
   ported (pick first, live throttled writes, restore on every cancel path).
3. **Lock: a tap locks, unlocking needs a hold** (as built).
4. **Song bank: tempo bands < 80 / 80–114 / ≥ 115 BPM, Feel matches any chosen tag** (as built).
5. **Start here card under the song bar; the portrait top bar hides the meter and the idle clock** (as built).

### D26.1a: a snapshot's drone follows the key played; a chosen key is optional, relative (2026-11-27; U-SNAP)
- **Default:** a snapshot keeps no drone key. Its drone plays the key the song is played in (`song.hearIn` / `minor`),
  so an Easy Transpose or a key-grid change of the song moves every snapshot's drone with it.
- **Optional:** a key chosen for the snapshot in the Save snapshot dialog (Save as new / Update), stored as
  `drone.keyShift = {semis 0..11, minor?}` above the song's key (`minor` absent = the song's own major / minor).
  While such a snapshot plays, the key grids (sidebar Drone module, today's Perform card, the bus' droneKey) move
  that key on top of it (transient, kept by Update); without one they change the song's key as before.
- **Why not absolute** (the builder's first cut): an absolute key would not follow an Easy Transpose (a different
  singer), and a relative key captured on every save would turn "tap D, Save, tap back to C" into "the song's key".
  Choosing the key explicitly avoids both.

## D27: After Mac/iPad 2.0: iPhone 2.0, then Windows 2.0 (Ryan, 2026-11-27)
- **Order:** Mac/iPad 2.0 first; then iPhone; then Windows. No building before Mac/iPad 2.0 ships; plan now.
- **iPhone = both:** a full instrument on the phone (own audio, USB-C / Bluetooth MIDI, phone-sized UI from the same
  modules, D15) AND a remote for a Mac on the same network (song, drone, master, PANIC; extends the menu-bar
  popover's bus).
- **Windows = same sound as the Mac:** a native shell around the 2.0 core (not the 1.x Electron web engine).
- Plan doc: `native/docs/lanes/NEXT-PLATFORMS.md` (iPhone layout mockups + Windows options comparison).

## D28: Windows 2.0 ships as a download from the website (Ryan, 2026-11-27)
- **Channel:** a direct download (installer from the site / GitHub Releases), not the Microsoft Store. Answers
  NEXT-PLATFORMS-windows §7 question 1.
- **Signing:** not decided; the default is unsigned at first, which means Windows SmartScreen shows "Windows protected
  your PC → More info → Run anyway" on first launch until the file builds reputation. A paid signing route (Azure
  Artifact Signing ≈ $120/yr) can be added later without changing the channel. Uploading a release stays tier 1.

## D29: iPhone: remote from the XR up; instrument mode only if Ryan's iPhone 14 runs it properly (Ryan, 2026-11-27)
- **Remote mode** runs on every iPhone from the XR (iOS 17.5, the iPad's target). It has no audio engine, so 3 GB
  phones are fine.
- **Instrument mode** is gated on a test on Ryan's iPhone 14 (6 GB): full 2.0 engine, a heavy song, a 30-minute set
  with no dropouts and no memory kill. If the 14 fails, the iPhone app ships remote-only and instrument mode stays
  planned until phone hardware catches up.
- Tier 2 (mine, from this): build order is remote first, then a 1–2 day engine spike on the 14 before any phone
  layout work. If the 14 passes, instrument mode turns on per phone at runtime from a measured RAM floor
  (`ProcessInfo.physicalMemory`, the floor set from the 14 and E6); phones below it see remote only. The 3 GB
  instrument tier (≈ 3–5 agent-days) is dropped.

## D30: iPhone 2.0 ships remote-only (Ryan, 2026-11-27; supersedes D29's iPhone-14 gate)
- The iPhone app is a remote for the Mac (song, drone, master, PANIC, snapshots), iPhone XR and later, iOS 17.5.
- No instrument mode, no engine spike on the iPhone 14, no phone instrument layouts in 2.0. Instrument mode stays
  open for a later version when phone hardware improves (D27's "both" is deferred, not dropped).
- Effort ≈ 11–17 agent-days [E]; still after Mac/iPad 2.0 ships (D27).

## D31: Start the after-2.0 work as soon as the 2.0 work Claude can do is done (Ryan, 2026-11-27)
- Replaces D27's "no building before Mac/iPad 2.0 ships". The trigger is: every 2.0 item that does not need Ryan
  (his Mac review U9, the release itself, hardware checks) is merged and green.
- 2.0 queue still first: U8b themes, U-SNAP, U-EDITRANGE, polish batch 2, the core3 CI flake, Lane E2 leftovers,
  Lane R (release notes, README/site, release checklist; publishing stays tier 1).
- Tier 2 (mine), how the after-2.0 work may land without risking 2.0 (it is cut from v2-native):
  1. **Windows CI + tree fixes (W1–W11):** merged to v2-native only with fixtures byte-identical and ctest green on
     g++/clang++-20/ASan; the new windows-2025 job may fail without blocking.
  2. **Mac command bus, then the iPhone remote (D30):** additive, behind a hidden flag / a new target; flag-off
     purity probes identical; nothing visible in 2.0.
  3. **Lane P build scripts** (no audio in git, no uploads: uploading stays tier 1).
  4. **Held until 2.0 is tagged:** anything that changes the sound engine or the golden oracle (FX steps 2–4, D13),
     and work that needs hardware (E6 iPad memory, Windows audio/MIDI, iPhone on a device).

## D32: A colour-blind setting in Settings (Ryan, 2026-11-27)
- Ryan: "make color blind settings toggleable in settings". Answers the U8b review's O3 (the lighter Bass narrowed
  Extra/Bass lightness separation for deutan viewers).
- Tier 2 (mine), the shape: Settings › Look › **Colour-blind colours: Off (default) / Red–green / Blue–yellow**.
  Per device (like `escPanics`), not in the library or song exports.
  - On, it recolours the 16 instrument colours (`--slot-0..15`: strips, ON tiles, range bars, Edit cards, chooser) in
    every theme, day and night, with a palette chosen for that type: neighbours separated by lightness as well as
    hue, each colour still ≥ the theme's contrast rules (ui-v6-themes audit), checked with a CVD simulation
    (Machado 2009) for the chosen type.
  - It also adds a non-colour cue: each instrument's number on its range bar and strip tab, so no colour is the
    only way to tell two instruments apart.
  - Applies to the new UI and today's UI (themes are shared). Off = exactly today's colours (purity: no change).

## D33: The chord chart ships in 2.0 (Ryan, 2026-11-27: "move chord chart to 2.0"; replaces D7's "2.1")
- In 2.0: D7 step 1, the chord-chart view (paste / import ChordPro or plain chords, transpose follows Easy Transpose,
  auto-scroll, text size in %, on the stage or in the sidebar per device: U7b). PDF attachments (D7 step 2) and real
  notation stay after 2.0 unless Ryan moves them too.
- Tier 2 (mine), how it ships (task C-SHIP):
  - `settings.chartView` stops being hidden: absent = on, `false` = off. Settings › Perform gets "Chord charts"
    (on / off). The v6 Chart sidebar module, Edit's Chart button and today's Chart toggle show by default; the
    "Chart · coming in 2.1" placeholders go.
  - Fix before shipping (chart-view review): O1 PANIC must stay reachable while the import / Edit chart dialog is
    open (it is covered today; ⌘. works); O4 `duplicateSong` / `addSong` check `LIBRARY_MAX_CHARS`; O7 the over-1 MB
    message; O3 the Chart toggle meets 44 px on touch.
  - The flag-off purity probes change meaning: "chart off" is now an explicit `false`; with charts on, nothing
    loads until a song has a chart or the Chart module is opened (lazy module load as today).
  - The chart's look stays part of Ryan's Mac review (U9) with the rest of v6.
  - **Note (orchestrator, tier 2, 2026-11-27; C-SHIP skeptic): O4 follows D9.** An add / duplicate past 2,000,000
    characters warns (the same warning as any save past the cap) and goes through; it is refused only if it would
    take the library past the restore cap (1.25× = 2,500,000), so the library's own backup always stays restorable.
    The first cut refused it past 2 MB, which contradicted D9. CONTRACT_CHANGES "C-SHIP (D33)" O4.

## D34: A browser remote for old phones, more stripped down than the iPhone app (Ryan, 2026-11-27)
- Ryan: "sure add browser remote. even more stripped down than the phone app". Also settles the native floor: the
  App Store iPhone remote targets iOS 15 (iPhone 6s / SE 1st gen and later; Xcode 26 / App Store minimum), not the XR.
- Tier 2 (mine), the shape:
  - **What it is:** the Mac app serves one small page on the local network (off by default; Settings › Remote shows
    the address and a QR code and a pairing code). Any phone's browser opens it: old iPhones, Android, a tablet.
  - **What it does (only):** the song name and snapshot name; Previous / Next song; Previous / Next snapshot; PANIC;
    drone on / off. No levels, no Edit, no setlist editing. The Mac stays in charge; Lock blocks everything but PANIC.
  - **Built for old browsers:** one HTML file with ES5 script and plain CSS (no modules, no build step), plain
    WebSocket, no web fonts; target Safari on iOS 12 (iPhone 5s / 6) reliably, iOS 7 (iPhone 4) best effort,
    Android Chrome 50+. Falls back to polling if WebSocket fails.
  - **Same command bus** as the iPhone app and the menu-bar popover; pairing with a short code; local network only.
  - **Order:** after 2.0, with the Mac command bus (D31 item 2), before the iPhone app. Effort ≈ 3–5 agent-days [E].

## D35: Every 1.x Mac feature is in the native 2.0 app before 2.0 ships (Ryan, 2026-11-27: "Build all before 2.0")
- Found by Lane R (code reading): the native Mac / iPad app lacks My Samples, patch packs and Song bank content, the
  GarageBand / Logic importer, My Pads, menu-bar mode (mini panel), global shortcuts, the update check, Open at login,
  keeping the screen awake and most of the Rig / Help menus; MIDI input (B1, lane NMA), export / import of files
  (B2) and a native release build (B3) are blockers handled separately.
- All of these are built before the 2.0 tag (tier 1 answered). Estimate 12–20 agent-days [E]. Each is a lane with a
  builder and a skeptic; iPad equivalents where they make sense (Files picker / security-scoped bookmarks for folders;
  no menu bar or global shortcuts on iPad).

## D36: After-2.0 work runs alongside the 2.0 work (Ryan, 2026-11-28: "Interleave now")
- Ryan wants the after-2.0 things released around when 2.0 is. Of the box's two heavy slots, one keeps 2.0 moving
  (the D35 native-gaps lanes and their reviews, release prep) and the other takes after-2.0 work. 2.0 finishes later
  than it would with both slots; the rest arrives close behind it.
- Tier 2 (mine), order for the after-2.0 slot: (1) Windows CI + the W1–W11 tree fixes (land on v2-native only with
  fixtures byte-identical, D31); (2) the Mac command bus, then the browser remote (D34); (3) the iPhone remote app
  (D30, iOS 15 floor); (4) Lane P sound-pack build scripts (no audio in git, no uploads); (5) Windows WebView2 shell.
- Unchanged: D13 — FX steps 2–4 change the web engine (the golden oracle) and still wait for the 2.0 release; and
  anything that needs hardware Claude can't reach (a Windows PC, an iPhone, Ryan's App Store account) waits for Ryan.

## D37: 2.0 ships as a website download only; no App Store for now (Ryan, 2026-11-28)
- The Mac app: the ad-hoc signed zip / dmg from release-native (N10) on the website / GitHub Releases, like 1.x
  (macOS asks "Open Anyway" on first launch). No Apple Developer Program membership ($99/yr) for now, so no
  notarization, no TestFlight, no App Store.
- Consequences (mine, tier 2): no App Sandbox work, no bundle-ID changes, the update check stays. The iPad app (and
  later the iPhone remote) can't be installed from a website without a paid membership: Ryan installs it on his own
  devices from Xcode with his free Apple Account (MAC_CHECK step 5); from memory such installs expire after about
  7 days and need a re-install [U]. The browser remote (D34) needs no install at all.
- Revisit universal purchase / the App Store after 2.0 if Ryan wants it (notes: universal purchase needs one bundle ID
  across platforms; the Mac App Store needs App Sandbox, ~2–4 agent-days [E]).
- WebKit SPIs the app uses (lane PL8, skeptic S11): private API. Fine for the website download (notarization doesn't
  scan for it, and 2.0 isn't notarized anyway); an App Store build would have to drop or replace each one. Every call
  checks `responds(to:)` first and skips the switch when WebKit lacks it. Add a row when adding one.
  - `-[WKPreferences _setPageVisibilityBasedProcessSuppressionEnabled:]` (RigHost.swift `setProcessSuppression`,
    lane PL8): the main page out of WebKit's visibility-based process suppression while the remote or a plugin is on
    (D39 gate). The getter `_pageVisibilityBasedProcessSuppressionEnabled` is read by the self-test only.
  - `-[WKPreferences _setPeerConnectionEnabled:]`, `_setMediaStreamEnabled:`, `_setMediaDevicesEnabled:`,
    `_setScreenCaptureEnabled:`, `_setDNSPrefetchingEnabled:` (RigPluginRunner.swift `setters`, lane PL2): off in
    plugin views.
  - `+[WKPreferences _features]` and `-[WKPreferences _setEnabled:forFeature:]` (RigPluginRunner.swift, lane PL2):
    WebTransport, link preconnect and the other `featuresOff` web features off in plugin views.
  - `-[WKWebView _webProcessIdentifier]` (RigPluginRunner.swift `pid(of:)`, lane PL2): a view's WebContent process
    (the plugin watchdog's kill, the check that a plugin has its own process, the self-test).

## D38: 2.0 and later are licensed PolyForm Noncommercial 1.0.0 (Ryan, 2026-11-28: "polyform then", "for 2.0")
- From 2.0 on (the `v2-native` line: Mac, iPad, the remotes and Windows), the code is PolyForm Noncommercial 1.0.0:
  free to use, change and share for any noncommercial purpose (charities and churches, schools, personal use), not
  for commercial use. 1.x (`main`, releases up to 1.1.1) stays GPL-3.0-only; those releases can't be relicensed.
- Unchanged: the samples keep their own licences (Salamander CC BY 3.0, VSCO CC0, Musyng Kite CC BY-SA 3.0, in
  LICENSES.md), the fonts OFL 1.1, third-party code its own permissive licences.
- The one commit by another GitHub account (ilomacht, cf6e15f) is Ryan's own account (Ryan, 2026-11-28), so every
  copyright holder of this line is Ryan; no rewrite.
  Windows (D27/D28): everything planned works under PolyForm except the ASIO SDK's GPLv3 option; Windows 2.0 uses
  WASAPI only, and ASIO waits for Ryan to sign Steinberg's own licence if he wants it. Ryan (2026-11-28): "ship with
  wasapi for now, slot in asio if it turns out to not be good" — the Windows audio host keeps ASIO as a drop-in
  backend behind the same interface, decided by a test on a real PC with Ryan's interface. Outside contributions from now
  on need the contributor's agreement to PolyForm (CONTRIBUTING note). Not legal advice; Ryan may want a lawyer's look.

## D39: Rig works with SetFlow, in 2.1 (Ryan, 2026-11-28: "sure in 2.x", then "make this 2.1")
- Rig 2.x gets a SetFlow follower: a read-only client of a SetFlow host's LAN WebSocket (role "musician") that follows
  the MD's song, key, section, vamp, end and setlist through `controller.*` (BACKLOG 2.x "SetFlow follower").
- Not 2.0. Built after the Windows work in the after-2.0 slot (see below).
- Protocol-level interop only: SetFlow (andteklin/setflow, read at 741b972) has no LICENSE file, so no code is copied.
  Its message format is a prototype's; re-read it when the lane starts and pin the version it was built against.
- Ryan (2026-11-28) adds two parts to D39: Rig as a SetFlow controller (its pedal/pads send NEXT/REPEAT/VAMP/JUMP/END),
  and importing a SetFlow setlist's songs into Rig (songs + setlist with key and tempo; chart later). Same lane,
  follower first, then import, then controller.
- **D39 is 2.1** (Ryan, 2026-11-28: "we can make this 2.1 if nothing else is planned for 2.1"). Checked: nothing else
  was planned for 2.1 (D7's chart moved to 2.0 by D33; the other after-2.0 items carry no version). So (mine, tier 2):
  the SetFlow lane goes first in the after-2.0 slot (D36), ahead of Windows CI, the browser remote and the iPhone
  remote, which ship in a later 2.x when ready. **Overridden (Ryan, 2026-11-28: "no do windows stuff first"):** the
  after-2.0 slot runs Windows (CI + W1–W11, then the WebView2 shell) first, then the SetFlow lane, then the Mac
  command bus + browser remote and the iPhone remote. SetFlow stays the 2.1 feature set; Windows ships when it's ready. 2.1 = follower + setlist import + controller, plus the ChordPro chart
  import if it fits; FX steps 2–4 (D13) may also land in 2.1 if done in time, but don't hold it.

## D40: Windows, the iPhone remote and the browser remote are 2.0 work (Ryan, 2026-11-28: "make windows, phone, etc 2.0 level")
- They are no longer "after 2.0": they count as 2.0 work with the same priority as the D35 Mac lanes, and both heavy
  slots (D36's split is retired) take them in turn with the 2.0 lanes.
- Release (Ryan, same day, "Mac/iPad first"): 2.0 ships for Mac/iPad when that is ready; Windows (D27/D28, WASAPI per
  D38) and the remotes (D30/D34, needing the Mac command bus) follow as 2.0.x releases, not 2.1. Windows needs Ryan's
  real-PC test before its release.
- Order in the slots (mine, tier 2): Mac/iPad release blockers and D35 lanes first, interleaved with Windows CI +
  W1–W11 → Windows WebView2 shell, and the Mac command bus → browser remote → iPhone remote.
- Priority (Ryan, 2026-11-28: "browser remote > iphone remote > windows in that order"): the Mac command bus →
  browser remote first, then the iPhone remote, then Windows (CI + W1–W11 → WebView2 shell). The Mac/iPad 2.0 lanes
  still come first; the 2.0.x releases go in the same order.
- 2.1 stays the SetFlow work (D39), after those. FX steps 2–4 (D13) still wait for the 2.0 tag.

## D41: Sunday Keys gaps go on the 2.x list; a personal one-button Sunday Keys import tool (Ryan, 2026-11-28)
- BACKLOG 2.x gets the three gaps from the Sunday Keys comparison: multiple audio outputs, an arpeggiator + Easy Chord,
  and plugin hosting (AU/AUv3; VST3 later). Not 2.0; Arp/Easy Chord touch the engine, so after the 2.0 tag (D13).
- "A separate import sunday keys sounds plugin in one button for our personal use": built as a separate tool, kept out
  of this repository and every build (mine, tier 2: the safest reading of "personal use"), writing into My Samples.
  Plan in native/docs/lanes/SUNDAY-KEYS.md §4; first step is checking the installed formats in the Mac session.

## D42: Multiple audio outputs and per-layer keyboard assignment are 2.0 (Ryan, 2026-11-28: "yes")
- Two 2.0 lanes, specified in native/docs/lanes/IO-2.0.md:
  - **OUT:** each layer, the drone and the click get an output pair, and each pair carries its own effects.
  - **KBD:** each layer gets a Keyboard (by name) and a Channel; absent means Any.
- Both change the engine, so in 2.0 they are native only (Mac first); the Chrome version hides the pickers.
  - The web engine stays frozen until the 2.0 tag (D13).
  - Correction to what I first told Ryan: KBD needs an engine change too, because `noteOn` tracks notes by number only.
- The iPad gets multichannel output in 2.0.x. Windows gets both with its host.
- With nothing set, the native output must stay bit-for-bit what it is today, so the fixtures don't change.
- Both need Ryan's hardware test: an interface with more than 2 outputs, and two keyboards.
- Two copies of Rig at once stay unsupported: the second window is muted and read-only (H2).

## D43: Touch: Pianoteq-style keyboard calibration and dynamics in dB, in 2.0 (Ryan, 2026-11-28: "put these into 2.0")
- Two parts, specified in native/docs/lanes/IO-2.0.md "Lane TOUCH":
  - A per-keyboard multi-point calibration curve, applied in the controller. It reads and writes Pianoteq's text format
    and has a five-step assistant (silence, p, mp, f, fff).
  - Dynamics shown in dB, with the limit raised to about 60 dB for multi-layer instruments (today at most 30 dB).
- No `app/js/engine` code change; with nothing set, the sound is unchanged.
- Why: on his FP-10, soft notes are too loud (the built-in span is only 10 dB) and hard notes don't get louder (the
  fit puts full level at the median hard note).
- Ryan to try first: FP-10 Key Touch Light, and Dynamic range at max. Unverified on his FP-10.

## D44: 1.1.2, a quick 1.x touch fix pushed to main by the cloud (Ryan, 2026-11-28)
- Ryan: "there should be some changes that we can make for a quick 1.1.2 for touch", then "automatically push to main
  and give me link to one click release".
- Contents:
  - Fit to my touch reaches full at the 90th-percentile hard note, not the median.
  - Range goes up to 6×: pianos widen downwards only, to 60 dB, with the top unchanged; single-layer sounds stop at 3×.
- Range ≤ 3 and existing curves sound unchanged.
- The rule exception (Tier 1, Ryan's own words): for this release the cloud may fast-forward `main`. It still never
  tags or releases; Ryan publishes v1.1.2 from GitHub's release page, which creates the tag and builds the files.
- 2.0 lane TOUCH (D43) uses the same Range formula, so a 1.1.2 backup sounds the same in 2.0.


## D45: The Mac command bus and the browser remote live in rig_hostkit (remote lane, tier 2, 2026-11-28)
- Shape for D34 (plan: `native/docs/lanes/REMOTE.md`). Bus validation (a C++ port of `shared/bus.js` with main.js's
  64 KB / 4 KB caps), the remote's pairing, rate limits, Lock gate and its HTTP / WebSocket server are C++ in
  `native/core/src/hostkit` (`rig_bus.h`, `rig_remote.h`), tested on Linux; Swift only switches it on, feeds it the
  bus state and the page, and passes commands to the page.
- Off by default; local-network peers only; pairing with a 6-digit code that buys a 128-bit token kept in memory only
  (an app restart, the remote off or "Forget phones" ends every pairing); per-IP and per-token rate limits; the code
  rotates after 20 failures.
- Bus contract stays v1, with two optional state fields (`scene.name`, `locked`) and an optional `via:'remote'` on
  commands; the controller refuses every `via:'remote'` command but `panic` while Lock is on.
- The QR code is drawn from a module matrix made by Nayuki's QR Code generator (MIT), vendored in the core.

## D46: Settings › Mac › Remote, so the native Mac app gets its Mac category now (remote lane, tier 2, 2026-11-28)
- The browser remote's switch, address, QR code and pairing code are a section of the Mac category, not a category of
  their own: no change to the category list the settings suites pin, and the remote is a Mac-only feature, which is
  exactly what that category waits for (settings.js `macFeatures`, lane N0). Consequence: in the native Mac app the
  Mac category now appears, and its Low-resource section moves there from Look (as `macCat` already does in
  Electron). The iPad shows no Mac category (the remote is served by the Mac app, D34).
- The on/off setting lives in the shell (UserDefaults `rig.remote.enabled.v1`), not in the library: it belongs to this
  Mac, and a library import must never switch a network server on.

## D47: 2.0 drops 1.x's "Fit to my touch" and the Feel / Softest / Loudest sliders (Ryan, 2026-11-28: "Drop it")
- The TOUCH lane (D43) replaces them with the per-keyboard points editor, presets and the five-step Calibrate…
  assistant.
- Curves saved by 1.x keep playing exactly as before. `fitTouch` stays exported, but the UI no longer uses it.

## D48: A fuller custom touch in 2.0 (Ryan, 2026-11-28: "add")
- Lane TOUCH2 (native/docs/lanes/IO-2.0.md) adds, on top of TOUCH:
  - shape sliders: Lighter/Heavier, Squeeze/Spread, Silent below, Loudest;
  - key balance: black/white, per-key offsets and an Even out assistant;
  - a curve library, per keyboard only;
  - an adjustable Fixed value, per keyboard and per layer.
- No per-layer library curves (Ryan, 2026-11-28: "realistically the only difference an instrument would need is a
  flat curve"): a layer follows the keyboard or is Fixed.
- It copies the SL88, MainStage's Velocity Processor, PianoTuner and Kawai VPC / VelPro.
- It is controller-side, with no engine change. It runs after lane KBD.


## D49: The full remote is a web page served by the Mac, with two trust levels (Ryan, 2026-11-28; tier 1, answered)
- **The native iPhone app is dropped** "at least until we decide to register on app store". The remote is a web page
  the Mac serves, for phones and laptops ("we could use this even on a laptop"); one app if it is ever native. It
  takes D30's slot and D40's priority (browser remote > iPhone remote); the D34 basic page stays for old phones.
- **Connections:** Wi-Fi first; the Mac's hotspot and USB later.
- **Scope:** "probably everything, maybe even including instrument sliders and ability to edit instruments",
  "basically everything the app has that is convenient to edit remotely", with a "selection menu to jump around to
  control different things", and "write notes and import charts". No sound processing on the remote.
- **Edits are live, with Revert:** one shared per-song Revert (Perform's Revert snapshot), no per-device revert; the
  Mac shows "Edited from <device>". (Issue #1, Ryan's (b); "undo the last edit from this device" can come later.)
- **Two trust levels.** Code pairing = control: D34's set (song and snapshot Previous / Next, drone on / off, PANIC);
  Lock blocks all but PANIC. An extra step where someone at the Mac clicks Allow in Settings › Remote = trusted: edit
  and control, also while the Mac is locked (Perform Lock and the screen lock).
- **Trust is per service and never saved:** it ends on quit, remote off, Forget or Remove, and can be dropped back to
  control in the middle of a service.
- **The Mac is kept awake** (a power assertion) while the remote is on.
- **Meters, level 1:** a meter + spectrum feed: per-slot and master levels for the Mixer and the EQ's live spectrum
  behind the eq-keyboard curve, ≤ 15 Hz, quantised, a few KB/s, only while a module that shows it is open; control
  and trusted devices may both read it.
- **No audio streaming** to the remote (Ryan: "we don't need 2").
- Accepted defaults (Ryan, 2026-11-28, accepted defaults: "looks good" on the plan):
  - O1: control is exactly D34's set (no pick-a-song, Cue / Go, snapshot chip, Fade out or master). It could widen
    later.
  - O2: control devices read the whole library read-only (charts, notes, setlists).
  - O3: the full page needs iOS / iPadOS 17.5+ (Safari 17.5, `light-dark()`); older browsers get `/basic/`.
  - O4: a device whose Wi-Fi address changes pairs again (and needs Allow again).
- Plan: `native/docs/lanes/REMOTE-FULL.md`. Effort ≈ 22 agent-days [E] for the remote, plus N5 and N7, which the
  remote session also owns (orchestrator's split on #1); N5's keep-awake and N7's popover share the remote's bus hub.

Tier 2 (remote lane, Claude's proposals; each is one line in REMOTE-FULL.md):
- R1 (remote lane, tier 2, Claude's proposal): the remote mounts the v6 views only (2.0's UI, D22), not H-v2.
- R2 (remote lane, tier 2, Claude's proposal): Allow shows a 2-digit check number on the device and in Settings; only
  Swift's `rig_remote_allow` raises a tier, from that click; no bus message can.
- R3 (remote lane, tier 2, Claude's proposal; O4 accepted by Ryan): a token is bound to the address it paired from
  (IPv6: its /64).
- R4 (remote lane, tier 2, Claude's proposal; O2 accepted by Ryan): every paired device gets a read-only mirror of
  the library.
- R5 (remote lane, tier 2, Claude's proposal): v6 Perform takes `ctx.baseline`, so the Mac's Revert snapshot is the
  one every screen shows and Revert runs on the Mac.
- R6 (remote lane, tier 2, Claude's proposal): "Edited from <device>" is a toast at most once per device per song per
  30 s, plus a line under Revert until Revert or a song change.
- R7 (remote lane, tier 2, Claude's proposal, shaping Ryan's level 1): the feed copies the bridge's meter path: the
  remote's engine facade has `analyserL/R` / `slotLevel` like `BridgeEngine`'s, a read subscribes, 2 s unread drops
  it; Uint8 levels in 0.5 dB steps, a 96-band log spectrum; ≈ 1–3 KB/s per device; dropped, never queued, under
  back-pressure.
- R8 (remote lane, tier 2, Claude's proposal): limits: control 4 KB messages and 10 cmd/s; trusted 256 KB and 40 ops/s;
  PANIC its own bucket; snapshots ≤ ~3 MB down.
- R9 (remote lane, tier 2, Claude's proposal): Mac-only: every DEVICE_LOCAL_SETTINGS key, audio / MIDI / keyboards /
  touch calibration / MIDI Learn, folders, library import and restore, backups, the Mac category, Settings › Remote.
- R10 (remote lane, tier 2, Claude's proposal; O3 accepted by Ryan): `/` detects the browser: Safari 17.5+
  (light-dark) gets `/full/`, older gets `/basic/`; no flattened-CSS build for now.
- R11 (remote lane, tier 2, Claude's proposal): the phone's module switcher is CSS over the mounted v6 views (no
  forked views); PANIC sits in a fixed header on every module.
- R12 (remote lane, tier 2, Claude's proposal): control devices are blocked by the Mac's screen lock like Perform Lock
  (only PANIC); trusted bypasses both.
- R13 (remote lane, tier 2, Claude's proposal): theme, light mode, colour-blind colours, chart prefs, module order and
  the Perform / Edit switch are the remote device's own and never write the Mac's settings.
- R14 (remote lane, tier 2): phone Edit shows a friendly subset of each panel with "More…" opening the full real
  panel (EQ curve and spectrum included); tablet and laptop show the full Edit.
- Legacy CSS for iOS 15.4–17.4 parked (Ryan, 2026-11-28: "i have newest ios. first priority is my own use"): the full
  page targets iOS 17.5+; older devices get the basic page.

## D50: Pedal and on-screen keys once layers are assigned to keyboards (Ryan, 2026-11-29)
- Ryan, on the pedal rule: "can we detect separate pedals or no? if not then C". Each keyboard's sustain does arrive on
  its own MIDI port and channel, so (mine, tier 2) a note is held by its own keyboard's pedal **if that keyboard has
  sent a pedal message this session**. Notes from a keyboard that has never sent one are held by **any** pedal.
  - A one-pedal rig therefore behaves as option C: the pedal holds everything.
  - A two-pedal rig behaves as option A: each pedal holds its own keyboard's notes.
  - Layers on Any follow the keyboard the note came from.
  - **D50 amendment (Ryan, 2026-11-29): a note shared on an Any layer is held while any of its keyboards still holds
    it.** Ryan, on kbd2-skeptic question 2: "potentially this could be annoying". The same note held on two keyboards
    keeps sounding while either still holds it, by its key or by the pedal this rule gives that keyboard, and goes
    when none does. Before, the keyboard that let go last decided. Lane KBD3, CONTRACT_CHANGES "KBD3".
- The on-screen keyboard and computer keys play every layer, so Edit can preview a layer assigned to a keyboard
  (Ryan: "Play every layer").
- Remote, for the remote lane: two Removes in a row close the pairing window until New code (Ryan: "Two Removes close
  it", N3-6).
- Deferred to release prep (Ryan: "revisit after done all the coding for 2.0"):
  - js_tanh counted as Sun-notice-only;
  - the two-file version bump;
  - NOTICE.webaudio possibly crediting a few files that were only read.

## D51: Touch follow-ups (Ryan, 2026-11-29)
- **Silent below still silences Fixed layers for those presses**, so a graze doesn't fire a pad. Ryan: "yes for now
  subject to change".
- **Calibrate keeps the Shape sliders** (Ryan asked why it should reset them; nothing needs it to). (Mine, tier 3:)
  while any slider is off zero, the editor shows a "Shape is on" line next to Calibrate, so a fresh calibration isn't
  mistaken for the whole curve.
- **Touch data stays on the device for 2.0**, meaning the calibration, key balance and saved curves: no export and no
  disk backup. Ryan: "sure ig".
- **Starter curves for common keyboard models** (Ryan: "we can save some common piano keyboard models for touch"):
  - Built-in, read-only starting curves for popular stage and home keyboards (Roland FP-10 / FP-30X, Yamaha P-45 /
    P-125, Kawai ES110, Casio PX-S1000, Korg B2, M-Audio Keystation…), each picked from a menu. When a keyboard
    connects with a known MIDI name, Rig offers its curve once.
  - Sources: published community curves (for example Pianoteq forum posts) as numbers only, each with its source and
    marked as a starting point, unverified on real hardware. Lane TOUCH3, small, after KBD2.


## D52: Charts & notes level and phone approval (remote lane; Ryan, 2026-11-29)
- **A third access level, "Charts & notes"** (`charts`), between Control and Full access. It is Control plus chord
  charts (view, edit, import) and song notes. Nothing else: no sound, mixer, EQ, settings or library structure.
  - (Mine, tier 2:) under Perform Lock or the screen lock it is Control (PANIC only).
  - The 12 h idle and 24 h absolute limits apply to it.
- **Ryan's full-access phone may approve requests and get a new pairing code.** This deliberately changes D49's "only
  the Mac raises trust". The phone verifies a request with the same three picks and the same wrong-pick and 1 s rules.
  The Mac setting "Phones can approve" is on by default.
  - (Mine, tier 2:) no chains: a phone-approved device can't approve.
  - Admissions end with their approver's 24 h, and Remove or Make control of the approver drops them.
  - At most 4 decisions an hour per approver, and only if the approver was heard from within 60 s.
  - A phone's New code never reopens a window that two Removes closed.
  - Every approval shows on the Mac ("Allowed by …").
- **A chart edit for the playing song waits until the song ends.** Ryan: "we can wait, then choose to move there after
  pressing it on chooser". The Mac's "Chart updated" chip (and a full-access remote) offers "Show new chart" / "Keep
  current until the song ends". The charts-level device that made the edit can't switch it.
  - (Mine, tier 3:) the held copy is in memory only.
  - A Mac edit of that chart drops the held copy.
- Plan and security analysis: REMOTE-FULL "Charts & notes level and phone approval (D52, 2026-11-29)".

## D53: The remote stays plain HTTP for 2.0 (remote lane; Ryan, 2026-11-29)
- **Decision:** the remote (basic page, full remote, bus v2) stays plain HTTP / WebSocket on the local network for
  2.0, with the privacy policy's warning. Encryption (TLS, or an encrypted channel over the WebSocket) is deferred.
- **The threat it accepts:** anyone on the same Wi-Fi with sniffing tools can read the traffic and the tokens, so they
  can see the library a paired device reads and replay a token. With Charts & notes or Full access that means
  editing too, and with a full-access token, phone approval (D52).
- **Mitigations:**
  - local-network peers only (Host and Origin checks), and the remote is off by default;
  - pairing needs the 6-digit code inside its window, with the brute-force backoff, and two Removes close it;
  - tokens are memory-only, ending with the pairing or the remote;
  - charts and full access end after 12 h unused or 24 h after Allow;
  - Remove, Forget all and "Phones can approve" off revoke at once;
  - the warning in `docs/site/privacy.html` ("Plain HTTP… Use it on a network you trust").
- **Revisit when:** an App Store submission, or Ryan says so.

## D52 correction (remote lane, 2026-11-29; switch-on review A N1)
- D52's phone-approval bullet "only if the approver was heard from within 60 s" no longer holds: review 7 (N7-4)
  dropped that rule. A live page pings every 10 s, so it never fired, and it was never a protection. The bounds
  that stand are those in REMOTE-FULL "Charts & notes level and phone approval (D52)", security analysis.
- Also since D52 (switch-on review A N3): a phone's Not now (or wrong pick) ends a request without the doubling
  cooldown. Only the Mac's Not now starts one, so a stolen phone can't keep Ryan's own devices from being Allowed.
- D52, Ryan's answer (2026-11-29, switch-on S5): a Charts & notes device can save chart and notes edits under both
  Perform Lock and the screen lock. Everything else of it stays as it was under Lock: its other ops are refused and
  its commands are PANIC-only. A held chart for the playing song still waits for Show or for the song change.

## D54: Native pad folders keep kind 'electron'; D11 adopts a found folder on the Mac (lane N4, tier 2, 2026-11-29)
- **No new kind.** A pad folder chosen in the native Mac or iPad app is stored as `{kind: 'electron', path, name}`:
  `'electron'` now means "a folder the app's shell opens by path" (Electron or the native shell), against `'fsa'`
  (Chrome's handle). `name` is optional (the iPad shows it: its path is a container path). Why:
  - the store's validator, `validDeviceSetting` and the D11 block format need no change, and 1.1.1 blocks already
    carry `{kind: 'electron', path}`;
  - `padFolder` is device-local (`DEVICE_LOCAL_SETTINGS`): it never travels between shells except in a D11 block, so a
    second kind would only add a conversion on that one path;
  - Settings, Perform and the v6 drone views already treat `'electron'` as "the shell lists and rescans it"
    (Reload / Rescan), which is what the native app does.
- **D11's device-block check** (controller `applyDeviceSettings`): the block's `'electron'` folder is carried when it
  is the folder the shell uses now (`getInfo().padsRoot`, as before) or, in the native **Mac** app, when it is a folder
  on this Mac: `rig.usePadFolder(path)` checks it (absolute path, an existing directory), makes it the shell's folder
  (UserDefaults, `rig_set_paths`) and the controller lists and attaches it. So the first-launch import of this Mac's
  1.1.1 backup brings the 1.x pad folder with it and its pads play without a Choose. A folder that is not there (an
  unplugged drive) is skipped with D11's one "Not found on this computer" line, and the shell keeps no folder.
- **The iPad never adopts one**: it can only open a folder the user picked (a security-scoped bookmark), so
  `usePadFolder` exists on the Mac only and a block's folder is skipped there (DS2 already keeps iPad blocks from
  applying by themselves). An `'fsa'` folder is never adopted anywhere (its handle belongs to the Chrome origin).
- Tests: test/phase2/migration-1x/device-settings.test.mjs "D54 (lane N4)"; CONTRACT_CHANGES "N4: My Pads (native)".

## D55: Chart and notes history, with Undo, Redo and Restore (remote lane; Ryan, 2026-11-29)

- **Ask (Ryan):** chord-chart edits should be revertable, with undo and redo in general, especially for a helper's
  edits from a phone mid-service.
- **Also decided (Ryan, the same day):** a Charts & notes device may save charts and notes under Perform Lock and
  under the screen lock. Everything else stays PANIC-only for it. The server's gate takes them (591d79c), and the page
  follows (the views of a charts device see no Lock).
- **Design (remote lane):**
  - **Where:** in the library, on the song, as two optional fields that stay absent until the first edit:
    `chartHistory` and `notesHistory`. Each is `{pos, list:[{chart|notes, by, t}]}`, oldest first, and `list[pos]` is
    the version the song shows. They are persisted, and they travel in backups and library exports (not in song
    exports, copies or merges: review S7). `migrate()` is idempotent and keeps unknown fields.
  - **What is recorded:** every write of `songs.<id>.chart` or `.notes` (setChart, a raw set, a whole-song set, a remote
    op, a held chart applied), and before any step a chart the history doesn't hold (review S8). `by` is the device's
    name at the Mac, or "this Mac" (null); a remote never shows as this Mac (S4). `t` is the time.
  - **Undo / Redo:** they move `pos` and show that version without adding one. A save after an Undo is appended, so the
    versions undone stay in the list (no redo branch is dropped); within the caps below nothing is lost.
  - **Restore this version:** appends a copy, so it too can be undone.
  - **Caps:**
    - chart: 20 versions and 128 KB of JSON per song, oldest first;
    - notes: 10 versions and 32 KB, and one author's notes edits within 60 s are one version (notes are typed, a write
      every 300 ms).
    - The 400 KB per song first proposed was too much against the library's 2 MB cap, which the histories share.
  - **Not touched:** Perform's Revert restores patch, drone, tempo, key and transpose only, so it never touches chart,
    notes or the histories.
- **Where it shows:** a History button in the chart view (H-v2 and v6, so on the Mac and on the remote) and History…
  in the v6 chart editor open one dialog: Undo, Redo, the versions as "<who> · <when>", a preview, Restore this
  version. The button appears once a song has a second version. On the Mac, Perform Lock freezes it as it freezes
  chart edits.
- **Tiers:** the steps are store helpers `chartHistory(id, op, n?)` and `notesHistory(id, op, n?)`, where op is
  `undo`, `redo` or `restore`.
  - They are chart and notes writes, so the Charts & notes level may send them (remote-ops `CHARTS_HELPERS`, remote_v2
    `chartsOp`). This gives it no new power.
  - Control may not.
  - An undo or restore of the song the Mac is playing is held as any chart write from a remote (D52), and is applied
    as a new version.
- **Not built:** a notes Undo / Redo control. The notes history is recorded and the `notesHistory` helper works, but
  only the store and the remote's protocol carry it so far.
- **Ryan, 2026-11-30 (switch-on re-check S5 note):** notes edits do not wait. Under Lock a Charts & notes device's
  notes edit to the playing song is written at once, as it is today; only chart edits (and chart history steps) for the
  playing song are held for Show now / Keep.
- **D55 review (FIX-FIRST, 2026-11-30), remote lane:**
  - **One budget for the whole library** (B1): all histories together keep at most 500 000 characters, the room
    between the 2 MB library cap and the 2.5 MB restore cap. The oldest versions across songs go first. History is the
    first thing let go of before any save, add or import is refused for size, and a saved library is trimmed to the
    restore cap while it has history, so a library's own backup always restores (D9).
  - **Versions have ids** (S2): Restore names its version, and Undo / Redo name the version they started from, so a
    step another device made stale is refused, never applied twice.
  - **Undo follows where a version came from** (S6): after Undo, a save and Undo again, the version first undone stays
    undone (Redo comes back; Restore still reaches it).
  - **The Mac's newest version is pinned** (S5): no run of remote saves pushes it out.
  - **A phone records nothing** (S1): its History is the Mac's, with the same ids.

## D56: A chart edit of the song on screen asks "Update it live?", then edits in place (remote lane, 2026-11-30)
- **Ryan:** "when updating a song while the song is showing, show a are you sure prompt then edit in place";
  "remote control user sees confirm prompt"; "this is just to prevent misclicks".
- **It supersedes D52's hold** for the song the Mac shows. D52 held such an edit until the song ended, with "Show new
  chart" / "Keep current until the song ends". The D52 correction and D55 repeat that hold for the Lock and for
  history steps. Now the remote's page asks first, and the Mac writes the edit at once. Nothing waits for an unlock,
  a song change or a chooser.
- **What asks.** A chart save, or a chart Undo / Redo / Restore (D55), to the song the Mac is showing. It asks on the
  full remote page, at the Charts & notes and Full access levels, under Perform Lock and the screen lock too. The
  page shows "This song is on the Mac’s screen now. Update it live?" with Update and Cancel.
  - Update writes the edit at once, and the Mac's screen updates in place. The Mac toasts "Chart updated by
    <device>".
  - Cancel sends nothing, and the editor keeps its text.
- **What never asks:** notes (Ryan's earlier answer), another song's chart, and edits made on the Mac.
- **A misclick guard, nothing more.** It is no security or permission step. There is no approval on the Mac, and no
  new restriction: whoever could write the chart before still can.
- **The race.** The op carries `live: true` once the page asked. If the song is on the Mac's screen when the op runs
  and the flag is missing (the song changed after the page checked), the Mac refuses it with `need-confirm` and
  writes nothing. The page asks then, and sends it again with the flag. Only remote-host knows the Mac's screen, so
  the C++ gate and remote-ops pass the flag through and check nothing new. They stay in agreement.
- **Retired:** the held-chart machinery: the hold itself, `act applyPendingChart`, `get pendingChart`, ctl and ev
  `chartPending`, `held-by-other`, the Mac's chip and the page's held line. Nothing of it is kept, because no other
  reason to hold a chart is left.
- Protocol and numbers: CONTRACT_CHANGES "Live chart edit confirm (D56)". The plan is in REMOTE-FULL "Chart edits on
  the song on the Mac's screen".
- **D55 re-review (2026-11-30), remote lane:**
  - A remote's save never makes room by letting a song's newest Mac version go (the safety net D55 is for). When the
    history budget can't be met without those, the remote's save is refused (`history-full`: "Save it at the Mac").
    The Mac's own saves may still use the room.
  - The notes history stays on the Mac: the remote feed leaves it out (deleted notes text), and no remote screen uses
    it.


## D57: 2.0 release and licence choices (Ryan, 2026-12-02)
Ryan's answers to RELPREP's questions R1–R5 (CONTRACT_CHANGES "RELPREP"), relayed by the orchestrator, 09:47 ET. They
settle D50's deferred licence bits and U9-review-list item 3.
- **R1, `js_tanh.cpp`: covered by the Sun (fdlibm) notice only.** Ryan: "let's say yes". LICENSES.md's note on
  `js_tanh.cpp` stands; no LGPL row.
- **R2, `NOTICE.webaudio`: credit only the files whose code was copied or ported line for line**, not files that were
  only read. Each entry was checked against the port that names it and the Chromium 157.0.8103.78 file
  (relprep-skeptic):
  - Kept: `audio_utilities.cc`, `delay.cc`, `biquad.cc`, `direct_convolver.cc`, `dynamics_compressor.cc`,
    `reverb.cc`, `up_sampler.cc`, `down_sampler.cc`.
  - Dropped: `audio_buffer_source_node.cc`, `oscillator_node.cc`, `periodic_wave.cc`, `biquad_filter_node.cc` and
    `audio_param.cc`. In 157 they hold only the JavaScript-facing objects (defaults, ranges, argument checks). The
    ports follow the matching `*_handler.cc` files, which are "The Chromium Authors" files covered by `LICENSE`.
  - `biquad_dsp_kernel.cc` / `biquad_processor.cc` (the open point): 157 has neither. Their code is in
    `biquad_filter_handler.cc` (Chromium Authors), and `synth_extra_dsp.cpp` re-implements the behaviour rather than
    copying the code. No entry.
- **R3, the two-file version bump stays:** `native/VERSION` and `project.yml` `MARKETING_VERSION`, edited together.
  CMake, release-native and package-release refuse a mismatch (RELEASE-CHECKLIST-2.0 C1 / E1).
- **R4, a 1.1.x after 2.0: no workflow change.** RELEASE-CHECKLIST-2.0 A1 says to untick "latest" on it, or to mark
  the 2.x release latest again afterwards.
- **R5, 2.0.0 is ticked "latest" at release.** Every 1.1 install, Intel ones included, is offered 2.0, and Intel
  Macs get the release page, which points them to 1.1.2. The site's two Download buttons stay on
  `releases/latest/download/Worship-Rig-arm64.dmg`. They serve 1.1.2's arm64 file until 2.0.0 is published, so
  they never 404, and they need no edit for each 2.x release. Later 2.x releases are ticked "latest" too
  (RELEASE-CHECKLIST-2.0 A1, D3, E2).

## D58: A plugin and external-tool API is in 2.0 (Ryan, 2026-12-02)
Ryan asked for "plugins and external tools for rig in some api format (see if industry/current stuff uses anything)",
and then, when told the research had started: "好，加进2.0" ("OK, add it to 2.0"). This moves it out of the 2.x list
and into the 2.0 scope, so the 2.0 tag now waits for it as well.
- **Scope:** an API format, aligned with what live-music and worship tools already use, for (a) external tools that
  control or follow Rig, and (b) plugins Rig loads. The first plugin is Ryan's private conversion repo
  (`ryanmye/worship-rig-conversion`), packaged as a **library-importer** plugin. It converts sampler libraries he
  owns into My Samples / My Pads, and none of that content goes into this repo.
- **Rules that still apply:**
  - new third-party code is permissive only, with a LICENSES.md row;
  - `app/js/engine` stays frozen;
  - anything network-facing follows the remote lane's trust rules (D49/D52/D53) and gets a review partway through;
  - nothing is switched on before its skeptic review.
- **Open:** the design: plugin kinds, transport, manifest, sandbox and permissions, and which parts are v1. It
  comes from the research in progress (industry survey and a map of Rig's current interfaces), as a proposal for
  Ryan to approve before building. Its RELEASE-CHECKLIST-2.0 rows are added with the design.
- **Addendum (Ryan, 2026-12-02, in chat):**
  - **Unsigned plugins:** "hidden dev switch for now". In 2.0, Rig installs only plugins signed with Ryan's key.
    Unsigned and third-party plugins (including the private conversion plugin) need a hidden developer switch,
    then "Install from folder…".
  - **Licences:** "keep spec and sdk mit then". The plugin **API spec and SDK are MIT**. The **official plugins**,
    like the app, are **PolyForm Noncommercial 1.0.0**. No app code is copied into the spec or SDK; whatever a
    plugin needs, the API exposes or the SDK reimplements. Third parties may write plugins under any licence they
    like. "Official" means signed by Ryan's key, and the "Worship Rig" name stays his.
  - **Distribution (proposal default, design pending):** a public `ryanmye/worship-rig-plugins` repo. Its CI builds
    signed zips to Releases and publishes an `index.json` catalogue on Pages. Settings › Plugins shows Available /
    Installed, with permissions shown at install. Updates go through the N9 update check. Plugins run offline once
    installed.
  - **Abuse rules (proposal default):**
    - plugins are sandboxed scripts, not native code;
    - plugins get only the permissions they ask for;
    - plugins can never widen the remote's trust rules;
    - the command API is rate-limited, with nothing on the audio thread;
    - each official plugin gets a skeptic review before it's signed;
    - the catalogue takes no plugin that extracts protected or paid content.
  - **SetFlow:** the 2.1 SetFlow follower (D39) is built as a plugin on this API, as an integration plugin.

## D59: Answers to the open 2.0 questions (Ryan, 2026-12-02, in chat)
Ryan answered the numbered list of open decisions (the list is in the Mac mini session's chat; summary on #1).
- **K-2, the phone's per-connection out-queue bound: 1.5 MB.** This accepts K2CI's bound as built: the patch path's worst
  case is kMaxOut + 2 × publishMax ≈ 1.5 MiB per v2 socket (CONTRACT_CHANGES `## K2CI`, REMOTE-FULL §4.9). No code
  change. The base path's larger worst case (6 029 312 B, set by the snapshot size and older than K2CI) is unchanged and not
  part of K-2.
- **OUT, a compressor per output pair: intended.** Ryan: "yes compressor option would be nice". Each extra output pair
  keeps its own master chain, glue compressor included (as built, lane OUT). A per-pair compressor *setting* is a
  2.0.x backlog item, not 2.0.
- **S-A:** the default stands, (c) in 2.0.x, then (b).
- **B5, the iPad on day one: not yet.** Release notes keep "(Not yet installed on a real iPad)". Ryan has an iPad to test
  with later.
- **MAINMERGE:** the default stands, relabel it "1.1.1 or later" in 2.0.x.
- **N6b: yes.** Ryan: My Samples on another drive "works on my mac and the mini" (Ryan's check, not re-run here).
- **macOS 26 for mac-check: run it once, not as a standing leg.** Ryan: "only once, then just check all the affected
  code and nothing more". One dispatch run on a macOS 26 runner; anything it finds is fixed in the affected code only.
- **Daily summary: dropped.** Ryan: "ignore, im back". No daily summary on #1 or the dashboard.
- **METER self-test:** record the throttling, don't require it (the default; `remote-v2-meters` unchanged).
- **Still open:** TOUCH3 (the toast in Perform, the zero points on 5 starter curves, the FP-10 port names), A2 (the new
  layout as default; Ryan asked which layout), and the D58 plugin proposal (native/docs/PLUGINS-PROPOSAL.md §8).
- **U9 #4, the Electron app: retired when 2.0 releases.** Ryan: "electron app is retired when 2.0 releases". 1.x stays
  where it is (GPL, v1.* tags); 2.0 ships only the native app. The release notes, site and checklist follow (a docs lane).
- **U9 #7, PANIC and the drone: a double PANIC also stops the drone.** Ryan: "double panic should stop drone". A single
  PANIC is unchanged (the song's drone keeps going); a second within a short window stops it too. Lane PANIC2.
- **Conversion waits for the fixes.** Ryan: "fix the bugs before we start conversion": the full Sunday Keys conversion
  runs after the My Samples fixes (lanes CONVFIX, MENU900) are merged.
- **Plugins (D58) are sequenced after core testing.** Ryan: "we can make plugins in that order after core i tested n
  done". Order: the plugin API slice, then the conversion importer as plugin #1, then SetFlow (2.1).

## D60: The plugin proposal is approved; TOUCH3 answers (Ryan, 2026-12-02, in chat)
- **PLUGINS-PROPOSAL approved as written.** Ryan: "sounds good", answering "§8: the one that matters is Q1". Every §8
  recommendation stands:
  - Q1: cut C ships in 2.0: spec 1.0 and the SDK (MIT), the plugin host, the importer kind and plugin #1, all behind
    the hidden developer switch. The catalogue, CI signing and the Available list come in 2.1 with SetFlow.
  - Q2 (a): plugin-made pads get `~/Music/Worship Rig/Pads/`, offered once.
  - Q3 (a): declared actions work under Perform Lock, plus Pause all.
  - Q4: one repo (MIT root, PolyForm per plugin).
  - Q5: a CI secret that needs Ryan's approval for each run, plus an offline spare key.
  - Q6: plugin #1 keeps a standalone extract step.
  - Q7: external tools come in 2.x, after SetFlow.
  - Q8: macOS frameworks are not third-party code.
  - Q9: unsigned plugins are disabled and kept.
- **Building still waits for D59's gate:** after Ryan has tested the core and says it's done. The 2.0 tag then waits for
  the plugin slice, about 13 agent-days by the proposal's estimate (a guess).
- **TOUCH3 Q1 (the starter-curve offer toast during a service): yes, it waits.** No offer while the Perform view is
  showing; it comes on the next connection or when Settings opens. Ryan: "sure". Lane TOUCH3B.
- **TOUCH3 Q2 (five starter curves send their softest presses to 0, which plays no note): keep them as posted.**
  Ryan: "no", to lifting the 0 points.

## D61: Build the plugins now (Ryan, 2026-12-03, in chat)
- Ryan: "nevermind build the plugins now if there is the room for it". This lifts D59/D60's gate ("after core testing").
  The plugin build starts now, in D60's order: Phase 1 cut C (PL1 spec + SDK, PL2 plugin host, PL3 importer kind, PL4
  Settings › Plugins, all behind the developer switch), then PL5 (the conversion repo as plugin #1), then SetFlow (2.1).
- "If there is the room": the Mac mini's limits hold. At most two heavy jobs (the Sunday Keys conversion holds one
  until it ends), builds `-j3`, ctest `-j2`, ASan alone, and at least 30% memory free before a heavy step.
- The plugins repo (`ryanmye/worship-rig-plugins`) starts as a local git repo. Creating it on GitHub waits for Ryan's
  OK. Making it public stays tier 1 (D58).

## D62: The drone can play a pad instrument (issue #1 comment 7421832252; coordinator rulings, 2026-12-04)
- `song.drone.instrument = {type, id}` (absent unless set) makes the key drone hold a pad instrument instead of the
  synth drone, while `drone.mode` is `'synth'`. Key and Easy Transpose follow the song as the synth drone's do.
- How it sustains: one seamless loop per held note, baked on the drone worker from the instrument's own samples
  (the sustained body, a correlation-chosen loop length, the frozen drone's matched crossfade), all notes playing as
  one set with no re-trigger. Key, sound and brightness changes bake while the old sound plays, then glide over
  `drone.fade`. Design and numbers: native/docs/lanes/DRONEPAD-LANE.md.
- Rulings (coordinator, after the midway check-in):
  1. Built-in pads are synth-type: they get an offline-render bake (each held note rendered from the synth patch on
     the drone worker, then the same loop path). Done after the review fixes, in its own commit.
  2. The ~2 dB dip of a note both keys share, mid-glide, is accepted for now (lane doc, "Known").
  3. AAC decode + bake through the Apple host decoder is measured on converted Sunday Keys pads (worst 131 ms on
     the Mac mini after the review fixes).
  4. Audition renders go to `tier2/archive/dronepad-audition/` for Ryan or the coordinator to hear.
- The web engine (`app/js/engine`, frozen) ignores the field and plays the synth drone; the UI says so.
- No SCHEMA bump and no bridge hello bump: the field is additive, and the native core keeps an absent one.
- The skeptic review (native/docs/reviews/dronepad-skeptic.md, MERGE AFTER FIXES) is fixed: S1–S9, with the lane's
  history rewritten so that no commit names an individual converted pad (S3: the repo is public).

## D63: Pad drone Speed (issue #1 comment 7446484776; Ryan, 2026-12-05)
- Ryan's notes on the pad drone auditions (6 converted pads, final DRONEPAD code): five takes sound clean, take 4 is
  fine in normal playback. The only noise he heard came from the audition page's own "Loop around seam" button (the
  player jumps back 8 s instantly, and that jump clicks); it is not in the render. The seams on real pads are now
  checked by ear.
- His ask: "the pad itself has a certain speed. Allow fast/slower playing of instruments."
- **New setting:** `song.drone.padSpeed`, a number from 0.5 to 2.0. The key stays absent by default, which means 1×.
  It is additive, with no schema bump. The frozen JS engine ignores it.
- **What it does:** it plays the pad's own motion faster or slower while keeping the pitch. Movement such as a pulse,
  swell or shimmer runs at that speed.
- **How it works:** the time-stretch happens when the loop is baked, on the drone worker, never on the audio thread.
  The stretch is our own WSOLA code, with no third-party code. The seamless-loop search then runs on the stretched
  audio. A speed change re-bakes and crossfades over the Key fade, like a key change.
- **Where you set it:** Edit › Drone gets a **Speed** row (0.5×–2×, plus a reset to 1×), shown only while the sound
  is a pad instrument. The synth drone and My Pads are unchanged.
- **Not in this lane:** "Follow the song tempo" (a pad has no reference tempo, so this needs a choice of what 1×
  means; it can come later if Ryan wants it), and speed for ordinary keyboard instruments.
- Process: midway review, separate skeptic review, the full core gates (fixtures `cmp`-identical; ctest with Apple
  clang, llvm@20 `-Werror` and ASan+UBSan), a new MAC_CHECK item and CONTRACT_CHANGES. Lane doc:
  native/docs/lanes/DRONESPEED-LANE.md.

## D64: The new layout (v6) is the only layout from 2.0 (issue #1 comment 7464115306; Ryan, 2026-12-06)
- Ryan: "only using new ui going forward". The MacBook relayed it (7464102723), and the Mac mini posted it as the
  DECISION (7464115306).
- **2.0 (lane V6ONLY, ab1789ee):** v6 is the layout on the Mac, the iPad and Chrome.
  - The Settings switch "Try the new layout (preview)" is gone.
  - A saved classic choice (`settings.uiV6`) is ignored but kept in the store, so nothing is lost.
  - `?ui6=0` is a test-only URL override. It is never stored, and the classic suites use it
    (`test/classic-ui.mjs`).
- **2.0.x, only once Ryan says go:** remove the classic screens' code, with its own skeptic review. See BACKLOG
  "2.0.x: D64: remove the classic screens".
- **2.0.2 (lane D64):** Ryan said go ("get rid of classic UI in 2.0.2"). The classic Perform, Edit and Settings
  branch, `?ui6=0`, `__rig.setUiV6`, `app/js/ui-layout.js` and `test/classic-ui.mjs` are removed. No skeptic review
  (Ryan, 12-17: automatic checks only). Details: CONTRACT_CHANGES "## D64: classic screens removed (2.0.2)".
- This supersedes item 2 of `native/docs/RELEASE-CHECKLIST-2.0.md` ("Default: not yet") and MAC_CHECK step 6.
  Details: CONTRACT_CHANGES "## V6ONLY (D64)".

## D65: 2.1 = public plugins + SetFlow (Ryan, 2026-12-19, in chat)

- **Scope.** 2.1 ships plugins to everyone and the SetFlow plugin as the first official one (PLUGINS-PROPOSAL cut B
  plus PL6). Answers PLUGINS-PROPOSAL §8 Q1 for 2.1.
- **Settings › Plugins shows for everyone.** Its Available list installs only plugins signed with a pinned key. Install
  from folder (unsigned) stays behind the developer switch, as in 2.0.
- **Signing (§8 Q5): Ryan signs locally.** Two Ed25519 keys: `rig-2026-a` (signs) and `rig-2026-b` (offline spare).
  The app pins both public keys. The private halves never go into any repository or CI secret. `rigp sign` takes the
  key file as an argument.
- **Catalogue:** a signed `index.json` on the project's Pages site (`seq` only goes up, `revoked` list), fetched by the
  daily update check under the same switch.
- **Repos (D58 addendum, 2026-12-06):** public, one per plugin. The SDK and spec go in their own repo under MIT, and
  SetFlow moves out of `plugins/setflow` into its own repo under PolyForm Noncommercial.
- **Gate before release:** one session with a real SetFlow on Ryan's network.

## D66: Add a plugin from a folder, for everyone (Ryan, 2026-12-20, in chat)

- Ryan: "make easy install section in plugin folder where user can click and select a plugin folder to use". This
  changes D65's "Install from folder (unsigned) stays behind the developer switch".
- **Settings › Plugins › Add a plugin from a folder** (Choose folder…) is for everyone: the native folder panel, the
  same install pipeline (checks, copy and hashes off the main thread), the plugin lands off and the permission sheet
  opens. A plugin added this way has **Update from folder** (was the developer's Reload).
- **Unsigned is allowed, with a warning.** An unsigned folder plugin runs once the user allows it on the permission
  sheet, without the developer switch. Its sheet and row say "Added from a folder: not checked by Worship Rig. Only
  add plugins you trust."
- **What stays.** A `com.ryanmye.*` id still installs only when Worship Rig's key signed it; a version the catalogue
  withdrew stays refused (now also at a folder install); the network rules are unchanged. A folder plugin and a
  catalogue plugin never replace each other: the installed one has to be removed first.
- The developer switch now turns on only the Web Inspector for plugin pages.

## D67: Plugins can play notes (plugin API 1.1 `play`, Rig 2.2; coordinator rulings for Ryan, 2026-12-21)

- An integration with the new `play` permission (manifest `"permissions": {"play": true}`, `"api": "1.1"`, minRig
  2.2.0) decides which notes when; Rig plays them on the user's own instruments with its own engine. The sheet says
  "Play notes on your instruments (stops when you play or press Panic)". API 1.0 manifests load unchanged.
- **Rig's caps, not the plugin's**: 64 events a call, 12 note-ons in any second, 16 notes at once, 256 waiting,
  velocity 96 at most, at most 10 s ahead (1 s late plays at once), notes 0.05 to 60 s, notes 21 to 108. One plugin
  plays at a time.
- **It stops by itself**: when the player plays a note (default), on PANIC, an audio restart, a reload of Rig's
  window, and with the plugin's run (Stop, Pause all, disable, remove, update, revocation, crash, quit). Safe start
  starts no plugin. A song switch releases every note and keeps the session. Per plugin, the user may turn on
  "Keep playing quietly while I play" (Rig keeps it): the plugin then goes on under the player at velocity 40 at most;
  PANIC and Pause all always stop it.
- **Places** (the coordinator's ruling): a note may name one place of the current song (`place` 0..15); it
  then sounds there only, whatever that place's key range or keyboard filter. Without `place` a note plays as a
  keyboard would. The native core aims it (capability `noteSlot`, bridge minor 8); the web engine can't, so there a
  placed note is skipped, never stacked on every place. The `song` topic lists the filled places
  (`places: [{place, name, kind, group, muted}]`) under `read: song`.
- **Agreed**: the sustain pedal doesn't count as the player playing; Perform Lock doesn't stop or block plugin notes;
  no `player` topic (play.player in keep-playing mode is enough).

## D68: Plugins can have their own tab in Perform's sidebar (plugin API 1.1 `panel`, Rig 2.2; owner's ask, 2026-12-21)

- The owner, about Perform's sidebar tabs (Drone · Setlist · Notes · Click · Chart): "allow plugins to have their own
  panel here too". The contract is PANEL.md (coordinator rulings for 2.2, kept by the PANELS lane); details are in
  CONTRACT_CHANGES "## PANELS (2.2)". (D67 is PLAYNOTES' `play`; the two share the API 1.1 bump.)
- **Declarative, drawn by Rig.** A plugin sends a list of items (heading, text, status, button, toggle, choice,
  slider, row) and Rig draws them with its own sidebar parts. A plugin never puts its own page on screen, so a panel
  follows every theme, keeps 44 px targets and the Perform Lock rules, can't look like Rig's own controls (the
  header names the plugin) and can't cover PANIC.
- **Who may ask.** Importers and integrations (a content pack runs no code), with `"api": "1.1"`, a `panel: {title}`
  block and `permissions.panel: true`. The permission sheet says "Add a tab to Perform’s sidebar".
- **Where.** The Mac app, where plugins run. Not on the iPad app or the remote in 2.2. A new tab is added at the end,
  shown; the customize list hides or orders it like Rig's own. Disabled or removed: the tab goes, and its place and
  hidden choice are kept for a reinstall. Not running: the tab stays and says so, with Start when Settings › Plugins
  could start it.
- **Lock.** Under Perform Lock a panel's buttons, toggles, segments and Start need the same 600 ms hold as the
  drone's key grid; its sliders and long lists are frozen.
- **`settings.set`** (coordinator, 12-21): a panel's toggles and choices write the plugin's own declared settings,
  checked like the Settings form, so the panel and Settings › Plugins stay one source of truth. A plugin can never
  write a secret, a `lan-host` field or a field a `net` entry names: that would let it move its own network grant.

## D69: The catalogue keeps the release an older Rig can run (Rig 2.2; coordinator's brief, 2026-12-21)

- **Problem.** The signed catalogue has one entry per plugin. SetFlow 1.1.0 needs Rig 2.2.0; in the place of 1.0.1 it
  would leave Rig 2.1 with "Needs Worship Rig 2.2.0" and no SetFlow to install at all.
- **An entry's own fields stay what Rig 2.1 reads** (SetFlow 1.0.1, minRig 2.1.0). Later releases that need a later
  Rig go in a new optional `newer` list in the entry (at most 8, each version above the entry's).
- **Rig 2.2 picks, per plugin**, the highest version not withdrawn whose minRig it meets, among the entry's release and
  `newer`. Available, updates, installs and the download checks use that one. When none fits, "needs Worship Rig"
  names the lowest minRig listed.
- **One catalogue file, not two.** Rig 2.1.0, 2.1.1 and 2.1.2 ignore fields they don't know and check the signature
  over all of them, so they accept this catalogue as it is (checked against the shipped code: CONTRACT_CHANGES
  "## CATALOG (2.2)"). A second index only 2.2 reads would have meant two `seq` floors and two revocation lists.
- **A bad `newer` refuses the whole catalogue**, as any bad entry does (D65): it is signed, so it is a publishing bug.
- **Unchanged**: `seq` and the digest, revoked versions, and D66's rule that folder and catalogue installs never
  replace each other.
- **Publishing**: `release-plugin.sh` needs no new option. A release with a higher minRig goes beside the listed one;
  one with the same or a lower minRig takes the place of the older releases it covers. Revoking the entry's own
  release makes the next one the entry.

## D70: A plugin may have its own window (plugin API 1.2 `window`, Rig 2.3; coordinator's brief, 2026-12-21)

- **What.** An integration with the new `window` permission (manifest `"api": "1.2"`, a `window: {entry, title, width,
  height, minWidth?, minHeight?}` block, minRig 2.3.0) gets one window with a page it draws itself, as instrument
  plugins have in other hosts. The sheet says "Open its own window". API 1.0 and 1.1 plugins are unchanged. The Mac app
  only.
- **D68 stands.** A plugin still never draws in Rig's own window; the sidebar panel stays declarative.
- **Its page is a second sandbox, not a second plugin.** The plugin's own origin, files and policy, in a process of its
  own, with no Rig API: it can only exchange JSON with the plugin's main page, within Rig's sizes and rates. A window
  that hangs or crashes costs the plugin its window and nothing else; the third crash in 10 minutes stops the plugin.
- **More is off than in the hidden page**, because this one gets clicks and keys, and WebKit allows more on a user's
  gesture: sound (PANIC couldn't stop it, so a plugin that wants sound plays notes, D67), the clipboard, file panels, the
  share sheet, full screen, picture in picture, the pointer. Nothing can be dragged out or dropped in, and the
  right-click menu has Copy and Paste only.
- **Only the user opens it**: Rig's Open window button (the plugin's sidebar tab, held under Perform Lock; its page in
  Settings › Plugins), or the plugin within 2 s of the user's input on its panel, once per input. A plugin can't put a
  window back that the user closed.
- **It is Rig's window.** Title "<Name> (plugin)", never above Rig's window, never full screen, its place remembered and
  brought back onto a screen that is there. It closes with the plugin's run and with Rig's own window.
- **Esc in it is PANIC**, before the page sees the key, in a text field too; Rig's menu shortcuts come before the page.
  Computer-key notes don't play from it. One exception, macOS's: while a system pop-up menu is open there (a `<select>`,
  the right-click menu), Esc closes that first, as it does in Rig's own window.

## D71: Plugins can play recordings (plugin API 1.2 `sounds`, Rig 2.3; Ryan's ask, 2026-12-21)

- Ryan: "actual rain/thunder/beach/wildlife sounds as option", and "expand plugin capability to also be able to handle
  sound import". An integration with the new `sounds` permission (manifest `"api": "1.2"`, minRig 2.3.0) plays recordings
  from its package and ones the user adds to it. The sheet says "Play its own sounds, and sounds you add to it". API 1.0
  and 1.1 plugins are unchanged. The Mac app only.
- **Rig plays them, in the native core**, not the plugin's page (D70: PANIC couldn't stop a page) and not the frozen web
  engine (it answers `failed`). Their place is after the song's lofi and before its master chain, so master level, Fade
  out, mono, the catcher, the recorder and the meter apply, and a song's effects don't colour the rain; each may also send
  a share to the song's Room. All of them together stay under -6 dBFS.
- **They give way as plugin notes do (D67)**: the player's note fades them out over 2 s, or, with the same "Keep playing
  quietly while I play", they go on at half level. PANIC, the end of a Fade out, an audio restart, a reload of Rig's
  window and the end of the plugin's run always stop them. A song switch doesn't: rain goes on under the next song.
- **The user's files stay the user's.** They come only through Rig's own file picker, opened by the user in Settings or by
  the plugin within 2 s of the user's input (panel or window), once per input. Rig copies them (320 MiB a file, 100
  files, 1 GiB a plugin), decodes each once, and refuses what it can't play in plain words. The plugin gets ids, names,
  lengths and sizes: never the audio, never a path. An update keeps the copies; Remove deletes them.
- **Bounded by Rig**: 6 at once a plugin, 12 in all; decoded in pieces off the audio thread, about 2 MB of memory each
  whatever the file's length (15 min at most); a decoder that falls behind fades the sound out and back in.
- **Packages**: a plugin that declares sounds may be 256 MiB with 64 MiB a sound. The catalogue still takes at most a 72 MiB
  zip: Rig 2.2 and earlier refuse the whole catalogue for one larger entry (D69's rule), so `rigp` won't list one.
- **Bridge**: op and event `sound`, minor 9, capability `sounds`, contract 1.3.0; rig_engine.h API 1.2 (`rig_host.stream_*`).
- **Later, not in 2.3**: renaming the user's sounds; sounds on another output pair; the iPad app.

## D72: Fade in per place and per note, and the Room's low and high cut (Rig 2.4, plugin API 1.3; coordinator's brief, 2026-12-21)

- **Why.** Converted sample packs lost their pads' slow attacks: many are at full level within 60 ms and start like an
  organ key. A plugin that plays by itself needs its voices to enter unnoticed. And the Room had no way to keep its
  return clean.
- **Fade in is a gain on top of the sound's own attack**, equal power (`sin`), 0 to 8 s, from the note's own frame. Off
  is an absent field and the render it was before, bit for bit. A note let go early, stolen or stopped leaves from the
  level it had reached.
- **Sampled instruments only.** Most synths have an attack of their own, shown under Sound as Fade-in; a second one on
  top would be two controls for one thing. Edit says so on a synth.
- **A re-struck note under the pedal crosses over**: the old voice takes as long to leave as the new one to come (never
  less than the 250 ms of RESTRIKE), so a pad doesn't drop out. The new voice still swells: a held-over level would play
  a piano's hammer at full level, which is what Fade in is there to hide.
- **A mono line swells in once.** Its next notes, while one is held or pedaled, go on from the level the line has
  reached, as a synth's envelope does on a legato note.
- **The Room's cuts are on its return**, 12 dB an octave, off at one end (absent). They belong to the Room: snapshots
  hold them, a named room has none, "Song's own" brings them back, and the frozen drone's loop has them. A snapshot saved
  before 2.4 leaves the song's own cuts alone.
- **Plugin API 1.3** adds only `fade` (0 to 8 s) to a `play.notes` event, in place of the place's own Fade in for that
  note. No new permission. Rig refuses it from a manifest written for an older API, so a plugin that needs it can't be
  installed on a Rig that would refuse its notes.
- **The web engine stays frozen** and is never sent the three rows: its `setParam` takes an unknown reverb row for the
  return level. Edit says so there, as it does for the pad drone (D62).
- **Bridge**: minor 10, capabilities `noteFade` and `roomCut`, contract 1.4.0.

## D73: A plugin moves the level of its own notes (`play.level`, plugin API 1.3, Rig 2.4; coordinator's brief, 2026-12-21)

- **Why.** Music that plays by itself needs to swell and thin out under held notes, and a plugin could only send more
  notes or fewer.
- **Only its own notes.** A plugin's voices are tagged when they start and rendered into a bus of their own while the
  level is anywhere but at rest. The player's notes on the same place, and the place's own level, are never touched: a
  gain on the place was not an option. Nothing about it is saved in a song, a snapshot or a setting.
- **A key the player presses while a plugin holds it is the player's**: the voice comes up to its full level in 30 ms and
  stays out of the plugin's reach. A plugin that joins the player's note gets no hold of it.
- **When the session ends the level is 1 again, but the notes that are leaving keep the level they have.** The brief said
  back to 1 over a second; with the notes still ringing, a plugin that had thinned itself out would swell up just when
  the player started. A new session's note that comes while they ring takes the second. PANIC, the end of a Fade out and
  a song switch do the same.
- **The cut** (1 to 20 kHz) is on the same bus: a state-variable low-pass, so it can sweep at any speed without ticks.
- **PANIC and Fade out are told to every plugin that has played in its run**, with a session open or not. A plugin that
  waited for the player to finish used to start again by itself after a PANIC.

## D74: A plugin can make songs of its own (plugin API 1.4 `songs`, Rig 2.5; Ryan's ask, coordinator's brief, 2026-12-22)

- **Why.** A mood is to be shared as a text file that names exact instruments and settings, and to sound the same on
  another Mac. A plugin could only play what was already there. An integration with the new `songs` permission
  (manifest `"api": "1.4"`, minRig 2.5.0) describes a song and Rig makes it with the instruments it finds.
- **One permission, two sheet lines.** "Add its own songs to your library (never changes yours)" and "See which
  instruments you have": `instruments.find` names the user's own samples too, so the sheet says it.
- **A format of its own, not Rig's song file.** Rig builds the song field by field from a strict list and brings
  numbers into range, as an import does. So a plugin can't make a field Rig doesn't know, or name a file or an
  address. No drones, charts, snapshots, wheels, outputs or keyboards.
- **Wishes, in order**: exact id, then the whole display name, then a kind word, then the next wish; of several, Rig's
  own instruments first. The answer names each place that didn't get its first wish. When nothing fits, nothing is
  made.
- **Whose song.** `plugin` on the song. Everything the user changes in it counts as an edit and is kept: a replace
  answers `edited`, and `force` needs the user's own input within 2 s, once per input (as `window.open`). **Key,
  tempo, master volume and drone don't count**, because they move while playing; a replace leaves each one the user
  has moved.
- **Never**: another song, a setlist, a setting, the selection. `songs.remove` refuses the song on Perform and one
  that is in a setlist of the user's.
- **Removing the plugin keeps its songs, with their mark.** They are the user's to play. Unmarked, a reinstall would
  find its own names taken (`busy`) and could never update them, and the label would no longer say where they came
  from.
- **A duplicate is the user's own** (no mark), so "make it mine" is Duplicate. An export and a backup keep the mark.
- **Three more kind words**, `wind`, `plucked`, `percussion`, here and in the `song` topic's `places[].kind`; My
  Samples now get their kind from their category. Older plugins read a new word as `other`. Rig's own Harp and
  Dulcimer move from `guitar` to `plucked`; nothing else built in moves.
- **Later**: a picker for a missing instrument; sharing a mood from Rig itself; the iPad app.

## D75: Surround, a plugin's music round the listener (plugin API 1.4, Rig 2.5; coordinator's brief, 2026-12-22)

- **A mode the user picks**: Off, Headphones or Speakers. Off by default, and remembered for each audio output, so headphone
  sound never lands on a new PA by accident. It is in no song, snapshot or export.
- **Only what a plugin plays is placed.** The player's notes, the drone and the click are never moved, and a key the player
  takes over from a plugin goes home in 30 ms. A plugin names spots and aims notes at them (as D73 did for level), so a held
  note can move with its spot and the number of filters has a limit.
- **Off is the same bytes as before.** Nothing is built until a spot is used with the mode on.
- **The full version**, not the small one: the owner heard both and found the small one narrow and lifeless. So the core has
  early reflections, a tail from eight directions, beds from all sides, and the song's own Room and Echo spread round the
  listener for placed sound. Only sampled instruments are placed: a synth's voices share effects inside the instrument.
- **One head**: SADIE II's KU100 dummy head (Apache-2.0, LICENSES.md), as a table of 64-tap filters with the delay kept apart.
  The lows stay in the middle, and loudness is matched, so a mode change doesn't change the balance.
- **Speakers never pretend to be behind you.** What is behind is wide, further off and roomier.
- **Mono output turns it off.** Two speakers are as safe in mono as today; headphone sound summed to mono gets thinner.
- **A plugin may change the setting only just after the user's own input** (D70's rule); Rig's own switch in a panel is the
  way that needs no code. No new permission: a position affects only what the plugin may play already.
- **Not on the iPad or the remote.** The iPad has no plugins, and the setting belongs to the Mac's output.
- **PANIC silences placed voices at once; the room rings out** (2.6 s), as the song's own Room does.
- **Bridge**: minor 11, capability `surround`, contract 1.5.0.
- **Added 2026-12-26 (Rig 2.14.2, lane HEAD): Headphones and Speakers can always be pressed, and then they play.** The owner had
  low-resource mode on, pressed Headphones and got nothing.
  - **Low-resource mode leaves the mode as chosen**, with the window hidden too. It played Headphones as Speakers. That saved
    0.5 to 1 % of one M4 core in Ambient and 4 % in the worst case there is, which isn't worth taking away what somebody chose.
  - **Mono output: a press turns it off**, in the same step, and Rig says "Mono output is off now." Both at once can't be heard, and
    the last press is what the user wants. The switch is no longer grey: it shows Off, which is what plays, and the line under it says
    what a press will do. Only a press does this, in Settings, on a plugin's panel or in its window (`surround.set` after the user's
    own input). A kept choice, a start and another output leave Mono output on; Mono output, turned on again, turns Surround off as before.
  - Unchanged: the hold under Perform lock, and that a plugin can't change it without the user's input.

## D78: A recording can have each part in its own file (2.6; the owner's backlog, coordinator's brief, 2026-12-22)

- **Off by default.** Settings > Sound > Recording, "Each part in its own file". Off is the one WAV of 2.5, byte for byte.
- **Where a part is taken: after its own fader, wheels, EQ and pan, before Lo-fi and the master.** That is what a mix is made
  of, and the only place where the files add up to something: parts + drone + plugin sounds + Effects = the mix before Lo-fi
  and the master. A Fade out, the master volume and mono are the master's, so the mix file has them and the parts don't.
- **Room, Echo and Chorus share one `Effects` file.** All sounds go through one Room, so there is no Room of the piano alone.
  Surround's room and the effects of other output pairs are in it too.
- **A file belongs to a place (Keys, Pad, Extra, Bass, Sound 5...), not to an instrument.** One file for each song and
  instrument would be dozens of mostly silent files after a service. A place keeps its file through song changes; the name
  has the first instrument heard and how many more, the folder has the song, and `What played.txt` has the times.
- **A part's file starts when it first sounds, and is as long as all others.** The silence before is a hole in the file, which
  costs no disk space on the Mac's own disk.
- **32-bit float for the parts, 16-bit for the mix as before.** Before the master a loud part may pass full scale; float can't
  clip. About 1.4 GB an hour for each part at 48 kHz. Past 4 GB a part's header becomes RF64.
- **One ring for all files.** A disk that can't keep up loses the same moment in every file, so they never drift apart.
- **The take ends by itself before the disk is full** (300 MB left), with every file whole. The library's own saves need room.
- **Stop answers at once, the files are closed on the writer thread.** A slow disk must not hold up the notes, which share the
  control thread. The page says "Saving..." until then.
- **The click has a file only when "Record the click" is on**, as the mix has it only then.
- **No takes list was added.** Rig never had one: the message after a take shows it in Finder, a take is deleted as a folder.
- **Bridge**: minor 12, capability `recParts`, contract 1.6.0.

## D79: MIDI monitor (2.6; the owner's backlog, coordinator's brief, 2026-12-22)

- **A page in Settings > Keyboards & MIDI**, in plain words: "Key C4, how hard 87", "Pedal down", "Knob 21 at 64".
- **It shows what Rig hears**, from the events midi.js already sends; a keyboard that isn't chosen as Input isn't shown.
  Nothing was added to the MIDI path, and nothing listens while the page is closed. A MIDI clock and aftertouch, which Rig
  ignores, are not shown.
- **A knob or wheel that moves keeps one line**, or one turn would push everything else off the page. 100 lines at most.

## D77: Shimmer in the Room, and three more named rooms (Rig 2.6; Ryan's backlog, coordinator's brief, 2026-12-22)

- **Why.** Cut from v1 because it didn't sound good enough. It is the sound worship pads are known for: the room's tail
  goes back in an octave up, so a held chord blooms upwards.
- **A loop through the song's own Room**, not a second reverb. The tail that comes out is shifted and goes back in, so
  Size, Darkness, the cuts and the level shape the shimmer too, and it costs one pitch shifter.
- **The shifter works on whole spectra** (a phase vocoder with a whole-number factor), not on two taps of a delay line with
  crossfades: those flutter at the rate of their grains. An octave up is twice the phase in half the time, which needs no
  phase unwrapping and carries nothing from frame to frame, so a steady chord stays steady and in tune. It smears an attack
  by some 90 ms, which is harmless: it only ever hears the tail. The dry sound is never touched.
- **It can't howl.** Each time round everything is an octave higher and the highs lose more, so no note feeds itself.
- **One slider and one switch.** Shimmer (off to strong) and, once there is some, Add a fifth: three times the pitch, a fifth
  above the octave. That is an overtone of the note itself, so it stays in the chord's harmony better than a fifth on the
  way up, which would stack fifth on fifth each time round.
- **Off is an absent field and the bytes of 2.5.** Snapshots hold it, a named room takes it off, "Song's own" brings it back,
  the frozen drone's loop has it, the other output pairs' Rooms and Surround's have it, and the iPad plays the same thing.
- **Three named rooms**: Plate (bright, quick, no lows), Chapel (dark, soft top) and Shimmer. They use the cuts and the
  shimmer, which the browser version can't play; Edit says so there.
- **Not for plugins yet.** A song a plugin describes (API 1.4) has no shimmer: 1.4 is out, and Rig 2.5 refuses a song with a
  field it doesn't know. It can come with the next API.
- **Bridge**: minor 12, capability `roomShimmer`, contract 1.6.0.

## D76: Easy Chord and an arpeggiator, per place (Rig 2.6; BACKLOG, coordinator's brief, 2026-12-22)

- **Two effects between the keys and a place's instrument**, stored with the song, absent = off and today's bytes. Easy
  Chord feeds the arpeggiator when both are on. They sit in Perform, after it has decided which keys a place hears, so
  the pedal, pedal hold, ranges, layers per keyboard, transpose, touch, PANIC and Fade out need no rules of their own.
- **Easy Chord is one chord at a time**, the newest key's. Two chords at once, or one the pedal still holds under the
  next, is what a beginner's hand does by accident and it is only mud. A note both chords have is struck again.
- **The voicing depends on the key alone.** The chord is folded into the octave from the fourth below the tonic up, so
  chords next to each other share their notes' places and move little, and the same key always gives the same sound.
  Choosing the inversion nearest to the last chord would be a little smoother and not predictable.
- **It is the key you hear**: chords are built from the sounding note in `song.hearIn`, so with Easy Transpose C is still
  the home chord. The scales are major and natural minor: the seventh degree is diminished and the minor's fifth minor,
  as the scale has them (not the G/B or major V a band might play there).
- **A key outside the scale plays the chord of the scale note just below it.** Never silence: on stage that is taken for
  a fault. Every such key is a semitone from a scale note on both sides, so "nearest" is a tie; below is one rule to
  learn, and a slip from a white key to the black one above it changes nothing.
- **Sus2 and Add9 leave out a second that is only a semitone above the root** (third and seventh degree): a plain triad.
- **A Mono place plays the chord's root**, so Easy Chord on a bass gives a bass line. Mono with the arpeggiator: only the
  key Mono picks, over the octaves.
- **The arpeggiator's time is the click's grid while the click runs**, whatever the tempo does; without it the first key
  is beat one. The first note sounds with the key (15 ms later, so that a chord's fingers count as one), or on the beat
  when that is at most 30 ms off; the next steps are on the grid, none closer than half a step.
- **The audio clock plays the steps.** Each is a note command with its own frame, sent 100 ms ahead; a key, a setting or
  a tempo change takes back what has not sounded.
- **It is played, not typed** (the first build was: Ryan, "too stiff"). One slider, Feel, from exact to loose, in the
  middle by default. The bar's first beat is the strongest and stays exactly on the click; the beats are lighter, the
  steps between lighter still and a few ms loose (12 ms at the most in the middle of the slider); the line leans into
  its top note, eases off a repeated one and follows how hard the keys were struck over a few steps; notes run into each
  other and ring on when the hand lifts; the pattern comes back to its first note with the bar; now and then a step is
  left out, turns to another note near by, or is two notes. Each step is placed from the grid, so nothing drifts, and
  chance is seeded, so a render repeats. Exact is the plain grid.
- **On a piano a run through the chord stays a machine, however it is accented** (Ryan: "still stiff", at every Feel).
  So there is an order called Piano, to choose; every sound, a piano too, starts on Up, because the user heard it as
  "better, still stiff" and rules written by guess were not going to cure that (BACKLOG says what might). It doesn't run through the notes: it plays bars as two hands would in a slow song, a rolled bass that rings on
  under one pedal, an answer of a few notes above, rests. The top line keeps shared notes and else moves by step; how
  busy it is follows how hard the keys are struck; a chord that comes back brings its figure back, varied; every fourth
  bar leaves room. It adds only notes of the held chord and, sparingly, the key's ninth.
- **It knows a new chord from an added note**: fingers that stay on shared notes belong to the new chord when they make
  the plainer chord with the new keys. A hand a moment late is still that beat's.
- **An Easy Chord is as loud as the key alone would be** (Ryan: "too loud"). Its notes share the level by a gain of their
  own, not by velocity, which would make them duller.
- **No Latch.** The sustain pedal is one: the pattern goes on under it and the next chord takes over. A latch would need
  a way to stop it on stage.
- **Plugins' notes never go through them**, on any place, and a plugin that holds the same key doesn't keep the player's
  arpeggio going.
- **Snapshots hold which order and which chord, off included**; speed, octaves, length and the bass note stay the song's.
- **Bridge**: minor 12, capability `noteFx`, contract 1.6.0. The web engine is never sent the rows (as D72's).

## D80: Plugins update by themselves, also those from a folder (Rig 2.6; the user's ask, coordinator's brief, 2026-12-22)

- The user: "allow plugin autoupdates". Signed plugins from the catalogue did already (D65). Now:
- **A signed plugin added from a folder follows the catalogue** once the catalogue lists it, like one installed from there:
  the same checks, the same quiet moment, and new permissions wait for the user. This takes back a part of D66 on purpose.
  Its first catalogue update makes it a catalogue plugin. Approval, settings, storage and the user's sounds stay.
- **D66 stands** for an unsigned plugin (the catalogue never takes its place) and for a signed one that is being worked on:
  if the installed files or the folder they came from changed since, new versions come only from that folder. The page says so.
- **An unsigned plugin can update from its own folder, if the user turns that on.** Off by default; the page says "When on,
  Worship Rig installs and runs any newer version put into its folder. Nobody checks it."
- **Only a higher version, and only a whole one.** Rig looks at launch, when Settings > Plugins opens and every 15 minutes,
  and never fetches a file from the cloud. All files must be on the Mac and unchanged for 30 s; 10 minutes when a file the
  installed version has is missing, or when only manifest.json is new. An unsigned folder has no list of its files, so a sync
  stopped halfway for longer than that can't be told from a finished one: Update from folder puts it right.
- **An update never** gains permissions, changes the id or the kind, goes down, or goes from signed to unsigned. Checked when it
  is staged and again right before it is installed. By hand, Update from folder may still go from signed to unsigned, but then
  the sheet asks for everything again and the switch is back to off.
- **One switch per plugin**, "Update automatically": on for one that follows the catalogue, off for a folder. Off, a catalogue
  plugin is only offered Update. Settings > Mac > Updates still rules the network; a folder is not the network.
- **When**: the quiet moment of D65 (2 minutes without input, no drone, no recording, no plugin's sound), and not while any
  plugin holds a play session or this one has a window or an import open. One short notice after it, none while Perform is
  locked.
- **Amended in 2.8: other `exports` are no request for more**, for a signed plugin's update from the catalogue. A plugin's update with eight
  new moods waited for the user, for eight names. An export is a name that can be taught to a pedal or key: nothing happens until the
  user does that, the plugin then hears only the name, and it is no press that opens a picker, a window or a download. The new list
  is taken over into the approval, so the new ones can be taught; the notice says how many there are, and names a taught one that is
  gone. Another label for the same name keeps its pedal. Every other permission waits as before, also together with new exports, and
  then the sheet names all of it. An unsigned plugin waits as before.

## D81: The menu-bar popover shows the plugin that plays (Rig 2.6, plugin API 1.5; owner's ask, 2026-12-22)

- The owner, with Ambient playing: "when ambient is on and playing, modify the menu bar so that it shows separate controls for
  ambient". The popover showed a song he wasn't playing and three he might play next.
- **A card in place of the songs, one tap between the two.** It opens on the plugin while one plays and on the songs otherwise,
  also when his own note has paused the plugin: then he is playing, and the songs are what he needs. The switch says it is
  paused. Nothing changes the view while the popover is open, and nothing is remembered.
- **Master, Fade and PANIC never move**, so the hand finds them in either view.
- **Rig draws it from the panel the plugin already sends** (D68), so it works for every plugin and with Ambient as it is out
  today. Without marks Rig takes the first status, choice, slider and main button. `mini` (API 1.5, at most four) is for a plugin
  whose best four are others. Four, because that is what fits above Master with 44 px targets.
- **The slider isn't a volume Rig adds.** Ambient's first one is its pads' level. A level for a whole plugin would be a new thing
  in the mixer; Master is right below. Ambient can mark a better one.
- **Rig says "Paused while you play" only for a plugin whose card has no words**: Ambient's own line also says when it comes back.
- **Straight from the Mac to the popover**, not over the bus: the bus's state goes to the phone remote too, where plugins don't
  show (D68), and Rig's window may be hidden and throttled.
- **Perform Lock doesn't hold the card**, as it doesn't hold the popover's songs, drone or Master.
- **A stopped plugin's card stays until the popover closes**, with Start, so PANIC or a wrong tap can be undone there. After that
  the plugin is started in Rig's window or by its shortcut.

## D82: What a player hears keeps its time while Rig's window is hidden (Rig 2.6; owner's ask, 2026-12-22)

- Heard with Ambient playing and only the menu bar showing: "it feels a bit emptier than the recordings". The page's queue hands a
  plugin's note to the engine 120 ms ahead, from a 40 ms timer. WebKit runs a hidden page's timers once a second, so all notes due
  within a second were played together, up to 0.9 s late: a phrase became one or two strokes. No note was lost or refused.
- **The page asks the Mac for a clock** while it is hidden and a timer that matters waits: a script from Swift every 40 ms, which
  runs at once in a throttled page (as the menu bar's state does). It is let go a second after the last one. With the window in front
  nothing changes.
- **What uses it**: any plugin's notes and the way its recordings give way to the player; a scene's half-second glide of the sends
  and rooms, which was one jump up to a second late; the last value of a learned knob; and what the plugins and phones are told
  (the song, the scene, an edit), which SetFlow and a setlist follow. Decorations, saves, watchdogs and the lag probe wait as before.
- Not a longer look-ahead for notes: the engine can't take a queued note back, so Stop, PANIC and the player's own note would each
  leave a click up to a second later. Not the core's meter tick: it falls to 4 a second when no meter shows, which is most of the
  time in a hidden window. Not WebKit's private switch for hidden timers: it would wake every timer of the page.

## D83: The song that plays gets all its samples (Rig 2.6; owner's ask, 2026-12-22)

- Found while measuring Ambient: a decode that would pass the sample cache's hard cap (1050 MB on a Mac) was refused, and never
  asked for again on that song. A big song chosen while another still sounded, or with its neighbours pinned, kept holes for as
  long as it played: notes from a sample far away, or none. "Ambient: Night" (914 MB by itself) played 3.6 LU too quiet, its pad
  a different sound. It can happen to any big song on stage.
- **Refused samples come back.** The sampler service remembers what a sampler on the playing song lacks and asks again once a
  second while there is room: under the hard cap after everything nobody plays has gone (neighbours, pins of other songs, the song
  before once its tails are over; the cache already lets go of these first). Nearest to the last note played first. The unit gets a
  whole new table, as it does for samples that land after a commit, so nothing on the audio thread is new.
- **The limit follows the Mac's memory**: `rig_config.cache_hard_mb`, a tenth of it, at least the old 1050 MB (8 GB) and at most
  3 GB; 1638 MB with 16 GB. Only what sounds can use that room: the soft cap (700 MB), the controller's 600 MB for pins and the
  engine's pin budget stay, so an ordinary set takes no more than before. The iPad stays at 320 MB, whatever is set.
- **A song that is too big even so** says so on itself, in Edit, after 15 seconds, and in Settings' memory line. No toast.
- Not chosen: half of the velocity layers (it changes how a sound plays), and int16 for everything on the Mac (half the memory,
  but every bundled sound would stop being bit-identical to 2.5). Identical sounds in two places already share their samples.

## D90: Audio Unit instruments, each in a process of its own (Rig 2.7, beta, off; the user's backlog, 2026-12-22)

- The backlog: "Plugin hosting (Sunday Keys gap). Host Audio Unit v2/v3 instruments on the Mac as a slot type." A player's own piano or
  synth plugin can now be a sound in a song, beside Rig's.
- **Never inside Rig.** Every plugin is loaded out of process (`kAudioComponentInstantiation_LoadOutOfProcess`), and one that can't
  be is not used. macOS puts all AUv2 of an app into one such process, so one that dies silences the others too. Rig itself, its own
  sounds and the recording play on. Rig loads them again by itself, at most once a minute.
- **The audio thread never calls a plugin.** A render thread per plugin does, one device buffer ahead: 2.7 ms at 128 frames. Asking the
  plugin inside the audio callback would save those, and would let a plugin in an endless loop stop the service. Rig's own sounds
  aren't delayed.
- **An ordinary instrument to everything else** ("inst.au"): strip, sends, pairs, meters, recorder, parts, note effects, layers,
  song switches with held notes. The core knows only `rig_ext.h`, so a Windows shell could put VST3 behind the same interface.
- **A song switch waits for its plugins** while the old song plays on, 6 s at most. The first song after launch doesn't wait.
- **The pedal goes both ways**: Rig holds the notes as it does for its own sounds, and the plugin gets CC64 for a piano's resonance, except
  where Rig lets notes go under a held pedal (mono, arpeggiator, pedal hold time, two keyboards).
- **Wheels**: the bend wheel always. The mod wheel and the expression pedal only where the song has them on Nothing.
- **Its settings live in the song**, 64 K characters at most (a chart's limit; the library is meant to stay under 2 M). Bigger ones are not
  kept and the page says so. A file beside the library was left out: a song carried to another Mac would lose it without a word.
- **Phones and Rig plugins** see such a place by name. They get no settings, and what a phone writes keeps the Mac's. Only Rig's own page can
  open a plugin's window.
- **Scanned when it is asked for**: reading the names opens nothing. Nothing is scanned or loaded while the setting is off.
- **Behind Settings › Sound › Advanced › Audio Units (beta), off**: it is tested with Apple's own three instruments only.

## D93: The Mac app for Intel is the same app, built twice (Rig 2.6; owner's idea, 2026-12-22)

- The first plan was 1.2: the Electron shell with 2.x's page and the old web engine, for "Macs older than M1". The owner: "isn't
  the core cpp? can we create another wrapper for intel for 1.x?". It is, and no wrapper was needed: the core, the Swift shell and
  the page build for x86_64 as they are. Intel Macs get all of 2.x, and nothing has to be kept up twice. No 1.2.
- **Two downloads, not one universal app.** The arm64 file names are in every installed updater, in 1.1's and on the site; they
  stay as they are, and nobody downloads a second processor's code. The Intel files are `Worship-Rig-x64.dmg` / `.zip`, 1.x's
  names, so 1.1.2 on an Intel Mac offers the right file by itself.
- **The Intel files never touch the arm64 release**: built after it is out (release-intel.yml), with a checksum file of their own
  (`SHA256SUMS-x64`). An Intel Mac is not told about a release that has no Intel files. The Intel app on an Apple Silicon Mac
  (Rosetta) is offered the arm64 one.
- **macOS 14.5, as on Apple Silicon.** The Swift side would run on 13 with a dozen small `#available`s. The page would not: the six
  themes are written in CSS nesting (macOS 14.2) and `light-dark()` (14.5); on 13 none of their rules apply and the app has no
  colours or layout worth the name. Both could be compiled away at build time, but there is no macOS 13 machine to check it on,
  here or at GitHub. On 12 container queries, `color-mix()`, the login item and `std::to_chars` are missing too. Those Macs keep 1.1.2.
- **Same limits as Apple Silicon for now.** Auto's 128 voices were sized on a Linux x86 machine, not on an M chip. The workflow
  prints what voices, the drone and Surround cost on GitHub's Intel machine; if 128 voices don't fit its budget, Intel gets 64.
  **They don't (2.8).** That machine is a 2018 Mac mini (i7-8700B, virtual). Two runs: 128 held voices of the costliest sound,
  dx-epiano, take 107 to 151 % of the time there is, of warm-pad 62 to 67 %. So Auto is 64 on Intel; 128 and more can still be
  chosen in Settings. The price: with many layers and the pedal down, the oldest notes give way sooner, sampled ones too, which cost
  little. 2.8's lighter filters don't change this: they are in the EQ, the Room and the samplers, not in the synth voices.
- Nobody here has an Intel Mac. The self-test runs on GitHub's; how it feels under the hands is not known, and the site says so.

## D92: A playing plugin's controls are on the phones too (Rig 2.7; owner's ask, coordinator's brief, 2026-12-22)

- **The ask.** With Ambient on the Mac, start it before the service, change the mood, make it quieter or stop it from a pocket.
  This takes back the "not on the remote" of D68 and D81 for the card: the full panel stays the Mac's.
- **The same card as the menu bar's (D81)**, on both remotes, drawn by Rig from the plugin's panel with plain text: at most four
  items, the ones marked `mini` or Rig's own pick. The basic remote has the popover's switch (Songs / the plugin) and opens on
  the plugin while one plays. The full remote has a module under the plugin's title, with a dot while it plays, and never goes
  there by itself.
- **Who may.** Every paired phone, at every level: a phone that may switch the drone on and change the song may start a plugin.
  There is no view-only level today. Perform Lock and the Mac's screen lock hold the card as they hold a phone's other commands:
  only a Full access phone works through them. The popover's card isn't held by Lock (D81), a phone's is: the popover is at the
  Mac, in the player's hand.
- **A phone is never the user at the Mac.** Its press goes to the plugin as panel input but doesn't count for `window.open`,
  `songs.make` with `force`, `surround.set` or `sounds.import`. Its Start doesn't forgive a plugin that keeps crashing. It can't
  install, enable, approve or set up a plugin.
- **A button says what it showed.** Start / Stop is one button that flips. A press carries what the phone showed, and the Mac
  drops it when the button is something else by then, so two phones that both press Stop don't start it again.
- **Nothing is sent while no plugin plays.** A phone asks once per connection what could play; that answer is how it can start
  one. The items go only while a phone has the card open, and the plugin hears that its panel shows only then.
- **From the server to the app, not through Rig's page** (as D81): it works with the window hidden and the page busy.
- **Not done: the whole panel in the full remote's sidebar.** It isn't free: 48 items and their updates would need their own
  limits and their own rule for who may press what. The four on the card are the ones a pocket needs.

## D91: The next song is there when you press Next (Rig 2.7; owner's ask, 2026-12-22)

- Measured first (M4, songs of 362 and 619 MB): a song that isn't loaded made Next wait 0.3 to 0.9 s on a quiet Mac and 1.5 to 14 s
  on a busy one, because Rig loaded all of its samples, at low priority, before it played any. A set of big songs never had the
  next one ready: two of them don't fit the 600 MB that songs may keep. Now: 2 to 6 ms when ready, else 0.07 to 0.3 s.
- **A song plays from its first notes on.** First: what was played on that sound the last time since Rig started, else C3 to G5,
  in the soft and medium layers, and enough of the medium layer that no key is more than half an octave from a sample. About a
  third of a piano. The others follow at once and join the sound every 0.1 s, as D83's tables do. The playing song still gets
  all its samples; for that moment a very low or very loud note may come from a neighbouring sample.
- **What stays loaded**, in this order inside the old 600 MB: the playing song, the first notes of the next (or cued) one and of
  the one before, then each of the two whole, then the farther ones. D83's extra room stays with what sounds.
- **The sign on Next is a dot**: full, half (it plays at once, the rest follows) or a ring (a moment's wait). No words, no toast.
- **What is held keeps the old song's sound.** A sound both songs have was one channel, so held notes took the new song's level,
  pan and tone at once. Such a channel is reused only when nothing sounds in it or nothing differs. The old room rings to its end
  at its own level (two at most; it was faded in 0.8 s). The drone's level moves with its fade.
- **"Fade the pads across"** is a choice per set, off by default: 2 to 12 s for the drone's change and for the old pads once let go.
  It never takes a held note away.
- **Back.** For 15 s after a change, Prev goes back to exactly where one was: the entry, the snapshot with its moves, the Revert
  snapshot. Cueing another song ends that. O-AW-2 stands: with a cue set, Prev steps back in the set.
- **A double press is one press**: the same way within 0.7 s, from a foot switch, key, click, hotkey or phone; a setting, on by
  default. Back is never held off, a new cue clears it, and a plugin's (an MD's) commands are not presses.
- **Skip is a mark on a place of the set**, not a removal: Next, Prev, the cue and the loading pass over it, a tap still plays it.
- The order is changed in a small list behind the set's name; the Setlist module itself keeps its shape. Under Lock it is shut.
- Not chosen: more memory for songs that don't sound (against D83), remembering played notes in the song file (a file that changes
  by playing it), an automatic Next, tempo glides.

## D94: Less processor for everything, less memory for songs that ask (Rig 2.8; owner's ask, 2026-12-22)

- The ask: "is there any way to modify the engine nondestructively in a 2.7/2.8 to make ambient more resource efficient?" Measured first,
  with the plugin itself driving the core offline (`tools/lean/ambient-messages.mjs`, `rig_replay`; an M4, 13 to 16 places).
- **Processor: filters were most of it.** A place's EQ, its instrument's filters and the plugin level's cut took 60 % of a mood without
  Surround; resampling 5 %, the Room 14 %. A filter waits for its own last output, so one channel at a time leaves most of the
  processor idle. Now both channels run side by side and two filters at once, silence costs a filter at rest nothing, and one that
  changes nothing (a low-pass at the very top) is passed by. Every bit is the same, for every song: all 118 golden renders are
  identical files on an M4, and the tests hold the new loops to the old ones' bits on every processor they run on. So it needs no switch. CONTRACT_CHANGES "LEAN" has the numbers: 38 to 47 % less.
- **Left alone:** quiet voices under loud ones (all voices' resampling together is a fifth of a percent of a core, and leaving one out
  changes the sound), the Room, Surround's own filters (already four at a time), the mixer.
- **Memory: two things a song can ask for, off for every other song.** `patch.halfMemory`: its samples are kept at 16 bits.
  `slots.<i>.reach` [low, high]: only the samples that these keys use are loaded with it. Of the 300 to 420 MB of a mood, 100 to
  140 MB were ever played in hours: whole sets of 84 bells for six notes. The plugin knows its keys; Rig can't guess them.
- **`reach` is not `range`.** Every key still plays. One outside it plays from the nearest sample there is, and its own is there
  within a moment and stays. So a wrong guess costs one note's tone once, never silence.
- **By song, not by instrument.** `"storage": "int16"` in a manifest (HALFMEM) stays and is right for a pack made for this. But the same
  pack may play in a worship song, and that one must stay bit for bit what it was. So a 16-bit copy is a sample of its own in the
  cache, and a channel is never carried over between a song that asks and one that doesn't.
- **What 16 bits sound like**: the difference lies about 90 dB under the music, 113 dB under full scale.
- **Asked for by** a plugin's `songs.make` (API 1.6) or a song file (patch packs). No switch in Edit: nobody should have to know.
- Not chosen: 16 bits for everything (D83), streaming from disk (a disk that sleeps or is busy is a risk on stage), guessing the keys
  from what was played the last time (the first evening would be full size, and a wrong guess would be ours).

## D95: Room for more in a plugin (Rig 2.8, plugin API 1.6; coordinator's brief, 2026-12-22)

- **320 recordings a plugin** (64 from API 1.3), **48 options in a choice** (24), and **a zip of 160 MiB in the catalogue** (72).
- **Why they were what they were.** Recordings and options: round numbers for what was there then; nothing depends on them. Recordings
  are played from disk, about 2 MB of memory each while they play and six at once, so more of them cost memory nowhere; each is decoded
  once when the plugin is installed. 72 MiB: Rig 2.2 and earlier refuse the whole catalogue for one larger zip, every other plugin
  and every withdrawal in it included.
- **320, first 160.** An hour of a train ride without a repeat takes about 250 short recordings. Measured with 320 (61 long ones, 259 of
  15 s; 105 MB): installing takes 2.8 s, off the main thread (1.9 s with the 61), nearly all of it decoding each one once, and the
  memory stays at one buffer; reading the plugin at launch
  and for each click 10 ms when it is signed (4.2 unsigned, 1.2 unsigned with the 61). Six at once per plugin and 12 in all stay.
- **What went with it.** The manifest was held to 64 KiB, and 320 recordings with their labels and credits come to 94: 192 KiB from
  API 1.6. The answer to `sounds.list` could pass a message's 64 KiB: 256 KiB for it, from API 1.6. And a plugin's page in Settings
  lists 12; a longer list is one line until it is opened, with a missing recording always in sight.
- **More needs `"api": "1.6"`**, and that needs Rig 2.8. An older Rig refuses the plugin with "needs plugin API 1.6", as always, and Rig 2.8
  holds a plugin of an older API to the older numbers, so nobody publishes one that an older Rig chokes on.
- **Large zips have a list of their own.** `newer` (D69) won't do: Rig 2.2 reads it. An entry's `large` is the same list again,
  read by Rig 2.8 and later; the others don't know the word, skip it and offer what they offered. Checked with the code of 2.1.2, 2.2.0,
  2.4.0 and 2.6.0. A plugin therefore needs a release of at most 72 MiB in the catalogue before a large one, and `rigp` says so.
- **160 MiB is the tool's rule, not Rig's** (264 MiB since 2.3): it is what somebody should have to download for a plugin.
  Raised to 220 MiB on 2026-12-24 (the owner's call, for more recordings in Ambient); Rig needed no change.
- **48 is as many as a list can hold and still be read.** The sidebar already drew more than five as the system's own list. The menu
  bar's card and the phones had only arrows: 24 taps to the other end. There the name now opens a list, from six options on; the
  arrows stay. The phones use their own (a finger knows it; the select over the name has no
  look of its own, or WebKit gives it 21 px of height); the popover draws one over the card, as it does for the drone's keys.

## D96: A plugin brings its own sounds (Rig 2.8, plugin API 1.6; owner's ask, 2026-12-22)

- The ask: "can you also make it so that you can download sounds automatically while downloading plugin, and it's one process?" Until
  now a plugin with sampled instruments of its own meant a second download, an unzip, a drag into My Samples and Rescan, and nobody was
  told when that folder had grown old.
- **One button, one bar, one line in the sheet** ("Bring its own sounds, 155 MB, into My Samples"), and a quiet "Without the sounds". The
  sheet still comes before the first byte of them: they are the user's folder and the user's disk. The plugin runs meanwhile.
- **The manifest names them** (`soundPack`), so the plugin's signature covers them: address, size, SHA-256 and the digest of the files.
  The catalogue only repeats name and size, to say so in Available. Rig fetches from GitHub's release assets, as plugins do, and
  nowhere else. Not chosen: a pack signed and listed by itself. It would be a second thing to publish, revoke and trust, and no pack
  is shared by two plugins.
- **A folder is known by what is in it.** Its digest covers every file's path and hash. So a folder put there by hand is recognised and
  looked after, the same sounds are never fetched twice, and the manifest's `earlier` tells an old release from a folder the user has
  changed. **A changed one is never written over**: Rig says so and offers Replace, which puts it in the Trash.
- **Never half a folder**: made ready in a hidden folder beside it, checked, then the two change places in one step.
- **Updates** go in with the plugin at the same quiet moment. If the sounds can't be had, the plugin updates alone and says what is
  missing; Rig tries again with its next check. Nobody who was never asked gets a download: only a folder that is there already is
  kept up to date. A folder the user deleted stays deleted.
- **The plugin may ask for them itself** (`soundPack.get`), only within 2 s of the user's press on its panel or window at the Mac: the
  place where somebody notices that a sound is missing is the plugin, not Settings. It is the same as "Get its sounds", and the yes of
  someone who said no before.
- **Somebody whose plugin brought none and whose folder came by hand** needs to do nothing: the version that brings them is no request
  for more (nor are new `exports`: D80), so it installs by itself, and a folder that is an earlier release is brought up to date with
  it. With a file of the user's in it the plugin updates and the folder stays. Checked in the app.
- **A plugin that renews its songs after that** (`songs.make`) says so once: what it does within 10 s is one message with one Undo. A song
  the user changed in between stays, and is named.
- **Only sound and text**, one folder, no songs: a plugin asks for its songs (`songs.make`), and the user sees whose they are.
- **512 MiB** for the zip, 640 MiB unpacked, 4000 files, 64 MiB a file, and 1 GiB has to stay free. The largest one known is 155 MB and
  may become 250. Twice that leaves room for years, and is about half an hour on a slow line. A longer download than that would
  need a page of its own.
- Not chosen: the sounds inside the plugin's zip. Each release of the plugin would download them again, the catalogue holds 160 MiB, and
  My Samples would not have them for anything else.

## D97: A plugin may hear the notes the player plays (Rig 2.9, plugin API 1.7; the owner's Afterglow, coordinator's brief, 2026-12-22)

- **Why.** Ambient's Afterglow makes a quiet mood out of what was just played. Until now a plugin was told only that somebody plays.
- **A permission of its own**, `keys`, and a second yes: the plugin has to ask for it when it needs it (`keys.listen`), and while it listens Rig says so
  in the list of plugins. The sign is Rig's, so a plugin can't leave it out.
- **Not together with `net`.** Rig can't see what a plugin does with what it knows. It can see to it that a plugin that hears has no way out of the
  Mac. It could still write to its own storage; Ambient doesn't, and its tests say so. Not chosen: taking storage away from it too (it holds
  the settings and pieces it had before).
- **Notes only.** The length says what the pedal did to a note, and no more is needed. No controller, no keyboard's name.
- **Late, but not at the end.** The concept says a second late. No note is told sooner than a second after it was struck, so nobody can play along; but a
  chord that was held is told as soon as it is let go. With a whole second there, the last chord had rung out (20 dB down) before a plugin could know
  of it, and what came then was heard to begin. Now the hole is 13 dB deep for half a second, and what comes is 3 dB over it.
- **Forgotten on PANIC, on any change of song, with the audio, when nobody listens.** "By hand" isn't told apart from a plugin's or a setlist's
  change: the simple rule forgets more.
- **`away` belongs to Rig**, not to the plugin: only Rig knows of the player's note in time. A pad's release of three seconds under his first chord is
  just what it must not do. And no change to a release, which would be a sound of its own: the level that D73 made does it.
- **`room` is a send, not a copy of the place.** The concept asked for a softened copy. Fade, level and cut were there (D72, D73); what was missing was
  distance. The place's own send is the song's and stays.
- **Which keyboards.** All that the player has set to play. Rig doesn't know whose they are.
- **Bridge**: minor 15, capability `noteRoom`, contract 1.9.0.

## D98: A snapshot can take its time (Rig 2.9, SNAPTIME; from the owner's backlog, 2026-12-22)

- The ask: "Up to 5 snapshots per song with timed transitions (beats, bars or seconds)." From verse to chorus the pads open, the piano
  comes up and the room grows over exactly two bars instead of at once. There was a 0.5 s glide already (v11-scenes, D26.1): this extends it.
- **One choice per snapshot, "How it comes in"**, in the Save snapshot dialog: at once (as before, the default), over 1, 2, 4 or 8 bars; a
  song without a tempo offers 2, 4, 8 or 15 seconds. Beats were left out: a bar is what a band counts. Every way to a snapshot takes the
  snapshot's own time: tap, foot switch, menu bar, phones, plugins.
- **A new snapshot is offered two bars** (the owner, after the demos), then whatever was chosen last on that device. One that exists keeps its
  own: with one playing, the same dialog can save a new one or update it, so where the two differ the control's first line says both ("New:
  over 2 bars · Update: at once") until somebody chooses. Quick's numbers have no such control: a new one from there comes in at once, as does a
  plugin's or an import's that doesn't say.
- **"As saved" comes back at once.** It is no snapshot and has no place for a setting. A verse to come back to over bars is saved as one.
- **With the click it ends on a bar line**: the one nearest to its length, so a press a little early or late still arrives with the bar.
  Without the click it takes its bars from the press. A new tempo meanwhile keeps the bars. Rig sends MIDI clock and never follows one, and
  the clock runs with the click: there is no other bar line to know.
- **What glides:** instrument and drone levels, the wheel, Room and Echo sends and levels, the Room's cuts and shimmer, the Echo's feedback and
  tone. **The room itself** can't be stretched: the old and the new one play side by side and one fades into the other for as long as the
  change takes (two rooms' work meanwhile). In Chrome's engine it swaps in 0.8 s.
- **What can't be between:** an instrument or drone that comes on starts from silence, one that goes fades out and only then is off, so held
  notes are never cut. An arpeggio or chord changes on arrival, or with the first note of a sound that comes from silence. The echo's time
  and the drone's key change at the start, in the engine's own crossfades.
- **Who wins:** another snapshot goes on from where things are; the same one again is there in 0.5 s, and so is everything after a PANIC. A fader the
  player moves stays under the hand, and stays there when the rest arrives. Revert and another song end the change.
- **The faders move with it**, so a hand takes one over where it is. Otherwise one thin line along the snapshot's name; no counter, no
  cancel button.
- **Stored beside the snapshots** (`snapIn` on the song), not in them: Rig 2.8 and older keep a song field they don't know and drop one inside a
  snapshot. The price: a snapshot deleted in an old Rig shifts the times by one. **Snapshots 4 and 5 are lost** in an old Rig, which cuts the
  list at 3.
- **What a snapshot holds is unchanged** (D25, D26.1): no instrument, tone or EQ. The wheel moves a filter if the song routes it there. Tone in
  a snapshot would send every tone edit to the snapshot instead of the song; that is a decision of its own.

## D99: A piano that answers the hand, as an optional pack (Rig 2.9; owner's ask, 2026-12-22)

- The owner, a keys player, called the piano stiff in every arpeggio test, at every timing setting, while the electric piano and the harp
  sounded good. **Much of it is the sound**: on the bundled grand everything from velocity 16 to 52 is one recording within 3 dB, 53 is 4
  to 7 dB louder, and a repeated note is the same file again. In soft repeated chords 78 % of the clearly different touches came out alike. How
  much of the feeling that explains only his ear can say (demos). Numbers: CONTRACT_CHANGES "ALIVE".
- **The source: the bitKlavier Grand** (a Steinway D at Princeton, 16 layers, CC BY 4.0 on its own page and on archive.org), microphones
  "Stage Lid ORTF": the middle of the image, sums to mono with 0.2 to 0.8 dB lost, floor at -83 dBFS, layers 1.9 dB apart, strings that ring
  30 s and more. Second: Salamander, remastered (Accurate-Salamander, CC BY): the same Yamaha as today's, brighter.
  Not taken: VCSL's pianos (CC0, 2 to 4 layers), Headroom (CC BY, 5), Iowa (3, no licence named), FreePats' uprights (2), Piano in 162 (no
  licence named), and what is NonCommercial, NoDerivatives or ShareAlike.
- **Loudness joined, not layers crossfaded.** Two recordings of one string at once beat against each other and cost two voices; with ten
  layers and an exact level the change of recording is a change of tone alone, the size of a real one.
- **Another take = the layer beside it**, at the note's own loudness: a real second stroke of the same key. Tried and left out: the key next
  door, repitched (7 dB of spectrum away: another piano), and layers more than 5 dB apart.
- **Left out: string resonance under the pedal.** Built (twelve tuned strings, 0.1 % of a core) and measured: 25 to 33 dB under the music,
  0.15 dB in the quietest places. More of it would have coloured the notes.
- **Half pedal and the catch stay, off by manifest.** They do nothing for a pedal that is a switch and lifts after the next chord; with
  a pedal that stops half way they are 15 to 22 dB under the music and up to 1.2 dB right after the lift.
- **Two sizes by memory, not by disk**: 112 MB would download quickly for everyone, but 539 MB decoded is too much for an iPad.
- **Not done, for the owner to decide: the bundled grand itself.** The same three layers with `level` and `gain` lose their steps for no download
  at all (demo "today-levels-joined"). It would change the sound of every song that uses it, so it needs his yes: in place, or
  as a second entry with the same files.

(The proposal that stood here, a sound pack without a plugin, is built: D100.)

## D100: Sound packs to download, in Settings (Rig 2.9; D99's proposal, the owner's yes, 2026-12-23)

- **Settings › Sounds & Samples › My Samples has "More sounds"**: a row per pack with its name, one line, its size and Get. The bar comes
  in its place; then it says Installed, with Remove. Nothing in the catalogue, no heading. Not on the iPad, in Chrome or on the phones.
- **Nothing new underneath.** A sound pack is a signed plugin of kind `content` with a `soundPack` and nothing else: no code, no folders, no
  permissions. So the key, the catalogue, the download, the check, the swap, updates at a quiet moment, withdrawals, the Trash and "a folder
  the user changed is left alone" are D65's, D80's and D96's as they are. Plugin API 1.7, which isn't out yet, so no new number.
- **Get is the whole yes.** There is no permission sheet: it asks for nothing, and the size stands beside the button.
- **The catalogue has a list of its own for them, `packs`.** Rig 2.1 to 2.8 know the kind `content`, and would show such an entry in
  `plugins` as a plugin that needs a later Rig: no harm, but a row nobody there can use. They skip a list they don't know. Checked with the
  code of 2.1.2, 2.4.0 and 2.8.0, both ways. `revoked` is shared.
- **Two sizes are two packs**, each with its own id, folder and instrument, in one row by the catalogue's `group` and `label`. So a song
  keeps the piano it was made with, either can be removed alone, and nobody has to be moved from one to the other. The price: a song with the
  full one doesn't find it on a Mac that has the small one. Not chosen: one pack with a size inside (every rule of D96 would need a second
  case), and the same instrument id in both (which one plays would depend on what was installed last).
- **Never from a folder.** An unsigned pack is a folder of samples, and those go into My Samples by hand, as always.
- **Settings › Plugins doesn't show them** or count them: to the user a piano is no plugin.
- **Opening the page asks nobody.** The list is the catalogue as the daily check read it; with that check off there is only what it knew.
- **Credit** (author, licence) shows in the row once a pack is installed, and is in its folder.
- **Nothing is uploaded and no catalogue has changed.** Hosting the piano needs the owner's yes.

## D101: Where the Mac's sound comes out (Rig 2.10, lane MAC210, 2026-12-23)

- **One place decides which output the Mac app plays on** (`RigOutputKeeper`): the player's choice if it is there, else the Mac's default. It
  tries again when that changes, and by a timer that slows to one look in five seconds. The page no longer restarts the sound every ten
  seconds while there is no output; it says so and leaves the app usable, as on Windows.
- **Back to the chosen output when it returns**, in the middle of a song too: Settings says it is the one. While it is away Rig plays on the
  default, as before.
- **Nothing is reopened that needn't be.** Every change of any device used to reopen the output, with a gap.
- **What is said, and when.** Once per loss, not per try, and only after a moment (0.25 s without any output, 0.75 s for one that won't open):
  while devices change hands there is briefly none.
- **After a sleep** the sound is opened anew only if it stands still two seconds later. CoreAudio brings it back by itself in most cases.
- **A held note goes through a change of rate** as on a Mac that had the new rate all along. The master's compressors carry on: starting afresh
  was the audible part (up to 3.5 dB less for a quarter of a second, on every instrument). An Audio Unit is the exception: it is set up
  again and starts silent, as D90 has it. Striking its notes again by ourselves would be wrong for a piano.
- **The compressor per output pair is a switch, not an amount** (D59's wish). The amount is the song's Glue, and a desk either has a
  compressor of its own on that channel or not. Out 1–2 always has the song's: that is the mix itself. The limiter stays on every pair.
  Called Glue, as in Edit › Master. Kept per interface on this Mac.
- **The Output row is back in Edit.** D64 removed it with the classic panels, and with it the only way to route a sound: per-pair Glue would
  have had nothing to act on. It shows only where there is something to choose.
- **Not changed:** the names of output pairs, what a pair plays, and every sound at a steady rate (bit for bit).

## D105: A sound's own effects (Rig 2.11, lane SOUNDFX, 2026-12-24)

- **Two places in a row, on each sound.** Off is absent, and then the strip is the one of 2.10, bit for bit.
- **First thing in the strip: before the level, the EQ and the sends.** A drive after the fader would clean up whenever the player fades, and
  roughen when a snapshot raises the sound. The EQ afterwards takes the edge off what an effect adds, and the Room, the Echo and the chorus hear the
  sound as it comes out of its amplifier. The price: turning a sound down before a drive isn't possible; the Amount is for that.
- **Six effects, one to three controls each:** rotary speaker (Speed, Strength), drive with a cabinet (Amount, Tone, Speaker cabinet), tremolo (Speed or
  In time, Depth, Side to side), phaser (Speed, Depth, Color), ensemble (Amount, Movement), compressor (Amount). One of each per sound. Not
  made: a delay or a room per sound (the sends do that), a graphic EQ, a wah.
- **The compressor is in** because it costs next to nothing and a piano in a full band is where it's missed.
- **Named rows, not "knob A".** `fxDriveAmount` has its own default and its own name in MIDI Learn, and an effect taken off and put back is as it was.
- **As loud with an effect as without it**, within about 2 dB, so that one judges the sound and not the level. The drive restores three quarters of what it
  takes from soft and loud playing, so a rough sound still follows the hand.
- **The rotary's speed is a number from slow to fast**, though Edit shows two buttons: so the mod wheel or a pedal can be learned to it, and
  half way is allowed. The rotors get there in their own time (a horn about a second, a drum about five).
- **An organ has a rotary of its own.** Adding the Rotary speaker puts that to rest and goes on at its speed; removing it gives it back. Two in a
  row would only blur.
- **Snapshots hold which effects are on**, as they do for Easy Chord and the arpeggiator (D76); the controls are the song's.
- **A tremolo in time keeps the tempo, not the click's beat:** it starts from the top with the first note after a silence, so it goes with the hands.
- **Where nothing plays them, Edit doesn't show them** (capability `soundFx`): an older core, and Chrome.
- **Surround (D75):** a plugin's placed notes on a sound with an effect go through the effect, and so play from the front.
- **Not in the plugins' song format**, like the arpeggiator.

## D104: Strings, brass, woodwinds and bass, to download (Rig 2.11, lane PACKS, 2026-12-24)

- **Four packs, one per family**, in D100's form, unsigned and not uploaded. One size each: no instrument takes more than 117 MB of memory,
  so there is nothing a small one would save.
- **A loop, not a long file.** The owner found looped 3-second samples bad. The recordings here are held for 4 to 17 s; a 30-second file
  would have to be made up by looping anyway and cost three times the memory. So the core learned to go round (`loops`), and the files are
  prepared for it: slow drifts of level evened out first (the vibrato stays), then the place found where the note's end fits its beginning best, in
  phase and vibrato, 3 to 13 s apart, joined over 0.4 s (sections over 1.5 s) by fades that know how alike the two are.
- **Sections are layered from different recordings**: the string sections from the violins', violas' and cellos' own section recordings (two
  neighbouring keys each, seated apart, with the solo double bass below), horns and brass from single players. Those are single notes of one
  player, so each gets its own slow drift of pitch and its own place. Where a player is moved by three semitones or more the instrument's body stays
  where it was. **Whether the horns convince as a section only his ear can say**; Solo Horn is the honest one beside them.
- **The cello was recorded without vibrato.** Its vibrato is made here (14 cents, about 5 a second, late, never quite even) and comes round
  with the loop. Two bows, up and down, are two takes. The soft flute is a plain note with a little of the same.
- **Touch as the app's pads have it**: 8 dB from soft to loud for the strings and 10 to 13 for the others (the synth pads have 4, the piano 29),
  because in a layered song a pad that vanishes under a soft piano is no pad. The tone still changes with the layer.
- **Sources**, all CC0 1.0 in their own LICENSE: VSCO 2 Community Edition (line 1), Karoryfer x bigcat cello (line 3; its readme, line 3: "you can do
  whatever you want with it"), D. Smolken's double bass (line 3).
- **Left out:** String Cyborgs (its readme: bowed strings "used as oscillators in a subtractive synthesizer"; no violin family), Meatbass and
  Ergo (loud, close, for other music), VCSL (recorders, saxophones; nothing these lack), tremolo, spiccato and muted ones, the trumpet alone (its soft layer
  is thin; it sits high in Warm Brass), the bassoon.
- **Weak:** the horn has no recording between C4 and D5, so those keys are moved by up to seven semitones; the solo violin's soft and loud are two
  different tones at velocity 75; no legato; the upright bass is one close mono microphone.
- **On the site and in Settings:** four rows under More sounds (D100), each with one line and its size. A repository for the files like the
  piano's: README with the credits and CC0, four zips as release assets, no audio in its tree. Needs the owner's yes.

## D103: A place can play a hardware synth (Rig 2.11, lane MIDIOUT, 2026-12-24)

- **A setting of a place, not a kind of instrument**: Edit › a sound › Advanced › MIDI out: the output, the channel, a program (and bank) if wanted,
  and "Only the synth". So it can double Rig's own sound or take its place, and everything a place has applies: range, octave, transpose, touch,
  Mono, Chord & Arp, the keyboard it listens to.
- **The synth gets what the instrument gets.** The notes are taken on their way to the place's instrument, not from the keyboard.
- **A song names the output by its name**, as the MIDI clock does: CoreMIDI's numbers are one Mac's. Two synths of the same name can't be told apart.
- **Sent**: notes, sustain (CC 64), bend (with RPN 0 when the song's range isn't 2), CC 1 when the song's mod wheel is free, CC 11 for what the song's wheels
  and a Fade out do to the place's level. **Not sent**: the fader. A synth's loudness is set at the synth; a fader that also turned it down would leave it
  down in every song after. The place switched off (or its level at 0) is silent there too.
- **A plugin's notes stay inside Rig**: their level is not the player's, and MIDI has no word for it.
- **The program goes out each time the song comes up**, except while old notes still ring there under the same one. Another program ends them first.
- **Nothing hangs**: every note is written down with where it was struck, and its note-off goes there. Tested by chance: thousands of random presses, songs,
  settings, cables pulled, PANICs; then a pretend synth must be silent.
- **In time with Rig's own sound**: stamped with the moment Rig's sound of that instant reaches the output, less the limiter's look-ahead of 6 ms. A hardware
  synth takes about that long itself; that is a guess, to be checked with one.
- **A device that sends back what it gets** (MIDI thru, a virtual bus): a message with the bytes just sent to that name is dropped. A finger's note-off never is.

For the owner to say: whether the place's fader should turn the synth down as well (CC 7).

## D102: The set bends, the song stays (Rig 2.11, lane SETS; the owner's backlog "smoother setlist UI", 2026-12-24)

- Played through first, as a Sunday with six songs (rigbuild/211/sets-findings.md). Loading, Back, skip and the double-press guard (D91) held up. What did
  harm: the same song twice had one key for both, a song from outside went to the end so that Next said "End of set", a key for tonight changed the
  library's song, and the open order list lay over PANIC.
- **A key can belong to a place of the set.** Chosen in the set's list it is for that place only, and the song keeps its own. The Key button on Perform goes on
  changing the song, as people know it, except at a place that has a key of its own; it says so there. Not chosen: every key change belongs to the
  set (a key corrected on stage would be lost with the set), and guessing by whether a song is in the set twice.
- **While such a place plays, the song itself has the key** and the store remembers the song's own. Not chosen: an overlay beside the song, which the
  drone, the chart, Edit, the phone and every plugin would each have to know.
- **Taking the playing song out of the set never changes what you hear**: its key goes back with the next song.
- **"Next" and "End" are two buttons**, not a guess: on stage a song is wanted next, at home at the end. Next clears a cue: the last word counts.
- **A song that was played goes in once more** (Play again); one still to come moves up. So the set never loses its place.
- **One row of buttons for the picked song, always in the same place**, instead of three buttons on every row that moved with it. A removal picks
  nothing, so a double tap takes one song out. The playing song can't be skipped or removed here.
- **Undo is a button in the list**, for everything done there, back to the start; not a question before. It leaves a set alone that a plugin or another
  screen changed since.
- Not changed: tap cues and GO plays (or Play it at once), pedals, MIDI, Edit's list, what plugins may do (`setlist.set` still takes one key per song).

## D106: A step pattern of one's own, and pedal notes (Rig 2.11, lane SEQ, 2026-12-24)

- **It is an order of the arpeggiator**, not a second machine beside it: the same clock, speeds, Feel, pedal and panic. One of the two is on.
- **A step names a place in the chord** (lowest, 2nd, 3rd, highest, all, the lowest an octave up), never a pitch: one pattern fits every chord of a song. A chord
  with fewer notes plays its highest instead of nothing, so a single key pulses.
- **The pattern belongs to the bar.** Its place is worked out from the click's bars (without the click: from the first key), so a hand that comes back finds it
  where it would have been. In 3/4 a pattern of eight eighths plays its first six and starts with the next bar; Edit dims the rest and says so. Letting it drift
  against the bar would be clever and wrong in a song.
- **Long notes follow the hand.** A note both chords have sounds on; the others turn into the new chord's 35 ms after the last finger. Waiting for the next step
  would leave the old chord under the new one for up to a bar.
- **A hand that is late, or comes in the middle of a long note, is heard now**, not at the next strike.
- **Strength is touch and level**, 80 = as the key was struck: on a pad or an organ velocity alone does nothing.
- **Stored as one short word** in one row, not 32 rows or a list: it is checked whole, can't be half right, and is 128 characters at the most.
- **Pedal notes: most was there.** Voices › Lowest note holds the lowest note, and with the arpeggiator on repeats it; Easy Chord on a Mono place plays the chord's
  root. Missing was the root of the song's key: Voices › **Key note**. It lies at C2..B2 whatever is played, so that it doesn't move with the hand; the place's
  Octave moves it. It is not struck again until every key was up.
- **Drawing**: a bar's height is the strength, down to the floor is a rest, a tap picks the step. Five starting patterns, made for this.
- **Left out**: several patterns per song (a snapshot switches it on and off), a pitch per step, a light that runs along.

## D108: What an effect starts at (Rig 2.12, lane FX212, 2026-12-24)

The owner heard the demos of D105: rotary, warm drive, tremolo side to side and phaser are right; warm rotary, the rough drive at 75 %, the tremolo in time
and the compressor on a piano too much; the ensemble on strings too little. He heard this second round too: the four are right now. A wider ensemble was a
"no".

- **Songs made with 2.11 keep their sound, sample for sample.** No row's default changes, because absent means that value. A new start is written into the
  song when somebody adds the effect or picks a named start. An effect with controls somebody has moved comes back with those.
- **Starts by kind of sound.** Drive 25 %, on an organ 10 %: it comes louder, with a drive of its own.
- **Warm rotary: drive 5 %, a little darker, strength 50 %.** At 25 % the drive put 8 dB more into just the band the horn turns, so the turning grew with it.
- **The drive's Amount has another scale, not another sound.** Nearly all of its overtones are there by 0.5. Up to 25 % the scale is the old one; 75 % is now 0.38
  (it was 0.75), 100 % is 1. A 2.11 song at 0.75 sounds the same and reads 90 %.
- **The ensemble is 2.11's, and no sound suggests it any more** ("String ensemble", "Wide ensemble" are gone). It stays among the effects for songs that use it.
- **The compressor has a Feel.** Quick is 2.11's: on a piano it moved the gain by 11 dB within a beat and lifted the tail by 6 dB, at any Amount. Gentle goes with
  the phrase, lifts little and leaves the tail. New ones are Gentle; a song that says nothing is Quick.
- **Louder and softer starts at a depth of 35 %** (side to side keeps 50 %). Turning Side to side off or on takes a Depth nobody has moved to the other's start.

## D110: A setlist for somebody else on the team (Rig 2.13, lane SHARE, 2026-12-25)

- **One file, by hand.** Share setlist… is in the set's list on Perform and in Edit › Backup & files. The Mac and the iPad open the system's share sheet; Save as… is always there.
  No account, no server, nothing in the background. Not on the phone remote.
- **Nothing of the receiver's is written.** The dialog says first what is in the file. A song that is there with the same content is used; one that differs goes in beside
  it with the set's name after its own, so nobody has to choose between two versions on a Sunday morning.
- **Another key is no difference**: the receiver's song keeps its key and the place in the set gets the sender's (D102). Notes or a chart that differ are one; the
  receiver's extra notes on a song that came without any are not.
- **A sound that isn't there: Rig's own of the same kind plays**, not silence (what the core does with an unknown sampler), and the song remembers the one it wants. When that comes, it is
  back by itself. The kind goes along in the file; without it the sound's name decides.
- **By list, not by exception:** a song field this version doesn't know stays home. The price: a field added later has to be added to `SONG_FIELDS`.
- **An Audio Unit goes without its settings.** They are somebody else's format and may hold paths and names. On the other Mac it starts with its own.
- **MIDI out, output pair, keyboard and channel of a place stay home:** they mean nothing on another computer, and a wrong output is silence on the desk.
- **Notes and charts go along, with one tick box** for both. Notes can be private, charts are licensed; whether the team may have them is the sender's to know.
- **An ending of its own**, `.rigset`: a double click on a .json opens a text editor. An older Rig doesn't know it. Renamed to .json, every Rig since 1.0 refuses it as
  made by a newer version, with import and with replace: the first shape of the file could have taken a library's place there.
- **Undo is the message after Add**, 20 seconds; it leaves songs alone that were worked on since.
- Not made: sending the sounds, sharing a single song this way (Export song is there), choosing songs from the file, a merge of two versions.

## D109: One knob per sound (Rig 2.13, lane KNOB, 2026-12-25)

For somebody who plays on Sunday and never opens Edit: "this piano a bit darker", in one move.

- **One dial, "Tone", on every sound**: on its strip in Perform, beside the fader, and beside its name in Edit. Drag it; or tap it for the big one, with a
  button for each end, a line that says where it stands ("A little darker") and "As saved". A finger, and anybody under Lock, only opens the big one:
  on a narrow strip the small dial is 3 to 7 px from the fader's thumb, and the row is swiped sideways over it. A strip too short for it hides it.
- **Nothing by accident while a song is played.** Where the dial is under 12 px from the thumb the mouse only opens the big one too. A press leaves no focus on it (a page
  turner's arrows change the song), and a right-click, which two resting fingers on a trackpad are, doesn't start MIDI Learn: it is learned from learn mode.
- **The middle is the saved sound**, to the last bit: nothing in the song, nothing sent. Turned and turned back, the engine plays the same samples again.
- **Left is darker, nearer, smaller; right is brighter, more open, larger.** Each kind moves what it has: a high shelf of its own in the EQ, the low shelf, the
  sampler's tone or the synth's filter, width, Room, an organ's drive and key click, how a pad or strings come in. Eight kinds: piano, electric piano, organ, pad,
  strings (and woodwinds, choirs), bass, bells and plucks (and guitars), synths (and brass, plugins, anything unknown).
- **Two words per kind** where that is clearer: Darker / Brighter, Warmer / Brighter (electric piano), Gentler / Fuller (organ), Darker / Wider (pad),
  Softer / Bigger (strings), Rounder / Clearer (bass), Softer / Brighter (bells).
- **How hard one plays isn't in it.** A sound's touch follows the keyboard's own curve; swapping that for another in the middle of a turn would be a jump.
- **It never makes a sound louder.** The level makes up for what the turn adds, measured on every sound of the app: within 1.2 dB on the same phrase. My Samples go by
  their kind, within 2 to 3 dB at the ends.
- **How far the ends go** is the owner's ear on the first demos (25 December): pad, bass and synth right; piano, electric piano and guitar not far enough, now half as
  far again and more in the ear's best octaves, with a softened stroke to the left and nothing extra above 8 kHz to the right; the organ too far, now half.
- **It is a layer over the song, in the page.** Edit's own pages go on showing the saved settings, which can be changed while the knob is turned. No engine knows
  it, so it needs no new core, works in Chrome (what that engine can), and an older Rig plays the saved sound.
- **A snapshot holds where it stands** and glides there. **Another instrument** in the same place starts in the middle. **MIDI Learn** has it, in Perform's Learn too.
- **Duplicate, Undo, Revert, song files** treat it as any other setting of the sound.

## D111: Ready for Sunday? (Rig 2.13, lane CHECK, 2026-12-25)

- **It looks when somebody asks, and never by itself.** No badge, no message, nothing at start. It is in the set's list, on the Start here card, and behind the lamps in the top bar,
  which already say half of it.
- **Two kinds, worst first:** what makes the service silent, and what is good to know. Each in a few words with the songs it is about, and one button to where it is put
  right. All well is one green line and nothing else.
- **Only what Rig knows or can read for nothing.** What can't be read isn't mentioned, not even as unknown. Left out for that reason: Focus / Do Not Disturb (macOS
  shows it to no app without a permission), the desk, the speakers.
- **Never all well under a lamp that isn't green.** The check reads the three lamps of the top bar by their own rule; each of them that is red or amber is in the list.
- **"Play any key" and "Press the pedal" are two lamps, not faults.** Nobody has to touch them to be ready.
- **A song's button plays that song** (Edit, the Click and the chart belong to the song that is on). Under Lock there are no buttons, only the list.
- **It looks again every two seconds while it is open**, so a thing goes from the list when it is put right.
- **A phone gets codes, never names of sounds or devices**, and one button: Restart sound. Every other one would change the song or open the Mac's settings.
- **Charts are only missed in a set that has them** in at least half its songs.
- Numbers chosen: 3 GB for a recorded service (two hours are 1.4 GB, more with a file per part), 20 % of battery.

## D112: Songs of a set equally loud (Rig 2.13, lane LEVELS, 2026-12-25)

Measured first: with the same few bars, the 19 factory songs are 7 to 10 dB apart. "Even out this set…" in the set's menu.

- **The core measures, without a sound**: a second engine in offline mode on a thread of low priority plays each song the same phrase and reads its loudness
  (LUFS, BS.1770) and highest peak. The engine that plays shares nothing with it. About half a second a song; it goes away afterwards.
- **One phrase for all**: a low note, a chord, a line on top, the pedal, four bars at a medium touch. So every part of a split song plays, and what is compared is
  the sounds, not the playing. How loud a song feels in the room still depends on who plays what: this is a start for the ear, not its verdict.
- **They go to the middle of the set**, so as little as possible changes, by at most 6 dB, and never so far up that the phrase's peaks pass -2 dBFS. A song within 1 dB
  of the middle is left alone.
- **Only the song's own level changes** (the MASTER slider), wherever the song is used; the dialog says so. Nothing before Apply; song by song or all; one Undo
  for everything the dialog wrote. A level somebody moved meanwhile is theirs.
- **As saved**: not a snapshot, not the wheel or a pedal half way. Drones and pads are left out: they are set by ear under what plays.
- **It never gets in the way.** It doesn't start while something is held or a recording runs, stops at the first key, and goes on where it was when asked. Not
  under Perform lock.
- **A song with an Audio Unit isn't measured**: the plugin lives in a process of its own.
- **Not on the phone and not in Chrome**: there is no core there to ask.

## D113: A plugin's update is seen, and in one's own hand (Rig 2.14, 2026-12-25)

- **Whatever is done for a plugin has a bar**, in every row, on its page, and when Settings is opened later: with MB while it downloads, moving (still under Reduce Motion) while
  it is unpacked, checked and installed, with the word beside it. No button that only says "Installing…".
- **What is here isn't fetched again.** Update installs the copy that waits, if it is still the package the catalogue names. It outlives a quit, but not on trust: at the
  next launch it is checked like a new download.
- **An update that waits says for what**, from what is so now, and Update now is beside it. It asks first when something would be interrupted, and says what.
- **Never while Perform is locked**, neither by itself nor asked for before.
- **"On", and "Not playing".** A plugin that is on and silent isn't "Running · Stopped".

## D114: An update downloads only what changed (Rig 2.14.1, lane DELTA, 2026-12-26)

- **The published zip is made again on this Mac**, from the installed files and the parts that are new, and then checked like any download. The other way, sending
  differences between versions, would need a file for every pair of versions and a second thing to sign.
- **In doubt, the whole file, once.** An update never fails because of this.
- **The bar says what is really downloaded.** Until that is known it has no number; "at most" while only the sounds are open.
- A version whose recordings were all encoded again (Ambient 1.10.0) still comes whole: there is nothing of it here.

## D115: Rig's own update downloads only what changed (Rig 2.14.2, lane DELTA, 2026-12-26)

- **A list of the finished app is published beside the zip**, and the new app is put together from the running one. The zip can't be made again as a plugin's is (D114):
  its files are compressed. No difference files between versions: one list serves an update from any version.
- **The list says where each file lies in the zip.** So nothing that hasn't been checked is read, and there is one small file to fetch instead of two.
- **It hangs on the same SHA256SUMS as the zip.** Who could change one could always change the other.
- **In doubt the whole zip, once.** An update never fails because of this.

## D116: The Mac's play/pause key pauses a plugin's music (Rig 2.14.3, lane PAUSEKEY, 2026-12-27)

- **Only a plugin's music.** The key never touches the keys, the pads, the drone, the click or a recording: a press on a headphone in a service must not silence the player.
- **Rig takes the key only when it has something to pause**, and gives it back ten minutes after the pause. Longer, and a press meant for something else would start music nobody remembers;
  shorter, and it wouldn't outlast a phone call.
- **A pause is Rig's Fade out for one plugin**, not a press on the plugin's Stop button: the panel of a plugin nobody looks at may be old, and one button is both Start and Stop. The plugin
  hears a reason it has known since Rig 2.3.
- **Play only undoes the key's own pause.** After Stop, PANIC or Fade out the key starts nothing.
- **The key's last press counts until something is done by hand.** 2.14.3 told a late end of the key's own pause from a Fade out by hand by nothing, and took what
  Ambient had asked for just before the pause for a new start: about once in 150 pauses it gave the key up while Ambient was paused. The two have different words now, and every order has a test (now-playing.swift, `testNowPlayingOrders`).
- **"Paused while you play" counts as playing** for the key: pressed then, it means stay quiet.
- **The picture is the plugin's own**, or a plain one: never Rig's logo under the plugin's name.
