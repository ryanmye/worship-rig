# Skeptic review: 933f011 "the reserve reads before it evicts" (round-7 flake)

Tree: `/home/claude/wt-cifix`, branch `ci-fix-972`, 933f011 on 972e0ee. Scope: the `reserveAdmit` pre-read in
`native/core/src/hostkit/remote_server.cpp` (+10 lines) and its CONTRACT_CHANGES section. The `remote-full/run.mjs`
D55 author change was only skimmed (`authorName` is exported at `app/js/store.js:282`).

This was a read-only review. No tracked file was edited.

- **Builds.** Both are Debug with `RIG_SANITIZE=address;undefined`:
  - after (933f011): `/tmp/cifix-review/build-asan`;
  - before (972e0ee's `remote_server.cpp`, the rest the same): `/tmp/cifix-review/build-before`.
- **PoC.** `scratch/remote/cifix-933f011/poc_cifix.cpp` with `build.sh`. It includes the tree's
  `test_remote_v2_server.cpp` for its helpers and uses ephemeral ports. It builds `poc-before` and `poc-after`.

## Verdict: MERGE

The change does what it claims, and I reproduced the flake and the fix. It opens no CPU, re-entrancy, protection or v1
hole. The "still exposed" case is real and, on a real phone, larger than the note suggests. It is pre-existing,
though: the commit doesn't cause it or make it worse. It wants a tracked follow-up (S1), not a change to this commit.

## Measurements

| run | before (972e0ee) | after (933f011) |
|---|---|---|
| ctest `-R hostkit-remote` (21 suites, ASan+UBSan) | n/a | 21/21 pass |
| round-7 "reserve: pairing…" ×20, `taskset -c 0,1` + 1 busy loop | **5/20 failed** (:88, :132 ×2, :88, `pairOk` 9==10) | **0/20** |
| round-7 "B1 re-check: 32 paced addresses" ×6, + busy loop | n/a | 0/6 failed |
| `hostkit-remote-switchon-a` ×3 | n/a | 0/3 failed |

The author's numbers (5/20 and 7/20 → 0/20) are confirmed.

PoC, round-7 squatter mix (half heads plus bare upgrades from 4 addresses). The v1 PANIC reconnect from .7 waits
`AUTH_DELAY` ms between its 101 and its auth frame, to model one Wi-Fi round trip:

| auth delay | try spacing | before v1 ok | after v1 ok |
|---|---|---|---|
| 0 ms | ~0.6–1.5 s | 20/20 | 20/20 |
| 50 ms | ~0.6–1.5 s | 27/30 | 29/30 |
| 150 ms | ~0.6–1.5 s (mostly unshielded) | **21/30** | **25/30** |
| 150 ms | 2 s (each try shielded) | n/a | 15/15 |
| 300 ms | 2 s (past the 250 ms floor: struck) | n/a | **10/15** |

Pairing was 30/30 in all of these rows.

PoC, squatters that send a *whole* bogus control-plane request (`GET /api/nope`, a 404) and re-dial at once, with
`limitLoopback` (the LAN accept budget), summed over 3 runs:

| squatter addresses | pairing before → after | v1 before → after |
|---|---|---|
| 32 (100 tries) | 92 → 96 | 93 → 94 |
| 16 (20 tries) | 20/20 → 20/20 | 20/20 → 19/20 |
| 4 (20 tries, no accept budget) | 16/20 → 20/20 | 15/20 → 20/20 |

No difference is measurable at 32 addresses, and 4 addresses improve. The PoC's "readers cut" counts runs over ~24 s,
where the 6 MB transfer at 256 KB/s simply finishes. It is the same before and after, and it is not a finding.

## Questions (a)–(e)

**(a) CPU / amplification: nothing new of note.**
- The pre-read runs only on the reserve path: `fullOn()`, normal room needed, and `fullVictim` gave no victim
  (`acceptAll` :843).
- It touches at most `kReserve` = 4 sockets. Closing, authed and headSeen sockets are skipped.
- Each one costs a single `recv` (EAGAIN when nothing is new), then either:
  - `parseHead` over a head-less buffer, which is ≤ `kMaxHead` + one 4 KB chunk (past 8 KB it is 431 and closing), or
  - `WsParser::next`.
- Newcomers are bounded by `acceptAllowed`: 8/s with a burst of 30 per address on a LAN. Even with 254 addresses
  that is about 8k extra `recv`/s plus about 65 MB/s of `find("\r\n\r\n")`. That is the same order as the
  accept()/close() each newcomer already costs: at most about 2×, not an amplifier.
- Trickling a squatter's bytes buys nothing extra. Each byte is read once either way, and only the re-scan repeats.
- There is no recursion. Nothing reachable from `onReadable` calls `acceptAll`, `reserveAdmit` or `fullVictim`. The
  only "evictions" it can cause are `capTokenSockets` 1013s after a *valid* auth, the same as in the poll loop.

**(b) Re-entrancy / ASan: safe.**
- `clients_` is only appended in `acceptAll` (:857/:884/:897) and only erased at the reap (:767), plus `clear()` in
  `stop()` and in the `loop()` catch. Nothing under `onReadable` (onHttp, onWs, capTokenSockets, v2Hello, v2Message,
  flush) adds or erases, so indexing by `i` and holding `Client &` across the call are safe (unique_ptr, no
  reallocation).
- `onReadable` only ever sets `dead` or `closing` on any socket. It closes no fd. A socket it marks dead keeps its fd
  until the reap.
- `pick()` runs after the pre-read and skips `dead`, `closing` and `fd < 0`. The victim's fd is closed once and set to
  −1, so the reap skips it. There is no double close.
- `acceptAll`'s values computed before the call (`perIp`, `total`, `fullNeed`, `fullPick`=null) can only be stale in
  the conservative direction, and none of them is used for a pointer.
- `v2Admit` is overflow-only, and a reserve socket is never overflow.
- No lock is held around `reserveAdmit`. Locking matches the poll path.
- Under ASan+UBSan: ctest 21/21, 20+6+3 stress runs, and the PoC runs all clean.

**(c) Squatter protection: none gained that it couldn't get before.**
- After `headSeen`, a reserve socket is always one of:
  - closing: 503 for a non-control path, 4xx, 429, the pairing answer, 404 or 405;
  - a WebSocket, which then falls under the shield rules;
  - out of the reserve as a long poll, which needs a *valid* token.
- So a whole bogus head earns no lasting protection: it is answered and closed.
- A bogus auth gets `wsClose(4001)`, so it is closing.
- A complete head with a partial body stays `!headSeen`. It is still a squatter and still has the 3 s
  `kFirstByteMs` cut-off.
- An upgrade read here gets its shield by the same rule as in the poll loop (`kReserveShieldMax` = 2, one per address
  per `kGraceMs`, strikes), only sooner.
- The one new effect is N1: a socket answered here holds its slot, unpickable, until the end-of-turn reap.

**(d) v1 / v2 off: no change.**
- `reserveAdmit` is reached only when `!victim && fullOn()`, and `fullOn()` is `v2On_ && staticOn_`. With v2 off, or
  with the full page off, `acceptAll` is byte-for-byte the old path.
- `hostkit-remote-server` (v1) passes.

**(e) Retry within 1.5 s with auth in flight: acceptable for this commit, but it needs a follow-up (S1).**
- The commit doesn't cause it, and it measures slightly better than before: 25/30 against 21/30 at 150 ms.
- The note's wording, "one Wi-Fi round trip", undersells it. On loopback the auth arrives about 0 ms after the 101,
  so the round-7 ctest can't see this case. Its 0/20 is a loopback result only.

## Findings

### B: none

### S1 (pre-existing; follow-up, does not gate 933f011): a real phone's unshielded or struck reconnect is still evicted during its auth round trip

- **Code.**
  - An unauthed reserve WebSocket is a squatter unless it is shielded and younger than 250 ms (`pick()`, :1024–1026).
  - The shield is withheld in three cases (:1352–1367):
    - an upgrade within `kGraceMs` of the address's last one;
    - an address struck for 60 s;
    - 2 live shields already.
  - `pick()` takes the oldest squatter. The squatters re-dial as soon as they are evicted, so a fresh upgrade becomes
    the oldest within a few evictions. Up to 64 evictions/s are possible with 32 addresses on the 2/s budget.
- **Measured (after).** Round-7 squatters, with the auth sent at 101 + delay:
  - 150 ms: 25/30 (before: 21/30);
  - 300 ms with 2 s spacing: 10/15. The 250 ms floor passes and the strike takes the phone's own address for 60 s,
    so its next minute of retries is unshielded.
- **Impact.** Under reserve pressure, a band phone on slow or congested Wi-Fi loses roughly 1 reconnect in 5 (worse
  past 250 ms RTT), which delays its PANIC by its backoff: 2 s on the basic page (`index.html:533`), 0.5–1 s on the
  full page (`transport.js:30`).
- **Why it is not this commit's.** It is switch-on A B1's deliberate trade-off. CONTRACT_CHANGES :13468 rejected the
  paired-address eviction rule. The commit only removes the "already arrived but unread" half of the exposure.
- **Follow-up.** Choose one of these, and add the delayed-auth variant to round-7 (the PoC's `v1Delayed`):
  - **(i)** A floor for every unauthed reserve WebSocket, shielded or not (for example 150–250 ms). Its expiry would
    strike the address, as the shield's does, and the "2 slots always open" bound would be re-derived with that
    floor counted in.
  - **(ii)** Raise `kReserveWsFloorMs` toward a congested-Wi-Fi RTT (500 ms), so a slow phone isn't struck. With the
    cap of 2 this costs the attacker nothing extra.
  - **(iii)** Re-open the paired-address idea for v1 only.
- **Doc.** Amend the "Left as it was" line with the numbers above, and note that the ctest is loopback.

### N1: a socket answered inside the pre-read blocks its reserve slot for the rest of the pass

- **Code.** A squatter admitted earlier in the same `acceptAll` pass with a whole bogus request is now answered and
  `closing` (`respond` :1216 → `closeLater`). `pick()` skips closing sockets, but `inReserve` / `total` still count
  them until the reap at the end of `loopOnce` (:764–768). Before, the same socket was unread, so it was evictable.
- **Effect.** Four such sockets at the head of a pass make every later newcomer in that pass refused. The newcomer is
  closed unanswered and retries next turn.
- **Pre-existing in kind.** Poll-loop reads (:586–595) already leave closing reserve sockets in place for that turn's
  `acceptAll`.
- **Measured.** No measurable effect: 32 addresses gave pairing 92 → 96/100 and v1 93 → 94/100.
- **Optional fix.** After the pre-read, mark a socket that is now `closing && out.empty() && fileFd < 0` as `dead`.
  The reap would then close it, and it would stop counting in this pass.

### N2: the pre-read runs even when no eviction is needed

The loop runs before the `ownReserve` / `inReserve` checks, so a newcomer that is admitted into a free reserve slot, or
refused by `budget()`, still reads all four sockets. This is harmless, since those reads would happen next turn
anyway. It could be moved into the two `pick` branches, which would also keep N1 to eviction cases only.

### N3: an exception inside the pre-read leaks the newcomer's fd

`acceptAll` holds the accepted `fd` locally until `push_back`. A `bad_alloc` thrown from `onReadable` (appending up to
`kMaxIn`) unwinds to `loop()`'s catch, which closes only `clients_`. The `make_unique` here was already exposed the
same way, but the window is now larger. One fd per OOM event: negligible.

### N4: the ctest models the flake, not the real-world case

The round-7 reserve case passes 0/20 failed with the fix, because loopback delivers the head and the auth immediately.
See S1: a delayed-auth variant would keep the fix honest against the case it doesn't cover.

## Files

- PoC: `/home/claude/scratch/remote/cifix-933f011/poc_cifix.cpp`, `build.sh`, `poc-before`, `poc-after`.
  - Run as, for example, `MODE=half AUTH_DELAY=150 TRIES=30 ./poc-after -ts=cifix`.
  - Or `MODE=bogus NATK=32 LIMIT_LO=1 ./poc-after -ts=cifix`.
- Scripts: `/tmp/cifix-review/scripts/rep.sh` (ctest case ×N with a busy loop), `mat.sh` (before/after matrix).
