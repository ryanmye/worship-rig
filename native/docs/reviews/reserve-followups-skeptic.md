# Skeptic review: reserve follow-ups (lane-reserve-followups: acc0d6e, ea72c79, c68ca0f on c3466ae)

Tree: `/home/claude/wt-reserve`. Scope: `native/core/src/hostkit/remote_server.cpp`, `remote_net.cpp`, their headers,
the new ctests, and the CONTRACT_CHANGES section "Reserve follow-ups". Read-only: no tracked file was edited.

- **Builds.** Both are Debug with `RIG_SANITIZE=address;undefined`:
  - after (lane HEAD): `/tmp/rsv-skeptic/build-asan`;
  - before (c3466ae, `git archive` of `native/`): `/tmp/rsv-skeptic/build-before`.
- **ctest `-R hostkit`** (my build): 33/33 pass. The link-local case was skipped because there is no 169.254.77.2 on lo.
- **My PoC:** `scratch/remote/skeptic-reserve-followups/` (`poc_skeptic.cpp`, `build.sh`, `results.log`).
  - Run as `TRUSTED=0 ADDRS=2 ./poc-after -ts=skp -tc=FILL` or `P=3 S=16 PSLOW=700 SSLOW=230 ./poc-after -ts=skp -tc=SLOW`.
  - It includes the tree's `test_remote_v2_server.cpp` for its helpers, so it builds against both trees. Ports are
    ephemeral.
- **The implementer's PoC.** I re-ran two rows with their `poc-after`, and both were reproduced:
  - B1 with N=64, AUTH_DELAY=300, PAIR7: 10/10/10;
  - EVADE with N=32: pairing 10/10, v1 10/10.

## Verdict: FIX-FIRST

Claims 1, 5 and 6 hold. Claims 2 and 4 hold only for attackers without a token.

The core property behind claims 3 and 4 fails against a code holder: "a code holder can't take the reserve, so pairing
and PANIC reconnects always get in". I measured two independent ways to lock out pairing and non-trusted v1 PANIC
reconnects completely (0/8 and 0/10):

- **B-1** is pre-existing, but this lane claims to have fixed it, and it now needs one address fewer.
- **B-2** is new in this lane. It was 10/10 before.

Both are small fixes. v1 with v2 off is unchanged (e). I found no memory-safety problems (d).

## Findings

### B-1: the global cap of 20 does not keep the reserve free. 12 healthy readers + 12 authed sockets hold all 24.

- **The claim.** CONTRACT_CHANGES says the global non-trusted cap of 20 keeps "the reserve's kReserve slots" free
  (`remote_server.h` `maxPairedNonTrusted`). That is re-check 2 blocking item 3.
- **What actually decides.** The reserve refuses once `total >= maxClients()` (24) and no reserve squatter can go
  (`reserveAdmit`, `remote_server.cpp:1138`).
- **How the 24 fill up.**
  - Normal room admits sockets until 20 non-reserve. Unpaired sockets can take up to `kMaxUnpairedFull` = 12 of those.
  - A healthy reader is never evicted or forced (round 6 S6-1).
  - A socket that authenticates *inside* the reserve leaves it (`c.reserve = false`, `:1747`, and `:1557` for a long
    poll), and so moves into non-reserve.
  - So 12 readers and 12 non-trusted authed sockets make 24. The global cap counts only the 12 authed sockets, so it
    never fires.
- **Measured** (`FILL`, `TRUSTED=0`): 12 readers at 64 KB/s from 3 addresses, plus 12 v1 sockets on 4 tokens.

  | attacker addresses | before: open / pairing / v1 (paired .7) | after: open / pairing / v1 |
  |---|---|---|
  | 1 | 4 / 8/8 / 8/8 | 8 / 8/8 / 8/8 |
  | 2 | 8 / 8/8 / 8/8 | **12 / 0/8 / 0/8** |
  | 3 | **12 / 0/8 / 0/8** | **12 / 0/8 / 0/8** |

  - The lockout is pre-existing in kind.
  - The cap of 20 doesn't touch it.
  - `kMaxPairedPerIp` 4 → 8 lowers the cost from 3 addresses to 2.
- **Trusted phones.**
  - A trusted device still gets in through overflow. Its `v2Admit` evicts one attacker socket, and that frees a slot for
    a moment. With trusted reconnects running, pairing was 7/8.
  - Non-trusted band phones (the control tier, which can send PANIC) and every new pairing are locked out for as long
    as the attacker holds the sockets.
- **Fix (pick one).**
  - **(i)** In `capTokenSockets`, count the normal room's unpaired sockets as well as the authed non-trusted ones:
    `non-trusted authed + unpaired non-reserve ≤ maxClients() - kReserve`. Evict exactly as now: the busiest token's
    oldest, never one with a PANIC queued. Unpaired sockets are at most 12, so the 8 tokens always keep at least one
    socket each.
  - **(ii)** When a socket leaves the reserve by authenticating while non-reserve ≥ 20, apply the same eviction.
  - Trusted sockets also count in the 24, which squeezes the reserve by T (Ryan's own tabs). Either count them in the
    sum and never evict them, or note this in the doc.
  - Add a FILL ctest: 12 readers + 12 authed sockets over 2 addresses, then a pairing from a fresh address.

### B-2 (new): a code holder occupies all 4 reserve slots with valid auths sent late, and B1 is reopened

- **The code.**
  - A proven floor (`:1459-1465`) needs only `proven(key)`, which a token holder gets for any address by authenticating
    from it once (`prove` at `:1746`, `:1560`, and in the reap).
  - It needs no strike on that address, and fewer than 2 live floors.
  - It has no per-address spacing.
  - A floored socket that sends a **valid** auth before its floor ends is never struck, and the auth proves the address
    again. The same holds for shields at 250 ms.
- **The attack.** A token holder cycles:
  - 2–4 addresses through the proven floors: upgrade, a valid auth at about 700 ms, close, re-dial. That is 1.3/s,
    inside the reserve budget of 2/s.
  - 12–24 addresses through the shields: one upgrade per address per 1.51 s, valid auth at about 230 ms.
- **The effect.** All 4 reserve slots are floored almost all the time.
  - The comment at `:1474-1476` ("the reserve always has kReserve - kReserveShieldMax slots a newcomer can take") no
    longer holds.
  - CONTRACT_CHANGES acknowledges "all 4 floored", but prices it at "160 proven addresses a minute". With valid late
    auths it costs 2–3 addresses and one token.
- **Measured** (`SLOW`): 12 readers, 1 attacker token, every authed socket closed at once, so B-1 plays no part.

  | P proven addr / S shield addr | before: pairing / v1 (paired .7) | after: pairing / v1 |
  |---|---|---|
  | 2 / 12 | 10/10 / 10/10 | 4/10 / 4/10 |
  | 3 / 16 | 10/10 / 10/10 | **0/10 / 0/10** |
  | 4 / 24 | 10/10 / 10/10 | 1/10 / 1/10 |
  | 4 / 24, phone auth +150 ms | 10/10 / 1/10 | **0/10 / 0/10** |

  - Trusted reconnects were 10/10 throughout (overflow).
  - The last row shows the trade: before, slow phones lost, but pairing always got in. After, both lose to a token
    holder.
- **Why it is B even though B-1 exists.** Once B-1 is fixed, this path remains, and this lane added it.
- **Fix.** Let shields and proven floors share one cap of `kReserveShieldMax` (2), so 2 slots are always open again.
  When the cap is full, a proven upgrade may take the place of the oldest **unproven** shield. Clear that shield's
  `wsShielded` without striking it, so that it becomes an ordinary squatter.
  - Squatters without a token then still can't push a proven phone off. That is the S1 benefit, and it keeps the
    implementer's B1 rows.
  - A token holder is back to 2 floored slots, the state before this lane.
  - Add the SLOW case as a ctest; `P=3 S=16` is enough.

### S-1: `hostLinkLocal()` asks whether *any* interface holds a 169.254 address, not the one the peer came in on

- **The code.** `:2646` scans every interface that is up and not loopback. The new ctest shows this too: a peer on
  lo is accepted when some other interface holds 169.254 (`test_remote_v2_server.cpp:3378-3390`).
- **Where it fails.** A Mac with a self-assigned address on a second interface while Wi-Fi has DHCP reopens 65 k keys
  for a Wi-Fi attacker, if a 169.254 link route exists on Wi-Fi (re-check 2's premise). Possible second interfaces:
  - a Dante or AVB audio network, which commonly runs link-local, a plausible case in a worship rig;
  - a Thunderbolt Bridge or USB Ethernet with no DHCP;
  - the iBridge on an Intel T2 Mac.
- **Unverified.** I have no Mac here. Check with `ifconfig | grep 169.254` and `netstat -rn -f inet | grep 169.254` on
  Ryan's Mac with its audio network connected.
- **Fix.** It is cheaper and exact: accept a 169.254 peer only when the accepted socket's own local address
  (`getsockname`) is in 169.254/16. A phone speaking link-local dials the Mac's link-local address, and the QR never
  offers one. This drops the cache and the getifaddrs call entirely.

### N (no gate)

- **N-1: Forget all does not clear proofs.**
  - `loopOnce` clears `provenAt_` (`:606`), then closes the authed sockets. The reap's `prove(c->key, t)` for an authed
    socket going dead (`:772`) proves those addresses again in the same or the next turn.
  - Token eviction and Remove do the same.
  - Impact is low: a forgotten token gets 4001, and E1 strikes it. The doc line "Forget all clears them" is wrong,
    though.
  - Fix: skip `prove` when the socket's token is no longer valid, or when it was closed by the forget sweep.
- **N-2: the global cap's busiest-token rule can rotate real phones that hold 3 sockets.**
  - There are at most 8 non-trusted tokens (`maxTokens`). So past 20, some token holds ≥ 3. Phones with 1–2 sockets
    are never the victim: good.
  - A phone with 3 sockets (full page, second tab and basic page) ties with an attacker's 3-socket tokens, and the
    oldest socket goes, usually the phone's.
  - With 7 or more such phones and no attacker, they rotate each other the way the NAT 4 did.
  - This is reasoned from the code, not measured. Optionally break ties toward the token whose sockets are newest.
- **N-3: a code holder can prove up to 256 addresses (`kProvenMax`) and evict phones' proofs.**
  - It authenticates once per address, oldest goes.
  - In a /24 there are at most about 252 usable keys, so this needs a /23 or larger, or 169.254 per S-1. It falls in the
    same class as the known /22 note.
- **N-4: all of fe80::/10 is one key (v2 on), and real fe80 peers already shared `fe80::/64`.**
  - So every IPv6 link-local client, for example Safari resolving `<mac>.local` to its fe80 address, shares one accept
    budget, one reserve slot and one strike with any fe80 attacker.
  - That is unchanged in practice. Worth a doc line next to the NAT note.
- **N-5: E1's cost (f) is acceptable, but it is wider than "a stale token".** These also strike the address for 60 s:
  - a floored socket the peer closes before auth, such as iOS suspending Safari mid-handshake;
  - a 1008 from the per-IP request budget before auth (`:1713-1722`);
  - for NAT, one stale phone strikes all its neighbours.
  
  All of these matter only during reserve contention. Re-pairing by POST needs no floor. A freshly re-paired phone's
  first reconnect within 60 s has no floor, and under attack that is the old S1 state. Optionally, clear the address's
  proven strike on a successful pair.
- **N-6: the link-local ctest can only exercise the refusal side on Linux CI.** lo is IFF_LOOPBACK, so `held` is false
  unless the runner has some other 169.254 interface. The "accepted while held" path is untested. The S-1 fix would make
  it testable: bind the server to 169.254.77.2 itself.

## Questions (a)–(f)

**(a) B1 reopened?**
- **Without a token: no.** I re-ran the implementer's B1 and EVADE rows: 10/10.
  - Squatters without a token are never proven. The fe80 rotation is closed.
  - IPv6 global /64s: the key is the LAN /64, so there is no rotation without on-link extra prefixes.
  - Off-subnet RFC1918 sources can't complete a handshake (the Mac routes the replies via the gateway).
- **With a token: yes.**
  - B-2 (new): proven floors plus shields with late valid auths take 4/4.
  - B-1 (pre-existing, cheaper now): readers plus authed sockets.
- **Proof gaming:** a token proves any address by authenticating from it once (N-3).
- **NAT:** a squatter behind a phone's NAT inherits its proof. This falls under the documented NAT class.

**(b) Global cap against real phones.**
- With at most 8 tokens, a phone with 1–2 sockets is never chosen (N-2 covers 3-socket phones).
- PANIC protection covers v2 sessions with a PANIC queued this turn. A v1 PANIC is already in `pending_` before any
  close, so closing that socket loses nothing.
- Trusted sockets are neither counted nor closed. But they still count in the 24, which is part of B-1.
- The real gap is B-1: the cap counts the wrong set.

**(c) The getifaddrs cache.**
- **Cost:** at most one getifaddrs call per 2 s, and only when a 169.254 peer arrives with v2 on. It runs before
  `acceptAllowed`, but the cache bounds it. This is fine.
- **Staleness:** at most 2 s after a change.
  - A Mac that has just gained a 169.254 address refuses such peers for up to 2 s; they retry.
  - Sockets already accepted are not re-checked when the address goes. This is fine.
- **Threads:** server thread only (acceptAll). The members are plain and never touched elsewhere. This is fine.
- **The `t >= linkLocalAt_` guard** handles a fake clock that moves back.
- **The real issue** is the scope of the check (S-1).

**(d) Memory safety: clean.**
- **`Owned` (N3):** every `continue` before `push_back` closes the newcomer once. After `push_back`, `owned.fd = -1`.
  If `push_back` throws, the `unique_ptr` keeps the Client, whose destructor closes only `fileFd`, so there is no
  double close.
- **N1's `dead` marking inside reserveAdmit:** the fd stays open until the reap, which closes it once. `pick()` skips
  `dead` sockets. `clients_` is not erased mid-pass.
- **E1 strikes in the reap:** they touch only the maps, and `wsShielded` / `wsProven` are cleared, so nothing is struck
  twice.
- **`strikeProven` inside `pick()`:** it erases from `provenAt_` with no iterator held.
- **The global loop in `capTokenSockets`:** `closeOne` always sets `closing` (`respond` → `closeLater`; `wsClose`), so
  the re-scan can't pick a socket twice or send two responses. It holds raw pointers only; nothing is erased under it.
- **Under ASan+UBSan:** all PoC runs and the 33 ctests were clean.

**(e) v1 with v2 off: unchanged.**
- `peerOf(…, v2=false)` gives `ipv6Key(b, false)`, the same text as before.
- `linkLocalV4` and `hostLinkLocal` are gated on `v2On_`.
- `prove` returns unless `fullOn()`.
- `wsShielded`, `wsProven` and the E1 strikes need `reserve`, which needs `fullOn()`.
- `capTokenSockets` returns unless `fullOn()`, and so does the 8.
- `reserveAdmit` is full-only.
- `provenAt_.clear()` on Forget is a no-op for v1.
- The `Owned` guard closes the same fds on the same paths (and also on an exception, which is a fix).
- `hostkit-remote-server` (v1) passes.

**(f) E1's cost: acceptable** (see N-5). The 60 s without a floor matters only under reserve contention, and pairing
by POST needs none.

## Claims

1. **Strike map: holds.**
   - Only live strikes count, and expired ones are pruned at every strike.
   - When full, the oldest goes; nobody is refused.
   - `StrikeMap` is unit-tested.
2. **Link-local: holds as written, but too broad** (S-1).
   - fe80::/10 is one key.
   - v2 only.
3. **Socket caps:** the code does what it says. The cap counts the wrong set, though, so the reserve isn't protected
   (B-1). The per-address 8 makes B-1 cheaper.
4. **cifix S1:** it does what it says for slow phones against squatters without a token; the implementer's rows
   reproduce. Against a token holder, a slow phone does no better (SLOW +150 ms: v1 1/10 → 0/10), and pairing drops from
   10/10 to 0/10, because proven floors plus shields can floor 4/4 (B-2).
5. **N1–N3: hold.**
6. **E1: holds.** EVADE 32 gave 10/10, and the strike is applied once.

## Re-check 2 (fixes 0b4e157 + b2e223b on c68ca0f)

Read-only again.
- **Builds.** The fix is `git archive b2e223b` → `/tmp/rsv-skeptic/fix-src`, built into `build-fix` (ASan+UBSan
  Debug). c68ca0f is my earlier `build-asan` with the c68ca0f sources (`c68-src`).
- **PoC.** The same `poc_skeptic.cpp`, with a new no-attacker case `SUNDAY`. It is copied to
  `scratch/remote/skeptic-reserve-followups/`, and the numbers are in `results.log` ("Re-check 2").
- **ctest `-R hostkit`** on build-fix: 33/33. The 5 JS-driven parity suites need the whole tree, which was archived next
  to `native/`. The link-local case was skipped again: there is no 169.254.77.2 on lo.

### Verdict: OK-AFTER-FIXES

B-1, B-2, S-1 and N-1 are closed. The B-1 fix brings in one new cost in normal use (S-2): no attacker is needed, and the
fix is a few lines. The remaining token-holder weakness (S-3) is acceptable to ship.

### 1. Closed?

| item | status | evidence |
|---|---|---|
| B-1 | **closed** | FILL, 2 and 3 addresses: 12 → 8 attacker sockets held; pairing 8/8 and v1 8/8 (c68ca0f: 0/8, 0/8). `held` counts every non-reserve, non-overflow socket, `capTokenSockets` `:1255-1265` |
| B-2 | **closed** | SLOW P=3 S=16: 10/10 and 10/10 (c68ca0f: 0/10). One floor cap (`onHttp` `:1495-1533`); a proven upgrade displaces an unproven shield, unstruck. A shields-only attacker against a slow proven phone (+150 ms): v1 10/10, because the phone displaces the shield |
| S-1 | **closed** | `localIsLinkLocal(fd)` (`getsockname`, IPv4 and v4-mapped). Exact per connection, and costs nothing per accept beyond one syscall for 169.254 peers. The getifaddrs path is gone. The reworked ctest can now test the accept side (a server bound to 169.254.77.2) where an alias exists |
| N-1 | **closed** | The reap proves only while `svc_.tokenValid(c->token)`, gated on `fullOn()` |

### 2. The cost of B-1 on a real Sunday (S-2, new, caused by the B-1 fix)

- **Who can be closed.** `held` counts trusted sockets, but only non-trusted authed sockets can be closed. With every
  band token at 1 socket, the tie goes to the **oldest band phone**.
- **When it happens.** Non-reserve sockets reach 20 through normal admission, and a band phone's reconnect then lands
  in the reserve and authenticates (`held` 21). The trigger is a page load that keeps the normal room full of *active*
  (non-evictable) sockets at the moment the phone redials. Idle keep-alive sockets are evicted by `fullVictim`
  instead, so they don't trigger it.
- **Count.** Take 6 trusted sockets (iPad 3 + laptop 3; the Mac's own page is the host, not a socket) and 7 band phones
  (8 tokens in all; a 9th pairing evicts the least recently used). That is 13. One phone loading the full page, with
  Safari's 6 parallel connections plus its unauthed WebSocket, takes it to 20.
- **Measured (`SUNDAY`).**
  - Without the race (the freed slot is free when the phone redials): 0 closed.
  - With another page-load socket taking the freed slot first (`CHURN=1`): **1 band phone closed with 1013** per 7
    blips, at T=4 B=7 U=12 and at T=6 B=7 U=6.
  - T=0: 0. c68ca0f in all three cases: 0.
  - So yes: with no attacker, a band phone can get a 1013 and must reconnect. The window is short (a reload during
    someone's page load) and the phone recovers in one reconnect, but it is a new behaviour.
- **Smallest fix.** Trusted sockets live outside the 24, like the overflow:
  - **(a)** Leave trusted authed sockets out of `held`, and keep them unclosable as now.
  - **(b)** Leave them out of `reserveAdmit`'s `total`, in both `count()` and `mustGo`. Otherwise Ryan's T sockets
    squeeze the reserve by T and B-1 partly reopens: 12 readers + 8 authed + T=4 make 24.
  - Optionally add a hard ceiling for the fds, for example trusted sockets beyond the 24 at most 8.
- **Why that is enough without an attacker.**
  - At most 8 non-trusted tokens (fewer when one is trusted) at 1 socket each, plus at most 12 unpaired
    (`kMaxUnpairedFull`), is at most 20. So `over > 0` needs some token with ≥ 2 sockets, and that token is the
    busiest: a phone's own second tab goes, never another phone.
  - Against an attacker, the B-1 bound holds unchanged for everything but Ryan's devices.
- **Rejected alternatives.**
  - "Never close a token's last socket" alone leaves Ryan's T inside the 24 (the reserve is squeezed again).
  - A larger cap (21–24) gives the reserve back to the attacker.
- **Doc.** The doc's "Cost" line describes this correctly. It should become the fix above, or at least carry the
  measured rate.

### 3. The remaining weakness (S-3, known, not gating)

- **What still loses.** A token holder can still hold both floors with its own proven addresses (late valid auths). A
  proven phone whose auth comes late then loses:

  | phone auth delay | P=4 S=24 | P=1 S=24 |
  |---|---|---|
  | +60 ms | 3/10 | n/a |
  | +150 ms | 0/10 | 6/10 |

  P=0 (shields only): 10/10. Pairing is always 10/10, and trusted reconnects (overflow) are 10/10.
- **Is it acceptable to ship?** Yes, with the full remote off by default.
  - It needs someone who held the code in a pairing window, running tooling from about 20 LAN addresses.
  - Ryan's own trusted phone is unaffected.
  - Pairing always gets in, so a phone can re-pair.
  - The attacker is a paired device the operator can Remove (or use Forget all).
  - It is no worse than c3466ae (1/10 at +150 ms).
- **Follow-up** (cheap; it makes one token insufficient):
  - Record which token proved each address (`provenAt_` → `{time, token}`).
  - Allow at most one live proven floor per proving token. A proven upgrade from a token already holding a floor gets
    shield rules.
  - Then one token holds at most 1 proven floor plus shields, and the slow phone displaces the shield (the P=0 row).
    That forces ≥ 2 minted tokens, which shows up in Settings.

### 4. Anything new?

- **Memory safety: clean.**
  - `oldestShield` is a raw pointer into `clients_`, used at once, with no erasure in between.
  - `localIsLinkLocal` works on the accepted fd before `Owned` releases it.
  - The `held` loop only reads.
  - The reap's `tokenValid` takes `mu_` on the server thread, where `mu_` isn't held, so it can't deadlock.
  - ASan+UBSan: every PoC run and all 33 ctests were clean.
- **v1 with v2 off: unchanged.**
  - `localIsLinkLocal` is gated on `v2On_`.
  - The floor loop starts with `if (!c.reserve) break;`, and the reserve is full-page only.
  - `capTokenSockets` and the reap's proof are gated on `fullOn()`.
- **N-7 (new, minor).** `svc_.tokenValid` → `findToken` stamps `lastUsed`, so every reaped authed socket refreshes its
  token's LRU time. This is harmless (it was in use until then), but it is a side effect in a check. `hasToken` (const)
  is the clean call.
- **N-8 (minor).** `held` skips a *closing* authed socket but counts a closing unpaired one. A slot can be undercounted
  by one for one turn. This doesn't matter.

## Re-check 3 (5217f8f + d69d443 on b2e223b)

Read-only.
- **Build.** `git archive d69d443` → `/tmp/rsv-skeptic/fix3-src`, built into `build-fix3` (ASan+UBSan Debug).
- **ctest `-R hostkit`:** 33/33.
- **PoC.** The same `poc_skeptic.cpp`, with a new case, `TRUSTCAP`: two trusted devices; with `RECON=1` every socket
  the server closes redials 500 ms later, as a page does. The numbers are in
  `skeptic-reserve-followups/results.log` ("Re-check 3").

### Verdict: OK-AFTER-FIXES (one S, a one-line fix)

| claim | status | evidence |
|---|---|---|
| S-2 closed | **confirmed** | SUNDAY with CHURN: T=4/6/8, B=7, U=12/6: 0 band phones closed, 7/7 reconnected (b2e223b: 1) |
| S-3 closed | **confirmed** | SLOW P=4 S=24: v1 10/10 at +150 ms and at +60 ms (b2e223b: 0/10, 6/10); pairing 10/10 |
| (a) and (b) don't reopen B-1 / B-2 | **confirmed** | FILL 2/3 addresses: 8 held, pairing 8/8, v1 8/8, trusted 8/8. SLOW P=3 S=16: 10/10 |
| no damage beyond what trusted already allows | **refuted** | S-4 below |
| memory-safe | **confirmed** | see below |
| v1 unchanged | **confirmed** | see below |

**(a) and (b) against B-1 / B-2.**
- **(a) is needed and consistent.** Trusted authed sockets are left out of `fullVictim`'s total, `reserveAdmit`'s
  total and `held`.
  - So the 20 normal slots and the 4 reserve slots count only non-trusted sockets, and the B-1 bound holds there:
    non-trusted authed + unpaired ≤ 20.
  - Trusted sockets live outside, at most 8 (non-closing authed only), plus the overflow's 2: 24 + 8 + 2 in all.
- **A stolen trusted token can't fill the 24 or the reserve.** Its sockets aren't in either count.
  - It proves addresses like any token: one proven floor per token, so a code-holder token plus a stolen trusted one
    gives 2 floors. That is the S-3 bound with 2 tokens, as accepted.

### S-4 (new, from (b)): the trusted ceiling closes *the oldest trusted socket of any token*

`capTokenSockets` `:1262-1270`: `mineTrusted` gathers every trusted token's sockets, and `trim` closes the oldest. This
does two things trusted access didn't allow before.

1. **Cross-device eviction.** A second trusted token, whether stolen or simply Ryan's laptop, with 8 sockets closes all
   of the other device's sockets. Measured: A 3 then B 8 left A 0/3 and B 8/8. Before this commit a trusted socket
   could only push out its own token's socket (`v2Admit`, same token, same address). A trusted token holder can now
   keep Ryan's iPad off by holding 8 sockets.
2. **Rotation with no attacker.** With 9 or more trusted sockets that reconnect, each redial closes the oldest, which
   redials and closes the next. Measured: 3+6 and 4+5 each gave 19 server closes in 10 s, never settling. 3+5 = 8
   gave 0.
   - Nine trusted sockets is plausible: iPad full page + basic page, laptop with 3 to 4 tabs, phone with 2.
   - These are Ryan's own controlling devices, so their PANIC waits for each reconnect, about twice a second.

**Fix (rotation-free, one line).** Past `kTrustedExtra`, close the **newcomer** (`closeOne(c)`), not the oldest:
- the 8 that are open stay put;
- a 9th tab gets 1013 and retries with backoff;
- no device can close another.

"The newcomer's own token's oldest, else the newcomer" would end the cross-device eviction, but it still rotates
between one device's own tabs. Add a TRUSTCAP-style ctest: 3 + 6 sockets with redial, and 0 closes of the first 8.

**Memory safety.**
- `provenBy` is a per-Client string.
- The trusted-token lists are copied under `mu_` and released before any `onReadable` or `trim`:
  - `fullVictim` and `reserveAdmit` lock at their top and unlock before the pre-read;
  - `capTokenSockets` unlocks before closing anything.
  So there is no nested lock on the non-recursive mutex.
- `trim` holds raw pointers into `clients_` with no erasure.
- ASan+UBSan: every PoC run and all 33 ctests were clean.

**v1 with v2 off: unchanged.** `fullVictim` and `reserveAdmit` run only under `fullOn()`; `capTokenSockets` still
returns first unless `fullOn()`; the reap's `hasToken` is gated on `fullOn()`.

**N-7: closed.** The reap uses the const `hasToken`.

**N-9 (minor).** A device made trusted, or dropped back to control, while its sockets are open changes which count they
are in, and that is not re-trimmed until the next auth. So there can be a transient overshoot, or a burst of closes of
the busiest token at the next non-trusted auth. No action needed.
