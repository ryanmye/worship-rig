# LANE K2CI-DOCS (builder)

Brief: on top of the K2CI skeptic's branch `review-k2ci` (33c7b526, verdict MERGE AFTER FIXES,
`native/docs/reviews/k2ci-skeptic.md`), fix S1 (the stated out-queue bound is wrong in CONTRACT_CHANGES `## K2CI`,
`native/docs/lanes/REMOTE-FULL.md` §4.9 and the comment at `remote_server.cpp` ~:2410; also REMOTE-FULL N8 "64 KB
frames" and "shared refcounted chunks"), mark the K-2 cap as pending Ryan's decision, and fix test nits N5 (pair case's
second pong wait) and N4 (`maxGapMs` never checked). No server behaviour change; comments only in the .cpp.
Gates: hostkit scope in Apple clang Release, llvm@20 `-Werror` (26.5 SDK), Apple clang ASan+UBSan; pair case x20.

## Steps

- [x] S1 docs: CONTRACT_CHANGES, REMOTE-FULL, remote_server.cpp comment (`git diff -w` comment-only)
- [ ] N5: pair case waits for a fresh pong; show it failing without the fix
- [ ] N4: pair case checks `maxGapMs`; show it failing with an injected stall
- [ ] Gates x3, pair case x20 (Release), fixtures check
- [ ] Report

## Next step

N5 (pair case pong wait).

## Findings / notes

## Open questions
