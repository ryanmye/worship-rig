# LANE updurl (builder)

Brief: the native self-test's required `update-urls` check fails on Safari-26 WebKit (macOS 26.4): WebKit now
percent-encodes `^` in URL paths, so the page's href for the stricter case `…/releases/a^b` is `…/a%5Eb`, and
`RigUpdate.plainSegment` decodes it and accepts. Fix: plainSegment refuses decoded `| ^ [ ]`; add page-independent
Swift vectors; record js hrefs + WebKit version in the detail; CONTRACT_CHANGES section. Light lane, no C++ builds,
never push. Investigator notes: /home/claude/scratch/update-urls/notes.md.

- [x] 1. plainSegment refuses decoded | ^ [ ] (+ doc comment)
- [x] 2. self-test vectors + detail (js hrefs, WebKit version)
- [x] 3. trace evidence (no swiftc here; CI mac-check is the real failing-first run)
- [x] 4. JS copies' doc comments / node tests
- [x] 5. CONTRACT_CHANGES section; MAC_CHECK item 25 / self-test table check

Next: done; report.

Findings:
- Trace (base vs fix): RigUpdate.swift safeOpenUrl 325-342, plainSegment 350-369; new refusal at line 368.
  On base, the 8 encoded refuse vectors pass allowedInURL (327), the prefix (329) and plainSegment (old 364), so
  return u; after, 368 refuses. The 3 raw ones are refused at 327 on both. The 6 accept vectors hit none of the bytes.
- JS copies make no | ^ [ ] promise; no comment change. node update tests 40/40.
- MAC_CHECK item 25 doesn't state the stricter rule; the self-test table row for update-urls updated.
- Unverified: Swift compile + run (CI mac-check only); macOS 15 + Safari 26 untested.
- Watch: test/unit/native-shell/update.test.mjs:329 expects the page href of a^b to keep a raw ^; a Node whose URL
  parser adopts whatwg/url #846 would fail it (Node 22.23.5 here keeps ^ raw).
