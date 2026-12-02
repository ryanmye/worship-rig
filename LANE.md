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
- [x] gates: exs+importer-host, unit, shell-unit, native-shell, settings, electron (xvfb), build-lint --no-boot
- [x] rebase onto origin/v2-native if moved (it had not: still c3466aec); final report below

## Decisions
- Page in a hidden on-demand WKWebView (own WebContent process, own `rigExs` handler); main page gets keys only.
- Page lives in app/exs-host.html + app/js/native-exs/ (native-shell may hold only NN-*.js).
- The importer-host state machine runs in the page (gb-importer.js port); Swift relays + primitives.
- Read rule adds `<home>/<id>/manifest.json` (EXSID folderState), not in the skeptic's list.

## Gates (tree 5ba01dc4 / 49cec27e for gates.mjs; box load 7-9 from E2)
- exs + importer-host (`node --test test/unit/exs/*.test.mjs test/unit/shell/importer-host.test.mjs`): 104 tests, 97 pass, 0 fail, 7 skipped (opt-in real Apple files)
- unit: gates.mjs run-all TIMEOUT at its 180 s cap (405 of ~1186 done; load ~8). Same glob run uncapped: 1186 tests, 1145 pass, 0 fail, 41 skipped, 229 s
- shell-unit PASS 58 s; native-shell PASS 50 s (incl. "lane N6b" 4.4 s); settings PASS 307 s
- electron (xvfb-run, boot + importer): 24 tests, 23 pass, 1 macOS-only skip
- build-lint --no-boot: 46/46 pass, 2 skipped (no .app on Linux; no boot)
- fixtures: `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` empty. No native core touched.

## Report
See the hand-back message (also summarized in CONTRACT_CHANGES "N6b: importer in the native app").

## Skeptic
n6b-skeptic: MERGE AFTER FIXES (fixes on the branch, `n6b-skeptic:` commits); native/docs/reviews/n6b-skeptic.md, CONTRACT_CHANGES "N6b skeptic fixes".
