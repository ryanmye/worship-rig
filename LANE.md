# LANE N6b: GarageBand importer, Mac half (N6 steps 2–5)

Brief: native/docs/lanes/NATIVE-GAPS.md "### N6" steps 2–5 + Mac-only section. Contracts: docs/garageband-import.md "Importer core (N6a)" (adapter API) and "Converter test vectors"; CONTRACT_CHANGES "N6a" and "EXSID"; scope design in native/docs/reviews/n6a-skeptic.md ("Recommendation for N6b").
Base: origin/v2-native c3466aec.

## Checklist
- [x] step 2: exs-host page (app/exs-host.html + app/js/native-exs) + Swift scoped fs primitives (RigImporter.swift), RigSchemeHandler /exs whitelist, project.yml folder ref (build/exs, stage-exs.sh)
- [x] step 3: RigAudioConvert.swift (AVAudioFile decode, double maths, AVAudioConverter 48k, ExtAudioFile AAC/WAV, .part+rename, jobs, cancel) + vector replay
- [x] step 4: garageBand* polyfill (80-importer.js) + progress
- [x] step 5: rescan through N2 (Settings autoRescan; polyfill fallback via menu id)
- [x] self-test steps importer-scope / -vectors / -escape / importer / -cuts (RigSelfTestImporter.swift)
- [x] Linux tests (test/unit/native-exs, native-shell importer + Playwright), docs, MAC_CHECK item 28
- [ ] gates: exs+importer-host, unit, shell-unit, native-shell, settings, electron (xvfb), build-lint --no-boot
- [ ] rebase onto origin/v2-native if moved; final report

## Decisions
- Page in a hidden on-demand WKWebView (own WebContent process, own `rigExs` handler); main page gets keys only.
- Page lives in app/exs-host.html + app/js/native-exs/ (native-shell may hold only NN-*.js).
- The importer-host state machine runs in the page (gb-importer.js port); Swift relays + primitives.
- Read rule adds `<home>/<id>/manifest.json` (EXSID folderState), not in the skeptic's list.

## Next
Run gates one at a time (background, logs in .git/rig-gates), then report.
