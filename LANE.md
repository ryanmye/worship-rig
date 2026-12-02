# LANE N6b: GarageBand importer, Mac half (N6 steps 2–5)

Brief: native/docs/lanes/NATIVE-GAPS.md "### N6" steps 2–5 + Mac-only section. Contracts: docs/garageband-import.md "Importer core (N6a)" (adapter API) and "Converter test vectors"; CONTRACT_CHANGES "N6a" and "EXSID"; scope design in native/docs/reviews/n6a-skeptic.md ("Recommendation for N6b").
Base: origin/v2-native c3466aec.

## Checklist
- [ ] step 2: exs-host page + Swift scoped fs primitives (RigImporter.swift), RigSchemeHandler /exs whitelist, project.yml folder ref
- [ ] step 3: RigAudioConvert.swift (AVAudioFile/ExtAudioFile AAC, sample-exact segments, gain/fade/HPF double, .part+rename, jobs, cancel) + vector replay
- [ ] step 4: garageBand* polyfill (80-importer.js) + progress
- [ ] step 5: rescan through N2
- [ ] self-test step importer (RIG_GB_LIBRARY temp tree, generated CAF)
- [ ] Linux tests (page in Chromium over a fake bridge), docs, MAC_CHECK item, gates
