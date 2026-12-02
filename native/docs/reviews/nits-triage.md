# NITS: triage of the remote lane's leftover nits (builder, 2026-12-02)

Scope: the handoff's §5.3 and §5.4 (thread comment 7335808245): the D55 / D56 re-review nits in
`chart-history-skeptic-2.md` (R2-N1, N2, N3, N5, N6, N7, N9, N10) and the reserve follow-up nits in
`reserve-followups-skeptic.md` (N-2 to N-6, N-8, N-9). Each item was checked on the tree at `f8ac9111`
(origin/v2-native) by reading the code, and by a probe or a test where it says so. "Moved" means a line in
`BACKLOG.md` "2.0.x: remote-lane nits (NITS triage)", with the reason given here. Commits are on `lane-nits`.

Totals: **7 fixed** (R2-N2, R2-N3, R2-N5, R2-N9, R2-N10, N-4, N-9), **1 no longer applies** (R2-N7), **7 moved** to
2.0.x (R2-N1, R2-N6, N-2, N-3, N-5, N-6, N-8). One new item, found while measuring R2-N3, is also moved (S-A below).

| item | still applies? | action | commit or reason |
|---|---|---|---|
| R2-N1 (a song's own pinned versions are never let go, even for that song's save) | yes, by reading `planHistoryTrim` (`keep` makes the song "mine": never cut whole, pins never cut) | moved | Only with ~2.4 MB of real library content. Letting a song's own pins go changes what the budget planner may drop (pins, R2-S3's `protectMac`, the `chartLibrarySize` estimate), which needs its own review, not a nit fix |
| R2-N2 ("showing" = the applied song; during a load the chart view already shows the new one) | yes: `showing()` read only `songState(id).state === 'playing'` | **fixed**: remote-host's `showing` also counts `settings.currentSongId` (what the chart view shows) | `843c2e5d`; test `remote-host-nits` "R2-N2" (before: written unasked) |
| R2-N3 (a chart save publishes the chart and its whole history; CJK passes the 512 KB publish limit) | yes, measured: a 65 536-character CJK chart save is **590 150 B** in one patch (chart 196 615 + history 393 391); with control characters (a crafted import) 786 651 B. ASCII 196 946 B, emoji or `"` 393 548 B | **fixed**: remote-host splits a patch over `PATCH_MAX_BYTES` (512 KB, the server's `publishMax`) into several plain set / del patches in a row: a whole song without its chart history, then the history; a history over the limit alone as its first versions, then one version per index, then `pos`. No wire change: older pages apply them as they are | `b98da767`, `645950d6`; tests `remote-host-nits` (6 cases) and `busv2-e2e` "NITS R2-N3" through `rig-remote-dev` (before: 0 patches reached the device; now 2, no gap, no snapshot) |
| R2-N5 (History's Undo / Redo enable by position) | yes (`history.js` `pos <= 0` / `pos >= n - 1`) | **fixed**: `canStep(song, op)` = `historyTarget(...)`, used for both buttons | `beb63e25`; test `chart-history-nits` (before: Redo on with nothing made from the version shown) |
| R2-N6 (Swift `remoteV2Held`, `heldOK`, `heldParts` still say "held") | yes (`RigSelfTest.swift`) | moved | Cosmetic, and Swift is unbuilt here (CI mac-check only): rename it in the next lane that builds `RigSelfTest.swift` |
| R2-N7 (a page cached from before D56 can't save the shown song's chart) | **no** | none | The Mac's static build id is the app version + core sha (`RigBus.staticBuild`), sent in `welcome.build`; a page from another build reloads at its first welcome (views review S5, `main.js` `watchBuild`). A pre-D56 page never runs against a D56 Mac |
| R2-N9 (`exportJSON` mutates the state) | yes | **fixed** (comment): the JSDoc says it trims over the restore cap, notified like any write | `badafd71` (comment only) |
| R2-N10 (a crafted file's duplicate id re-points a `from`) | yes (file-only) | **fixed** (note): `normalizeHistory`'s JSDoc says what happens | `badafd71` (comment only) |
| N-2 (the global cap's busiest-token tie can rotate 3-socket phones) | yes, by reading; never measured | moved | Reasoned only. A tie-break toward the newest token alone moves the rotation inside one phone's tabs; it needs a measured case (7+ phones with 3 sockets each) before any change |
| N-3 (a code holder can prove up to 256 addresses and evict phones' proofs) | yes | moved | Needs a /23 or larger (or 169.254, closed by S-1); the same accepted class as the /22 note. A per-token proof cap would bound it |
| N-4 (all of fe80::/10 is one key) | yes, unchanged in practice | **fixed** (doc): REMOTE-FULL §4.10 says every IPv6 link-local peer shares one address's budgets, like phones behind one NAT | `66b30b48` |
| N-5 (E1's strike is wider than a stale token) | yes | moved | The review's fix ("clear the address's proven strike on a successful pair") changes the strike bound for code holders; it needs its own PoC and review. Pairing by POST needs no floor, so the cost stays a 60 s floor-less window under contention only |
| N-6 (the link-local ctest only exercises the refusal side on Linux) | partly: S-1 (re-check 2) made the accept side testable with a server bound to 169.254.77.2, but CI and this box have no such alias, so it is skipped | moved | One CI step (`sudo ip addr add 169.254.77.2/32 dev lo`) on the Linux test jobs would run it; a workflow change for the release owner |
| N-8 (`held` skips a closing authed socket but counts a closing unpaired one) | yes | moved | Off by one slot for one loop turn, no observable effect (the reviewer: "doesn't matter"); fold it into the next `capTokenSockets` change |
| N-9 (a device whose trust changes keeps its sockets untrimmed until the next auth) | yes, measured: a Full access device made Control kept **8** sockets (per-token cap 3); with 12 readers and 8 band sockets the reserve refused every pairing (**0/6** over 5 s) | **fixed**: `v2Dispatch` collects the devices of every tier notice and `retrimAfterTier` trims a lowered device's own sockets, newest first, never a queued PANIC, to the per-token, per-address and global caps in that turn. A raised device leaves the non-trusted counts; its ≤ 3 sockets may pass `kTrustedExtra` and are left open (S-4: the ceiling refuses newcomers, it never closes open sockets) | `84efecea`; ctests `hostkit-remote-switchon-a` "NITS N-9" ×2 (before: 8 open, pairing 0/6; after: 3, 6/6, the band keeps 8/8) |

## Found while measuring R2-N3

- **S-A: a mostly-CJK library can pass the 4 MB snapshot limit.** `snapshotMax` is 4 MB of UTF-8, while the
  library and history caps count UTF-16 characters: up to 2.5 M characters, ≤ 7.5 MB as CJK. A library whose charts
  and notes hold more than about 1.3 M CJK characters can't be mirrored at all (the server refuses the snapshot and
  every phone waits). Real Chinese charts are 1–3 K characters, so this needs roughly 450–1 300 of them in one
  library: not reachable in practice. Skeptic correction (nits-skeptic.md): the chart history counts too (each
  version is a whole copy; up to `HISTORY_BUDGET_CHARS` = 500 K characters across the library), so a library edited
  in Chinese a lot gets there with roughly 270–400 all-Chinese charts. Unlikely for one band, not impossible, and
  the failure is silent (phones never load). Ryan decides (question in nits-skeptic.md). Moved: raising `snapshotMax`, or counting the library cap in bytes, is a
  decision for the remote's owner.
