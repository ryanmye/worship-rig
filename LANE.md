# LANE N6a: importer core (injected fs) + converter test vectors

Brief: native/docs/lanes/NATIVE-GAPS.md "### N6" step 1, plus the converter test vectors (Linux side). Steps 2-5 (Swift) are lane N6b, after this.
Base: origin/v2-native 43620c13.

## Checklist
- [x] injected-fs ESM core in tools/exs/ (parser/layout/mapping/wav untouched): core.mjs + posix-path.mjs + node-adapter.mjs (+ buffer-shim.mjs for pages)
- [x] CLI + Electron importer-host use it; exs + importer-host unit tests green unchanged (electron.importer: gate run pending)
- [x] parity tests: real-fs adapter vs fake async adapter vs importer.mjs (fake-library.mjs, writer.mjs): core-parity.test.mjs vs parity-golden.json (base 43620c13); browser load: core-browser.test.mjs
- [x] converter maths (segments, gain, fade, HPF) as JSON test vectors for a Swift self-test to replay: tools/exs/convert-vectors.json (+ convert-ref.mjs, gen + test in test/unit/exs/)
- [ ] CONTRACT_CHANGES, gates
