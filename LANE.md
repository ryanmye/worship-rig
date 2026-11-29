# LANE EXSID: importer ids for non-Latin names

Ryan (2026-11-29, "fix the language issue"), on n6a-skeptic question 3: instruments whose names are entirely non-Latin (Japanese, Chinese, Korean, Cyrillic, ...) all slugify to "instrument", so only one can be imported, and a second import overwrites the first one's folder.
Base: origin/v2-native bc64702b.

## Checklist
- [x] slugify: ids unchanged for names that map fully to ASCII; names that lose letters/digits get a stable short hash suffix
- [x] collisions: two instruments in one run, and an existing pack folder from a different source name, never overwrite each other
- [x] the display name keeps the original script everywhere (manifest name, lists, Song bank)
- [x] parity golden: update only the scenarios that change, explained
- [x] tests, CONTRACT_CHANGES, docs/garageband-import.md
- [x] gates: exs + importer-host 102 (95 pass, 7 opt-in skips); unit PASS 1103 pass / 33 skip; shell-unit PASS 473;
  electron boot + importer 24 (23 pass, 1 macOS skip); build-lint --no-boot 46/46 (2 skips), sha1.mjs packaged
- [ ] rebase onto origin/v2-native if it moved; final report

## Next
Rebase onto origin/v2-native, then the report.

## Findings so far
- 1.x (probed on base): dedupe by id hid all but one same-id instrument in the scan and in a run; an import replaced
  whatever folder sat at the id (another instrument, a hand-made pack, a patch-pack folder); the core never checked
  what a folder held before replacing it.
- Fix: slugify hash suffix for lossy names; dedupe by NFC/case-folded name; assignIds (adopt own pack incl. the 1.x
  id, else first free candidate); CLI --id exits 2 on another instrument's folder. Scanners unchanged.
- Parity golden unchanged (all ASCII). Scratch: /home/claude/scratch/exsid/probe-before.mjs.

## Skeptic (exsid-skeptic)
- [x] base check: origin/v2-native still 591775f0, no rebase needed
- [x] probes (/home/claude/scratch/exsid-skeptic/probe.test.mjs): ASCII fuzz 300k = 1.x; Latin fuzz 200k;
  ß/Æ legacy adoption; own across Macs / NFD / case; taken cases; run sequences; packaging sim; sha1 identical
- [x] F1 fix: empty / .DS_Store-only folder = free; F2 fix: CLI --id uses legacySlug; help text; browser id parity
- [x] gates: exs+importer-host 104 (97/7 skip); unit 1105/33 skip; shell-unit 473; build-lint --no-boot 46/46;
  electron boot+importer 24 (23, 1 macOS skip)
- [x] report native/docs/reviews/exsid-skeptic.md: MERGE
