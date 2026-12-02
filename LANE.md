# LANE RELPREP: 2.0 release prep

Base: origin/v2-native edbead5c.

## Checklist
- [x] MAC_CHECK: renumber duplicate item numbers (keep cross-refs consistent); add the drawbar-lag hands-on check (E2-skeptic item 2)
- [x] release notes 2.0 (native/docs/release-notes-2.0.md or wherever): complete and current
- [x] site docs/site/index.html: 2.0 content, download link vs GitHub latest (Ryan decides at release: tick latest or not)
- [x] review c1fc4deb (release-native kinds) with the rest
- [x] licence bits deferred by D50 (js_tanh Sun-only, two-file version bump, NOTICE.webaudio over-attribution): list for Ryan, fix the mechanical ones
- [x] CONTRACT_CHANGES, gates

## Findings / log
- MAC_CHECK renumber: the only duplicate was step 4 "16" (N0 and N1). N1's item is now **29** (next free; every other
  number and every historical reference stays valid). Live refs updated inside MAC_CHECK (item 15's Song bank line,
  item 18's bank-song line). Drawbar lag: new item **30**. Stale "if another lane took 24/25, renumber" lines dropped.
- release-native (c1fc4deb review): latest on -rc/-beta refused (mac-job guard + release step); header, MAC_CHECK step
  3/8 and item 25 match the three kinds; the test runs the whole if…fi chain and the guard (mutations caught).
- Release notes, site (Download links fixed to v2.0.0), licences (1.x GPL up to v1.1.2; NOTICE.webaudio +
  biquad_filter_node.cc; Chromium row), RELEASE-CHECKLIST-2.0.md, CONTRACT_CHANGES "RELPREP" (questions R1-R5).

## Gates (tree 65fdebc0)
- test/unit/release: 20 / 20; actionlint release-native.yml + release.yml clean.
- gates.mjs unit PASS (1145 pass, 0 fail, 44 skip), shell-unit PASS (498 / 498).
- build-lint --no-boot: 46 / 46, 2 skipped (no .app on Linux; --no-boot).
- No docs/site test exists; the site was checked for balanced tags and local asset paths.
- Temp dirs deleted (scratch/relprep, test/logs).

## Next
- Done. Report in CONTRACT_CHANGES "RELPREP"; orchestrator removes LANE.md at merge.

## Skeptic (relprep-skeptic, 2026-12-02)
- Verdict MERGE; report native/docs/reviews/relprep-skeptic.md. D57 (Ryan's R1-R5) folded in: site links back on
  releases/latest, NOTICE.webaudio audited (5 read-only entries dropped), checklist C5 (merge main into v2-native first).
