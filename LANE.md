# Lane HALFMEM: half-memory (int16) storage for large samples and pads

Branch `lane-halfmem` (from `origin/v2-native` c11908d9), worktree `../wt-halfmem`. Not pushed: the orchestrator
merges after a skeptic review.

## Goal

Ryan (2026-12-02): "ok then some larger sounds at half memory storage. add this into the conversion settings", then
(via the orchestrator) "large drones etc." too. Converted Sunday Keys instruments decode to 100-370 MB float32; the
desktop cache (700 / 1050 MB) refuses samples when two such songs meet in a switch (CONVFIX). Contract (fixed, the
converter writes it in parallel): manifest instrument field `"storage": "int16"`; absent / `"float32"` = today;
anything else warns once and plays float32.

## Design

- The core already had int16 storage (iPad profile: `makeStored` int16 + scale, `wa::BufferSource::sampleAt` reads
  either), but per cache. This lane makes it per decode: `DecodeOpts::storeInt16` (manifest.cpp parses `storage`),
  `BufferCache::storageFor(opts)`; accounting was already in stored bytes, and estimates now take each url's declared
  storage (`bytesPerSampleOf`); `reloadManifests` declares the user entries' opts.
- Pads: `drone::decodePadFile` keeps a pad int16 (`AudioBuf::sealInt16`) from `kPadInt16MinBytes` = 20 MB decoded
  float32; `rig_config.sample_storage` F32 / I16 force float32 / int16 for every pad. No test pad crosses it.
- Validator accepts `storage` ∈ {int16, float32}; server.js / hostkit pass every key through already (tested); the web
  engine ignores it (tested, no change).
- Details and every number: CONTRACT_CHANGES "## HALFMEM".

## Also changed

- `native/devhost/src/devhost.cpp`: `#include <unistd.h>` for `::getpid` (the devhost tree did not build with the
  mini's CLT 26.5 SDK). The same line as lane MENU900's, so the two merge cleanly.

## Gates

See the report (filled in below once run).
