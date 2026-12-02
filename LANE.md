# lane-r2n6 (builder)

Brief: BACKLOG R2-N6. After D56 retired the D52 hold, rename `RigSelfTest.swift`'s `remoteV2Held` / `heldOK` /
`heldParts` to `remoteV2Live` / `liveOK` / `liveParts` (the check reports as "remote-v2-live"), fix stale "held"
comments in that code. No behaviour, check id or report string change.

- [x] worktree from origin/v2-native
- [x] rename (7 lines) + the `// D52: ... the held chart` comment on the run's fields
- [x] repo-wide grep: old ids remain only in BACKLOG.md and the historical reviews (chart-history-skeptic-2.md,
      nits-triage.md), which describe the nit; no Swift/JS/tools/CI/MAC_CHECK reference
- [x] tick R2-N6 in BACKLOG.md
- [x] commit

Unverified: compilation (no swiftc on the cloud box; CI mac-check builds it).
