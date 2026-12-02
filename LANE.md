# LANE E2: leftovers (2.0)

Base: origin/v2-native c3466aec.

## Checklist
- [ ] flaky: ui-v6 / ui-v6-edit flag-off purity race at select[setting-midi-clock] (settings.js populateClock ~781-795, 2237; fixed 1.5 s wait before snapshot)
- [ ] flaky: chart "U7b contrast" 46/47 (red on base)
- [ ] flaky: native-shell files-download optional check (detached <a download> via WKDownload saved empty)
- [ ] triage BUILD_PLAN "Open items by owner" (both lists): fix or move to 2.0.x with reason; table in native/docs/reviews/E2-triage.md
- [ ] CONTRACT_CHANGES, gates
