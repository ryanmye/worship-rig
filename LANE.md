# LANE N6a: importer core (injected fs) + converter test vectors

Brief: native/docs/lanes/NATIVE-GAPS.md "### N6" step 1, plus the converter test vectors (Linux side). Steps 2-5 (Swift) are lane N6b, after this.
Base: origin/v2-native 43620c13.

## Checklist
- [ ] injected-fs ESM core in tools/exs/ (parser/layout/mapping/wav untouched)
- [ ] CLI + Electron importer-host use it; exs, importer-host, electron.importer tests green unchanged
- [ ] parity tests: real-fs adapter vs fake async adapter vs importer.mjs (fake-library.mjs, writer.mjs)
- [ ] converter maths (segments, gain, fade, HPF) as JSON test vectors for a Swift self-test to replay
- [ ] CONTRACT_CHANGES, gates
