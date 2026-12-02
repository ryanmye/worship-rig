# LANE RELPREP: 2.0 release prep

Base: origin/v2-native edbead5c.

## Checklist
- [x] MAC_CHECK: renumber duplicate item numbers (keep cross-refs consistent); add the drawbar-lag hands-on check (E2-skeptic item 2)
- [x] release notes 2.0 (native/docs/release-notes-2.0.md or wherever): complete and current
- [ ] site docs/site/index.html: 2.0 content, download link vs GitHub latest (Ryan decides at release: tick latest or not)
- [ ] review c1fc4deb (release-native kinds) with the rest
- [ ] licence bits deferred by D50 (js_tanh Sun-only, two-file version bump, NOTICE.webaudio over-attribution): list for Ryan, fix the mechanical ones
- [ ] CONTRACT_CHANGES, gates

## Findings / log
- MAC_CHECK renumber: the only duplicate was step 4 "16" (N0 and N1). N1's item is now **29** (next free; every other
  number and every historical reference stays valid). Live refs updated inside MAC_CHECK (item 15's Song bank line,
  item 18's bank-song line). Drawbar lag: new item **30**. Stale "if another lane took 24/25, renumber" lines dropped.
