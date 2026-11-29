# LANE N6a: importer core (injected fs) + converter test vectors

Brief: native/docs/lanes/NATIVE-GAPS.md "### N6" step 1, plus the converter test vectors (Linux side). Steps 2-5 (Swift) are lane N6b, after this.
Base: origin/v2-native 43620c13.

## Checklist
- [x] injected-fs ESM core in tools/exs/ (parser/layout/mapping/wav untouched): core.mjs + posix-path.mjs + node-adapter.mjs (+ buffer-shim.mjs for pages)
- [x] CLI + Electron importer-host use it; exs + importer-host unit tests green unchanged (electron suite incl. electron.importer 3/3: pass)
- [x] parity tests: real-fs adapter vs fake async adapter vs importer.mjs (fake-library.mjs, writer.mjs): core-parity.test.mjs vs parity-golden.json (base 43620c13); browser load: core-browser.test.mjs
- [x] converter maths (segments, gain, fade, HPF) as JSON test vectors for a Swift self-test to replay: tools/exs/convert-vectors.json (+ convert-ref.mjs, gen + test in test/unit/exs/)
- [x] CONTRACT_CHANGES "N6a: importer core", docs/garageband-import.md "Importer core (N6a)" + "Converter test vectors", NATIVE-GAPS N6 step 1 done
- [x] gates (tree 625cf098): unit PASS (1115 tests, 1082 pass, 0 fail, 33 opt-in skips), shell-unit PASS, electron (boot + importer) 24/23 pass/1 macOS-only skip, build-lint --no-boot 45/45 (package.json build.files changed), fixtures status clean
- [x] rebased onto origin/v2-native 895699b7 (CONTRACT_CHANGES: both sections kept, N6a last); exs + importer-host 91/84 pass/0 fail/7 opt-in skips on the rebased tree

## Report (for the orchestrator)
- Adapter API, scope rules, error shapes: docs/garageband-import.md "Importer core (N6a)".
- Vector format: same doc, "Converter test vectors"; file tools/exs/convert-vectors.json.
- Page whitelist (checked in Chromium): tools/exs/{core,posix-path,parser,layout,mapping,buffer-shim}.mjs.
- Parity notes: CONTRACT_CHANGES "N6a: importer core", "Hard to keep at parity".
- No existing test assertion edited. build-lint's shipped-from-tools list gained the three new packaged modules.

## Skeptic (n6a-skeptic, 2026-11-29)
- [x] base golden regenerated from 43620c13 (temp worktree): byte-identical to the committed parity-golden.json
- [x] own scenarios base vs new vs worker path (multi-root + unicode/BOM/duplicates, index cache corrupt/BOM/stale/unwritable, re-import over installed/old/work folders + partial convert failure, ENOSPC/EEXIST/ENAMETOOLONG): all identical (only stack-trace frames differ)
- [x] helpers: SHA-1 (FIPS + 1M 'a' + 12k random) and posix-path (162k calls) = Node
- [x] F1 fixed: buffer-shim stripped a leading BOM in toString('utf8') (Node keeps it)
- [x] F2 fixed: runSync left the refused Promise unhandled (fatal unhandledRejection under Node)
- [x] F3 fixed: importInstruments handed the adapter an unnormalized `out` (trailing '/', './'): a scoped adapter refused every write
- [x] gates (tree 9969babb): exs+importer-host 92/85/0/7, unit PASS 1123/1090/0/33, shell-unit PASS, electron 24/23/0/1, build-lint --no-boot 45/45; packaging simulated from build.files only (worker imports resolve)
- [x] rebased onto origin/v2-native 5d6994ca (CONTRACT_CHANGES both sides kept, N6a last); core tests 23/23
- [x] report native/docs/reviews/n6a-skeptic.md: verdict MERGE (fixes F1-F3 on the branch)
