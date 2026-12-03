# HALFMEM: skeptic review

Lane `lane-halfmem` (worktree `../wt-halfmem`), commits 15d5a899 (code) and 5895d3b2 (LANE.md gates), on
origin/v2-native ab376e60. Reviewed 2026-12-02 on the mini: CLAUDE.md, MACMINI.md §2, LANE.md, CONTRACT_CHANGES
`## HALFMEM`, the full diff, and the code the diff relies on but does not touch: `BufferCache` (`requestJob`,
`finish`, `invalidate`, `estimateBytes`), `CacheServiceImpl` (`reloadManifests`, `preloadAsync`, `rewarmFrom`),
`SamplerService::build`, `wa::BufferSource::sampleAt` and its render loops, `DroneWorker`, `DroneUnit` PadStart,
`drone_freeze`.

## Verdict: MERGE AFTER FIXES

The core design is sound. A stored buffer (`Stored` / `AudioBuf`) is immutable once it's published, and a storage
change always means a new object. `sealInt16` runs on the worker before the `shared_ptr` is handed over through
`DroneWorker`'s mutex. The only reader of pad or sample data is `wa::BufferSource::sampleAt`, which is unchanged and
the same code the iPad profile already uses. The hard cap is still enforced on real stored bytes. Defaults are
unchanged by construction. The tests fail on the base for the right reasons.

One must-fix (S1): the rewarm path keeps the pre-rescan `DecodeOpts`, so in the convert → rescan → play workflow
pinned samples come back as float32 and stay that way. The fix is small.

## S: must fix

### S1. A rewarm after a rescan decodes the pinned samples of a newly int16 instrument as float32, and they stick

- `native/core/src/samples/cache_service.cpp:363-373` (`rewarmFrom`): it takes `pinJobs_[i].second`, the
  `SampleJob` that `preloadAsync` (`:451-467`) stored, `DecodeOpts` included, at preload time.
- `reloadManifests` (`:180-194`) re-declares `sources_` with the new opts, but it never refreshes `pinJobs_`.
- `BufferCache::requestJob` (`buffer_cache.cpp:467`) then writes the stale opts back into `sources_[url]`, and
  decodes with `rq.storage = storageFor(staleOpts)`, which is float32.
- Because both storages use the same cache key, the float32 buffer is what `SamplerService::build` gets when the song
  is played (`requestJob` → `find(key)` hit, `buffer_cache.cpp:468-478`). It is served until LRU evicts it.
- `estimateBytes` / pin budgets for that url read 4 bytes again (`bytesPerSampleOf` follows `sources_`).
- **When it happens:** Ryan's flow is: the converter writes `"storage":"int16"`, Settings › My Samples rescan
  (`controller.rescanUserSamples` → `engine.reloadManifests`, with no re-preload), then play. Any song pinned before
  the rescan whose samples are re-warmed at a commit is decoded at full size. Those are the heavy songs the lane
  exists for. It heals only when a later preload names that song again (`pj.second = jl.jobs[i]`, `:463`), or on a
  restart.
- **Why it isn't worse than the base:** the base was always float32, and the hard cap still holds. But it defeats the
  feature in its main workflow, and it contradicts CONTRACT_CHANGES ("it travels with the decode opts through ...
  pins / rewarm").
- **Proof (uncommitted, in the worktree):** `native/core/tests/samples_service.cpp`, TEST_CASE
  `"HALFMEM review S1: a rewarm after a rescan to int16 decodes the pinned sample int16"`. It preloads with "replace",
  rewrites the manifest with `storage:int16`, calls `reloadManifests`, then `onCommit`. It fails on the lane:
  `rewarmed buffer: float32, 17640 bytes for 4410 frames`, `CHECK(b->i16[0] != nullptr)` fails, and
  `bytesPerSampleOf(url) == 4` (expected 2).
- **Fix (either works):**
  - In `reloadManifests`, after the `declareSource` loop, refresh every `pinJobs_` entry's `opts.storeInt16` from
    `registry_.find(<its instrument>)`. `pinIds_` holds the ids. Or simply drop `opts` from `pinJobs_` and rebuild the
    jobs with `sampleJobs` over the remembered patches.
  - Or, in `rewarmFrom` (and `advance`), take `storeInt16` from the cache's declared source rather than from the job.

  The first fix also covers a `maxSec` changed by a rescan, which has the same staleness today (pre-existing).

## N: nits / follow-ups

- **N1. Same key for both storages: the estimates under-count a float32 buffer held across a rescan.**
  - `invalidate` erases `sizes_` and `meta_` for every rescanned url (`buffer_cache.cpp:673-675`), including entries
    still referenced, which stay in `entries_`.
  - After the rescan, `estimateBytes` prices such a key at the default or folder average × 2 bytes, while the
    resident buffer is 4 bytes per sample.
  - Real accounting (`bytes_`, `pinnedBytes`, `roomFor`, the hard cap) uses `Stored::bytes` and stays exact. Only the
    pin budget / `cache estimate` is off, and only until LRU drops the buffer.
  - The erasure itself is pre-existing; HALFMEM widens the gap from "length unknown" to "length unknown and half the
    size". Acceptable, but the contract line "serves until it leaves the cache" could add "estimates count it at the
    new storage meanwhile".
  - The same applies to two manifest entries that share sample files with different `storage`: the first decode wins
    for both, and `sources_` (the estimates) follows the last `requestJob`. That's rare in converted packs.
- **N2. `rig_config.sample_storage = RIG_SAMPLES_F32` ("Chromium parity (goldens)", `rig_engine.h:115`) forces pads
  to float32 (`drone_service.cpp:144`) but not samplers with `"storage":"int16"`.**
  - `storageFor` returns I16 whenever `opts.storeInt16` is set (`buffer_cache.cpp:432-434`).
  - No host sets F32 today (grep: only tests), and no factory manifest uses the field, so nothing breaks. But the
    parity switch is no longer total.
  - Either make F32 win in `storageFor` (`cfg_.forceF32`), or document the exception in `rig_engine.h`.
- **N3. Peak memory of a large pad decode is now pcm + resampled float32 + int16.** `decodePadFile`
  (`drone_service.cpp:48-62`) keeps `r.pcm` alive until return, and `sealInt16` builds the int16 copy before it frees
  `data`. For a 120 s stereo drone that's a ~22 MB higher transient peak on the drone worker. It's outside the cache
  cap and short-lived. Freeing `r.pcm.ch[c]` after each `resampleChannel` would more than pay for it.
- **N4. The size comments disagree.**
  - `drone_service.h:29`: "a converted 120 s stereo 48 kHz drone is 44 MB".
  - `drone_service.cpp:58`: "46 MB".
  - CONTRACT_CHANGES: "44 MB float32 → 22 MB".

  It's 46.1 MB = 43.9 MiB, and `kPadInt16MinBytes` is MiB (20 MiB = 21.0 MB). Pick one unit.
- **N5. The "storage":"float32" naming on iPad.** "float32" means "the cache's own storage", which is int16 on the
  iPad profile. It's documented in CONTRACT_CHANGES, but the validator message ("must be int16 or float32") reads as if
  float32 forces float32. A one-line note in `docs/garageband-import.md` / the converter docs would avoid surprise.
- **N6. Pad storage depends on the engine rate.** A Sunday-Keys-length drone (55-69 s) is 19.4-25.4 MB at 44.1/48
  kHz, so the same file can be float32 at 44.1 kHz and int16 at 48 kHz, and flip at a rate change (`padCache_.clear()`
  re-decodes). That's harmless: each `AudioBuf` is self-describing and `BufferSource` reads either. It's worth a word
  in the contract so nobody reads a storage flip as a bug.
- **N7. The behaviour change on iPad pads is intended but should be called out.** Before the lane, iPad pads were
  always float32 (only the sample cache was int16). Now an iPad pad over 20 MiB is int16 too. CONTRACT_CHANGES says
  "default (both profiles)", which is correct. LANE.md's "Everything else stays at full quality" framing should
  mention it.

## Checked and OK

- **Concurrency / lifetime (reasoned, plus TSan).**
  - `makeStored` and `AudioBuf::sealInt16` both finish before publication. `sealInt16` frees `data` and nulls
    `sb.f32` (`sb = SampleBuffer{}`) before the buffer leaves `decodePadFile`.
  - The only readers of `AudioBuf` data are `DroneUnit` PadStart/LoopStart (`p.src.setBuffer(&buf->sb)`,
    `drone_unit.cpp:199`) and `BufferSource::sampleAt`. A grep for `->data[`, `f32[`, `i16Scale` and `storage()` in
    `native/core/src` and `native/apple` finds no other reader that assumes float32 storage. `drone_freeze` builds its
    own float32 `AudioBuf`.
  - A storage change never mutates a published buffer. A rescan's float32 entry either goes to the graveyard
    (epoch-gated free, unchanged) or keeps serving, unchanged.
  - The worker → control handoff is `DroneWorker`'s mutex queue, which is unchanged. `padInt16Min_` is captured by
    value.
  - TSan (Apple clang RelWithDebInfo, `RIG_SANITIZE=thread`, -j4): see "Builds".
- **Accounting.** `Stored::bytes` / `sb.bytes` are the real stored bytes. `bytes_`, `pinnedBytes`, `roomFor`, `evict`
  and the hard-cap refusal in `finish` (`bytes_ + b.bytes > hardCapBytes`) are unchanged and exact for mixed storages.
  The 1050 MB hard cap can't be exceeded by sampler buffers any more than on the base. Pads were never in the cache
  budget, on the base or here. Only the estimates changed (`bytesPerSampleOf`). See S1 and N1 for when they go stale.
- **Defaults are byte-for-byte.**
  - With `storeInt16` false, `storageFor` returns `cfg_.storage` and `bytesPerSampleOf` returns the old
    `bytesPerSample()`.
  - The estimate default `kDefaultSampleBytesF32 * bps / 4` equals the old `defaultSampleBytes()`.
  - iPad: `cfg_.storage` is I16, so every decode is I16 as before. The whole-cache int16 is unaffected.
  - No factory manifest has `"storage"` (`grep -c` = 0; also the lane's ctest).
  - Pads: the fixture pads are 20 s, 44.1 kHz, stereo 16-bit (`afinfo`), so 7.3 MiB at 48 kHz. Goldens render at
    44.1 / 48 kHz only (`native/golden/manifest.json`). Every test
    pad stays under 20 MiB at any engine rate below 131 kHz.
  - I did not re-render the goldens. The 118/118 `cmp` is the lane's claim, consistent with the above.
- **The drone path.**
  - Loop crossfades (two BufferSources on one int16 buffer) and files mode are covered by the lane's 31 s test.
  - Frozen loops stay float32 (`drone_freeze.cpp:214` `seal`).
  - Rate change: `padCache_.clear()` re-decodes at the new rate and re-applies the threshold. Playing pads keep their
    self-describing buffer.
  - Mono: `channels = data[1].empty() ? 1 : 2`, and `sb.i16[1]` stays null. `BufferSource::channels()` reads one
    channel.
  - `wa::BufferSource` interpolation is identical for both storages (`sampleAt` is the only branch;
    `dsp/buffer_source.cpp` is untouched by the diff). `sealInt16`'s quantiser is a line-for-line copy of `makeStored`.
- **Bad values.**
  - `normalizeManifest` collects the bad entries and warns once after the loop (`manifest.cpp`), capped at 5 names.
  - It runs only from `loadFactory` / `reloadUser`, never on a note or build path.
  - The Apple, Electron and hostkit paths all hand the core one merged user manifest, so there's one warning per
    reload across all packs.
  - The UTF-8 cut is safe.
  - `null` is "bad" (it warns) in both the core and the validator, which is consistent with the contract.
- **The tests fail on the base for the right reasons.** I built the base (ab376e60) with the lane's test files plus
  API-only stubs: the `DecodeOpts::storeInt16` field, `kPadInt16MinBytes`, a `decodePadFile` 4-arg wrapper that
  ignores the threshold, and a no-op `setPadInt16MinBytes`. Apple clang Release, -j4.
  - `rig_tests -tc='HALFMEM*'`: 5 of 7 fail.
    - Bytes 40960 vs 20480; `i16[0]` null.
    - Two heavy songs: "int16: 1048 held, 2 refused".
    - Parse: `storeInt16` false, 0 warnings.
    - Rescan: estimate 1.835e6 vs 917504.
    - Pad: `i16[0]` null.
  - The `sources` test and the factory test pass on the base, as LANE.md says.
  - `rig_hostkit_tests -tc='HALFMEM*'`: 2 of 2 fail ("max |diff| 0 ... decodedMB 0.4 vs 0.4"; "int16: capRefused 1,
    decodedMB 5.2").
  - The bounds aren't vacuous:
    - The base's BufferSource int16-vs-float32 measurements reproduce the lane's figures (0.5 LSB on reads and
      interpolation; 0.934 LSB only at rate 1.37 unlooped, i.e. end-of-buffer extrapolation).
    - The sampler and drone tests require `maxDiff > 0` (int16 really used) together with `maxDet == 0` (float32
      deterministic), so a no-op passes neither.
  - CPU on the base build: 34.7 vs 34.6 ns at rate 1, 309 vs 395 ns at rate 1.0595 (×1.28), in line with the
    claimed ×1.30.
- **Node:** `node --test test/unit/exs/storage-field.test.mjs` passes 4/4 on the lane.
- **Frozen code:**
  - `git diff --stat ab376e60..lane-halfmem -- app/js/engine` is empty.
  - `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` is empty.
  - The only uncommitted change in the worktree is this review and the S1 proof test.

## Builds (all in the session scratchpad, -j4, deleted afterwards)

- Disk before: 51 GB free on `/System/Volumes/Data`.
- Lane, TSan (`RIG_SANITIZE=thread`, RelWithDebInfo): `rig_tests` + `rig_hostkit_tests` build OK.
  - Suites `samples_cache` 17/17, `samples_service` 19/19, `drone_files` 5/5 and `sources` 4/4 pass with 0
    ThreadSanitizer reports.
  - `drone` 11/11, `drone_freeze` 6/6 (includes the pretend-realtime worker decode), `sampler` 12/12,
    `realtime` 7/7, and `rig_hostkit_tests -tc='HALFMEM*,*pad*,*Pad*'` 4/4 pass with 0 ThreadSanitizer reports.
  - The `samples_service` run above was before the S1 proof test was added; with it, that suite has the one
    expected S1 failure.
- Base + stubs + the lane's tests (Apple clang Release): the results above.

## Unverified

- The goldens were not re-rendered by me (the lane's 118/118 `cmp` claim stands on its gates; no default path changed
  by construction).
- I didn't run the realtime pad-decode path with an audio thread under TSan with an int16 pad: the offline suites
  decode inline. The reasoning above (pre-publication seal, mutex handoff, unchanged reader) is the evidence.
- No real Sunday Keys pack or 120 s Tonic drone was played (same as the lane).
- I didn't run llvm@20 `-Werror`, ASan, or `check.sh` (the lane's gates).

## Round 2

This round reviews c1cab998 (the skeptic fixes) and 31c9633b (gate notes), still on ab376e60.

### Verdict: MERGE

S1 is fixed, and I found no new S findings. N2 and N3 are done as asked, and N4-N7 are addressed in the comments and
docs. There is one new nit (N8) on the `maxSec` part of the fix, which goes beyond the storage fix; it doesn't gate
the merge.

### S1: `refreshPinJobs` (`native/core/src/samples/cache_service.cpp:195`, `:204-228`)

- **The fix.** `reloadManifests` now calls `refreshPinJobs()` after the `declareSource` loop. Each pinned job whose url
  belongs to a reloaded user entry takes that entry's `DecodeOpts`.
  - A legacy-cap job keeps `maxSec = 0` and its key, as `sampleJobs` does for an instrument that isn't playing.
  - A long-cap job gets the new `keyOf`. Its pin moves only if the old key was pinned (`unpin` then `pinAdd`).
- **No race.** Everything it touches (`pinJobs_`, `pinned_`, `registry_`) is control-thread state. It runs inside
  `reloadManifests` on the control thread, and the audio graph and the workers never see it.
  - A rewarm in flight resumes at `rewarmFrom(i + 1)` over entries that were changed in place (same count, same
    order).
  - A decode already in flight when the rescan lands still carries the old opts. The buffer then serves under its
    key, as round 1 said for a buffer in use (N1). That's acceptable.
- **No eviction of a playing buffer, no double count, no leak.** I checked this with a proof test (uncommitted, since
  removed; a Release build at -j4): `maxSec` 20 → 25 while a voice holds the `#max=20` buffer (`acquire`).
  - After the reload the old buffer stays (it's referenced). The pin is on `#max=25` only.
  - The commit's rewarm decodes `#max=25` next to it. `bytes() == b20 + b25`, and `pinnedBytes() == b25`.
  - After `release` and `trimUnpinned`, the `#max=20` buffer is gone and `bytes() == b25`.
  - `unpin` / `pinAdd` only call `evict()`, which never touches an entry with `refs > 0`. The rescan's `invalidate`
    has already dropped every unreferenced buffer of the rescanned urls, so the move can't push anything
    unreferenced out either.
- **Tests.**
  - The lane's own S1 proof now passes (int16, `bytesPerSampleOf == 2`).
  - The `maxSec` case passes: re-keyed pin, 25 s buffer.
  - Suites `samples_service` (with my extra test), `samples_cache`, `drone_files` and `sources` all pass, apart from
    my N8 check below.

### N2 / N3

- **N2.** `cfg.forceF32 = sample_storage == RIG_SAMPLES_F32` (`cache_service.cpp:77`), and `storageFor` honours it.
  `bytesPerSampleOf` goes through `storageFor`, so the estimates follow too. It's documented in `rig_engine.h`.
  - The new tests cover the BufferCache level and all three `sample_storage` values through the service.
  - The default (`forceF32` false) is unchanged.
- **N3.** `decodePadFile` swaps each `r.pcm.ch[c]` away right after resampling it, so peak memory is now about the
  resampled float32 plus the int16 copy. Audio is unchanged.

### New nit

- **N8 (follow-up, maxSec only): the low-resource saved pins aren't re-keyed.**
  - `refreshPinJobs` moves the live pin set, but not `lowResSavedPins_`.
  - Proof sequence: `setLowResource(true)`, then a rescan with `maxSec` 25 → 28, then `setLowResource(false)`.
  - Result: `pins = {k_C4.wav#max=25, k_C4.wav#max=28}`. The stale `#max=25` pin comes back.
  - Effect: if a voice still held that buffer at the rescan, it stays pinned (resident) after release, until the next
    "replace" preload.
  - Scope: it needs low-resource mode plus a rescan that changes `maxSec`. It can't happen for a `storage`-only change,
    since the key doesn't change. The base never re-keyed any pin, so this is strictly narrower than before.
  - Fix: apply the same old → new key map to `lowResSavedPins_` in `refreshPinJobs`.
- `pinAdd` in the re-key skips `withinPinBudget`. A larger new `maxSec` can therefore exceed the pin budget slightly
  until the next preload. The hard cap still holds. This is cosmetic.

### Checked again

- `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` is empty.
- `app/js/engine` has no diff.
- Disk was 51 GB free before and after; the build dir is deleted.

### Not re-run by me

- I took the lane's gates for the goldens, Apple clang ctest, llvm@20, ASan and `check.sh`.
- Round 2 touches no default render path: `refreshPinJobs` runs only after a reload, `forceF32` is false by default,
  and N3 changes memory only.
- There's no new threading, so I didn't build TSan again.
