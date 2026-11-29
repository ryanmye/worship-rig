# LANE EXSID: importer ids for non-Latin names

Ryan (2026-11-29, "fix the language issue"), on n6a-skeptic question 3: instruments whose names are entirely non-Latin (Japanese, Chinese, Korean, Cyrillic, ...) all slugify to "instrument", so only one can be imported, and a second import overwrites the first one's folder.
Base: origin/v2-native bc64702b.

## Checklist
- [ ] slugify: ids unchanged for names that map fully to ASCII; names that lose letters/digits get a stable short hash suffix
- [ ] collisions: two instruments in one run, and an existing pack folder from a different source name, never overwrite each other
- [ ] the display name keeps the original script everywhere (manifest name, lists, Song bank)
- [ ] parity golden: update only the scenarios that change, explained
- [ ] tests, CONTRACT_CHANGES, docs/garageband-import.md, gates
