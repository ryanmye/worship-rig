# LANE updurl (builder)

Brief: the native self-test's required `update-urls` check fails on Safari-26 WebKit (macOS 26.4): WebKit now
percent-encodes `^` in URL paths, so the page's href for the stricter case `…/releases/a^b` is `…/a%5Eb`, and
`RigUpdate.plainSegment` decodes it and accepts. Fix: plainSegment refuses decoded `| ^ [ ]`; add page-independent
Swift vectors; record js hrefs + WebKit version in the detail; CONTRACT_CHANGES section. Light lane, no C++ builds,
never push. Investigator notes: /home/claude/scratch/update-urls/notes.md.

- [x] 1. plainSegment refuses decoded | ^ [ ] (+ doc comment)
- [x] 2. self-test vectors + detail (js hrefs, WebKit version)
- [ ] 3. trace evidence (no swiftc here; CI mac-check is the real failing-first run)
- [ ] 4. JS copies' doc comments / node tests
- [ ] 5. CONTRACT_CHANGES section; MAC_CHECK item 25 / self-test table check

Next: step 3 (trace), 4 (JS docs).
